// Small guards that keep a live visit going when real life gets in the way:
// an unexpected error never leaves a blank or frozen screen, a double tap
// never sends twice, audio wakes up again after a tab switch or phone lock,
// and the screen stays on during a visit.

const contexts = new Set();

// Remember every AudioContext the page makes, so all can be resumed later.
(() => {
  const Native = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (!Native || Native.__tracked) return;
  class Tracked extends Native {
    constructor(...args) {
      super(...args);
      contexts.add(this);
      this.addEventListener?.('statechange', () => { if (this.state === 'closed') contexts.delete(this); });
    }
  }
  Tracked.__tracked = true;
  globalThis.AudioContext = Tracked;
  if (globalThis.webkitAudioContext) globalThis.webkitAudioContext = Tracked;
})();

export function resumeAudio() {
  for (const context of contexts) {
    if (context.state === 'suspended' || context.state === 'interrupted') context.resume().catch(() => {});
  }
}

let wakeLock = null;
let wantAwake = false;
export async function keepAwake(on) {
  wantAwake = on;
  try {
    if (on && !wakeLock && navigator.wakeLock && document.visibilityState === 'visible') {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } else if (!on && wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch { /* not supported or not allowed: the screen may dim, nothing breaks */ }
}

function toast(onContinue) {
  let box = document.getElementById('app-error');
  if (!box) {
    box = document.createElement('div');
    box.id = 'app-error';
    box.className = 'app-error';
    box.setAttribute('role', 'alert');
    box.innerHTML = '<span>Something went wrong, but your visit is safe.</span><button type="button">Continue</button>';
    document.body.append(box);
    box.querySelector('button').addEventListener('click', () => { box.hidden = true; onContinue?.(); });
  }
  box.hidden = false;
}

export function initResilience({ onContinue, onError } = {}) {
  // 1. Any uncaught error: a calm message with a way forward, never a dead screen.
  let last = 0;
  const handle = (error) => {
    const message = String(error?.message || error || '');
    if (error?.name === 'AbortError' || /ResizeObserver loop/.test(message)) return;
    onError?.(message);
    if (Date.now() - last < 1500) return; // one message for a burst of errors
    last = Date.now();
    toast(onContinue);
  };
  addEventListener('error', (event) => handle(event.error || event.message));
  addEventListener('unhandledrejection', (event) => handle(event.reason));

  // 2. Double taps: the second tap on the same button within 0.6 s is ignored.
  const lastTap = new WeakMap();
  document.addEventListener('click', (event) => {
    const button = event.target.closest?.('button');
    if (!button || button.dataset.repeat !== undefined) return;
    const now = performance.now();
    if (now - (lastTap.get(button) || 0) < 600) {
      event.stopImmediatePropagation();
      event.preventDefault();
      return;
    }
    lastTap.set(button, now);
  }, true);

  // 3. Audio and screen after a tab switch, a phone lock or a call.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    resumeAudio();
    if (wantAwake) keepAwake(true);
  });
  addEventListener('pageshow', resumeAudio);
  // iOS Safari unlocks audio only inside a tap: every tap is a chance to resume.
  document.addEventListener('pointerdown', resumeAudio, { capture: true, passive: true });
}
