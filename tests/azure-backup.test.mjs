// Second-provider tests: Sarvam fails -> Azure answers, with the medicine lock
// kept, and the circuit breaker skips Sarvam after 2 failures in a row.
// Uses fakes for both providers (no keys, no cost).
// Run: node --test tests/
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const SARVAM = 4665, AZURE = 4666, APP = 4667;
let sarvamDown = false;
const hits = { sarvam: 0, azureTranslate: 0, azureTts: 0, azureStt: 0 };
const sarvam = createServer(async (request, response) => {
  for await (const _ of request);
  hits.sarvam++;
  if (sarvamDown) { response.writeHead(503); return response.end("{}"); }
  response.writeHead(200, { "Content-Type": "application/json" });
  response.end(JSON.stringify(request.url === "/text-to-speech" ? { audios: ["UklGRg=="] } : { translated_text: "சரி" }));
});
const azure = createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const body = Buffer.concat(chunks).toString();
  if (request.url.startsWith("/translate")) {
    hits.azureTranslate++;
    const [{ Text }] = JSON.parse(body);
    response.writeHead(200, { "Content-Type": "application/json" });
    return response.end(JSON.stringify([{ translations: [{ text: `(az) ${Text}` }] }]));
  }
  if (request.url.startsWith("/cognitiveservices/v1")) {
    hits.azureTts++;
    assert.match(body, /ta-IN-PallaviNeural/);
    response.writeHead(200, { "Content-Type": "audio/wav" });
    return response.end(Buffer.from("RIFF....WAVE"));
  }
  if (request.url.startsWith("/speech/recognition")) {
    hits.azureStt++;
    response.writeHead(200, { "Content-Type": "application/json" });
    return response.end(JSON.stringify({ RecognitionStatus: "Success", DisplayText: "எனக்கு காய்ச்சல்" }));
  }
  response.writeHead(404); response.end();
});

let app;
before(async () => {
  await new Promise((r) => sarvam.listen(SARVAM, "127.0.0.1", r));
  await new Promise((r) => azure.listen(AZURE, "127.0.0.1", r));
  const base = `http://127.0.0.1:${AZURE}`;
  app = spawn(process.execPath, ["server.mjs"], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    env: {
      PATH: process.env.PATH, PORT: String(APP), SARVAM_API_KEY: "test", SARVAM_ENDPOINT: `http://127.0.0.1:${SARVAM}`,
      AZURE_SPEECH_KEY: "test", AZURE_SPEECH_REGION: "centralindia", AZURE_TRANSLATOR_KEY: "test", AZURE_TRANSLATOR_REGION: "centralindia",
      AZURE_STT_ENDPOINT: base, AZURE_TTS_ENDPOINT: base, AZURE_TRANSLATOR_ENDPOINT: base,
    },
    stdio: "ignore",
  });
  await new Promise((r) => setTimeout(r, 1200));
});
after(() => { app?.kill(); sarvam.close(); azure.close(); });

const post = (path, body, isForm = false) => fetch(`http://127.0.0.1:${APP}${path}`, {
  method: "POST",
  headers: { ...(isForm ? {} : { "Content-Type": "application/json" }), Origin: `http://127.0.0.1:${APP}` },
  body: isForm ? body : JSON.stringify(body),
}).then(async (r) => ({ status: r.status, body: await r.json() }));
const wav = () => {
  const b = Buffer.alloc(44 + 3200); b.write("RIFF", 0); b.write("WAVE", 8);
  const form = new FormData(); form.set("file", new Blob([b], { type: "audio/wav" }), "t.wav"); form.set("language", "ta-IN"); return form;
};

test("config reports the backup provider as ready", async () => {
  const config = await fetch(`http://127.0.0.1:${APP}/api/config`).then((r) => r.json());
  assert.deepEqual(config.backup, { azureSpeech: true, azureTranslate: true });
});

test("Sarvam up: Azure is never called", async () => {
  sarvamDown = false;
  const { body } = await post("/api/translate", { text: "Hello", source: "en-IN", target: "ta-IN" });
  assert.equal(body.model, "sarvam-translate:v1");
  assert.equal(hits.azureTranslate, 0);
});

test("Sarvam down: translation comes from Azure with the medicine lock kept", async () => {
  sarvamDown = true;
  const { status, body } = await post("/api/translate", { text: "Take Dolo 650 for 3 days", source: "en-IN", target: "ta-IN" });
  assert.equal(status, 200);
  assert.equal(body.model, "azure-translator");
  assert.ok(body.text.includes("Dolo 650") && body.text.includes("3"));
});

test("Sarvam down: voice comes from an Azure Tamil neural voice", async () => {
  const { status, body } = await post("/api/speak", { text: "வணக்கம்", language: "ta-IN" });
  assert.equal(status, 200);
  assert.equal(body.provider, "azure");
  assert.equal(hits.azureTts, 1);
});

test("Sarvam down: listening comes from Azure Speech", async () => {
  const { status, body } = await post("/api/transcribe", wav(), true);
  assert.equal(status, 200);
  assert.equal(body.provider, "azure");
  assert.equal(body.text, "எனக்கு காய்ச்சல்");
});

test("circuit breaker: after 2 failures Sarvam is skipped for a while", async () => {
  await post("/api/speak", { text: "நன்றி", language: "ta-IN" }); // 2nd voice failure in a row opens it
  sarvamDown = false; // Sarvam is back, but the breaker is still open
  const before = hits.sarvam;
  const { body } = await post("/api/speak", { text: "வணக்கம்", language: "ta-IN" });
  assert.equal(body.provider, "azure");
  assert.equal(hits.sarvam, before, "no time wasted on Sarvam while the breaker is open");
});
