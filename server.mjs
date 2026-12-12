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

async function sarvam(path, body) {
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
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new RequestError(503, "provider_unavailable", "The voice service could not be reached. Try again.");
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
    throw new RequestError(502, "provider_unavailable", "The voice service could not complete this request. Try again.");
  }
  try {
    return await response.json();
  } catch {
    throw new RequestError(502, "provider_unavailable", "The voice service returned an unreadable reply. Try again.");
  }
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
  const result = await sarvam("/speech-to-text", audio);
  const text = requireProviderText(result?.transcript, "no_speech", "I didn’t hear that clearly. Please speak again.");
  const detected = typeof result?.language_code === "string" ? result.language_code : null;
  return {
    text,
    language: detected && textLanguages.includes(detected) ? detected : autoDetect ? null : language,
    languageProbability: typeof result?.language_probability === "number" ? result.language_probability : null,
  };
}

async function translate(request) {
  const payload = await readJson(request);
  const text = requireText(payload.text, 2_000);
  const source = requireLanguage(payload.source);
  const target = requireLanguage(payload.target);
  if (source === target) return { text };

  const result = await sarvam("/translate", {
    input: text,
    source_language_code: source,
    target_language_code: target,
    model: "sarvam-translate:v1",
    mode: "formal",
  });
  return { text: requireProviderText(result?.translated_text, "empty_translation", "No translation was returned. Try again.") };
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
  const result = await sarvam("/text-to-speech", {
    text,
    language_code: language,
    model: "bulbul:v3",
    output_audio_codec: "wav",
    pace,
    ...(speaker ? { speaker } : {}),
  });
  const audio = requireProviderText(result?.audios?.[0], "empty_audio", "Spoken playback is unavailable. Try again.");
  return { audio, mimeType: "audio/wav" };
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

const server = createServer({ requestTimeout: 35_000 }, async (request, response) => {
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Referrer-Policy", "same-origin");
  response.setHeader("Permissions-Policy", "microphone=(self), camera=()");

  try {
    const route = new URL(request.url, "http://localhost").pathname;
    if (request.method === "GET" && ["/health", "/healthz", "/api/health"].includes(route)) {
      return sendJson(response, 200, { ok: true });
    }
    if (request.method === "GET" && route === "/api/config") {
      return sendJson(response, 200, {
        live: Boolean(apiKey), speechProvider, transcriptionProvider,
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
