// Stand-in for the Sarvam API so the live agent can be tested end to end
// without a key or credits. Speech-to-text answers come from a script, in order.
import { createServer } from "node:http";

export function startMockSarvam(script, port = 4555, englishFor = {}) {
  let turn = 0;
  const calls = [];
  const tone = (() => {
    const rate = 22050, seconds = 0.4, samples = rate * seconds;
    const buffer = Buffer.alloc(44 + samples * 2);
    buffer.write("RIFF", 0); buffer.writeUInt32LE(36 + samples * 2, 4); buffer.write("WAVE", 8);
    buffer.write("fmt ", 12); buffer.writeUInt32LE(16, 16); buffer.writeUInt16LE(1, 20); buffer.writeUInt16LE(1, 22);
    buffer.writeUInt32LE(rate, 24); buffer.writeUInt32LE(rate * 2, 28); buffer.writeUInt16LE(2, 32); buffer.writeUInt16LE(16, 34);
    buffer.write("data", 36); buffer.writeUInt32LE(samples * 2, 40);
    for (let i = 0; i < samples; i++) buffer.writeInt16LE(Math.round(Math.sin(i / rate * 2 * Math.PI * 440) * 8000), 44 + i * 2);
    return buffer.toString("base64");
  })();
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const send = (value) => { response.writeHead(200, { "Content-Type": "application/json" }); response.end(JSON.stringify(value)); };
    if (request.url === "/speech-to-text") {
      const language = /name="language_code"\r\n\r\n([^\r]*)/.exec(body.toString("latin1"))?.[1];
      const next = script[turn++] ?? { text: "", language: "en-IN" };
      calls.push({ kind: "stt", requested: language, ...next });
      return send({ transcript: next.text, language_code: next.language });
    }
    const json = JSON.parse(body.toString("utf8"));
    if (request.url === "/translate") {
      calls.push({ kind: "translate", ...json });
      if (json.target_language_code === "en-IN" && englishFor[json.input]) return send({ translated_text: englishFor[json.input] });
      return send({ translated_text: `[${json.target_language_code}] ${json.input}` });
    }
    if (request.url === "/text-to-speech") {
      calls.push({ kind: "tts", language: json.language_code, speaker: json.speaker, text: json.text });
      return send({ audios: [tone] });
    }
    response.writeHead(404); response.end();
  });
  // No realtime socket here: refuse it so the app falls back to uploading the recording.
  server.on("upgrade", (request, socket) => socket.destroy());
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve({ server, calls, get turn() { return turn; } })));
}
