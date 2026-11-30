import { LANGUAGES } from './scenario.js';
import { ClinicRecorder } from './audio.js';
import { browserVisitAvailable, prepareTranslation, translateOnDevice } from './browser-voice.js';
import { prepareLocalTranscription, transcribeLocally } from './local-transcription.js';
import { visitCopy } from './visit-copy.js';
import { prepareLocalSpeech, synthesizeSpeech } from './local-speech.js';
import { canStreamSpeech, enableSound, playSpeechAudio, playStreamingSpeech } from './spoken-audio.js';
import { transcriptIssue } from './transcript-quality.js';
import { buildConversationSummary, buildDetailedVisitSummary } from './conversation-summary.js';
import { splitRecording, splitTurnText } from './long-turn.js';
import { downloadVisitSummary, formatVisitSummary, shareVisitSummary } from './visit-summary-export.js';

const $ = (id) => document.getElementById(id);
const speakers = ['therapist', 'parent'];
const defaultPair = { therapist: 'en-IN', parent: 'ta-IN' };
const visitLanguages = ['en-IN', 'hi-IN', 'ta-IN', 'kn-IN'];
const captureMessages = {
  recording_short: 'recordingShort',
  microphone_no_signal: 'micNoSignal',
  microphone_interrupted: 'micInterrupted',
  microphone_unavailable: 'micUnavailable',
  recording_distorted: 'recordingDistorted',
};
let config = {
  live: false, languages: [], textLanguages: [], maxRecordingSeconds: 30,
  transcriptionProvider: 'local', speechProvider: 'local',
};
let languages = { ...defaultPair };
let provider = '';
let transcriptionProvider = 'local';
let speechProvider = 'local';
let mode = 'ready';
let starting = false;
let setupRevision = 0;
const browserVoice = browserVisitAvailable();
let screen = 'conversation';
let turns = [];
let draft = null;
let feedback = null;
let approved = false;
let finalReview = false;
let parentSummaryVisible = false;
let summarySpeaker = null;
let handoff = null;
let busy = false;
let playback = null;
let playing = false;
let audioStarted = false;
const speechClips = new Map();
let recorder = null;
let recordingSpeaker = null;
let recordingClock = null;
let retryCapture = null;
let unsuccessfulAttempts = 0;
let session = 0;
let abortSession = new AbortController();

const languageInfo = (code) => LANGUAGES.find((item) => item.code === code || (item.code === 'or-IN' && code === 'od-IN'));
const languageName = (code) => languageInfo(code)?.name ?? code;
const opposite = (speaker) => speaker === 'parent' ? 'therapist' : 'parent';
const copyFor = (speaker) => visitCopy(languages[speaker]);
const roleLabel = (speaker) => copyFor(speaker)[speaker === 'parent' ? 'patient' : 'clinician'];

function element(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content != null) node.textContent = content;
  return node;
}

function button(label, action, { variant = '', disabled = false } = {}) {
  const node = element('button', `button ${variant}`, label);
  node.type = 'button';
  node.disabled = disabled;
  node.addEventListener('click', action);
  return node;
}

function message(text, issue = false, language = 'en') {
  feedback = text ? { text, issue } : null;
  const node = $('feedback');
  node.hidden = !feedback;
  node.classList.toggle('issue', issue);
  node.textContent = text || '';
  node.lang = language;
}

async function request(path, payload, isForm = false, signal = abortSession.signal) {
  const response = await fetch(path, {
    method: payload ? 'POST' : 'GET',
    headers: payload && !isForm ? { 'Content-Type': 'application/json' } : undefined,
    body: isForm ? payload : payload ? JSON.stringify(payload) : undefined,
    signal,
  });
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.error || 'The service could not finish the request.');
    error.code = data.code;
    throw error;
  }
  return data;
}

function haltAudio() {
  playback?.abort();
  playback = null;
  playing = false;
  audioStarted = false;
}

function beginAudio() {
  haltAudio();
  playback = new AbortController();
  return playback;
}

function reviewAudioStatus() {
  if (screen === 'review') return $('review-status');
  if (screen === 'transcript') return $('transcript-status');
  return null;
}

const speechClipKey = (text, language, voice) => JSON.stringify([voice, language, text]);

function cacheSpeechClip(key, bytes) {
  speechClips.set(key, bytes);
  if (speechClips.size > 12) speechClips.delete(speechClips.keys().next().value);
}

async function getSpeechClip(text, language, voice, signal) {
  const key = speechClipKey(text, language, voice);
  if (speechClips.has(key)) return speechClips.get(key);
  let bytes;
  if (voice !== 'local') {
    const result = await request('/api/speak', { text, language }, false, signal);
    bytes = Uint8Array.from(atob(result.audio), (character) => character.charCodeAt(0)).buffer;
  } else {
    bytes = await synthesizeSpeech(text, language, signal);
  }
  signal.throwIfAborted();
  cacheSpeechClip(key, bytes);
  return bytes;
}

async function getAudioFile(url, signal) {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error('This audio clip could not be opened.');
  return response.arrayBuffer();
}

async function getSpeechStream(text, language, signal) {
  const response = await fetch('/api/speak', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
    body: JSON.stringify({ text, language }),
    signal,
  });
  if (response.ok && response.headers.get('content-type') === 'audio/mpeg') return response;
  const error = await response.json().catch(() => null);
  throw new Error(error?.error || 'The voice service could not stream this audio.');
}

async function speak(text, language, url, voice = speechProvider,
  isTranslation = false, stream = false) {
  if (recorder || busy) return;
  const unlock = enableSound();
  const current = beginAudio();
  const { signal } = current;
  const name = languageName(language);
  const summaryStatus = reviewAudioStatus();
  playing = true;
  if (summaryStatus) {
    summaryStatus.lang = 'en';
    summaryStatus.textContent = `Preparing ${name} audio…`;
  }
  if (isTranslation) message(`Translation ready. Preparing ${name} audio…`);
  renderControls();
  function onStart() {
    if (audioStarted) return;
    audioStarted = true;
    if (summaryStatus) {
      summaryStatus.lang = language;
      summaryStatus.textContent = visitCopy(language).playing;
    }
    if (isTranslation) message(`Playing the ${name} translation…`);
    renderControls();
  }
  try {
    const parts = url ? [text] : splitTurnText(text, voice === 'elevenlabs' ? 4_500 : 2_400);
    for (const part of parts) {
      signal.throwIfAborted();
      const words = part.trim();
      if (!words && !url) continue;
      const key = speechClipKey(words, language, voice);
      if (stream && voice === 'elevenlabs' && canStreamSpeech() && !speechClips.has(key)) {
        await playStreamingSpeech((active) => getSpeechStream(words, language, active), {
          signal,
          onStart,
          onLoaded: (bytes) => { if (!signal.aborted) cacheSpeechClip(key, bytes); },
        });
      } else {
        const bytes = url ? await getAudioFile(url, signal) : await getSpeechClip(words, language, voice, signal);
        await unlock;
        await playSpeechAudio(bytes, { signal, onStart });
      }
    }
    if (isTranslation && playback === current) {
      message('');
    }
    if (summaryStatus && playback === current) summaryStatus.textContent = '';
    return playback === current;
  } catch (error) {
    if (playback === current && !signal.aborted) {
      if (summaryStatus) {
        summaryStatus.lang = 'en';
        summaryStatus.textContent = error.message;
      } else if (isTranslation) {
        message(visitCopy(language).replayOrReply, true, language);
      } else {
        message(error.message, true);
      }
    }
  } finally {
    if (playback === current) {
      playing = false;
      audioStarted = false;
      playback = null;
      renderControls();
    }
  }
}

async function speakTranslation(turn, stream = false) {
  const completed = await speak(turn.translation, turn.targetLang, undefined, undefined, true, stream);
  if (completed && handoff?.turn === turn && !handoff.ready) {
    handoff.ready = true;
    renderControls();
  }
  return completed;
}

function stopAudio() {
  haltAudio();
  const status = reviewAudioStatus();
  if (status) status.textContent = '';
  if (feedback?.text.startsWith('Playing the ') || feedback?.text.includes(' Preparing ')) {
    message('Playback stopped. Tap Replay to listen again.');
  }
  renderControls();
}

function renderLog(scroll = false) {
  const log = $('conversation-log');
  log.replaceChildren();
  if (!turns.length) {
    log.append(element('p', 'empty-state', 'Confirmed translations will appear here.'));
  }
  for (const [position, turn] of turns.entries()) {
    const card = element('article', `turn ${turn.speaker}`);
    card.id = `turn-${position}`;
    const heading = element('h3', '', roleLabel(turn.speaker));
    heading.lang = turn.sourceLang;
    card.append(heading);
    const pair = element('div', 'turn-text');
    const original = element('div');
    original.append(element('small', '', languageName(turn.sourceLang)));
    const sourceText = element('p', '', turn.source);
    sourceText.lang = turn.sourceLang;
    sourceText.dir = 'auto';
    original.append(sourceText);
    const result = element('div');
    result.append(element('small', '', `${languageName(turn.targetLang)} translation`));
    const translatedText = element('p', 'translation', turn.translation);
    translatedText.lang = turn.targetLang;
    translatedText.dir = 'auto';
    result.append(translatedText);
    pair.append(original, result);
    card.append(pair);
    const replay = button(visitCopy(turn.targetLang).replay,
      () => speakTranslation(turn), { variant: 'ghost' });
    replay.lang = turn.targetLang;
    card.append(replay);
    if (turn.recording) {
      card.append(button('Replay original', () => speak(turn.source, turn.sourceLang, turn.recording), { variant: 'ghost' }));
    }
    card.append(button('Edit turn', () => startCorrection(turn, position), { variant: 'ghost' }));
    log.append(card);
  }
  if (scroll) log.scrollTop = log.scrollHeight;
}

function renderDraft() {
  const panel = $('draft-panel');
  const hidden = !draft || recorder?.repeatTarget === draft;
  panel.hidden = hidden;
  panel.replaceChildren();
  if (hidden) return;
  const sourceLang = languages[draft.speaker];
  const copy = copyFor(draft.speaker);
  panel.lang = sourceLang;
  const body = element('p', '', draft.text || 'No transcript yet.');
  body.lang = sourceLang;
  body.dir = 'auto';
  const heading = draft.editing ? (draft.text ? copy.editTranscript : copy.sayOrType) : copy.confirmPrompt;
  panel.append(element('h3', '', heading));
  if (!draft.editing) panel.append(body);
  const actions = element('div', 'action-row');
  if (draft.editing) {
    const editing = draft;
    const locked = busy || Boolean(recorder);
    const dictating = recordingSpeaker === editing.speaker && recorder?.editTarget === editing;
    const area = element('textarea');
    area.value = editing.editText ?? editing.text;
    area.maxLength = Math.max(area.value.length, editing.text.length, transcriptionProvider === 'elevenlabs' ? 5_000 : 1_000);
    area.rows = 3;
    area.readOnly = locked;
    area.setAttribute('aria-label', copy.editTranscript);
    panel.append(element('p', 'edit-hint', copy.editDictationHint));
    panel.append(area);
    if (dictating) {
      const recording = element('div', 'edit-dictation');
      const caption = element('div', '', recorder.paused ? copy.recordingPaused : copy.listening);
      const controls = element('div', 'record-actions');
      appendRecordingControls(caption, controls, copy);
      recording.append(caption, controls);
      panel.append(recording);
    }
    const save = button(copy.saveCorrection, () => {
      if (draft !== editing || busy || recorder) return;
      const value = area.value.trim();
      if (!value) return;
      draft.text = value;
      draft.editing = false;
      delete draft.editText;
      delete draft.initialCorrection;
      if (retryCapture?.editTarget === draft) retryCapture = null;
      message('');
      renderDraft();
    }, { variant: 'primary', disabled: locked || !area.value.trim() });
    area.addEventListener('input', () => {
      editing.editText = area.value;
      save.disabled = locked || !area.value.trim();
    });
    actions.append(save);
    if (!dictating) {
      const dictate = button(copy.dictateEdit, () => startRecording(editing.speaker, { editTarget: editing }), {
        variant: 'dictation-button', disabled: locked,
      });
      const icon = element('span', 'dictation-icon');
      icon.append(element('span', 'mic-glyph'));
      icon.setAttribute('aria-hidden', 'true');
      dictate.prepend(icon);
      actions.append(dictate);
      if (retryCapture?.editTarget === editing) {
        actions.append(button(copy.recordingChunkRetry, retryTranscription, { disabled: locked }));
      }
    }
    actions.append(button(copy.cancel, () => {
      if (draft !== editing || busy || recorder) return;
      if (retryCapture?.editTarget === draft) retryCapture = null;
      delete draft.editText;
      if (!draft.text || draft.initialCorrection) draft = null;
      else draft.editing = false;
      message('');
      renderDraft();
      renderControls();
    }, { variant: 'ghost', disabled: locked }));
    if (!locked) requestAnimationFrame(() => area.focus());
  } else {
    actions.append(button(copy.confirm, confirmTurn, { variant: 'primary', disabled: busy || !draft.text }));
    actions.append(button(copy.edit, changeDraft, { disabled: busy }));
    if (draft.recording) actions.append(button(copy.replayRecording,
      () => speak(draft.text, sourceLang, draft.recording), { variant: 'ghost' }));
    actions.append(button(copy.repeat, repeatDraft, { variant: 'ghost', disabled: busy }));
  }
  panel.append(actions);
  updateRecordingClock();
}

function recordAction(glyph, label, action, { disabled = false, emphasis = '' } = {}) {
  const node = button(label, action, { variant: `record-action ${emphasis}`, disabled });
  node.setAttribute('aria-label', label);
  const icon = element('span', 'record-action-icon');
  icon.append(element('span', `${glyph}-glyph`));
  icon.setAttribute('aria-hidden', 'true');
  node.replaceChildren(icon, element('span', 'record-action-label', label));
  return node;
}

function appendRecordingControls(caption, actions, copy) {
  const clock = element('small', 'recording-time');
  clock.id = 'recording-time';
  clock.title = copy.recordingTime;
  const meter = element('span', 'mic-meter');
  meter.setAttribute('aria-hidden', 'true');
  const level = element('span');
  level.id = 'mic-input-level';
  meter.append(level);
  caption.append(clock, meter);
  actions.append(
    recordAction(recorder.paused ? 'play' : 'pause', copy[recorder.paused ? 'resumeRecording' : 'pauseRecording'],
      changeRecordingPause, { disabled: busy }),
    recordAction('stop', copy.stopRecording, () => finishRecord(), { disabled: busy, emphasis: 'record-stop' }),
    recordAction('cancel', copy.cancelRecording, cancelRecording, { disabled: busy }),
  );
}

function renderControls() {
  const controls = $('mic-controls');
  const tools = $('composer-tools');
  controls.replaceChildren();
  tools.replaceChildren();
  const nextSpeaker = handoff?.ready && !busy && !playing && !recorder && !draft
    ? opposite(handoff.turn.speaker) : null;
  const nextCopy = nextSpeaker ? copyFor(nextSpeaker) : null;
  const status = $('turn-label');
  const statusSpeaker = nextSpeaker || recordingSpeaker;
  status.lang = statusSpeaker ? languages[statusSpeaker] : 'en';
  status.classList.toggle('screen-reader-only', Boolean(nextSpeaker));
  status.textContent = nextCopy
    ? `${roleLabel(nextSpeaker)}. ${nextCopy.yourTurn}. ${nextCopy.tapMicToReply}`
    : recordingSpeaker ? copyFor(recordingSpeaker)[recorder.paused ? 'recordingPaused' : 'listening']
    : busy ? 'Processing speech…' : playing ? (audioStarted ? 'Playing audio…' : 'Preparing audio…')
    : 'Tap the mic to start speaking. Tap Stop when you finish.';
  for (const speaker of speakers) {
    const copy = copyFor(speaker);
    const label = roleLabel(speaker);
    const active = recordingSpeaker === speaker && !recorder.editTarget;
    const next = nextSpeaker === speaker;
    const item = element('section', ['mic', speaker, next && 'next-speaker', active && 'recording',
      active && recorder.paused && 'paused'].filter(Boolean).join(' '));
    item.lang = languages[speaker];
    item.setAttribute('aria-label', label);
    const lang = languageInfo(languages[speaker]);
    const caption = element('div', 'mic-caption');
    if (next) caption.append(element('span', 'handoff-label', copy.yourTurn));
    caption.append(element('strong', '', label));
    const actions = element('div', 'record-actions');
    if (active) {
      appendRecordingControls(caption, actions, copy);
    } else {
      caption.append(element('small', '', next ? copy.tapMicToReply : lang.native));
      const disabled = busy || playing || Boolean(recorder) || Boolean(draft);
      actions.append(recordAction('mic', copy.startRecording, () => startRecording(speaker), {
        disabled,
        emphasis: 'record-start',
      }));
    }
    item.append(caption, actions);
    controls.append(item);
  }
  updateRecordingClock();
  if (playing) tools.append(button('Stop audio', stopAudio));
  if (mode === 'live' && !draft && !recorder && !busy && !playing) {
    const fallback = element('details', 'text-fallback');
    const actions = element('div', 'action-row');
    fallback.append(element('summary', '', 'Type instead'), actions);
    for (const speaker of speakers) {
      const type = button(roleLabel(speaker), () => startText(speaker));
      type.lang = languages[speaker];
      actions.append(type);
    }
    tools.append(fallback);
  }
  if (retryCapture && !retryCapture.editTarget && !busy && !recorder && !playing) {
    const retry = button(copyFor(retryCapture.speaker).recordingChunkRetry, retryTranscription, { variant: 'primary' });
    retry.lang = languages[retryCapture.speaker];
    tools.append(retry);
  }
  const returnLink = $('summary-return');
  returnLink.hidden = !summarySpeaker;
  if (summarySpeaker) {
    const copy = copyFor(summarySpeaker);
    returnLink.lang = languages[summarySpeaker];
    returnLink.firstElementChild.textContent = copy.summaryListeningHint;
    const back = returnLink.lastElementChild;
    back.textContent = copy.summaryBack;
    back.disabled = busy || Boolean(recorder);
  }
  const stop = $('stop-summary');
  if (stop) stop.hidden = !playing;
  const stopTranscript = $('stop-transcript');
  if (stopTranscript) stopTranscript.hidden = !playing;
  const listen = $('play-summary');
  if (listen) listen.disabled = playing;
  for (const action of document.querySelectorAll('.summary-mics button')) action.disabled = playing;
}

function changeDraft() {
  if (!draft || busy || recorder) return;
  haltAudio();
  draft.editing = true;
  renderControls();
  renderDraft();
}

function releaseRecording(url) {
  if (url) URL.revokeObjectURL(url);
}

function repeatDraft() {
  if (!draft || busy || recorder) return;
  haltAudio();
  startRecording(draft.speaker, { repeatTarget: draft });
}

function startText(speaker, originalIndex) {
  if (busy || recorder) return;
  haltAudio();
  if (draft?.editing) return;
  draft = { speaker, text: '', editing: true, originalIndex };
  message('Text entry is available when you cannot use the microphone.');
  renderDraft();
  renderControls();
}

function startCorrection(turn, position) {
  if (draft || busy || recorder) return;
  haltAudio();
  draft = { speaker: turn.speaker, text: turn.source, editing: true, initialCorrection: true, originalIndex: position };
  renderDraft();
  renderControls();
  message('Update the transcript, then confirm to replace this turn.');
}

function showMicrophoneLevel(rms) {
  const level = $('mic-input-level');
  if (!level) return;
  const signal = Math.log10(Math.max(rms, 0.0001));
  const fraction = Math.min(1, Math.max(0, (signal + 4) / 3));
  level.style.transform = `scaleX(${fraction})`;
}

function clearRecordingClock() {
  clearInterval(recordingClock?.interval);
  recordingClock = null;
}

function updateRecordingClock() {
  const node = $('recording-time');
  if (!recordingClock || !node) return;
  const { start, elapsed } = recordingClock;
  const seconds = Math.floor((elapsed + (start == null ? 0 : performance.now() - start)) / 1000);
  const time = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  if (node.textContent !== time) node.textContent = time;
}

async function startRecording(speaker, { editTarget, repeatTarget } = {}) {
  if (recorder || busy) return;
  const target = editTarget ?? repeatTarget;
  if (target ? draft !== target || Boolean(target.editing) !== Boolean(editTarget) : draft || playing) return;
  haltAudio();
  retryCapture = null;
  const capture = new ClinicRecorder();
  recorder = capture;
  capture.editTarget = editTarget;
  capture.repeatTarget = repeatTarget;
  const run = session;
  busy = true;
  message('Opening the microphone…');
  renderControls();
  if (target) renderDraft();
  try {
    await capture.start((rms) => {
      if (capture === recorder) showMicrophoneLevel(rms);
    });
    if (run !== session) { capture.cancel(); return; }
    recordingSpeaker = speaker;
    message('');
    recordingClock = {
      start: performance.now(),
      elapsed: 0,
      interval: setInterval(updateRecordingClock, 250),
    };
  } catch (error) {
    if (run === session) {
      recorder = null;
      if (error.name === 'NotAllowedError') message(copyFor(speaker).permissionError, true, languages[speaker]);
      else recordingFailure(error, speaker);
    }
  } finally {
    if (run === session) {
      busy = false;
      renderControls();
      renderDraft();
    }
  }
}

async function changeRecordingPause() {
  const capture = recorder;
  const speaker = recordingSpeaker;
  if (!capture || !speaker || busy) return;
  const run = session;
  const clock = recordingClock;
  busy = true;
  renderControls();
  if (capture.editTarget) renderDraft();
  try {
    if (capture.paused) {
      await capture.resume();
      if (run === session) clock.start = performance.now();
    } else {
      const stoppedAt = performance.now();
      await capture.pause();
      if (run === session) {
        clock.elapsed += stoppedAt - clock.start;
        clock.start = null;
      }
    }
  } catch (error) {
    if (run === session) recordingFailure(error, speaker);
  } finally {
    if (run === session) {
      busy = false;
      renderControls();
      if (capture.editTarget) renderDraft();
    }
  }
}

async function finishRecord() {
  const capture = recorder;
  const speaker = recordingSpeaker;
  if (!capture || !speaker) return;
  clearRecordingClock();
  recorder = null;
  recordingSpeaker = null;
  const run = session;
  busy = true;
  renderControls();
  if (capture.editTarget || capture.repeatTarget) renderDraft();
  try {
    const file = await capture.finish();
    if (run !== session) return;
    await transcribe({ file, speaker, editTarget: capture.editTarget, repeatTarget: capture.repeatTarget });
  } catch (error) {
    if (run === session) recordingFailure(error, speaker);
  } finally {
    if (run === session) {
      busy = false;
      renderDraft();
      renderControls();
    }
  }
}

function cancelRecording() {
  const capture = recorder;
  const speaker = recordingSpeaker;
  if (!capture || !speaker || busy) return;
  clearRecordingClock();
  recorder = null;
  recordingSpeaker = null;
  capture.cancel();
  message(copyFor(speaker).recordingCancelled, false, languages[speaker]);
  renderControls();
  renderDraft();
}

function recordingFailure(error, speaker) {
  const copy = copyFor(speaker);
  const lang = languages[speaker];
  const captureMessage = captureMessages[error.code];
  if (captureMessage) {
    message(copy[captureMessage], true, lang);
    return;
  }
  unsuccessfulAttempts++;
  const extra = unsuccessfulAttempts >= 2 ? ` ${copy.interpreterFallback}` : '';
  message(`${lang === 'en-IN' ? error.message : copy.hearingError}${extra}`, true, lang);
}

function useTranscript(text, { speaker, editTarget, repeatTarget, file }) {
  if (!text) {
    const error = new Error(copyFor(speaker).unreliable);
    error.code = 'no_speech';
    throw error;
  }
  unsuccessfulAttempts = 0;
  if (editTarget) {
    editTarget.editText = text;
  } else {
    const recording = URL.createObjectURL(file);
    if (repeatTarget) releaseRecording(repeatTarget.recording);
    draft = { text, speaker, originalIndex: repeatTarget?.originalIndex, recording };
  }
  message('');
}

function retryTranscription() {
  if (busy || recorder || !retryCapture) return;
  const capture = retryCapture;
  retryCapture = null;
  return transcribe(capture);
}

async function transcribe(capture) {
  const run = session;
  const { file, speaker, editTarget, repeatTarget } = capture;
  const target = editTarget ?? repeatTarget;
  if (target && (draft !== target || Boolean(target.editing) !== Boolean(editTarget))) return;
  const language = languages[speaker];
  const signal = abortSession.signal;
  const copy = copyFor(speaker);
  busy = true;
  message('Reading the recording…');
  renderControls();
  if (editTarget) renderDraft();
  try {
    const local = transcriptionProvider === 'local';
    const maxSeconds = config.maxRecordingSeconds;
    const partSeconds = local ? Math.min(maxSeconds, 24) : maxSeconds;
    capture.parts ??= await splitRecording(file, partSeconds);
    capture.texts ??= [];
    const total = capture.parts.length;
    for (let index = capture.texts.length; index < total; index++) {
      signal.throwIfAborted();
      const part = capture.parts[index];
      if (total > 1) message(copy.transcribingPart(index + 1, total), false, language);
      if (part.silent) {
        capture.texts.push('');
        continue;
      }
      try {
        let text;
        if (local) {
          text = await transcribeLocally(part.file, language, signal);
        } else {
          const payload = new FormData();
          payload.append('file', part.file, 'turn.wav');
          payload.append('language', language);
          ({ text } = await request('/api/transcribe', payload, true, signal));
        }
        const issue = transcriptIssue(text || '', language.split('-')[0]);
        if (issue) {
          const error = new Error(copy.unreliable);
          error.code = issue;
          throw error;
        }
        capture.texts.push(text.trim());
      } catch (error) {
        if (total === 1 || error.code !== 'no_speech') throw error;
        capture.texts.push('');
        capture.unheard = true;
      }
    }
    if (run !== session || (target && (draft !== target || Boolean(target.editing) !== Boolean(editTarget)))) return;
    if (local) voiceSetupMessage('');
    retryCapture = null;
    busy = false;
    const text = capture.texts.filter(Boolean).join(' ');
    useTranscript(text, capture);
    if (capture.unheard) message(editTarget ? copy.editDictationPartial : copy.partialRecording, true, language);
  } catch (error) {
    if (run === session) {
      const needsNewRecording = ['unreliable_transcript', 'no_speech'].includes(error.code);
      retryCapture = needsNewRecording ? null : capture;
      if (needsNewRecording) {
        message(copyFor(speaker).unreliable, true, languages[speaker]);
      } else if (transcriptionProvider === 'local') {
        message(error.message, true);
      } else {
        recordingFailure(error, speaker);
      }
    }
  } finally {
    if (run === session) {
      busy = false;
      renderDraft();
      renderControls();
    }
  }
}

function voiceSetupMessage(text) {
  const status = $('voice-setup-status');
  status.hidden = !text;
  status.textContent = text;
}

function prepareVisitVoice() {
  const run = session;
  const files = new Map();
  voiceSetupMessage('Preparing speech recognition on this device. First use needs a download.');
  prepareLocalTranscription(({ status, progress, file }) => {
    if (run !== session || status !== 'progress' || !file?.endsWith('.onnx')) return;
    files.set(file, Math.round(progress));
    const total = [...files.values()].reduce((sum, value) => sum + value, 0);
    const percent = Math.min(99, Math.round(total / 2));
    voiceSetupMessage(`Downloading the speech model · ${percent}%`);
  }).then(() => {
    if (run === session) voiceSetupMessage('');
  }).catch((error) => {
    if (run === session) voiceSetupMessage(error.message);
  });
}

async function translateText(text, source, target) {
  if (source === target) return text;
  const signal = abortSession.signal;
  const parts = splitTurnText(text, provider === 'browser' ? 4_000 : 1_900);
  const translated = [];
  for (const part of parts) {
    signal.throwIfAborted();
    const input = part.trim();
    if (!input) continue;
    const result = provider === 'browser' ? await translateOnDevice(input, source, target)
      : (await request('/api/translate', { text: input, source, target }, false, signal)).text;
    if (!result?.trim()) throw new Error('The service returned an empty translation.');
    translated.push(result.trim());
  }
  return translated.join(' ');
}

async function confirmTurn() {
  if (!draft?.text || draft.editing || busy || recorder) return;
  enableSound();
  haltAudio();
  const current = draft;
  const run = session;
  busy = true;
  message('Preparing the translation…');
  renderControls();
  renderDraft();
  const sourceLang = languages[current.speaker];
  const targetLang = languages[opposite(current.speaker)];
  try {
    const translation = await translateText(current.text, sourceLang, targetLang);
    if (run !== session) return;
    if (!translation?.trim()) throw new Error('The service returned an empty translation.');
    const previous = current.originalIndex == null ? null : turns[current.originalIndex];
    const turn = {
      speaker: current.speaker,
      sourceLang,
      targetLang,
      source: current.text,
      translation,
      recording: current.recording ?? previous?.recording,
    };
    if (current.originalIndex != null) {
      if (previous?.recording !== turn.recording) releaseRecording(previous?.recording);
      turns[current.originalIndex] = turn;
    } else {
      turns.push(turn);
    }
    handoff = { turn, ready: false };
    approved = false;
    retryCapture = null;
    parentSummaryVisible = false;
    draft = null;
    message('');
    renderDraft();
    renderLog(true);
    busy = false;
    const played = speakTranslation(turn, true);
    if (summarySpeaker) {
      played.then((completed) => {
        if (completed && run === session && summarySpeaker && !draft && !recorder && !busy) {
          showScreen('review');
          $('review-title').focus();
        }
      });
    }
  } catch (error) {
    if (run === session) {
      message(`Translation unavailable. ${error.message} Use Yes, confirm to retry. Your turn is still here.`, true);
    }
  } finally {
    if (run === session) {
      busy = false;
      renderDraft();
      renderControls();
    }
  }
}

const previewSummaryLabels = { family: 'summaryFamily', clinician: 'summaryClinician', questions: 'summaryQuestions' };
const detailedSummaryLabels = {
  family: 'visitConcerns', history: 'visitHistory', dailyLife: 'visitDailyLife',
  clinician: 'visitGuidance', questions: 'summaryQuestions', nextSteps: 'visitFollowUp',
};

function summaryLabel(key, copy) {
  return copy[(finalReview ? detailedSummaryLabels : previewSummaryLabels)[key]];
}

function summaryIn(language) {
  return finalReview ? buildDetailedVisitSummary(turns, language) : buildConversationSummary(turns, language);
}

function patientReadback() {
  const { sections } = summaryIn(languages.parent);
  const copy = copyFor('parent');
  const previewHeadings = { family: copy.summarySpokenFamily, clinician: copy.summarySpokenClinician };
  const content = sections.filter(({ key }) => finalReview || key !== 'questions').flatMap(({ key, items }) => [
    finalReview ? `${summaryLabel(key, copy)}.` : previewHeadings[key],
    ...items.map(({ text }) => /[.!?।！？؟]["”’]?$/.test(text) ? text : `${text}.`),
  ]);
  return content.length ? [copy.summaryIntro, ...content, copy.finalCheck].join('\n') : '';
}

function presentSummary(text) {
  if (playing || !text) return;
  parentSummaryVisible = true;
  $('summary-preview').hidden = false;
  return speak(text, languages.parent, undefined, undefined, false, true);
}

function summaryDocument(language) {
  const copy = visitCopy(language);
  const title = `CareBridge · ${copy.summaryTitle}`;
  const { sections } = summaryIn(language);
  const labels = Object.fromEntries(sections.map(({ key }) => [key, summaryLabel(key, copy)]));
  return { title, text: formatVisitSummary({ title, sections, labels }) };
}

function downloadSummary() {
  if (approved) downloadVisitSummary(summaryDocument(languages.therapist).text);
}

async function shareSummary(control, status, fallback) {
  if (!approved || !finalReview || control.disabled) return;
  const run = session;
  const summary = summaryDocument(languages.parent);
  control.disabled = true;
  fallback.hidden = true;
  status.textContent = '';
  const result = await shareVisitSummary(summary);
  if (run !== session || !control.isConnected || !approved) return;
  control.disabled = false;
  if (result === 'copied') status.textContent = 'Patient-language summary copied.';
  if (result === 'shared') status.textContent = 'Summary handed to the selected app.';
  if (result === 'manual-copy') {
    status.textContent = 'Copy the patient-language summary below to share it.';
    fallback.value = summary.text;
    fallback.hidden = false;
    fallback.focus();
    fallback.select();
  }
}

function openSource(position) {
  showScreen('transcript');
  const card = $(`transcript-turn-${position}`);
  if (card) {
    card.tabIndex = -1;
    const translation = card.querySelector('details');
    if (translation && turns[position].sourceLang !== languages.therapist) translation.open = true;
    card.focus();
    card.scrollIntoView({ block: 'nearest' });
  }
}

function addToSummary(speaker) {
  if (busy || recorder || playing) return;
  showScreen('conversation');
  if (draft) return;
  summarySpeaker = speaker;
  startRecording(speaker);
}

function renderReview() {
  const view = $('review-screen');
  const header = element('header', 'visit-review-header');
  const title = element('h2', 'review-heading', finalReview ? 'Visit summary' : 'Conversation summary');
  title.id = 'review-title';
  title.tabIndex = -1;
  const intro = element('div');
  intro.append(title, element('p', 'review-meta', finalReview
    ? 'Review the details before sharing with the patient.'
    : 'The summary updates as you confirm each turn.'));
  header.append(intro);
  const badge = element('span', 'review-chip', approved ? 'Approved' : 'Draft');
  if (finalReview && turns.length) header.append(badge);
  const body = element('div', 'review-body');
  view.replaceChildren(header, body);
  const finish = finalReview ? button('Finish and clear visit', confirmClearVisit, { variant: 'ghost' }) : null;
  if (!turns.length) {
    body.append(element('p', 'transcript-empty', 'Confirm a turn to start the summary.'),
      button('Back to conversation', () => showScreen('conversation'), { variant: 'primary' }));
    if (finish) body.append(finish);
    return;
  }
  const { sections, omittedCount } = summaryIn(languages.therapist);
  const copy = copyFor('therapist');
  for (const { key, items } of sections) {
    const collapsible = key === 'questions' && !finalReview;
    const block = element(collapsible ? 'details' : 'section', 'review-section');
    const label = element(collapsible ? 'summary' : 'h3', 'review-section-heading', summaryLabel(key, copy));
    label.lang = languages.therapist;
    const list = element('ul', 'review-items');
    for (const { text, position, lang } of items) {
      const item = element('li', 'review-item');
      const excerpt = element('p', '', text);
      excerpt.lang = lang;
      excerpt.dir = 'auto';
      const source = button(`Turn ${position + 1}`, () => openSource(position), { variant: 'ghost review-source' });
      source.setAttribute('aria-label', `View source turn ${position + 1} in transcript`);
      item.append(excerpt, source);
      list.append(item);
    }
    block.append(label, list);
    body.append(block);
  }
  if (!sections.length) body.append(element('p', 'transcript-empty', 'The summary appears once a confirmed turn contains visit details.'));
  const showExcerptNote = !finalReview && sections.length && (omittedCount || sections.some(
    ({ items }) => items.some(({ excerpt }) => excerpt)));
  if (showExcerptNote) body.append(element('p', 'review-meta', 'Open Transcript for the full conversation.'));

  const actions = element('div', 'review-actions');
  const mainActions = element('div', 'action-row review-primary-actions');
  const otherActions = element('div', 'action-row review-secondary-actions summary-mics');
  actions.append(mainActions, otherActions);
  view.append(actions);
  const readback = patientReadback();
  if (readback) {
    const parent = copyFor('parent');
    const play = button(`${parent.summaryListen} · ${languageInfo(languages.parent).native}`,
      () => presentSummary(readback));
    play.id = 'play-summary';
    play.lang = languages.parent;
    const stop = button(parent.stopAudio, stopAudio, { variant: 'ghost' });
    stop.id = 'stop-summary';
    stop.lang = languages.parent;
    stop.hidden = true;
    mainActions.append(play, stop);
    const preview = element('p', 'summary-preview', readback);
    preview.id = 'summary-preview';
    preview.lang = languages.parent;
    preview.hidden = !parentSummaryVisible;
    const status = element('p', 'mini summary-status');
    status.id = 'review-status';
    status.setAttribute('role', 'status');
    actions.append(status, preview);
  }
  const pending = Boolean(draft || retryCapture);
  if (pending) {
    otherActions.append(button('Return to conversation to finish the open turn', () => showScreen('conversation')));
  } else {
    for (const speaker of speakers) {
      const speakerCopy = copyFor(speaker);
      const voice = button(`${speakerCopy.summaryAdd} · ${roleLabel(speaker)}`, () => addToSummary(speaker), { variant: 'ghost' });
      voice.lang = languages[speaker];
      otherActions.append(voice);
    }
  }
  if (finish) otherActions.append(finish);
  if (!sections.length) {
    return;
  }
  const download = button('Download summary', downloadSummary, { disabled: !approved });
  const shareStatus = element('p', 'mini summary-status');
  shareStatus.setAttribute('role', 'status');
  const fallback = element('textarea', 'share-copy');
  fallback.setAttribute('aria-label', 'Patient-language summary to copy');
  fallback.lang = languages.parent;
  fallback.rows = 8;
  fallback.readOnly = true;
  fallback.hidden = true;
  const share = finalReview ? button('Share with patient', () => shareSummary(share, shareStatus, fallback), { disabled: !approved }) : null;
  const approve = button(approved ? 'Summary approved' : 'Approve summary', () => {
    approved = true;
    badge.textContent = 'Approved';
    approve.textContent = 'Summary approved';
    approve.disabled = true;
    download.disabled = false;
    if (share) share.disabled = false;
  }, { variant: 'primary', disabled: approved || pending });
  mainActions.prepend(approve);
  if (share) mainActions.append(share);
  mainActions.append(download);
  if (share) actions.append(shareStatus, fallback);
}

function renderTranscript() {
  const view = $('transcript-screen');
  const header = element('header', 'visit-review-header');
  const intro = element('div');
  const title = element('h2', 'review-heading', 'Visit transcript');
  intro.append(title, element('p', 'review-meta', 'Each speaker’s confirmed words, in conversation order.'));
  header.append(intro);
  view.replaceChildren(header);
  if (!turns.length) {
    view.append(element('p', 'transcript-empty', 'Confirmed turns will appear here.'));
    return;
  }
  const stop = button('Stop audio', stopAudio);
  stop.id = 'stop-transcript';
  stop.hidden = true;
  const status = element('p', 'mini summary-status');
  status.id = 'transcript-status';
  status.setAttribute('role', 'status');
  const list = element('ol', 'transcript-list');
  const clinicianCopy = copyFor('therapist');
  for (const [position, turn] of turns.entries()) {
    const card = element('li', `transcript-turn ${turn.speaker}`);
    card.id = `transcript-turn-${position}`;
    const heading = element('div', 'transcript-turn-header');
    const role = element('h3', 'transcript-role', clinicianCopy[turn.speaker === 'parent' ? 'patient' : 'clinician']);
    role.lang = languages.therapist;
    heading.append(role, element('span', 'transcript-index', `Turn ${position + 1}`));
    const original = element('div', 'transcript-source');
    const source = element('p', '', turn.source);
    source.lang = turn.sourceLang;
    source.dir = 'auto';
    original.append(element('span', 'transcript-language', `Original · ${languageName(turn.sourceLang)}`), source);
    card.append(heading, original);
    if (turn.sourceLang !== turn.targetLang && turn.translation) {
      const translation = element('details', 'transcript-translation');
      const translatedText = element('p', '', turn.translation);
      translatedText.lang = turn.targetLang;
      translatedText.dir = 'auto';
      translation.append(element('summary', 'transcript-language', `${languageName(turn.targetLang)} translation`), translatedText);
      card.append(translation);
    }
    const controls = element('div', 'action-row transcript-actions');
    if (turn.recording) {
      controls.append(button('Play recording', () => speak(turn.source, turn.sourceLang, turn.recording), { variant: 'ghost' }));
    }
    controls.append(button('Edit turn', () => {
      if (draft || busy || recorder) return;
      showScreen('conversation');
      startCorrection(turn, position);
      $('draft-panel').querySelector('textarea')?.focus();
    }, { variant: 'ghost', disabled: Boolean(draft) }));
    card.append(controls);
    list.append(card);
  }
  view.append(stop, status, list);
}

function showScreen(next) {
  if (busy || recorder) return;
  haltAudio();
  if (next !== 'conversation') summarySpeaker = null;
  screen = next;
  $('visit-start').hidden = mode !== 'ready';
  $('mode-badge').hidden = mode === 'ready';
  $('workspace-header').hidden = mode === 'ready';
  $('conversation-screen').hidden = mode === 'ready' || screen !== 'conversation';
  $('review-screen').hidden = mode === 'ready' || screen !== 'review';
  $('transcript-screen').hidden = mode === 'ready' || screen !== 'transcript';
  $('end-session').hidden = finalReview && screen !== 'conversation';
  for (const name of ['conversation', 'review', 'transcript']) {
    $(`${name}-tab`).classList.toggle('active', screen === name);
    $(`${name}-tab`).setAttribute('aria-pressed', String(screen === name));
  }
  if (screen === 'review') renderReview();
  else if (screen === 'transcript') renderTranscript();
  else renderControls();
}

function reset() {
  session++;
  abortSession.abort();
  abortSession = new AbortController();
  haltAudio();
  speechClips.clear();
  clearRecordingClock();
  recorder?.cancel();
  if (draft?.recording) releaseRecording(draft.recording);
  for (const turn of turns) releaseRecording(turn.recording);
  recorder = null;
  recordingSpeaker = null;
  retryCapture = null;
  unsuccessfulAttempts = 0;
  busy = false;
  draft = null;
  turns = [];
  approved = false;
  finalReview = false;
  parentSummaryVisible = false;
  summarySpeaker = null;
  handoff = null;
  message('');
  voiceSetupMessage('');
  $('review-screen').replaceChildren();
  $('transcript-screen').replaceChildren();
  showScreen('conversation');
  renderLog();
  renderDraft();
  renderControls();
}

function initPicker(id, defaultCode) {
  const select = $(id);
  for (const code of visitLanguages) {
    const lang = languageInfo(code);
    const title = code === 'en-IN' ? 'English' : `${lang.native} · ${lang.name}`;
    const option = element('option', '', title);
    option.value = code;
    select.append(option);
  }
  select.value = defaultCode;
}

const liveAvailable = () => config.live || browserVoice;
const selectedPair = () => ({ therapist: $('therapist-language').value, parent: $('parent-language').value });
const usesOnlineServices = () => config.live || [config.transcriptionProvider, config.speechProvider]
  .some((service) => service && service !== 'local');
const consentFor = (language) => usesOnlineServices() ? visitCopy(language).onlineConsent : visitCopy(language).browserConsent;

function updateSettings() {
  const pair = selectedPair();
  const consent = $('consent-copy');
  consent.replaceChildren(document.createTextNode('Both adults agree to use CareBridge for this visit.'));
  const consentNote = element('small', '', consentFor(pair.therapist));
  consentNote.lang = pair.therapist;
  consent.append(consentNote);
  if (pair.parent !== pair.therapist) {
    const secondNote = element('small', '', consentFor(pair.parent));
    secondNote.lang = pair.parent;
    consent.append(secondNote);
  }
  const readiness = liveAvailable() ? '' : 'Live visits on this link require desktop Chrome.';
  $('config-status').textContent = readiness;
  const instructions = $('instruction-buttons');
  instructions.replaceChildren();
  for (const language of new Set(Object.values(pair))) {
    const lang = languageInfo(language);
    const label = `${visitCopy(language).hearInstructions} · ${lang.native}`;
    const control = button(label, () => playInstructions(language), { disabled: starting });
    control.lang = language;
    instructions.append(control);
  }
  $('apply-setup').textContent = starting ? 'Preparing translation…' : 'Start live visit';
  $('apply-setup').disabled = starting || !liveAvailable() || !$('consent').checked;
  $('visit-readiness').textContent = readiness;
}

$('start-visit').addEventListener('click', () => {
  $('consent').checked = false;
  updateSettings();
  $('setup-dialog').showModal();
});
$('close-setup').addEventListener('click', () => $('setup-dialog').close());
$('setup-dialog').addEventListener('close', () => {
  setupRevision++;
  starting = false;
  haltAudio();
  updateSettings();
  renderControls();
});
$('consent').addEventListener('change', updateSettings);
async function playInstructions(language) {
  const unlock = enableSound();
  const current = beginAudio();
  const { signal } = current;
  const copy = visitCopy(language);
  const status = $('config-status');
  const reading = `${copy.intro} ${copy.micInstructions} ${consentFor(language)}`;
  status.textContent = `Preparing ${languageName(language)} instructions…`;
  try {
    const bytes = await getSpeechClip(reading, language, 'local', signal);
    await unlock;
    await playSpeechAudio(bytes, {
      signal,
      onStart: () => { status.textContent = `Playing ${languageName(language)} instructions…`; },
    });
    if (playback === current) status.textContent = '';
  } catch (error) {
    if (playback === current && !signal.aborted) status.textContent = error.message;
  } finally {
    if (playback === current) playback = null;
  }
}
$('setup-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (starting || !liveAvailable() || !$('consent').checked) return;
  const pair = selectedPair();
  const selectedProvider = config.live ? 'sarvam' : 'browser';
  const selectedTranscription = config.transcriptionProvider || 'local';
  const selectedSpeech = config.speechProvider || 'local';
  enableSound();
  haltAudio();
  if (selectedProvider === 'browser') {
    starting = true;
    updateSettings();
    const revision = ++setupRevision;
    try {
      await prepareTranslation(pair.therapist, pair.parent, (fraction) => {
        if (revision === setupRevision) $('config-status').textContent = `Preparing translation · ${Math.round(fraction * 100)}%`;
      });
      if (revision !== setupRevision) return;
    } catch (error) {
      if (revision === setupRevision) {
        starting = false;
        updateSettings();
        $('config-status').textContent = error.message;
      }
      return;
    }
    starting = false;
  }
  mode = 'live';
  provider = selectedProvider;
  transcriptionProvider = selectedTranscription;
  speechProvider = selectedSpeech;
  languages = pair;
  $('setup-dialog').close();
  reset();
  if (transcriptionProvider === 'local') prepareVisitVoice();
  if (speechProvider === 'local') prepareLocalSpeech().catch(() => {});
});
$('conversation-tab').addEventListener('click', () => showScreen('conversation'));
$('review-tab').addEventListener('click', () => showScreen('review'));
$('transcript-tab').addEventListener('click', () => showScreen('transcript'));
$('summary-return').lastElementChild.addEventListener('click', () => showScreen('review'));
function endVisit() {
  mode = 'ready';
  provider = '';
  transcriptionProvider = speechProvider = 'local';
  languages = { ...defaultPair };
  reset();
  $('start-visit').focus();
}

function confirmClearVisit() {
  $('end-dialog').returnValue = '';
  $('end-dialog').showModal();
}

$('end-session').addEventListener('click', () => {
  if (busy || recorder) {
    message(recorder ? 'Stop or cancel the recording before ending the visit.' : 'Wait for the current turn to finish.');
    return;
  }
  if (!turns.length && !draft && !retryCapture) return endVisit();
  if (!finalReview) {
    approved = false;
    parentSummaryVisible = false;
  }
  finalReview = true;
  showScreen('review');
  $('review-title').focus();
});
$('end-dialog').addEventListener('close', () => {
  if ($('end-dialog').returnValue === 'end') endVisit();
});
window.addEventListener('pagehide', () => {
  abortSession.abort();
  clearRecordingClock();
  recorder?.cancel();
  haltAudio();
});
initPicker('therapist-language', defaultPair.therapist);
initPicker('parent-language', defaultPair.parent);
reset();
updateSettings();
request('/api/config').then((settings) => {
  const changed = ['live', 'speechProvider', 'transcriptionProvider'].some((key) => settings[key] !== config[key]);
  if (changed && $('setup-dialog').open) {
    $('consent').checked = false;
    setupRevision++;
    starting = false;
  }
  config = settings;
  if (!starting) updateSettings();
}).catch(() => {});
