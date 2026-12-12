// End-to-end check of the Saathi interpreter with a fake microphone and a mock
// Sarvam API: one-time doctor acknowledgement, patient taps a language tile,
// notice shown and spoken in that language, spoken "yes" as consent,
// automatic turns, a doctor's line with a dose held for a check, ordinary lines
// sent at once, "Wrong" on a delivered line, delivery both ways, typing.
// The mock has no realtime socket, so this also covers the upload fallback.
// Run: NODE_PATH=$(npm root -g) node tests/agent-flow.mjs   (needs Playwright)
import { spawn } from "node:child_process";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { startMockSarvam } from "./mock-sarvam.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");

const script = [
  { text: "ಹೌದು", language: "kn-IN" }, // patient consents by voice
  { text: "Take this tablet twice a day after food.", language: "en-IN" },
  { text: "Yes", language: "en-IN" }, // has a dose, so it waits for this yes
  { text: "ನನಗೆ ತಲೆನೋವು ಇದೆ", language: "kn-IN" }, // sent at once, then marked wrong
  { text: "ನನಗೆ ಮೂರು ದಿನಗಳಿಂದ ತಲೆನೋವು ಇದೆ", language: "kn-IN" }, // said again, sent at once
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

const mock = await startMockSarvam(script, 4555);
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

  await page.click("#start-saathi");
  await ready("Waiting for the patient’s language");
  const tilesBlocked = await page.$$eval(".tile", (tiles) => tiles.every((tile) => tile.disabled));
  await page.click("#ack-box");
  if (shots) await page.screenshot({ path: `${shots}/1-tiles.png`, fullPage: true });
  await page.click('.tile[data-language="kn-IN"]');
  await page.waitForFunction(() => document.getElementById("consent-text").textContent.includes("[kn-IN]"), null, { timeout: 30_000 });
  if (shots) await page.screenshot({ path: `${shots}/2-consent.png`, fullPage: true });
  await logHas("Consent:");
  await page.waitForFunction(() => document.getElementById("talk-a").classList.contains("listening"), null, { timeout: 30_000 });
  if (shots) await page.screenshot({ path: `${shots}/3-ready.png`, fullPage: true });
  // No taps: the doctor's microphone opens by itself, then the patient's.
  const doctorOpened = await page.$eval("#talk-a", (el) => el.classList.contains("listening"));
  await page.waitForFunction(() => !document.getElementById("pending").hidden, null, { timeout: 30_000 });
  const riskyHeld = await page.$eval("#pending-label", (el) => el.textContent.includes("Check before sending"));
  const riskyMarked = await page.$$eval("#pending-text mark", (marks) => marks.map((m) => m.textContent).join());
  await logHas("twice a day");
  await page.waitForFunction(() => document.getElementById("talk-b").classList.contains("listening"), null, { timeout: 30_000 });
  const turnB = true;
  await logHas("ನನಗೆ ತಲೆನೋವು ಇದೆ");
  const patientCardShown = await page.$eval("#pending", (el) => !el.hidden);
  await page.click("#agent-log li.side-b .wrong-button");
  await logHas("marked wrong");
  await page.waitForFunction(() => document.getElementById("talk-b").classList.contains("listening"), null, { timeout: 30_000 });
  await logHas("ಮೂರು");
  await page.click('.type-chip[data-side="a"]');
  await page.fill("#composer-text", "Drink plenty of water.");
  await page.click("#composer-send");
  await logHas("Drink plenty of water");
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
    "tiles locked until the doctor acknowledges": tilesBlocked,
    "notice spoken in the patient's language": tts.some((c) => c.language === "kn-IN" && c.text.startsWith("[kn-IN] Hello. This is an AI interpreter")),
    "consent answer transcribed in Kannada": stt[0] === "kn-IN",
    "voice consent recorded": log.some((line) => line.includes("Consent: The patient agreed in Kannada by saying yes")),
    "buttons labelled Doctor and Patient": who[0].startsWith("Doctor") && who[1].startsWith("Patient"),
    "turns transcribed in the speaker's language": stt.slice(1).join() === "en-IN,en-IN,kn-IN,kn-IN",
    "doctor's dose held for a check": riskyHeld && riskyMarked.includes("twice") && riskyMarked.includes("tablet"),
    "patient's ordinary line sent without a card": !patientCardShown,
    "no spoken welcome after Start": !tts.some((c) => c.text.startsWith("Hi, I'm Saathi")),
    "listener told to ignore the wrong line": tts.some((c) => c.language === "en-IN" && c.text.includes("ignore that last sentence")),
    "no spoken read-back to the speaker": !tts.some((c) => c.text.startsWith("Take this tablet")),
    "typed doctor message delivered in Kannada": log.some((line) => line.includes("typed") && line.includes("Drink plenty of water") && line.includes("[kn-IN]")),
    "English turn delivered in Kannada": log.some((line) => line.includes("twice a day") && line.includes("[kn-IN]")),
    "doctor's microphone opened without a tap": doctorOpened,
    "patient's microphone opened after the translation": turnB,
    "wrong line struck out in the log": log.some((line) => line.includes("marked wrong")),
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
