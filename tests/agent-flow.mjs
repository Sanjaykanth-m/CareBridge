// End-to-end check of the Saathi interpreter with a fake microphone and a mock
// Sarvam API: hello + name with language detection, consent by name,
// tap-to-talk, read-back and confirm, "no" to redo, delivery both ways.
// Run: NODE_PATH=$(npm root -g) node tests/agent-flow.mjs   (needs Playwright)
import { spawn } from "node:child_process";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { startMockSarvam } from "./mock-sarvam.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");

const kannadaHello = "ನಮಸ್ಕಾರ, ನನ್ನ ಹೆಸರು ಪ್ರಿಯಾ";
const script = [
  { text: "Hello, my name is Ravi.", language: "en-IN" }, // Person 1 hello
  { text: kannadaHello, language: "kn-IN" }, // Person 2 hello
  { text: "Yes", language: "en-IN" }, // Ravi consents
  { text: "ಹೌದು", language: "kn-IN" }, // Priya consents
  { text: "Take this tablet twice a day after food.", language: "en-IN" },
  { text: "Yes", language: "en-IN" }, // confirm -> delivered in Kannada
  { text: "ನನಗೆ ತಲೆನೋವು ಇದೆ", language: "kn-IN" },
  { text: "ಇಲ್ಲ", language: "kn-IN" }, // reject -> asked to repeat
  { text: "ನನಗೆ ಮೂರು ದಿನಗಳಿಂದ ತಲೆನೋವು ಇದೆ", language: "kn-IN" },
  { text: "ಹೌದು", language: "kn-IN" }, // confirm -> delivered in English
];

// Fake microphone: 1 s bursts of voice-like sound separated by 1.6 s silence.
const dir = mkdtempSync(join(tmpdir(), "agent-flow-"));
const wavPath = join(dir, "mic.wav");
{
  const rate = 48000, samples = Math.round(rate * 2.6) * 6;
  const buffer = Buffer.alloc(44 + samples * 2);
  buffer.write("RIFF", 0); buffer.writeUInt32LE(36 + samples * 2, 4); buffer.write("WAVE", 8);
  buffer.write("fmt ", 12); buffer.writeUInt32LE(16, 16); buffer.writeUInt16LE(1, 20); buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(rate, 24); buffer.writeUInt32LE(rate * 2, 28); buffer.writeUInt16LE(2, 32); buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36); buffer.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) {
    const t = (i / rate) % 2.6;
    const value = t < 1 ? Math.sin(i / rate * 2 * Math.PI * 180) * 0.35 * (0.6 + 0.4 * Math.sin(i / rate * 2 * Math.PI * 4)) : (Math.random() - 0.5) * 0.002;
    buffer.writeInt16LE(Math.round(value * 32767), 44 + i * 2);
  }
  writeFileSync(wavPath, buffer);
}

const mock = await startMockSarvam(script, 4555, { [kannadaHello]: "Hello, my name is Priya" });
const app = spawn(process.execPath, ["server.mjs"], {
  env: { ...process.env, PORT: "3111", SARVAM_API_KEY: "test", SARVAM_ENDPOINT: "http://127.0.0.1:4555", ELEVENLABS_API_KEY: "" },
  stdio: "inherit",
});
await new Promise((resolve) => setTimeout(resolve, 600));

const browser = await chromium.launch({
  args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream",
    `--use-file-for-fake-audio-capture=${wavPath}`, "--autoplay-policy=no-user-gesture-required"],
});
let failed = false;
try {
  const page = await browser.newPage({ viewport: { width: 420, height: 900 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("http://127.0.0.1:3111/agent.html");
  const ready = (status) => page.waitForFunction((s) => document.getElementById("agent-state").textContent === s, status, { timeout: 30_000 });
  const logHas = (text, count = 1) => page.waitForFunction(([t, c]) => [...document.querySelectorAll("#agent-log li")].filter((li) => li.innerText.includes(t)).length >= c, [text, count], { timeout: 40_000 });
  const shots = process.env.SHOT_DIR;

  await page.click('.voice-start[data-voice="female"]');
  await ready("Waiting for hello");
  if (shots) await page.screenshot({ path: `${shots}/1-hello.png`, fullPage: true });
  await page.click("#talk-a .talk-button", { force: true });
  await page.waitForFunction(() => document.querySelector("#talk-a .talk-hint").textContent.includes("✓"), null, { timeout: 30_000 });
  await page.click("#talk-b .talk-button", { force: true });
  await logHas("agreed", 2);
  await ready("Ready");
  if (shots) await page.screenshot({ path: `${shots}/2-ready.png`, fullPage: true });
  await page.click("#talk-a .talk-button", { force: true });
  await logHas("twice a day");
  await ready("Ready");
  const turnB = await page.$eval("#talk-b", (el) => el.classList.contains("your-turn"));
  await page.click("#talk-b .talk-button", { force: true });
  await logHas("ಮೂರು");
  await ready("Ready");
  if (shots) await page.screenshot({ path: `${shots}/3-live.png`, fullPage: true });

  const log = await page.$$eval("#agent-log li", (items) => items.map((item) => item.innerText.replace(/\n/g, " | ")).reverse());
  const who = await page.$$eval(".talk-who", (items) => items.map((item) => item.textContent));
  console.log("Buttons:", who);
  console.log("Log:\n" + log.join("\n"));
  const tts = mock.calls.filter((call) => call.kind === "tts");
  console.log("Agent spoke:\n" + tts.map((call) => `${call.language}/${call.speaker}: ${call.text}`).join("\n"));
  const stt = mock.calls.filter((call) => call.kind === "stt").map((call) => call.requested);
  console.log("STT languages requested:", stt.join(", "));
  const checks = {
    "hellos use auto language detection": stt[0] === "unknown" && stt[1] === "unknown",
    "names picked up from hellos": who[0] === "Ravi" && who[1] === "Priya",
    "consent asked by name in each language": tts.some((c) => c.language === "en-IN" && c.text.startsWith("Ravi, Nice to meet you"))
      && tts.some((c) => c.language === "kn-IN" && c.text.startsWith("Priya, [kn-IN] Nice to meet you")),
    "both consents logged": log.filter((line) => line.includes("agreed")).length === 2,
    "turns and answers transcribed in the speaker's language": stt.slice(2).join() === "en-IN,kn-IN,en-IN,en-IN,kn-IN,kn-IN,kn-IN,kn-IN",
    "turn read back before confirming": tts.some((c) => c.text.startsWith("Take this tablet twice a day after food. Is this correct?")),
    "English turn delivered in Kannada": log.some((line) => line.includes("twice a day") && line.includes("[kn-IN]")),
    "other person's button shows it is their turn": turnB,
    "rejected turn not delivered": !log.some((line) => line.includes("ನನಗೆ ತಲೆನೋವು ಇದೆ |")),
    "corrected Kannada turn delivered in English": log.some((line) => line.includes("ಮೂರು ದಿನಗಳಿಂದ") && line.includes("[en-IN]")),
    "female voice used": tts.every((call) => call.speaker === "priya"),
    "no page errors": errors.length === 0,
  };
  for (const [name, ok] of Object.entries(checks)) {
    console.log(`${ok ? "PASS" : "FAIL"} ${name}`);
    if (!ok) failed = true;
  }
  if (errors.length) console.log(errors);
} catch (error) {
  console.log("FAIL", error.message);
  console.log("STT so far:", mock.calls.filter((c) => c.kind === "stt").map((c) => `${c.requested}:${c.text}`).join(" / "));
  failed = true;
} finally {
  await browser.close();
  app.kill();
  mock.server.close();
}
process.exit(failed ? 1 : 0);
