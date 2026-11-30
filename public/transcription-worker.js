import { tokenBudget, transcriptIssue } from './transcript-quality.js';

// Model downloads contain only public weights. The recorded audio is passed to
// the local WebAssembly model as an array inside this worker.
const libraryUrl = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1';
const model = 'Xenova/whisper-base';
const revision = '6e0b7661dae4c3b55a0781ab5f021ddd673d57b8';
let pipelineTask;

function report(status, progress = 0, file = '') {
  self.postMessage({ type: 'progress', progress: { status, progress, file } });
}

async function loadPipeline() {
  if (!pipelineTask) {
    pipelineTask = (async () => {
      report('loading');
      let runtime;
      try {
        runtime = await import(libraryUrl);
      } catch {
        throw new Error('The local speech engine could not download. Check your connection or type instead.');
      }
      const { env, pipeline } = runtime;
      env.allowLocalModels = false;
      env.useBrowserCache = true;
      // A worker already keeps inference off the UI thread. Single-threaded
      // WASM also works without SharedArrayBuffer or cross-origin isolation.
      env.backends.onnx.wasm.numThreads = 1;
      env.backends.onnx.wasm.proxy = false;
      try {
        const result = await pipeline('automatic-speech-recognition', model, {
          revision,
          dtype: 'q8',
          device: 'wasm',
          progress_callback(event) {
            if (event.status === 'progress') report('progress', event.progress, event.file);
          },
        });
        report('ready', 100);
        return result;
      } catch {
        throw new Error('The local voice model could not load. Check your connection and available memory, then try again.');
      }
    })();
    pipelineTask.catch(() => { pipelineTask = undefined; });
  }
  return pipelineTask;
}

self.onmessage = async ({ data }) => {
  const { id, type, samples, language } = data;
  try {
    const transcribe = await loadPipeline();
    if (type === 'prepare') {
      self.postMessage({ id, type: 'result' });
      return;
    }
    const maxTokens = tokenBudget(language, samples.length / 16_000);
    let tokenCount = 0;
    let isPrefix = true;
    const result = await transcribe(samples, {
      language, task: 'transcribe', do_sample: false, max_new_tokens: maxTokens,
      // Transformers.js streams the decoder prefix before its generated tokens.
      streamer: {
        put([tokens]) {
          if (!isPrefix) tokenCount += tokens.length;
          isPrefix = false;
        },
        end() {},
      },
    });
    const text = result?.text?.trim() || '';
    const code = transcriptIssue(text, language, { tokenCount, maxTokens });
    if (code) {
      self.postMessage({ id, type: 'error', code, message: code === 'no_speech'
        ? 'No clear speech was recognized. Speak a little closer, then try again.'
        : 'The transcript looks unreliable. Record one short sentence again or type instead.' });
      return;
    }
    self.postMessage({ id, type: 'result', text });
  } catch (error) {
    self.postMessage({ id, type: 'error', message: error.message || 'Could not transcribe the recording. Please try again.' });
  } finally {
    samples?.fill(0);
  }
};
