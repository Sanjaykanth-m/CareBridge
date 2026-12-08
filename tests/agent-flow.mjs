// End-to-end check of the live interpreter with a fake microphone and a mock
// Sarvam API: language detection, spoken consent, confirm-before-translate,
// "no" to redo, and delivery to the other person.
// Run: node tests/agent-flow.mjs   (needs Playwright + Chromium installed)
import { spawn } from "node:child_process";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { startMockSarvam } from "./mock-sarvam.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");

const script = [
  { text: "Hello there", language: "en-IN" }, // first person: English
  { text: "ನಮಸ್ಕಾರ", language: "kn-IN" }, // second person: Kannada
  { text: "ಹೌದು", language: "kn-IN" }, // Kannada speaker consents
  { text: "Yes", language: "en-IN" }, // English speaker consents
  { text: "Take this tablet twice a day after food.", language: "en-IN" },
  { text: "Yes", language: "en-IN" }, // confirm -> delivered in Kannada
  { text: "ನನಗೆ ತಲೆನೋವು ಇದೆ", language: "kn-IN" },
  { text: "ಇಲ್ಲ", language: "kn-IN" }, // reject -> asked to repeat
  { text: "ನನಗೆ ಮೂರು ದಿನಗಳಿಂದ ತಲೆನೋವು ಇದೆ", language: "kn-IN" },
  { text: "ಹೌದು", language: "kn-IN" }, // confirm -> delivered in English
];

// Fake microphone: 1 s bursts of voice-like noise separated by 1.6 s silence.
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
    const voiced = t < 1;
    const value = voiced ? Math.sin(i / rate * 2 * Math.PI * 180) * 0.35 * (0.6 + 0.4 * Math.sin(i / rate * 2 * Math.PI * 4)) : (Math.random() - 0.5) * 0.002;
    buffer.writeInt16LE(Math.round(value * 32767), 44 + i * 2);
  }
  writeFileSync(wavPath, buffer);
}

const mock = await startMockSarvam(script);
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
  await page.click("#agent-go");
  const deadline = Date.now() + 90_000;
  while (mock.turn < script.length && Date.now() < deadline) await page.waitForTimeout(500);
  await page.waitForTimeout(4000);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT, fullPage: true });
  const log = await page.$$eval("#agent-log li", (items) => items.map((item) => item.innerText.replace(/\n/g, " | ")).reverse());
  const people = await page.$$eval(".person-language", (items) => items.map((item) => item.textContent));
  console.log("People:", people);
  console.log("Log:\n" + log.join("\n"));
  const tts = mock.calls.filter((call) => call.kind === "tts").map((call) => `${call.language}/${call.speaker}: ${call.text}`);
  console.log("Agent spoke:\n" + tts.join("\n"));
  const stt = mock.calls.filter((call) => call.kind === "stt");
  const checks = {
    "auto language detection for hellos and new turns": [0, 1, 4, 6, 8].every((i) => stt[i]?.requested === "unknown"),
    "yes/no answers transcribed in the expected language": stt[2]?.requested === "kn-IN" && stt[3]?.requested === "en-IN" && stt[7]?.requested === "kn-IN",
    "detected English and Kannada": people[0].includes("English") && people[1].includes("Kannada"),
    "both consents logged": log.filter((line) => line.includes("agreed")).length === 2,
    "English turn delivered in Kannada": log.some((line) => line.includes("twice a day") && line.includes("[kn-IN]")),
    "rejected turn not delivered": !log.some((line) => line.includes("ನನಗೆ ತಲೆನೋವು ಇದೆ |")),
    "corrected Kannada turn delivered in English": log.some((line) => line.includes("ಮೂರು ದಿನಗಳಿಂದ") && line.includes("[en-IN]")),
    "female voice used": mock.calls.filter((call) => call.kind === "tts").every((call) => call.speaker === "priya"),
    "no page errors": errors.length === 0,
  };
  for (const [name, ok] of Object.entries(checks)) {
    console.log(`${ok ? "PASS" : "FAIL"} ${name}`);
    if (!ok) failed = true;
  }
  if (errors.length) console.log(errors);
} finally {
  await browser.close();
  app.kill();
  mock.server.close();
}
process.exit(failed ? 1 : 0);
