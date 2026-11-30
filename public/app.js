import { LANGUAGES, SCENARIOS } from './scenario.js';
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
const role = { therapist: 'Therapist', parent: 'Parent' };
const defaultPair = { therapist: 'en-IN', parent: 'ta-IN' };
const visitLanguages = ['en-IN', 'hi-IN', 'ta-IN', 'kn-IN'];
const captureMessages = {
  recording_short: 'recordingShort',
  microphone_no_signal: 'micNoSignal',
  microphone_interrupted: 'micInterrupted',
  microphone_unavailable: 'micUnavailable',
  recording_distorted: 'recordingDistorted',
};
let scenario = SCENARIOS.find((item) => item.id === 'tamil') ?? SCENARIOS[0];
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
let index = 0;
let draft = null;
let recovered = new Set();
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

async function speak(text, language, url, voice = mode === 'live' ? speechProvider : 'local',
  isTranslation = false, stream = false) {
  if (recorder || busy) return;
  const unlock = enableSound();
  const current = beginAudio();
  const { signal } = current;
  const name = languageName(language);
  const summaryStatus = screen === 'review' ? $('review-status') : null;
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
      message(mode === 'live' ? '' : `${name} translation played. Tap Replay to listen again.`);
    }
    if (summaryStatus && playback === current) summaryStatus.textContent = '';
    return playback === current;
  } catch (error) {
    if (playback === current && !signal.aborted) {
      if (screen === 'review' && $('review-status')) {
        $('review-status').lang = 'en';
        $('review-status').textContent = error.message;
      } else if (isTranslation && mode === 'live') {
        message(visitCopy(language).replayOrReply, true, language);
      } else {
        message(isTranslation ? `${name} audio did not play. ${error.message} Tap Replay to retry.` : error.message, true);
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
  const completed = await speak(turn.translation, turn.targetLang, turn.audio?.translation, undefined, true, stream);
  if (completed && handoff?.turn === turn && !handoff.ready) {
    handoff.ready = true;
    renderControls();
  }
  return completed;
}

function stopAudio() {
  haltAudio();
  if (screen === 'review' && $('review-status')) $('review-status').textContent = '';
  if (feedback?.text.startsWith('Playing the ') || feedback?.text.includes(' Preparing ')) {
    message('Playback stopped. Tap Replay to listen again.');
  }
  renderControls();
}

function displayLanguages() {
  $('scenario-picker').value = scenario.id;
  $('scenario-picker').disabled = mode !== 'demo';
  $('scenario-control').hidden = mode !== 'demo';
  $('mode-badge').hidden = mode === 'ready';
  $('mode-badge').lastChild.textContent = mode === 'demo' ? ' Practice visit' : ' Live visit';
}

function renderLog(scroll = false) {
  const log = $('conversation-log');
  log.replaceChildren();
  if (!turns.length) {
    log.append(element('p', 'empty-state', mode === 'demo'
      ? 'This practice visit uses fictional speech. Tap Therapist speaks to begin.'
      : 'Confirmed translations will appear here.'));
  }
  for (const [position, turn] of turns.entries()) {
    const card = element('article', `turn ${turn.speaker}`);
    card.id = `turn-${position}`;
    const heading = element('h3', '', mode === 'live' ? roleLabel(turn.speaker) : role[turn.speaker]);
    heading.lang = mode === 'live' ? turn.sourceLang : 'en';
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
    const replay = button(mode === 'live' ? visitCopy(turn.targetLang).replay : 'Replay translation',
      () => speakTranslation(turn), { variant: 'ghost' });
    replay.lang = mode === 'live' ? turn.targetLang : 'en';
    card.append(replay);
    if (turn.recording) {
      card.append(button('Replay original', () => speak(turn.source, turn.sourceLang, turn.recording), { variant: 'ghost' }));
    }
    if (mode === 'live') card.append(button('Edit turn', () => startCorrection(turn, position), { variant: 'ghost' }));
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
  const localized = mode === 'live';
  panel.lang = localized ? sourceLang : 'en';
  const body = element('p', '', draft.text || 'No transcript yet.');
  body.lang = sourceLang;
  body.dir = 'auto';
  const heading = draft.editing ? (draft.text ? copy.editTranscript : copy.sayOrType) : copy.confirmPrompt;
  panel.append(element('h3', '', localized ? heading : `${role[draft.speaker]} · Is that what you meant?`));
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
    if (localized) panel.append(element('p', 'edit-hint', copy.editDictationHint));
    panel.append(area);
    if (dictating) {
      const recording = element('div', 'edit-dictation');
      const caption = element('div', '', recorder.paused ? copy.recordingPaused : copy.listening);
      const controls = element('div', 'record-actions');
      appendRecordingControls(caption, controls, copy);
      recording.append(caption, controls);
      panel.append(recording);
    }
    const save = button(localized ? copy.saveCorrection : 'Save edit', () => {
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
    if (localized && !dictating) {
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
    actions.append(button(localized ? copy.cancel : 'Cancel', () => {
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
    actions.append(button(localized ? copy.confirm : 'Yes, confirm', confirmTurn, { variant: 'primary', disabled: busy || !draft.text }));
    actions.append(button(localized ? copy.edit : draft.bad ? 'Edit the age' : 'Edit', changeDraft, { disabled: busy }));
    if (draft.recording) actions.append(button(copy.replayRecording,
      () => speak(draft.text, sourceLang, draft.recording), { variant: 'ghost' }));
    actions.append(button(localized ? copy.repeat : 'Say it again', repeatDraft, { variant: 'ghost', disabled: busy }));
  }
  panel.append(actions);
  updateRecordingClock();
}

function recordAction(glyph, label, action, { disabled = false, emphasis = '', accessibleLabel = label } = {}) {
  const node = button(label, action, { variant: `record-action ${emphasis}`, disabled });
  node.setAttribute('aria-label', accessibleLabel);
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
  const fixture = scenario.turns[index];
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
    : mode === 'demo' && !fixture ? 'Conversation complete'
    : mode === 'demo' ? `${role[fixture.speaker]}’s turn` : 'Tap the mic to start speaking. Tap Stop when you finish.';
  for (const speaker of Object.keys(role)) {
    const copy = copyFor(speaker);
    const label = mode === 'live' ? roleLabel(speaker) : role[speaker];
    const active = recordingSpeaker === speaker && !recorder.editTarget;
    const next = nextSpeaker === speaker;
    const item = element('section', ['mic', speaker, next && 'next-speaker', active && 'recording',
      active && recorder.paused && 'paused'].filter(Boolean).join(' '));
    item.lang = mode === 'live' ? languages[speaker] : 'en';
    item.setAttribute('aria-label', label);
    const lang = languageInfo(languages[speaker]);
    const caption = element('div', 'mic-caption');
    if (next) caption.append(element('span', 'handoff-label', copy.yourTurn));
    caption.append(element('strong', '', label));
    const actions = element('div', 'record-actions');
    if (active) {
      appendRecordingControls(caption, actions, copy);
    } else {
      caption.append(element('small', '', next ? copy.tapMicToReply : mode === 'live' ? lang.native : lang.name));
      const disabled = busy || playing || Boolean(recorder) || Boolean(draft)
        || (mode === 'demo' && fixture?.speaker !== speaker);
      actions.append(recordAction('mic', mode === 'demo' ? 'Start recording' : copy.startRecording,
        () => mode === 'demo' ? demoCapture() : startRecording(speaker), {
          disabled,
          emphasis: 'record-start',
          accessibleLabel: mode === 'demo' ? `${role[speaker]} speaks` : copy.startRecording,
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
    for (const speaker of Object.keys(role)) {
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
  const listen = $('play-summary');
  if (listen) listen.disabled = playing;
  for (const action of document.querySelectorAll('.summary-mics button')) action.disabled = playing;
}

function demoCapture() {
  if (draft || busy || playing) return;
  const fixture = scenario.turns[index];
  if (!fixture) return;
  if (fixture.noise && !recovered.has(index)) {
    recovered.add(index);
    message('I couldn’t hear clearly. Move closer and speak one at a time. Try the parent’s microphone again.', true);
    const language = languages[fixture.speaker];
    const retryPrompt = language === 'hi-IN' ? 'आवाज़ साफ़ नहीं आई। पास आकर फिर से बोलिए।'
      : 'குரல் தெளிவாகக் கேட்கவில்லை. அருகில் வந்து மீண்டும் பேசுங்கள்.';
    speak(retryPrompt, language, scenario.audio?.noise);
    return;
  }
  const bad = Boolean(fixture.misheard && !recovered.has(index));
  draft = { speaker: fixture.speaker, text: bad ? fixture.misheard : fixture.source, fixture, bad };
  message(bad ? 'Demo: the transcript got the age wrong. Correct it before sending.' : 'Review what the app heard.');
  renderDraft();
  speak(draft.text, languages[draft.speaker], bad ? fixture.audio?.misheard : fixture.audio?.source);
}

function changeDraft() {
  if (!draft || busy || recorder) return;
  haltAudio();
  if (mode === 'demo') {
    recovered.add(index);
    draft.text = draft.fixture.source;
    draft.bad = false;
    message('Age corrected. Check the updated transcript before sending.');
    speak(draft.text, languages[draft.speaker], draft.fixture.audio?.source);
  } else {
    draft.editing = true;
    renderControls();
  }
  renderDraft();
}

function releaseRecording(url) {
  if (url) URL.revokeObjectURL(url);
}

function repeatDraft() {
  if (!draft || busy || recorder) return;
  haltAudio();
  if (mode === 'live') return startRecording(draft.speaker, { repeatTarget: draft });
  releaseRecording(draft.recording);
  draft = null;
  renderDraft();
  demoCapture();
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
  if (current.bad) {
    message('This sample has a misheard age. Use Edit the age before sending.', true);
    renderControls();
    return;
  }
  busy = true;
  message('Preparing the translation…');
  renderControls();
  renderDraft();
  const sourceLang = languages[current.speaker];
  const targetLang = languages[opposite(current.speaker)];
  try {
    const translation = mode === 'demo' ? current.fixture.translation : await translateText(current.text, sourceLang, targetLang);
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
      audio: current.fixture?.audio,
    };
    if (current.originalIndex != null) {
      if (previous?.recording !== turn.recording) releaseRecording(previous?.recording);
      turns[current.originalIndex] = turn;
    } else {
      turns.push(turn);
    }
    if (mode === 'demo') index++;
    if (mode === 'live') handoff = { turn, ready: false };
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

const summaryLabels = { family: 'summaryFamily', clinician: 'summaryClinician', questions: 'summaryQuestions' };

function summaryIn(language) {
  return finalReview ? buildDetailedVisitSummary(turns, language) : buildConversationSummary(turns, language);
}

function patientReadback() {
  const { sections } = summaryIn(languages.parent);
  const copy = copyFor('parent');
  const headings = { family: copy.summarySpokenFamily, clinician: copy.summarySpokenClinician, questions: `${copy.summaryQuestions}.` };
  const content = sections.filter(({ key }) => finalReview || key !== 'questions').flatMap(({ key, items }) => [
    headings[key],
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
  const labels = Object.fromEntries(Object.entries(summaryLabels).map(([section, key]) => [section, copy[key]]));
  const heading = mode === 'demo' ? `${title}\nFictional practice visit` : title;
  return { title, text: formatVisitSummary({ title: heading, sections, labels }) };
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
  showScreen('conversation');
  const card = $(`turn-${position}`);
  if (card) {
    card.tabIndex = -1;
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
  const title = element('h2', '', finalReview ? 'Detailed visit summary' : 'Conversation summary');
  title.id = 'review-title';
  title.tabIndex = -1;
  view.replaceChildren(title);
  const finish = finalReview ? button('Finish and clear visit', confirmClearVisit, { variant: 'ghost' }) : null;
  if (!turns.length) {
    view.append(element('p', 'mini', 'Confirm a turn in the conversation to start the summary.'),
      button('Back to conversation', () => showScreen('conversation'), { variant: 'primary' }));
    if (finish) view.append(finish);
    return;
  }
  const { sections, omittedCount } = summaryIn(languages.therapist);
  view.append(element('p', 'mini', sections.length
    ? 'Built from both speakers’ confirmed turns. Review it together before approving.'
    : 'Confirm a short turn with visit details to include it in the summary.'));
  const readback = patientReadback();
  if (readback) {
    const parent = copyFor('parent');
    const audioActions = element('div', 'action-row');
    const play = button(`${parent.summaryListen} · ${languageInfo(languages.parent).native}`,
      () => presentSummary(readback), { variant: 'primary' });
    play.id = 'play-summary';
    play.lang = languages.parent;
    const stop = button(parent.stopAudio, stopAudio, { variant: 'ghost' });
    stop.id = 'stop-summary';
    stop.lang = languages.parent;
    stop.hidden = true;
    audioActions.append(play, stop);
    const preview = element('p', 'summary-preview', readback);
    preview.id = 'summary-preview';
    preview.lang = languages.parent;
    preview.hidden = !parentSummaryVisible;
    const status = element('p', 'mini summary-status');
    status.id = 'review-status';
    status.setAttribute('role', 'status');
    view.append(audioActions, status, preview);
  }
  for (const { key, items } of sections) {
    const collapsible = key === 'questions' && !finalReview;
    const block = element(collapsible ? 'details' : 'section', 'summary-section');
    const label = element(collapsible ? 'summary' : 'h3', '', copyFor('therapist')[summaryLabels[key]]);
    label.lang = languages.therapist;
    const list = element('ul', 'summary-items');
    for (const { text, position, lang } of items) {
      const item = element('li');
      const excerpt = element('p', '', text);
      excerpt.lang = lang;
      item.append(excerpt, button(`View source turn ${position + 1}`, () => openSource(position), { variant: 'ghost' }));
      list.append(item);
    }
    block.append(label, list);
    view.append(block);
  }
  const hasExcerpts = sections.some(({ items }) => items.some(({ excerpt }) => excerpt));
  if ((omittedCount || hasExcerpts) && sections.length) {
    view.append(element('p', 'mini summary-omissions', hasExcerpts
      ? 'Long turns are shown as excerpts. Open Conversation for the full exchange.'
      : 'Open Conversation to review the full exchange.'));
  }
  if (mode === 'live') {
    const mics = element('div', 'action-row summary-mics');
    if (draft) {
      if (finalReview) view.append(element('p', 'mini', 'An unconfirmed turn is still open.'));
      mics.append(button('Return to unconfirmed turn', () => showScreen('conversation')));
    } else {
      for (const speaker of Object.keys(role)) {
        const copy = copyFor(speaker);
        const voice = button(`${copy.summaryAdd} · ${roleLabel(speaker)}`, () => addToSummary(speaker));
        voice.lang = languages[speaker];
        mics.append(voice);
      }
    }
    view.append(mics);
    if (sections.length && !draft) {
      view.append(element('p', 'mini', 'To fix a detail, open its source turn and choose Edit turn.'));
    }
  }
  if (!sections.length) {
    if (finish) view.append(finish);
    return;
  }
  const actions = element('div', 'action-row summary-save');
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
    approve.textContent = 'Summary approved';
    approve.disabled = true;
    download.disabled = false;
    if (share) share.disabled = false;
  }, { variant: 'primary', disabled: approved });
  actions.append(approve);
  if (share) actions.append(share);
  actions.append(download);
  if (finish) actions.append(finish);
  view.append(actions);
  if (share) view.append(shareStatus, fallback);
}

function showScreen(next) {
  if (busy || recorder) return;
  haltAudio();
  if (next === 'review') summarySpeaker = null;
  screen = next;
  $('visit-start').hidden = mode !== 'ready';
  $('workspace-header').hidden = mode === 'ready';
  $('conversation-screen').hidden = mode === 'ready' || screen !== 'conversation';
  $('review-screen').hidden = mode === 'ready' || screen !== 'review';
  $('end-session').hidden = finalReview && screen === 'review';
  for (const name of ['conversation', 'review']) {
    $(`${name}-tab`).classList.toggle('active', screen === name);
    $(`${name}-tab`).setAttribute('aria-pressed', String(screen === name));
  }
  if (screen === 'review') renderReview();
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
  index = 0;
  recovered = new Set();
  message('');
  voiceSetupMessage('');
  $('review-screen').replaceChildren();
  showScreen('conversation');
  displayLanguages();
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
  $('config-status').textContent = config.live || browserVoice ? ''
    : 'Open CareBridge in desktop Chrome or connect the clinic voice service to start a live visit.';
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
  $('visit-readiness').textContent = liveAvailable() ? ''
    : 'For a live visit, use desktop Chrome or connect a clinic voice service.';
}

for (const item of SCENARIOS) {
  const option = element('option', '', item.name);
  option.value = item.id;
  $('scenario-picker').append(option);
}

$('scenario-picker').addEventListener('change', () => {
  const choice = SCENARIOS.find((item) => item.id === $('scenario-picker').value);
  if (!choice || (turns.length && !confirm('Switching scenarios clears the current conversation. Continue?'))) {
    $('scenario-picker').value = scenario.id;
    return;
  }
  scenario = choice;
  languages = { therapist: scenario.therapistLang, parent: scenario.parentLang };
  reset();
});

$('start-visit').addEventListener('click', () => {
  $('consent').checked = false;
  updateSettings();
  $('setup-dialog').showModal();
});
$('start-demo').addEventListener('click', () => {
  mode = 'demo';
  provider = '';
  languages = { therapist: scenario.therapistLang, parent: scenario.parentLang };
  reset();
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
