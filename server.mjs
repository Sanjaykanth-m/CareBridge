import { protect, restore } from "./public/term-lock.js";
import { azure, azureTranscribe, azureTranslate, azureSpeak, azureVoiceList } from "./azure.mjs";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const publicFolder = fileURLToPath(new URL("./public/", import.meta.url));
const apiKey = process.env.SARVAM_API_KEY?.trim() || "";
const elevenLabsKey = process.env.ELEVENLABS_API_KEY?.trim() || "";
const defaultElevenLabsVoice = "JBFqnCBsd6RMkjVDRZzb";
const speechProvider = elevenLabsKey ? "elevenlabs" : apiKey ? "sarvam" : "local";
const transcriptionProvider = apiKey ? "sarvam" : elevenLabsKey ? "elevenlabs" : "local";
const elevenLabsTranscriptionLanguages = ["en-IN", "hi-IN", "ta-IN", "kn-IN"];
const port = Number(process.env.PORT || 3000);
const maxRecordingSeconds = transcriptionProvider === "elevenlabs" ? 120 : 30;
const maxRecordingBytes = 4_500_000;
const maxSpeechBytes = 8_000_000;
const maxLiveRequests = 32; // several clinics/testers at once; Sarvam calls are I/O-bound
const sarvamVoices = { female: "priya", male: "shubh" };
const sarvamEndpoint = process.env.SARVAM_ENDPOINT?.trim() || "https://api.sarvam.ai";
let liveRequests = 0;

// Sarvam's recognition and text translation cover all scheduled languages.
// The text-to-speech model supports this smaller set of 11 languages.
const speechLanguages = [
  "en-IN", "hi-IN", "ta-IN", "bn-IN", "gu-IN", "kn-IN",
  "ml-IN", "mr-IN", "od-IN", "pa-IN", "te-IN",
];
const textLanguages = [
  ...speechLanguages,
  "as-IN", "brx-IN", "doi-IN", "kok-IN", "ks-IN", "mai-IN",
  "mni-IN", "ne-IN", "sa-IN", "sat-IN", "sd-IN", "ur-IN",
];

const mediaTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".wav": "audio/wav",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
};

class RequestError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function sendJson(response, status, value) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(value));
}

async function readBody(request, maxBytes) {
  if (Number(request.headers["content-length"]) > maxBytes) {
    request.resume();
    throw new RequestError(413, "too_large", "This request is too large. Try a shorter message.");
  }

  let received = 0;
  const chunks = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    received += chunk.length;
    if (received > maxBytes) {
      request.resume();
      throw new RequestError(413, "too_large", "This request is too large. Try a shorter message.");
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(request) {
  if (!request.headers["content-type"]?.startsWith("application/json")) {
    throw new RequestError(415, "invalid_format", "Send this request as JSON.");
  }
  const body = await readBody(request, 20_000);
  let result;
  try {
    result = JSON.parse(body.toString("utf8"));
  } catch {
    throw new RequestError(400, "invalid_json", "This request could not be read.");
  }
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    throw new RequestError(400, "invalid_json", "Send a JSON object.");
  }
  return result;
}

function requireLanguage(code, supported = textLanguages) {
  if (!supported.includes(code)) {
    throw new RequestError(400, "language_unavailable", "This language is unavailable for this action.");
  }
  return code;
}

function requireText(text, limit) {
  if (typeof text !== "string" || !text.trim() || text.length > limit) {
    throw new RequestError(400, "invalid_text", `Enter a message between 1 and ${limit} characters.`);
  }
  return text.trim();
}

function requireProviderText(value, errorCode, message) {
  if (typeof value !== "string" || !value.trim()) {
    throw new RequestError(422, errorCode, message);
  }
  return value.trim();
}

function requireSameOrigin(request) {
  const origin = request.headers.origin;
  if (
    request.headers["sec-fetch-site"] === "cross-site" ||
    (origin && origin !== `http://${request.headers.host}` && origin !== `https://${request.headers.host}`)
  ) {
    throw new RequestError(403, "invalid_origin", "Open CareBridge directly to use live mode.");
  }
}

// One quiet retry when Sarvam is unreachable or returns a server error, so a
// single network blip never stops a visit. Credits, key and busy errors are
// not retried. Each step has its own time limit.
async function sarvam(path, body, { timeoutMs = 20_000, retry = true, retryTimeout = true } = {}) {
  try {
    return await sarvamOnce(path, body, timeoutMs);
  } catch (error) {
    if (!retry || !error?.retryable || (error.timeout && !retryTimeout)) throw error;
    stats.retries++;
    await new Promise((resolve) => setTimeout(resolve, 250));
    return sarvamOnce(path, body, timeoutMs);
  }
}

const stats = { retries: 0, lockFailures: 0, lockedTerms: 0, backupTranslations: 0 };

function retryable(error) {
  error.retryable = true;
  return error;
}

async function sarvamOnce(path, body, timeoutMs) {
  const form = body instanceof FormData;
  let response;
  try {
    response = await fetch(`${sarvamEndpoint}${path}`, {
      method: "POST",
      headers: {
        "api-subscription-key": apiKey,
        ...(form ? {} : { "Content-Type": "application/json" }),
      },
      body: form ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (cause) {
    const error = retryable(new RequestError(503, "provider_unavailable", "The voice service could not be reached. Try again."));
    error.timeout = cause?.name === "TimeoutError";
    throw error;
  }

  if (!response.ok) {
    console.warn(`Sarvam ${path} returned HTTP ${response.status}.`);
    await response.body?.cancel().catch(() => {});
    if (response.status === 402) {
      throw new RequestError(503, "voice_credits_unavailable", "Live voice is unavailable because the service has no credits.");
    }
    if (response.status === 401 || response.status === 403) {
      throw new RequestError(503, "key_rejected", "The voice service rejected the configured key.");
    }
    if (response.status === 429) {
      throw new RequestError(429, "rate_limited", "The voice service is busy. Wait a moment and try again.");
    }
    throw retryable(new RequestError(502, "provider_unavailable", "The voice service could not complete this request. Try again."));
  }
  try {
    return await response.json();
  } catch {
    throw new RequestError(502, "provider_unavailable", "The voice service returned an unreadable reply. Try again.");
  }
}

// Demo switch: the app's hidden "Simulate outage" menu sends this header so
// judges can watch the fallbacks take over. It only makes a request fail.
function simulated(request, service) {
  return String(request.headers["x-simulate-outage"] || "").split(",").includes(service);
}
function simulatedOutage() {
  const error = new RequestError(503, "provider_unavailable", "The voice service is unavailable (simulated outage).");
  error.retryable = true;
  return error;
}

// Provider ladder with a circuit breaker: Sarvam first; on an outage, Azure
// (when configured). After 2 Sarvam failures in a row the step goes straight
// to Azure for 60 s, then Sarvam is tried again.
const breaker = { stt: { fails: 0, until: 0 }, translate: { fails: 0, until: 0 }, tts: { fails: 0, until: 0 } };
// Anything that stops Sarvam answering (down, slow, out of credits, key
// refused) moves the step to the backup provider.
function isOutage(error) {
  return Boolean(error?.retryable) || [502, 503, 504].includes(error?.status);
}
// Billing and key errors hit every Sarvam model alike: no point trying another.
function isAccountError(error) {
  return error?.code === "voice_credits_unavailable" || error?.code === "key_rejected";
}
async function ladder(request, service, primary, backup) {
  const state = breaker[service];
  const open = backup && Date.now() < state.until;
  if (!open) {
    try {
      if (simulated(request, service)) throw simulatedOutage();
      const value = await primary();
      state.fails = 0;
      return { value, provider: "sarvam" };
    } catch (error) {
      if (!backup || !isOutage(error) || error?.looping) throw error;
      state.fails++;
      if (state.fails >= 2) state.until = Date.now() + 60_000;
    }
  }
  const value = await backup();
  return { value, provider: "azure", breakerOpen: open };
}

async function transcribe(request) {
  const contentType = request.headers["content-type"];
  if (!contentType?.startsWith("multipart/form-data;")) {
    throw new RequestError(415, "invalid_format", "Send a WAV recording.");
  }
  const body = await readBody(request, maxRecordingBytes);
  let fields;
  try {
    fields = await new Response(body, { headers: { "Content-Type": contentType } }).formData();
  } catch {
    throw new RequestError(400, "invalid_format", "This recording could not be read.");
  }
  const file = fields.get("file");
  // "auto" lets Sarvam detect the spoken language, which the live agent uses
  // to tell the two speakers apart.
  const autoDetect = fields.get("language") === "auto" && transcriptionProvider === "sarvam";
  const language = autoDetect ? "unknown" : requireLanguage(fields.get("language"),
    transcriptionProvider === "elevenlabs" ? elevenLabsTranscriptionLanguages : textLanguages);
  if (!(file instanceof File) || file.size <= 44) {
    throw new RequestError(422, "no_speech", "I didn’t hear anything. Please speak again.");
  }
  const header = Buffer.from(await file.slice(0, 12).arrayBuffer());
  if (header.toString("ascii", 0, 4) !== "RIFF" || header.toString("ascii", 8) !== "WAVE") {
    throw new RequestError(415, "invalid_format", "This recording needs to be in WAV format.");
  }
  const audio = new FormData();
  audio.set("file", file, "turn.wav");
  if (transcriptionProvider === "elevenlabs") {
    audio.set("language_code", language.split("-")[0]);
    audio.set("model_id", "scribe_v2");
    audio.set("timestamps_granularity", "none");
    audio.set("tag_audio_events", "false");
    const result = await elevenLabsRequest("https://api.elevenlabs.io/v1/speech-to-text", audio, "application/json", {
      timeoutMs: file.size > 1_000_000 ? 60_000 : undefined,
    });
    let transcript;
    try {
      transcript = await result.json();
    } catch {
      throw new RequestError(502, "provider_unavailable", "ElevenLabs returned an unreadable transcript.");
    }
    return { text: requireProviderText(transcript?.text, "no_speech", "I didn’t hear that clearly. Please speak again.") };
  }
  audio.set("language_code", language);
  audio.set("model", "saaras:v4");
  audio.set("mode", "codemix");
  const started = Date.now();
  // Azure cannot detect the language: with "auto" it uses the expected one (hint).
  const hint = autoDetect && textLanguages.includes(fields.get("hint")) ? fields.get("hint") : null;
  const backup = azure.speech && (!autoDetect || hint)
    ? async () => azureTranscribe(Buffer.from(await file.arrayBuffer()), autoDetect ? hint : language)
    : null;
  const step = await ladder(request, "stt", () => sarvam("/speech-to-text", audio, { timeoutMs: 15_000 }), backup);
  if (step.provider === "azure") {
    return { ...step.value, text: requireProviderText(step.value.text, "no_speech", "I didn’t hear that clearly. Please speak again."), provider: "azure", ms: Date.now() - started };
  }
  const result = step.value;
  const text = requireProviderText(result?.transcript, "no_speech", "I didn’t hear that clearly. Please speak again.");
  const detected = typeof result?.language_code === "string" ? result.language_code : null;
  return {
    text,
    language: detected && textLanguages.includes(detected) ? detected : autoDetect ? null : language,
    languageProbability: typeof result?.language_probability === "number" ? result.language_probability : null,
    provider: "sarvam",
    ms: Date.now() - started,
  };
}

async function translate(request) {
  const payload = await readJson(request);
  const text = requireText(payload.text, 2_000);
  const source = requireLanguage(payload.source);
  const target = requireLanguage(payload.target);
  if (source === target) return { text };

  const started = Date.now();
  // Fallback ladder: Sarvam-Translate, then Sarvam's Mayura model.
  let model = "sarvam-translate:v1";
  const one = async (input, name) => {
    if (name !== "sarvam-translate:v1" && simulated(request, "translate-backup")) throw simulatedOutage();
    const result = await sarvam("/translate", {
      input,
      source_language_code: source,
      target_language_code: target,
      model: name,
      mode: "formal",
    }, { timeoutMs: /⟦\d+⟧/.test(input) ? 4_000 : 7_000, retryTimeout: false }).catch((error) => {
      // Timing out on a masked line is the model looping on the tokens, not an outage.
      if (error?.timeout && /⟦\d+⟧/.test(input)) error.looping = true;
      throw error;
    });
    return requireProviderText(result?.translated_text, "empty_translation", "No translation was returned. Try again.");
  };
  // Ladder: Sarvam-Translate -> Azure Translator (if configured) -> Sarvam Mayura.
  const run = async (input) => {
    if (model === "sarvam-translate:v1") {
      try {
        const step = await ladder(request, "translate", () => one(input, model), azure.translate ? () => azureTranslate(input, source, target) : null);
        if (step.provider === "azure") model = "azure-translator";
        return step.value;
      } catch (error) {
        if (!isOutage(error) || isAccountError(error) || error?.looping) throw error;
        model = "mayura:v1";
        stats.backupTranslations++;
      }
    } else if (model === "azure-translator") {
      return azureTranslate(input, source, target);
    }
    return one(input, model);
  };

  // Lock medicine names and numbers so the translator cannot change them.
  const lock = protect(text);
  if (!lock.terms.length) { const plain = await run(text); return { text: plain, locked: 0, model, ms: Date.now() - started }; }
  for (let attempt = 0; attempt < 2; attempt++) {
    let out;
    try {
      out = await run(lock.masked);
    } catch (error) {
      // A slow answer with tokens is usually the model looping on them:
      // go straight to a plain translation instead of waiting again.
      if (!error?.timeout) throw error;
      break;
    }
    const back = restore(out, lock.terms);
    if (back.ok) {
      stats.lockedTerms += lock.terms.length;
      return { text: back.text, locked: lock.terms.length, terms: lock.terms, model, ms: Date.now() - started };
    }
  }
  // The lock did not survive twice: translate the plain text and ask the
  // doctor to review this line (the back-translation check still runs).
  stats.lockFailures++;
  const plain = await run(text);
  return { text: plain, locked: 0, lockFailed: true, model, ms: Date.now() - started };
}

// Doctor's dictated or typed prescription -> structured rows. A fast chat
// model reads it; the browser double-checks timing words with its own rules.
const PRESCRIPTION_PROMPT = `You turn a doctor's dictated or typed prescription into JSON. Reply with JSON only, no prose:
{"medicines":[{"name":"","strength":"","dose":"","slots":["morning","afternoon","night"],"food":"before|after|","days":0,"when_needed":false}]}
Rules:
- One entry per real medicine. Keep the name exactly as the doctor said it (brand stays brand: "Pantop" stays "Pantop", never change to a generic). Fix only clear mishearings ("Pentop" -> "Pantop", "Dollo" -> "Dolo").
- "name" has no numbers. Put the number after the name (500, 650, 40 mg) in "strength".
- "dose" is how many per time: "1 tablet", "2 tablets", "5 ml", "half tablet". Empty if not said.
- Timing: once a day / OD = ["morning"]; twice a day / BD / 1-0-1 = ["morning","night"]; thrice / TDS / 1-1-1 = ["morning","afternoon","night"]; night / bedtime / HS / dinner = ["night"]; breakfast = ["morning"]; lunch = ["afternoon"]. Words like night, dinner, breakfast, lunch are timing for the medicine just before them, never a medicine.
- food: before food / empty stomach / AC = "before"; after food / after dinner / PC = "after".
- days: number of days (1 week = 7, 1 month = 30). 0 if not said.
- when_needed true for SOS / if needed / if fever.
- Ignore filler words (uh, um, okay, so, also, then) and anything that is not a medicine instruction.
Example: "Dolo 650 1-0-1 after food x5d, Pantop 40 OD before breakfast for a week"
-> {"medicines":[{"name":"Dolo","strength":"650","dose":"","slots":["morning","night"],"food":"after","days":5,"when_needed":false},{"name":"Pantop","strength":"40","dose":"","slots":["morning"],"food":"before","days":7,"when_needed":false}]}`;

async function prescription(request) {
  const payload = await readJson(request);
  const text = requireText(payload.text, 2_000);
  const result = await sarvam("/v1/chat/completions", {
    model: "sarvam-105b-conversations",
    messages: [{ role: "system", content: PRESCRIPTION_PROMPT }, { role: "user", content: text }],
    temperature: 0,
    max_tokens: 800,
  }, { timeoutMs: 8_000, retry: false });
  const content = String(result?.choices?.[0]?.message?.content || "").replace(/^\s*```(?:json)?|```\s*$/g, "");
  let medicines;
  try {
    medicines = JSON.parse(content.slice(content.indexOf("{"), content.lastIndexOf("}") + 1)).medicines;
  } catch {
    throw new RequestError(502, "unreadable", "The prescription could not be read.");
  }
  if (!Array.isArray(medicines)) throw new RequestError(502, "unreadable", "The prescription could not be read.");
  const clean = (value, max = 60) => String(value ?? "").replace(/[<>]/g, "").trim().slice(0, max);
  return {
    medicines: medicines.slice(0, 12).map((m) => ({
      name: clean(m?.name),
      strength: clean(m?.strength, 20),
      dose: clean(m?.dose, 30),
      slots: (Array.isArray(m?.slots) ? m.slots : []).filter((slot) => ["morning", "afternoon", "night"].includes(slot)),
      food: ["before", "after"].includes(m?.food) ? m.food : "",
      days: Number.isFinite(Number(m?.days)) && Number(m.days) > 0 ? Math.min(365, Math.round(Number(m.days))) : 0,
      whenNeeded: Boolean(m?.when_needed),
    })).filter((m) => m.name),
  };
}

const SUMMARY_PROMPT = `You are a clinical scribe. From a doctor-patient visit (interpreted by an AI between two languages), write a short, factual visit summary. Reply with JSON only:
{"patient_name":"the patient's name only if it was clearly said in the visit, else empty","patient_age":"the patient's age in years as digits only if it was said, else empty","title":"3 to 6 word title naming the main complaint, without the name","overview":"one sentence","reported":["what the patient said: symptoms, duration, history"],"findings":["examination findings and vitals from the doctor's notes"],"plan":["advice and treatment the doctor gave, not the medicines list"],"follow_up":["tests ordered, follow-up visit, things still pending"],"warnings":["allergies, red flags, safety concerns"],"patient":["3 to 5 very simple, respectful sentences for the patient (polite form, e.g. "Please come back in 3 days"), second person, plain words, no jargon: what is wrong, what to do at home, tests, when to come back"]}
Rules: use ONLY facts that are written in the visit text below. Never invent symptoms, durations, findings, vitals, advice, tests or follow-up that nobody said. If the visit is short or has no medical content, say exactly that in "overview" (e.g. "Only greetings were exchanged; no symptoms were discussed."), use a title like "Short visit, no symptoms discussed", and leave the other lists empty, with "patient" holding at most one plain sentence. Never invent a diagnosis or dose; empty array when nothing; keep each item under 20 words; medicines are listed separately, so never name medicines or doses in any field.`;

async function summary(request) {
  const payload = await readJson(request);
  const text = requireText(payload.text, 14_000);
  const result = await sarvam("/v1/chat/completions", {
    model: "sarvam-105b-conversations",
    messages: [{ role: "system", content: SUMMARY_PROMPT }, { role: "user", content: text }],
    temperature: 0.2,
    max_tokens: 1500,
  }, { timeoutMs: 12_000 });
  const content = String(result?.choices?.[0]?.message?.content || "");
  let value;
  try {
    value = JSON.parse(content.slice(content.indexOf("{"), content.lastIndexOf("}") + 1));
  } catch {
    throw new RequestError(502, "unreadable", "The summary could not be written. Try again.");
  }
  const clean = (item) => String(item ?? "").replace(/[<>]/g, "").trim().slice(0, 300);
  const list = (items) => (Array.isArray(items) ? items : []).map(clean).filter(Boolean).slice(0, 10);
  return {
    title: clean(value.title).slice(0, 80) || "Clinic visit",
    patientName: clean(value.patient_name).slice(0, 40),
    patientAge: (clean(value.patient_age).match(/\d{1,3}/) || [""])[0],
    overview: clean(value.overview),
    reported: list(value.reported),
    findings: list(value.findings),
    plan: list(value.plan),
    followUp: list(value.follow_up),
    warnings: list(value.warnings),
    patient: list(value.patient),
  };
}

async function speak(request, response) {
  const payload = await readJson(request);
  const text = requireText(payload.text, speechProvider === "elevenlabs" ? 5_000 : 2_500);
  const language = requireLanguage(payload.language, speechLanguages);
  const speaker = Object.hasOwn(sarvamVoices, payload.voice) ? sarvamVoices[payload.voice] : undefined;
  const pace = typeof payload.pace === "number" && payload.pace >= 0.7 && payload.pace <= 1.3 ? payload.pace : 0.92;
  if (speechProvider === "elevenlabs") {
    const streamAudio = request.headers.accept?.split(",")
      .some((value) => value.trim().toLowerCase() === "audio/mpeg");
    return elevenLabsSpeech(text, language, streamAudio ? response : undefined);
  }
  const started = Date.now();
  const step = await ladder(request, "tts", async () => {
    const result = await sarvam("/text-to-speech", {
      text,
      language_code: language,
      model: "bulbul:v3",
      output_audio_codec: "wav",
      pace,
      ...(speaker ? { speaker } : {}),
    }, { timeoutMs: 12_000 });
    return requireProviderText(result?.audios?.[0], "empty_audio", "Spoken playback is unavailable. Try again.");
  }, azure.speech ? () => azureSpeak(text, language, payload.voice === "male" ? "male" : "female", pace) : null);
  return { audio: step.value, mimeType: "audio/wav", provider: step.provider, ms: Date.now() - started };
}

async function elevenLabsRequest(url, body, accept, { cancellation, timeoutMs = 25_000 } = {}) {
  const form = body instanceof FormData;
  const timeout = AbortSignal.timeout(timeoutMs);
  let result;
  try {
    result = await fetch(url, {
      method: "POST",
      headers: {
        "xi-api-key": elevenLabsKey,
        ...(form ? {} : { "Content-Type": "application/json" }),
        Accept: accept,
      },
      body: form ? body : JSON.stringify(body),
      signal: cancellation ? AbortSignal.any([timeout, cancellation]) : timeout,
    });
  } catch {
    throw new RequestError(503, "provider_unavailable", "ElevenLabs could not be reached. Try again.");
  }
  if (!result.ok) {
    await result.body?.cancel().catch(() => {});
    if (result.status === 401 || result.status === 403) {
      throw new RequestError(503, "key_rejected", "ElevenLabs rejected the configured key or access to this feature.");
    }
    if (result.status === 429) {
      throw new RequestError(429, "rate_limited", "ElevenLabs is busy or out of credits. Try again.");
    }
    throw new RequestError(502, "provider_unavailable", "ElevenLabs could not complete this request.");
  }
  return result;
}

async function elevenLabsSpeech(text, language, response) {
  const locale = language.split("-")[0];
  const selectedVoice = process.env[`ELEVENLABS_VOICE_ID_${locale.toUpperCase()}`]?.trim()
    || process.env.ELEVENLABS_VOICE_ID?.trim() || defaultElevenLabsVoice;
  if (!/^[a-zA-Z0-9]{1,64}$/.test(selectedVoice)) {
    throw new RequestError(503, "voice_unavailable", "The ElevenLabs voice ID is invalid.");
  }
  const path = response ? `${selectedVoice}/stream` : selectedVoice;
  const url = new URL(`https://api.elevenlabs.io/v1/text-to-speech/${path}`);
  url.searchParams.set("output_format", "mp3_44100_128");
  const cancellation = response ? new AbortController() : undefined;
  const cancelOnDisconnect = () => {
    if (!response.writableFinished) cancellation.abort();
  };
  response?.once("close", cancelOnDisconnect);
  if (response?.destroyed) cancelOnDisconnect();
  try {
    const result = await elevenLabsRequest(
      url, { text, model_id: "eleven_v3", language_code: locale }, "audio/mpeg",
      { cancellation: cancellation?.signal, timeoutMs: text.length > 1_000 ? 90_000 : undefined },
    );
    const mimeType = result.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    if (mimeType !== "audio/mpeg" || !result.body) {
      await result.body?.cancel().catch(() => {});
      throw new RequestError(502, "voice_unavailable", "ElevenLabs did not return playable audio.");
    }
    if (response) {
      response.writeHead(200, { "Content-Type": mimeType, "Cache-Control": "no-store" });
      await pipeline(result.body, async function* (chunks) {
        let bytes = 0;
        for await (const chunk of chunks) {
          bytes += chunk.length;
          if (bytes > maxSpeechBytes) throw new Error("The speech audio is too large.");
          yield chunk;
        }
        if (bytes <= 44) throw new Error("ElevenLabs returned no spoken audio.");
      }, response);
      return;
    }
    let audio;
    try {
      audio = Buffer.from(await result.arrayBuffer());
    } catch {
      throw new RequestError(502, "voice_unavailable", "The ElevenLabs audio could not be downloaded.");
    }
    if (audio.length <= 44) {
      throw new RequestError(422, "empty_audio", "ElevenLabs returned no spoken audio. Try again.");
    }
    return { audio: audio.toString("base64"), mimeType };
  } finally {
    response?.off("close", cancelOnDisconnect);
  }
}

const liveRoutes = new Map([
  ["/api/transcribe", transcribe],
  ["/api/translate", translate],
  ["/api/speak", speak],
  ["/api/prescription", prescription],
  ["/api/summary", summary],
]);

async function serveStatic(request, response, route) {
  if (!["GET", "HEAD"].includes(request.method)) {
    response.setHeader("Allow", "GET, HEAD");
    throw new RequestError(405, "method_not_allowed", "This page only supports browsing.");
  }
  const path = decodeURIComponent(route);
  const file = resolve(publicFolder, `.${path === "/" ? "/agent.html" : path}`);
  const type = mediaTypes[extname(file).toLowerCase()];
  const insidePublic = file.startsWith(resolve(publicFolder) + sep);
  if (!insidePublic || !type) {
    throw new RequestError(404, "not_found", "Page not found.");
  }
  let contents;
  try {
    contents = await readFile(file);
  } catch (error) {
    if (["ENOENT", "ENOTDIR", "EISDIR"].includes(error.code)) {
      throw new RequestError(404, "not_found", "Page not found.");
    }
    throw error;
  }
  response.writeHead(200, {
    "Content-Type": type,
    "Content-Length": contents.length,
    "Cache-Control": "no-cache",
  });
  response.end(request.method === "HEAD" ? undefined : contents);
}

// ---- Status ------------------------------------------------------------------
// A tiny live call to each provider, cached for a minute so a status page left
// open costs almost nothing. Used by /status.html and the start screen.
const startedAt = Date.now();
const version = process.env.RENDER_GIT_COMMIT?.slice(0, 7) || process.env.APP_VERSION || "local";
let statusCache = null;
async function timed(fn) {
  const t = Date.now();
  try { await fn(); return { ok: true, ms: Date.now() - t }; } catch (error) { return { ok: false, ms: Date.now() - t, error: error?.code || "unavailable" }; }
}
async function liveStatus() {
  if (statusCache && Date.now() - statusCache.at < 60_000) return statusCache.value;
  const [sarvamCheck, azureTranslateCheck, azureSpeechCheck] = await Promise.all([
    apiKey ? timed(() => sarvamOnce("/translate", { input: "ok", source_language_code: "en-IN", target_language_code: "hi-IN", model: "sarvam-translate:v1", mode: "formal" }, 6_000)) : { ok: false, error: "key_not_set" },
    azure.translate ? timed(() => azureTranslate("ok", "en-IN", "hi-IN")) : { ok: false, error: "not_configured" },
    azure.speech ? timed(() => azureVoiceList()) : { ok: false, error: "not_configured" },
  ]);
  const now = Date.now();
  const value = {
    version, uptimeSeconds: Math.round((now - startedAt) / 1000),
    sarvam: sarvamCheck,
    azure: { translate: azureTranslateCheck, speech: azureSpeechCheck },
    breakers: Object.fromEntries(Object.entries(breaker).map(([k, v]) => [k, v.until > now ? `backup for ${Math.ceil((v.until - now) / 1000)} s` : "normal"])),
    stats,
    keepAwake: Boolean(keepAwakeUrl),
    checkedAt: new Date(now).toISOString(),
  };
  statusCache = { at: now, value };
  return value;
}

// Render's free plan sleeps after 15 minutes without visitors. During the
// hackathon the server visits its own public address every 10 minutes so it
// stays awake. Off locally; turn off on Render with KEEP_AWAKE=off.
const keepAwakeUrl = process.env.KEEP_AWAKE !== "off" ? process.env.RENDER_EXTERNAL_URL?.trim() : "";
if (keepAwakeUrl) {
  setInterval(() => { fetch(`${keepAwakeUrl}/healthz`, { signal: AbortSignal.timeout(10_000) }).catch(() => {}); }, 10 * 60_000).unref();
}

const server = createServer({ requestTimeout: 35_000 }, async (request, response) => {
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Referrer-Policy", "same-origin");
  response.setHeader("Permissions-Policy", "microphone=(self), camera=()");

  try {
    const route = new URL(request.url, "http://localhost").pathname;
    if (request.method === "GET" && ["/health", "/healthz", "/api/health"].includes(route)) {
      return sendJson(response, 200, { ok: true });
    }
    if (request.method === "GET" && route === "/api/status") {
      return sendJson(response, 200, await liveStatus());
    }
    if (request.method === "GET" && route === "/api/config") {
      return sendJson(response, 200, {
        live: Boolean(apiKey), speechProvider, transcriptionProvider, backup: { azureSpeech: azure.speech, azureTranslate: azure.translate },
        languages: speechLanguages, textLanguages, maxRecordingSeconds,
      });
    }

    const liveRoute = liveRoutes.get(route);
    if (!liveRoute) return await serveStatic(request, response, route);
    if (request.method !== "POST") {
      response.setHeader("Allow", "POST");
      throw new RequestError(405, "method_not_allowed", "Use POST for voice requests.");
    }
    const routeHasProvider = route === "/api/speak" ? speechProvider !== "local"
      : route === "/api/transcribe" ? transcriptionProvider !== "local" : Boolean(apiKey);
    if (!routeHasProvider) {
      throw new RequestError(503, "key_not_set", "Cloud setup is required for this request. Browser processing remains available.");
    }
    requireSameOrigin(request);
    if (liveRequests >= maxLiveRequests) {
      throw new RequestError(429, "busy", "Voice processing is busy. Try again in a moment.");
    }
    liveRequests += 1;
    try {
      const value = await liveRoute(request, response);
      if (!response.headersSent && !response.destroyed) return sendJson(response, 200, value);
    } finally {
      liveRequests -= 1;
    }
  } catch (error) {
    if (response.destroyed || response.headersSent) return;
    if (error instanceof RequestError) {
      return sendJson(response, error.status, { error: error.message, code: error.code });
    }
    if (error instanceof URIError) {
      return sendJson(response, 400, { error: "This page address is invalid.", code: "invalid_path" });
    }
    console.error("CareBridge request failed.");
    return sendJson(response, 500, { error: "Something went wrong. Try again.", code: "unexpected_error" });
  }
});

// ---- Live transcription relay ----------------------------------------------
// The browser streams microphone audio over a WebSocket to /api/live; the
// server relays it to Sarvam's realtime speech-to-text (so the key never
// reaches the browser) and relays partial and final transcripts back.
// A minimal WebSocket server is written here because the app has no npm
// dependencies.

const maxLiveStreams = 6;
const maxStreamSeconds = 120;
const maxClientFrameBytes = 64 * 1024;
let liveStreams = 0;

// Medicine names and dosing words help recognition of the terms that matter
// most in a clinic (Sarvam "keyterms", saaras:v4).
const medicalKeyterms = [
  "Paracetamol", "Dolo 650", "Crocin", "Calpol", "Ibuprofen", "Combiflam", "Aspirin", "Ecosprin",
  "Diclofenac", "Amoxicillin", "Augmentin", "Azithromycin", "Cefixime", "Ciprofloxacin", "Doxycycline",
  "Metronidazole", "Metformin", "Glimepiride", "Insulin", "Amlodipine", "Telmisartan", "Losartan",
  "Atenolol", "Atorvastatin", "Rosuvastatin", "Clopidogrel", "Pantoprazole", "Omeprazole", "Rabeprazole",
  "Ondansetron", "Domperidone", "Cetirizine", "Levocetirizine", "Montelukast", "Salbutamol", "Prednisolone",
  "Dexamethasone", "Thyroxine", "Warfarin", "ORS", "milligram", "mg", "ml", "tablet", "capsule", "syrup",
  "injection", "inhaler", "twice a day", "before food",
];

function wsAccept(key) {
  return createHash("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
}

function wsFrame(opcode, payload) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const length = data.length;
  const header = length < 126 ? Buffer.from([0x80 | opcode, length])
    : length < 65536 ? Buffer.from([0x80 | opcode, 126, length >> 8, length & 255])
      : (() => { const h = Buffer.alloc(10); h[0] = 0x80 | opcode; h[1] = 127; h.writeBigUInt64BE(BigInt(length), 2); return h; })();
  return Buffer.concat([header, data]);
}

function refuseUpgrade(socket, status, text) {
  socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

server.on("upgrade", (request, socket) => {
  const url = new URL(request.url, "http://localhost");
  if (url.pathname !== "/api/live" || request.headers.upgrade?.toLowerCase() !== "websocket") {
    return refuseUpgrade(socket, 404, "Not Found");
  }
  const origin = request.headers.origin;
  if (!apiKey) return refuseUpgrade(socket, 503, "Service Unavailable");
  if (origin && origin !== `http://${request.headers.host}` && origin !== `https://${request.headers.host}`) {
    return refuseUpgrade(socket, 403, "Forbidden");
  }
  const language = url.searchParams.get("language");
  if (!speechLanguages.includes(language)) return refuseUpgrade(socket, 400, "Bad Request");
  if (liveStreams >= maxLiveStreams) return refuseUpgrade(socket, 429, "Too Many Requests");
  const key = request.headers["sec-websocket-key"];
  if (!key) return refuseUpgrade(socket, 400, "Bad Request");

  socket.write(["HTTP/1.1 101 Switching Protocols", "Upgrade: websocket", "Connection: Upgrade",
    `Sec-WebSocket-Accept: ${wsAccept(key)}`, "", ""].join("\r\n"));
  socket.setNoDelay(true);
  liveStreams += 1;

  let closed = false;
  const queue = [];
  const send = (value) => { if (!closed && !socket.destroyed) socket.write(wsFrame(1, JSON.stringify(value))); };
  const params = new URLSearchParams({
    language_code: language === "od-IN" ? "or-IN" : language,
    model: "saaras:v4",
    stream_type: "fast",
    silence_duration_ms: "900",
    keyterms: JSON.stringify(medicalKeyterms),
  });
  const upstreamUrl = `${sarvamEndpoint.replace(/^http/, "ws")}/speech-to-text-realtime/ws?${params}`;
  let upstream;
  try {
    upstream = new WebSocket(upstreamUrl, [`api-subscription-key.${apiKey}`]);
  } catch {
    upstream = null;
  }
  const close = () => {
    if (closed) return;
    closed = true;
    liveStreams -= 1;
    clearTimeout(limit);
    try { upstream?.close(); } catch { /* already closed */ }
    if (!socket.destroyed) socket.end(wsFrame(8, Buffer.alloc(0)));
  };
  const limit = setTimeout(close, maxStreamSeconds * 1000);
  if (!upstream) { send({ event: "error", message: "Live transcription is unavailable." }); return close(); }

  upstream.onopen = () => { for (const message of queue.splice(0)) upstream.send(message); };
  upstream.onmessage = (message) => {
    let value;
    try { value = JSON.parse(String(message.data)); } catch { return; }
    if (["transcript.partial", "transcript.final", "vad.speech_start", "vad.speech_end", "session.end"].includes(value.event)) {
      send({ event: value.event, text: value.text, language: value.language });
    } else if (value.event === "error") {
      console.warn(`Sarvam live transcription error: ${value.code || "unknown"}.`);
      send({ event: "error", fatal: Boolean(value.is_fatal), message: "Live transcription had a problem." });
    }
  };
  upstream.onerror = () => { send({ event: "error", fatal: true, message: "Live transcription could not be reached." }); close(); };
  upstream.onclose = () => { send({ event: "closed" }); close(); };

  const forward = (text) => {
    let value;
    try { value = JSON.parse(text); } catch { return; }
    let message;
    if (value.event === "audio_input" && typeof value.audio === "string" && value.audio.length <= 21_400) {
      message = JSON.stringify({ event: "audio_input", audio: value.audio });
    } else if (["end", "ping"].includes(value.event)) {
      message = JSON.stringify({ event: value.event });
    } else {
      return;
    }
    if (upstream.readyState === 1) upstream.send(message);
    else if (upstream.readyState === 0 && queue.length < 100) queue.push(message);
  };

  let buffer = Buffer.alloc(0);
  socket.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 2) {
      const opcode = buffer[0] & 0x0f;
      const masked = (buffer[1] & 0x80) !== 0;
      let length = buffer[1] & 0x7f;
      let offset = 2;
      if (length === 126) { if (buffer.length < 4) return; length = buffer.readUInt16BE(2); offset = 4; }
      else if (length === 127) { if (buffer.length < 10) return; length = Number(buffer.readBigUInt64BE(2)); offset = 10; }
      if (length > maxClientFrameBytes || !masked) { close(); return; }
      if (buffer.length < offset + 4 + length) return;
      const mask = buffer.subarray(offset, offset + 4);
      const payload = Buffer.from(buffer.subarray(offset + 4, offset + 4 + length));
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      buffer = buffer.subarray(offset + 4 + length);
      if (opcode === 1) forward(payload.toString("utf8"));
      else if (opcode === 8) { close(); return; }
      else if (opcode === 9 && !socket.destroyed) socket.write(wsFrame(10, payload));
    }
  });
  socket.on("close", close);
  socket.on("error", close);
});

server.listen(port, "0.0.0.0", () => {
  console.log(`CareBridge is ready at http://localhost:${port}`);
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => server.close());
}
