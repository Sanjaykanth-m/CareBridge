// Motion for the Saathi landing page, built on GSAP (public/vendor/gsap.min.js).
// - Greetings in 11 Indian languages orbit the orb on a tilted 3D ellipse:
//   front words are large and sharp, back words small, faded and behind the orb.
// - A line-art rangoli turns slowly behind the orb.
// - The headline rises word by word out of a blur; the Start button is magnetic.
// - launch() plays the hand-off from the landing page to the live screen.
// Everything degrades to a static page when GSAP is missing or the user prefers
// reduced motion, and the intro never leaves content hidden.

const gsap = window.gsap;
const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const animate = Boolean(gsap) && !reduced;
const SVG = 'http://www.w3.org/2000/svg';

// Smooth scrolling on the landing page (Lenis). The live screen turns it off.
if (!reduced && window.Lenis) {
  window.__lenis = new window.Lenis({ autoRaf: true, lerp: 0.1 });
}

function svgEl(name, attrs) {
  const el = document.createElementNS(SVG, name);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
  return el;
}

// Rangoli / kolam-style mandala: petals, a dotted ring and two circles.
function drawRangoli(svg) {
  const g = svgEl('g', { fill: 'none', 'stroke-width': '1.4', 'stroke-linecap': 'round' });
  g.append(svgEl('circle', { r: 46, stroke: '#135b4a' }));
  for (let i = 0; i < 12; i++) {
    g.append(svgEl('path', { d: 'M0,-52 C24,-74 24,-98 0,-120 C-24,-98 -24,-74 0,-52Z', stroke: '#d9730d', transform: `rotate(${i * 30})` }));
    g.append(svgEl('circle', { cx: 0, cy: -86, r: 3, fill: '#d9730d', stroke: 'none', transform: `rotate(${i * 30})` }));
  }
  for (let i = 0; i < 24; i++) {
    g.append(svgEl('path', { d: 'M0,-128 C10,-137 10,-148 0,-158 C-10,-148 -10,-137 0,-128Z', stroke: '#138808', transform: `rotate(${i * 15 + 7.5})` }));
  }
  g.append(svgEl('circle', { r: 166, stroke: '#135b4a', 'stroke-dasharray': '2 7' }));
  for (let i = 0; i < 36; i++) {
    g.append(svgEl('circle', { cx: 0, cy: -182, r: 2.2, fill: i % 2 ? '#138808' : '#d9730d', stroke: 'none', transform: `rotate(${i * 10})` }));
  }
  g.append(svgEl('circle', { r: 194, stroke: '#135b4a', 'stroke-opacity': '.6' }));
  svg.append(g);
}

// Split the headline into words so they can rise one by one.
function splitWords(heading) {
  const words = [];
  for (const node of [...heading.childNodes]) {
    if (node.nodeType === Node.TEXT_NODE) {
      const fragment = document.createDocumentFragment();
      for (const part of node.textContent.split(/(\s+)/)) {
        if (!part) continue;
        if (/^\s+$/.test(part)) { fragment.append(part); continue; }
        const span = document.createElement('span');
        span.className = 'word';
        span.textContent = part;
        fragment.append(span);
        words.push(span);
      }
      node.replaceWith(fragment);
    } else if (node.nodeType === Node.ELEMENT_NODE && node.tagName !== 'BR') {
      node.classList.add('word');
      words.push(node);
    }
  }
  return words;
}

// Orbit layout: a flatter ring on wide screens, a rounder one on phones.
function createOrbit(stage, list) {
  const items = [...list.children];
  const state = { angle: 0, speed: 1, spin: 0, dragging: false, rings: [] };

  function layout() {
    const width = stage.clientWidth;
    const narrow = width < 560;
    const rx = narrow ? width / 2 - 36 : Math.min(width / 2 - 70, 330);
    state.rings = [{ items, rx, ry: rx * (narrow ? 0.5 : 0.3), dir: 1, tilt: narrow ? -4 : -7 }];
  }

  function render() {
    for (const ring of state.rings) {
      const tilt = ring.tilt * Math.PI / 180;
      ring.items.forEach((item, index) => {
        const a = state.angle * ring.dir + (index / ring.items.length) * Math.PI * 2;
        const x0 = Math.cos(a) * ring.rx;
        const y0 = Math.sin(a) * ring.ry;
        const x = x0 * Math.cos(tilt) - y0 * Math.sin(tilt);
        const y = x0 * Math.sin(tilt) + y0 * Math.cos(tilt);
        const depth = (Math.sin(a) + 1) / 2; // 0 = back, 1 = front
        item.style.transform = `translate(-50%, -50%) translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) scale(${(0.66 + depth * 0.46).toFixed(3)})`;
        item.style.opacity = (0.18 + depth * 0.82).toFixed(3);
        item.style.filter = depth < 0.45 ? `blur(${((0.45 - depth) * 4).toFixed(2)}px)` : 'none';
        item.style.zIndex = String(Math.round(depth * 20));
        item.classList.toggle('front', depth > 0.93);
      });
    }
  }

  layout();
  render();
  window.addEventListener('resize', () => { layout(); render(); });
  return { state, render, items };
}

// Drag the orbit left or right to spin it; a flick keeps spinning and eases
// back to the normal speed. Vertical swipes still scroll the page (pan-y).
function enableDrag(stage, orbit) {
  const o = orbit.state;
  let lastX = 0;
  let lastT = 0;
  let velocity = 0;
  let pointerId = null;
  const toAngle = (dx) => -dx / Math.max(80, o.rings[0]?.rx || 200);

  stage.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    pointerId = event.pointerId;
    try { stage.setPointerCapture(pointerId); } catch { /* synthetic or already released */ }
    o.dragging = true;
    o.spin = 0;
    velocity = 0;
    lastX = event.clientX;
    lastT = performance.now();
    stage.classList.add('dragging');
    event.preventDefault();
  });
  stage.addEventListener('pointermove', (event) => {
    if (!o.dragging || event.pointerId !== pointerId) return;
    const now = performance.now();
    const delta = toAngle(event.clientX - lastX);
    o.angle += delta;
    const dt = Math.max(1, now - lastT) / 1000;
    velocity = velocity * 0.6 + (delta / dt) * 0.4;
    lastX = event.clientX;
    lastT = now;
    orbit.render();
  });
  const release = (event) => {
    if (!o.dragging || event.pointerId !== pointerId) return;
    o.dragging = false;
    pointerId = null;
    stage.classList.remove('dragging');
    // Only keep momentum if the pointer was still moving when released.
    const idle = performance.now() - lastT > 90;
    o.spin = animate && !idle ? Math.max(-6, Math.min(6, velocity)) : 0;
  };
  stage.addEventListener('pointerup', release);
  stage.addEventListener('pointercancel', release);
}

let orbit = null;
let introTimeline = null;

export function initLanding() {
  const stage = document.getElementById('hero-stage');
  const rangoli = document.getElementById('rangoli');
  const list = document.getElementById('orbit');
  const title = document.getElementById('hero-title');
  if (!stage || !list) return;
  drawRangoli(rangoli);
  orbit = createOrbit(stage, list);
  enableDrag(stage, orbit);
  if (!animate) {
    document.getElementById('agent-start').classList.add('static-motion');
    return;
  }

  // Continuous motion: orbit (one turn every ~42 s) and the rangoli.
  gsap.ticker.add((time, deltaMs) => {
    const dt = deltaMs / 1000;
    const o = orbit.state;
    if (!o.dragging) {
      o.angle += dt * (Math.PI * 2 / 42) * o.speed + dt * o.spin;
      o.spin *= Math.exp(-dt * 2.2); // flick inertia fades back to the auto spin
      if (Math.abs(o.spin) < 0.01) o.spin = 0;
    }
    orbit.render();
  });
  gsap.to(rangoli, { rotation: 360, duration: 140, ease: 'none', repeat: -1, transformOrigin: '50% 50%' });

  // Slow the orbit while someone hovers or touches it.
  const slow = (value) => gsap.to(orbit.state, { speed: value, duration: 0.8, ease: 'power2.out' });
  stage.addEventListener('pointerenter', () => slow(0.15));
  stage.addEventListener('pointerleave', () => slow(1));
  stage.addEventListener('touchstart', () => { slow(0.15); setTimeout(() => slow(1), 2200); }, { passive: true });

  // Intro sequence.
  const words = splitWords(title);
  introTimeline = gsap.timeline({ defaults: { ease: 'power3.out' } })
    .from('.india-bg .glow', { opacity: 0, scale: 0.6, duration: 1.6, stagger: 0.15 }, 0)
    .from(rangoli, { opacity: 0, scale: 0.7, duration: 1.6 }, 0.1)
    .from('#hero-orb', { scale: 0.3, opacity: 0, duration: 1, ease: 'back.out(1.8)' }, 0.15)
    .from('#orbit', { opacity: 0, scale: 0.55, duration: 1.2 }, 0.3)
    .from(orbit.state, { speed: 9, duration: 2.2, ease: 'power3.out' }, 0.35)
    .from(words, { y: 28, opacity: 0, filter: 'blur(12px)', duration: 0.9, stagger: 0.07 }, 0.45)
    .from('.hero-fade', { y: 18, opacity: 0, duration: 0.7, stagger: 0.1 }, 0.9);
  // Never leave the page half-revealed if animation frames are paused.
  setTimeout(() => { if (introTimeline.progress() < 1) introTimeline.progress(1); }, 3200);

  // Magnetic Start button with a press squish.
  const button = document.getElementById('start-saathi');
  const moveX = gsap.quickTo(button, 'x', { duration: 0.5, ease: 'power3.out' });
  const moveY = gsap.quickTo(button, 'y', { duration: 0.5, ease: 'power3.out' });
  button.addEventListener('pointermove', (event) => {
    if (event.pointerType !== 'mouse') return;
    const box = button.getBoundingClientRect();
    moveX((event.clientX - box.left - box.width / 2) * 0.25);
    moveY((event.clientY - box.top - box.height / 2) * 0.35);
  });
  button.addEventListener('pointerleave', () => { moveX(0); moveY(0); });
  button.addEventListener('pointerdown', () => gsap.to(button, { scale: 0.95, duration: 0.12 }));
  button.addEventListener('pointerup', () => gsap.to(button, { scale: 1, duration: 0.5, ease: 'elastic.out(1, 0.4)' }));
}

// Landing -> live hand-off. Resolves when the landing page can be hidden.
export function launch() {
  if (!animate || !orbit) return Promise.resolve();
  introTimeline?.progress(1);
  return new Promise((resolve) => {
    const done = () => { clearTimeout(guard); resolve(); };
    const guard = setTimeout(done, 1200);
    gsap.timeline({ onComplete: done })
      .to(orbit.state, { speed: 14, duration: 0.7, ease: 'power2.in' }, 0)
      .to('#orbit', { opacity: 0, scale: 1.7, duration: 0.6, ease: 'power2.in' }, 0.1)
      .to('#hero-title .word, .hero-fade', { y: -16, opacity: 0, duration: 0.35, stagger: 0.03, ease: 'power2.in' }, 0)
      .to('#rangoli', { scale: 1.4, opacity: 0, duration: 0.7, ease: 'power2.in' }, 0)
      .to('#hero-orb', { scale: 1.35, duration: 0.45, ease: 'power2.in' }, 0.1)
      .to('#hero-orb', { opacity: 0, duration: 0.25 }, 0.45);
  });
}

// Bring the live screen in after the landing page is hidden.
export function enterLive() {
  if (!animate) return;
  gsap.timeline({ defaults: { ease: 'power3.out' } })
    .from('#orb', { scale: 0.4, opacity: 0, duration: 0.8, ease: 'back.out(1.7)' }, 0)
    .from('#agent-state, #agent-caption', { y: 10, opacity: 0, duration: 0.5, stagger: 0.08 }, 0.2)
    .from('.talk', { y: 40, opacity: 0, duration: 0.7, stagger: 0.1 }, 0.25);
}
