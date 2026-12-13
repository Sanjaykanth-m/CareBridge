// Pre-flight check: microphone, speaker and connection, before a visit starts.
// Passes quietly in about a second when all is well; otherwise shows a friendly
// fix-it card with steps for this browser and re-checks on its own.

const SPEAKER_KEY = 'carebridge-speaker-ok';

const ICONS = { mic: '🎙', speaker: '🔊', net: '🌐' };
const LABELS = { mic: 'Microphone', speaker: 'Speaker', net: 'Connection' };

function browser() {
  const ua = navigator.userAgent;
  const ios = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const android = /Android/.test(ua);
  if (/Edg\//.test(ua)) return { name: 'Edge', ios, android };
  if (/Firefox\//.test(ua)) return { name: 'Firefox', ios, android };
  if (/CriOS|Chrome\//.test(ua)) return { name: 'Chrome', ios, android };
  if (/Safari\//.test(ua)) return { name: 'Safari', ios, android };
  return { name: 'your browser', ios, android };
}

function fixSteps(kind) {
  const b = browser();
  if (kind === 'insecure') {
    return ['Browsers only allow the microphone on a secure address.', 'Open CareBridge from its https:// link (or localhost on this computer).'];
  }
  if (kind === 'missing') {
    return ['Plug in a headset or microphone, or turn on the built-in one.', 'On a Mac: System Settings → Sound → Input, and pick a microphone.', 'Then tap Try again.'];
  }
  if (kind === 'busy') {
    return ['Another app is using the microphone (Zoom, Teams, Meet, a recorder…).', 'Close that call or app.', 'Then tap Try again.'];
  }
  if (kind === 'os') {
    return ['Your computer is blocking the browser from the microphone.', `Mac: System Settings → Privacy & Security → Microphone → turn on ${b.name}.`, 'Windows: Settings → Privacy → Microphone → allow desktop apps.', `Then restart ${b.name}.`];
  }
  if (b.ios) {
    return b.name === 'Safari'
      ? ['Tap the “aA” icon in the address bar → Website Settings.', 'Set Microphone to Allow.', 'Tap Try again.']
      : ['Open iPhone Settings → ' + b.name + ' → turn on Microphone.', 'Come back here and tap Try again.'];
  }
  if (b.android) {
    return ['Tap the 🔒 icon next to the address → Permissions.', 'Turn on Microphone.', 'Tap Try again.'];
  }
  if (b.name === 'Safari') {
    return ['In the menu bar: Safari → Settings for This Website…', 'Set Microphone to Allow.', 'Tap Try again.'];
  }
  if (b.name === 'Firefox') {
    return ['Click the 🎙 or 🔒 icon at the left of the address bar.', 'Remove “Blocked temporarily” next to Microphone.', 'Tap Try again and choose Allow.'];
  }
  return [
    'Click the 🔒 (or ⚙) icon at the left of the address bar.',
    'Find Microphone and switch it to Allow.',
    'The page will continue on its own. If not, tap Try again.',
  ];
}

const TITLES = {
  blocked: 'Saathi needs your microphone to listen',
  insecure: 'The microphone is not available on this address',
  missing: 'No microphone found',
  busy: 'The microphone is busy',
  os: 'Your computer is blocking the microphone',
  net: 'Can’t reach the voice service',
  lost: 'The microphone was turned off',
};

function build() {
  let root = document.getElementById('preflight');
  if (root) return root;
  root = document.createElement('div');
  root.id = 'preflight';
  root.className = 'preflight';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-labelledby', 'pf-title');
  root.innerHTML = `
    <div class="pf-card">
      <div class="pf-check">
        <p class="pf-eyebrow">Quick check</p>
        <h2 id="pf-title">Getting Saathi ready…</h2>
        <ul class="pf-list">
          ${['mic', 'speaker', 'net'].map((key) => `
            <li class="pf-row" data-key="${key}" data-state="wait">
              <span class="pf-icon" aria-hidden="true">${ICONS[key]}</span>
              <span class="pf-label">${LABELS[key]}<small></small></span>
              <span class="pf-meter" aria-hidden="true"><i></i></span>
              <span class="pf-mark" aria-hidden="true"></span>
            </li>`).join('')}
        </ul>
        <div class="pf-ask" hidden>
          <p>Did you hear a soft chime?</p>
          <div class="pf-ask-buttons">
            <button type="button" class="pf-yes">Yes, I heard it</button>
            <button type="button" class="pf-replay">Play again</button>
          </div>
          <p class="pf-tip">Can’t hear it? Turn up the volume or check your headphones.</p>
        </div>
        <p class="pf-allow" hidden>Your browser is asking. Tap <b>Allow</b> to let Saathi hear you.</p>
      </div>
      <div class="pf-fix" hidden>
        <div class="pf-fix-art" aria-hidden="true"><span>🎙</span></div>
        <h2 class="pf-fix-title"></h2>
        <ol class="pf-steps"></ol>
        <div class="pf-fix-buttons">
          <button type="button" class="pf-retry">Try again</button>
          <button type="button" class="pf-cancel">Not now</button>
        </div>
        <p class="pf-watch">We’ll continue automatically once it’s allowed.</p>
      </div>
    </div>`;
  document.body.append(root);
  return root;
}

function row(root, key) { return root.querySelector(`.pf-row[data-key="${key}"]`); }
function setRow(root, key, state, note = '') {
  const item = row(root, key);
  item.dataset.state = state;
  item.querySelector('small').textContent = note;
}

function micError(error) {
  const name = error?.name || '';
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) return 'insecure';
  if (name === 'NotFoundError' || name === 'OverconstrainedError' || name === 'DevicesNotFoundError') return 'missing';
  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') return 'busy';
  if (name === 'NotAllowedError' && /system|denied by system/i.test(error?.message || '')) return 'os';
  return 'blocked';
}

async function micPermission() {
  try { return (await navigator.permissions.query({ name: 'microphone' })); } catch { return null; }
}

function chime() {
  try {
    const context = new AudioContext();
    const now = context.currentTime;
    [660, 880].forEach((frequency, index) => {
      const osc = context.createOscillator();
      const gain = context.createGain();
      osc.type = 'sine';
      osc.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, now + index * 0.18);
      gain.gain.exponentialRampToValueAtTime(0.25, now + index * 0.18 + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + index * 0.18 + 0.5);
      osc.connect(gain).connect(context.destination);
      osc.start(now + index * 0.18);
      osc.stop(now + index * 0.18 + 0.55);
    });
    setTimeout(() => context.close().catch(() => {}), 1200);
  } catch { /* no audio: the user can still confirm */ }
}

// Shows the live input level for a moment, so the user sees the mic hears them.
async function showLevel(root, stream, ms) {
  const meter = row(root, 'mic').querySelector('.pf-meter i');
  let context;
  try {
    context = new AudioContext();
    const analyser = context.createAnalyser();
    analyser.fftSize = 512;
    context.createMediaStreamSource(stream).connect(analyser);
    const data = new Float32Array(analyser.fftSize);
    const end = performance.now() + ms;
    const levels = [];
    while (performance.now() < end) {
      analyser.getFloatTimeDomainData(data);
      let sum = 0;
      for (const value of data) sum += value * value;
      levels.push(Math.sqrt(sum / data.length));
      meter.style.transform = `scaleX(${Math.min(1, Math.sqrt(sum / data.length) * 14).toFixed(3)})`;
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    // Room noise: the quiet moments (20th percentile), not the speech.
    levels.sort((a, b) => a - b);
    const ambient = levels[Math.floor(levels.length * 0.2)] || 0;
    sessionStorage.setItem(NOISE_KEY, String(ambient));
    return ambient;
  } catch { /* level is a nicety only */ } finally {
    meter.style.transform = '';
    context?.close().catch(() => {});
  }
  return null;
}

// Rough room-noise bands for the raw microphone (before noise suppression).
export const NOISE_KEY = 'carebridge-noise';
export function roomNoise() {
  const value = Number(sessionStorage.getItem(NOISE_KEY));
  return Number.isFinite(value) && value > 0 ? value : null;
}

function showFix(root, kind, onRetry, onCancel) {
  root.querySelector('.pf-check').hidden = true;
  const fix = root.querySelector('.pf-fix');
  fix.hidden = false;
  fix.dataset.kind = kind;
  root.querySelector('.pf-fix-art span').textContent = kind === 'net' ? '🌐' : '🎙';
  root.querySelector('.pf-fix-title').textContent = TITLES[kind];
  const steps = kind === 'net'
    ? ['Check that this device is online (Wi-Fi or hotspot).', 'Tap Try again.']
    : kind === 'lost' ? fixSteps('blocked') : fixSteps(kind);
  root.querySelector('.pf-steps').replaceChildren(...steps.map((text) => Object.assign(document.createElement('li'), { textContent: text })));
  root.querySelector('.pf-watch').hidden = kind !== 'blocked' && kind !== 'lost';
  root.querySelector('.pf-retry').onclick = onRetry;
  root.querySelector('.pf-cancel').onclick = onCancel;
  root.querySelector('.pf-retry').focus();
}

function close(root) {
  root.classList.remove('open');
  root.classList.add('closing');
  setTimeout(() => root.remove(), 320);
}

// Resolves true when everything is ready, false if the user chose "Not now".
export function preflight() {
  const root = build();
  requestAnimationFrame(() => root.classList.add('open'));

  return new Promise((resolve) => {
    let watcher = null;
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      if (watcher) watcher.onchange = null;
      close(root);
      resolve(ok);
    };

    const run = async () => {
      root.querySelector('.pf-fix').hidden = true;
      root.querySelector('.pf-check').hidden = false;
      root.querySelector('.pf-ask').hidden = true;
      ['mic', 'speaker', 'net'].forEach((key) => setRow(root, key, 'wait'));
      root.querySelector('#pf-title').textContent = 'Getting Saathi ready…';

      // Connection, in parallel with the microphone.
      setRow(root, 'net', 'busy');
      const net = fetch('/api/config', { cache: 'no-store', signal: AbortSignal.timeout?.(8000) })
        .then((response) => response.ok).catch(() => false);

      // Microphone.
      setRow(root, 'mic', 'busy');
      const permission = await micPermission();
      if (permission?.state === 'denied') {
        setRow(root, 'mic', 'bad', 'Blocked');
        return fail('blocked', permission);
      }
      const askTimer = setTimeout(() => { root.querySelector('.pf-allow').hidden = false; }, 350);
      let stream;
      try {
        if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) throw new Error('insecure');
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch (error) {
        clearTimeout(askTimer);
        root.querySelector('.pf-allow').hidden = true;
        setRow(root, 'mic', 'bad', 'Not available');
        return fail(micError(error), await micPermission());
      }
      clearTimeout(askTimer);
      root.querySelector('.pf-allow').hidden = true;
      setRow(root, 'mic', 'busy', 'Listening to the room…');
      const ambient = await showLevel(root, stream, 900);
      stream.getTracks().forEach((track) => track.stop());
      // A loud room does not stop the visit: Saathi adapts, and says how to help.
      if (ambient != null && ambient > 0.03) setRow(root, 'mic', 'ok', 'Noisy room: move closer or use a headset');
      else setRow(root, 'mic', 'ok', 'Allowed');

      // Connection result.
      if (!(await net)) {
        setRow(root, 'net', 'bad', 'Offline');
        return fail('net');
      }
      setRow(root, 'net', 'ok', 'Online');

      // Speaker: asked once per device, remembered after that.
      if (localStorage.getItem(SPEAKER_KEY)) {
        setRow(root, 'speaker', 'ok', 'Ready');
      } else {
        setRow(root, 'speaker', 'busy', 'Listen…');
        chime();
        const ask = root.querySelector('.pf-ask');
        ask.hidden = false;
        root.querySelector('.pf-replay').onclick = () => chime();
        await new Promise((next) => { root.querySelector('.pf-yes').onclick = next; root.querySelector('.pf-yes').focus(); });
        ask.hidden = true;
        localStorage.setItem(SPEAKER_KEY, '1');
        setRow(root, 'speaker', 'ok', 'Working');
      }

      root.querySelector('#pf-title').textContent = 'All set';
      root.classList.add('all-ok');
      setTimeout(() => finish(true), 450);
    };

    const fail = (kind, permission) => {
      root.classList.remove('all-ok');
      showFix(root, kind, () => run(), () => finish(false));
      // When the user flips the permission to Allow, continue on our own.
      if (permission && 'onchange' in permission) {
        watcher = permission;
        permission.onchange = () => { if (permission.state !== 'denied') run(); };
      }
    };

    run();
  });
}

// Mid-visit: the microphone was switched off. Shows the same help; resolves when fixed.
export function micLost() {
  const root = build();
  requestAnimationFrame(() => root.classList.add('open'));
  return new Promise((resolve) => {
    const retry = async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach((track) => track.stop());
        close(root);
        resolve(true);
      } catch (error) {
        showFix(root, micError(error) === 'blocked' ? 'lost' : micError(error), retry, () => { close(root); resolve(false); });
      }
    };
    showFix(root, 'lost', retry, () => { close(root); resolve(false); });
  });
}
