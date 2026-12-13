// Fallback ladder tests, run against a scripted fake Sarvam (no key, no credits):
// single retry, backup translation model, medicine-lock fallback, simulated
// outages, and no retry on billing errors.
// Run: node --test tests/
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const MOCK = 4655, APP = 4656;
let mode = {};           // per-test behaviour of the fake Sarvam
const calls = [];
const mock = createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const json = request.url === "/translate" || request.url === "/text-to-speech" ? JSON.parse(Buffer.concat(chunks)) : {};
  calls.push({ url: request.url, model: json.model });
  if (mode.loopOnTokens && /⟦/.test(json.input || "")) await new Promise((r) => setTimeout(r, 8_000));
  if (response.socket?.destroyed) return;
  const fail = mode.fail?.(request.url, json, calls.filter((c) => c.url === request.url).length);
  if (fail) { response.writeHead(fail); return response.end("{}"); }
  response.writeHead(200, { "Content-Type": "application/json" });
  if (request.url === "/translate") {
    const out = mode.dropTokens ? json.input.replace(/⟦\d+⟧/g, "") : `[${json.target_language_code}] ${json.input}`;
    return response.end(JSON.stringify({ translated_text: out }));
  }
  if (request.url === "/text-to-speech") return response.end(JSON.stringify({ audios: ["UklGRg=="] }));
  response.end("{}");
});

let app;
before(async () => {
  await new Promise((resolve) => mock.listen(MOCK, "127.0.0.1", resolve));
  const root = fileURLToPath(new URL("..", import.meta.url));
  app = spawn(process.execPath, ["server.mjs"], {
    cwd: root,
    env: { PATH: process.env.PATH, PORT: String(APP), SARVAM_API_KEY: "test", SARVAM_ENDPOINT: `http://127.0.0.1:${MOCK}` },
    stdio: ["ignore", "pipe", "pipe"],
  });
  await new Promise((resolve, reject) => {
    app.stdout.on("data", (d) => { if (/localhost|listening|:\d+/i.test(String(d))) resolve(); });
    app.on("exit", (code) => reject(new Error(`server exited ${code}`)));
    setTimeout(resolve, 1500);
  });
});
after(() => { app?.kill(); mock.close(); });

const post = (path, body, headers = {}) => fetch(`http://127.0.0.1:${APP}${path}`, {
  method: "POST",
  headers: { "Content-Type": "application/json", Origin: `http://127.0.0.1:${APP}`, ...headers },
  body: JSON.stringify(body),
}).then(async (r) => ({ status: r.status, body: await r.json() }));
const translate = (text, headers) => post("/api/translate", { text, source: "en-IN", target: "ta-IN" }, headers);
const reset = (m = {}) => { mode = m; calls.length = 0; };

test("normal: medicine and dose are locked and come back intact", async () => {
  reset();
  const { status, body } = await translate("Take Dolo 650 twice a day for 5 days.");
  assert.equal(status, 200);
  assert.equal(body.model, "sarvam-translate:v1");
  assert.ok(body.text.includes("Dolo 650") && body.text.includes("5"));
  assert.ok(!calls.some((c) => /Dolo/.test(JSON.stringify(c))), "the medicine name is never sent to be translated");
  assert.equal(body.locked, 3, "Dolo 650, twice (2) and 5 are all locked");
});

test("one server error: retried once quietly, same model", async () => {
  reset({ fail: (url, json, n) => (url === "/translate" && n === 1 ? 503 : 0) });
  const { status, body } = await translate("Hello doctor");
  assert.equal(status, 200);
  assert.equal(body.model, "sarvam-translate:v1");
  assert.equal(calls.filter((c) => c.url === "/translate").length, 2);
});

test("main model down: switches to the backup model (Mayura)", async () => {
  reset({ fail: (url, json) => (url === "/translate" && json.model === "sarvam-translate:v1" ? 503 : 0) });
  const { status, body } = await translate("Take Dolo 650 for 3 days.");
  assert.equal(status, 200);
  assert.equal(body.model, "mayura:v1");
  assert.ok(body.text.includes("Dolo 650"));
});

test("lock lost twice: falls back to plain translation and says so", async () => {
  reset({ dropTokens: true });
  const { status, body } = await translate("Take Dolo 650 for 3 days.");
  assert.equal(status, 200);
  assert.equal(body.lockFailed, true, "the app then forces a doctor review");
});

test("out of credits (402): no retry, no wasted call to a second Sarvam model", async () => {
  reset({ fail: () => 402 });
  const { status, body } = await translate("Hello");
  assert.equal(status, 503);
  assert.equal(body.code, "voice_credits_unavailable");
  assert.equal(calls.filter((c) => c.url === "/translate").length, 1);
});

test("simulated outage of the main model: demo switch shows the backup", async () => {
  reset();
  const { status, body } = await translate("Hello", { "X-Simulate-Outage": "translate" });
  assert.equal(status, 200);
  assert.equal(body.model, "mayura:v1");
});

test("simulated full translation outage: a clear error, nothing invented", async () => {
  reset();
  const { status, body } = await translate("Hello", { "X-Simulate-Outage": "translate,translate-backup" });
  assert.equal(status, 503);
  assert.equal(body.code, "provider_unavailable");
});

test("simulated voice outage: clear error so the app uses its own fallbacks", async () => {
  reset();
  const { status, body } = await post("/api/speak", { text: "Hello", language: "en-IN" }, { "X-Simulate-Outage": "tts" });
  assert.equal(status, 503);
  assert.equal(body.code, "provider_unavailable");
});

test("voice works normally without the switch", async () => {
  reset();
  const { status, body } = await post("/api/speak", { text: "Hello", language: "en-IN" });
  assert.equal(status, 200);
  assert.equal(body.provider, "sarvam");
});

test("model loops on the lock tokens: plain translation after one wait, not three", async () => {
  reset({ loopOnTokens: true });
  const started = Date.now();
  const { status, body } = await translate("Take Dolo 650 twice a day for 5 days.");
  const seconds = (Date.now() - started) / 1000;
  assert.equal(status, 200);
  assert.equal(body.lockFailed, true, "doctor review is forced");
  assert.equal(body.model, "sarvam-translate:v1", "no switch to the weaker backup model");
  assert.ok(seconds < 6, `took ${seconds}s`);
});
