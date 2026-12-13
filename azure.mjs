// Microsoft Azure as CareBridge's second provider, used only when Sarvam is
// down or slow. Off until keys are set in .env:
//   AZURE_SPEECH_KEY, AZURE_SPEECH_REGION        (speech-to-text and voice)
//   AZURE_TRANSLATOR_KEY, AZURE_TRANSLATOR_REGION (translation)
// Same contract as the Sarvam calls in server.mjs: text in, text or WAV out.

const speechKey = process.env.AZURE_SPEECH_KEY?.trim() || "";
const speechRegion = process.env.AZURE_SPEECH_REGION?.trim() || "";
const translatorKey = process.env.AZURE_TRANSLATOR_KEY?.trim() || "";
const translatorRegion = process.env.AZURE_TRANSLATOR_REGION?.trim() || "";
// Overridable only so tests can point at a fake Azure.
const sttBase = process.env.AZURE_STT_ENDPOINT?.trim() || `https://${speechRegion}.stt.speech.microsoft.com`;
const ttsBase = process.env.AZURE_TTS_ENDPOINT?.trim() || `https://${speechRegion}.tts.speech.microsoft.com`;
const translatorBase = process.env.AZURE_TRANSLATOR_ENDPOINT?.trim() || "https://api.cognitive.microsofttranslator.com";

export const azure = {
  speech: Boolean(speechKey && speechRegion),
  translate: Boolean(translatorKey),
};

// Our language codes -> Azure speech locales (Odia is or-IN at Azure).
const LOCALE = {
  "en-IN": "en-IN", "hi-IN": "hi-IN", "bn-IN": "bn-IN", "gu-IN": "gu-IN", "kn-IN": "kn-IN", "ml-IN": "ml-IN",
  "mr-IN": "mr-IN", "od-IN": "or-IN", "pa-IN": "pa-IN", "ta-IN": "ta-IN", "te-IN": "te-IN",
};
// Azure Translator language codes.
const TEXT = {
  "en-IN": "en", "hi-IN": "hi", "bn-IN": "bn", "gu-IN": "gu", "kn-IN": "kn", "ml-IN": "ml",
  "mr-IN": "mr", "od-IN": "or", "pa-IN": "pa", "ta-IN": "ta", "te-IN": "te",
};
// Neural voices per language: [female, male], to match Saathi's two voices.
export const AZURE_VOICES = {
  "en-IN": ["en-IN-NeerjaNeural", "en-IN-PrabhatNeural"],
  "hi-IN": ["hi-IN-SwaraNeural", "hi-IN-MadhurNeural"],
  "bn-IN": ["bn-IN-TanishaaNeural", "bn-IN-BashkarNeural"],
  "gu-IN": ["gu-IN-DhwaniNeural", "gu-IN-NiranjanNeural"],
  "kn-IN": ["kn-IN-SapnaNeural", "kn-IN-GaganNeural"],
  "ml-IN": ["ml-IN-SobhanaNeural", "ml-IN-MidhunNeural"],
  "mr-IN": ["mr-IN-AarohiNeural", "mr-IN-ManoharNeural"],
  "od-IN": ["or-IN-SubhasiniNeural", "or-IN-SukantNeural"],
  "pa-IN": ["pa-IN-VaaniNeural", "pa-IN-OjasNeural"],
  "ta-IN": ["ta-IN-PallaviNeural", "ta-IN-ValluvarNeural"],
  "te-IN": ["te-IN-ShrutiNeural", "te-IN-MohanNeural"],
};

class AzureError extends Error {
  constructor(message, status = 502) { super(message); this.status = status; this.code = "provider_unavailable"; }
}

async function call(url, init, timeoutMs) {
  let response;
  try {
    response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    throw new AzureError("The backup voice service could not be reached.", 503);
  }
  if (!response.ok) {
    console.warn(`Azure ${new URL(url).pathname.split('/')[1] || 'request'} returned HTTP ${response.status}.`);
    await response.body?.cancel().catch(() => {});
    throw new AzureError("The backup voice service could not complete this request.", response.status === 429 ? 429 : 502);
  }
  return response;
}

// Short-audio speech-to-text (WAV, 16 kHz mono, under 60 s).
export async function azureTranscribe(wav, language) {
  if (!azure.speech) throw new AzureError("Azure speech is not configured.", 503);
  const locale = LOCALE[language];
  if (!locale) throw new AzureError("This language is not available on the backup service.", 503);
  const url = `${sttBase}/speech/recognition/conversation/cognitiveservices/v1?language=${locale}&format=simple&profanity=raw`;
  const response = await call(url, {
    method: "POST",
    headers: { "Ocp-Apim-Subscription-Key": speechKey, "Content-Type": "audio/wav; codecs=audio/pcm; samplerate=16000", Accept: "application/json" },
    body: wav,
  }, 15_000);
  const value = await response.json().catch(() => ({}));
  if (value.RecognitionStatus !== "Success") return { text: "" };
  return { text: String(value.DisplayText || "").trim(), language };
}

export async function azureTranslate(text, source, target) {
  if (!azure.translate) throw new AzureError("Azure Translator is not configured.", 503);
  const url = `${translatorBase}/translate?api-version=3.0&from=${TEXT[source]}&to=${TEXT[target]}`;
  const response = await call(url, {
    method: "POST",
    headers: {
      "Ocp-Apim-Subscription-Key": translatorKey,
      ...(translatorRegion ? { "Ocp-Apim-Subscription-Region": translatorRegion } : {}),
      "Content-Type": "application/json",
    },
    body: JSON.stringify([{ Text: text }]),
  }, 8_000);
  const value = await response.json().catch(() => null);
  const out = value?.[0]?.translations?.[0]?.text;
  if (!out) throw new AzureError("The backup translation was empty.");
  return out;
}

function escapeXml(text) {
  return text.replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c]);
}

// Returns base64 WAV, like Sarvam's voice.
export async function azureSpeak(text, language, voice = "female", pace = 1) {
  if (!azure.speech) throw new AzureError("Azure speech is not configured.", 503);
  const name = AZURE_VOICES[language]?.[voice === "male" ? 1 : 0];
  if (!name) throw new AzureError("No backup voice for this language.", 503);
  const rate = `${Math.round((pace - 1) * 100)}%`;
  const ssml = `<speak version="1.0" xml:lang="${LOCALE[language]}"><voice name="${name}"><prosody rate="${rate}">${escapeXml(text)}</prosody></voice></speak>`;
  const response = await call(`${ttsBase}/cognitiveservices/v1`, {
    method: "POST",
    headers: {
      "Ocp-Apim-Subscription-Key": speechKey,
      "Content-Type": "application/ssml+xml",
      "X-Microsoft-OutputFormat": "riff-24khz-16bit-mono-pcm",
      "User-Agent": "CareBridge",
    },
    body: ssml,
  }, 12_000);
  return Buffer.from(await response.arrayBuffer()).toString("base64");
}

// Which of our voices exist in this Azure region (used by tests/azure-check.mjs).
export async function azureVoiceList() {
  if (!azure.speech) throw new AzureError("Azure speech is not configured.", 503);
  const response = await call(`${ttsBase}/cognitiveservices/voices/list`, {
    headers: { "Ocp-Apim-Subscription-Key": speechKey },
  }, 10_000);
  return response.json();
}
