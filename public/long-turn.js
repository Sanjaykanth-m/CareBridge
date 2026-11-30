const sampleRate = 16_000;
const bytesPerSample = 2;
const headerBytes = 44;
const quietWindow = sampleRate / 50;

function checkWavHeader(header, fileSize) {
  const view = new DataView(header);
  const tag = (offset) => String.fromCharCode(...new Uint8Array(header, offset, 4));
  const dataBytes = fileSize - headerBytes;
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE' || tag(12) !== 'fmt ' || tag(36) !== 'data'
    || view.getUint32(16, true) !== 16 || view.getUint16(20, true) !== 1
    || view.getUint16(22, true) !== 1 || view.getUint32(24, true) !== sampleRate
    || view.getUint16(34, true) !== 16 || view.getUint32(40, true) !== dataBytes
    || dataBytes % bytesPerSample !== 0) {
    throw new Error('The recorded audio could not be read. Record the turn again or type instead.');
  }
}

function quietCut(samples, end) {
  // Search backward up to one second so a pause can keep a word intact.
  const earliest = end - Math.min(sampleRate, Math.floor(end / 4));
  let lowestEnergy = quietWindow * 30 ** 2;
  let cut = end;
  for (let stop = end; stop - quietWindow >= earliest; stop -= quietWindow) {
    let energy = 0;
    for (let i = stop - quietWindow; i < stop; i++) {
      const value = samples.getInt16(i * bytesPerSample, true);
      energy += value * value;
    }
    if (energy < lowestEnergy) {
      lowestEnergy = energy;
      cut = stop - quietWindow / 2;
    }
    if (energy === 0) break;
  }
  return cut;
}

function isSilent(samples, count) {
  // Only omit virtually digital silence. Quiet speech goes to transcription.
  for (let i = 0; i < count; i++) {
    if (Math.abs(samples.getInt16(i * bytesPerSample, true)) > 2) return false;
  }
  return true;
}

export async function splitRecording(file, seconds) {
  const maxSamples = Math.floor(seconds * sampleRate);
  if (!Number.isSafeInteger(maxSamples) || maxSamples < 1) throw new RangeError('Invalid recording part length.');
  if (file.size <= headerBytes + maxSamples * bytesPerSample) return [{ file, silent: false }];

  const header = await file.slice(0, headerBytes).arrayBuffer();
  checkWavHeader(header, file.size);
  const parts = [];
  let start = headerBytes;
  while (start < file.size) {
    const end = Math.min(file.size, start + maxSamples * bytesPerSample);
    const samples = new DataView(await file.slice(start, end).arrayBuffer());
    const count = samples.byteLength / bytesPerSample;
    const partSamples = end < file.size ? quietCut(samples, count) : count;
    const partBytes = partSamples * bytesPerSample;
    const partHeader = header.slice(0);
    const view = new DataView(partHeader);
    view.setUint32(4, headerBytes + partBytes - 8, true);
    view.setUint32(40, partBytes, true);
    parts.push({
      file: new Blob([partHeader, file.slice(start, start + partBytes)], { type: 'audio/wav' }),
      silent: isSilent(samples, partSamples),
    });
    start += partBytes;
  }
  return parts;
}

export function splitTurnText(text, maxChars) {
  if (!Number.isSafeInteger(maxChars) || maxChars < 1) throw new RangeError('Invalid text part length.');
  if (text.length <= maxChars) return [text];

  const parts = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + maxChars);
    if (end < text.length) {
      // Leave both code units of a surrogate pair in the same part.
      if (/[\uD800-\uDBFF]/u.test(text[end - 1]) && /[\uDC00-\uDFFF]/u.test(text[end])) end--;
      if (end === start) throw new RangeError('The text part length is too short for this character.');

      const searchStart = Math.max(start, end - Math.floor(maxChars / 3));
      const tail = text.slice(searchStart, end);
      const sentences = [...tail.matchAll(/[.!?।॥！？؟…]+["'’”»\])]*\s+/gu)];
      const spaces = [...tail.matchAll(/\s+/gu)];
      const boundary = sentences.at(-1) ?? spaces.at(-1);
      if (boundary) end = searchStart + boundary.index + boundary[0].length;
    }
    parts.push(text.slice(start, end));
    start = end;
  }
  return parts;
}
