// Motion for the live screen, built on GSAP (public/vendor/gsap.min.js).
// Everything here is decoration: if GSAP is missing or the person prefers
// reduced motion, each function simply does nothing and the page still works.
import { outputLevel } from './spoken-audio.js';

const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const g = () => (!reduced && window.gsap) || null;
const has = (sel) => document.querySelector(sel);
const $ = (id) => document.getElementById(id);
const COLORS = { a: '#2f9a7a', b: '#e8913a' };

// Cards, pill and orb arrive one after another when the session starts.
export function entrance() {
  const gsap = g();
  if (!gsap) return;
  gsap.timeline({ defaults: { ease: 'power3.out' } })
    .from('#session-pill', { y: -18, opacity: 0, duration: 0.5 })
    .from('#orb-stage', { scale: 0.6, opacity: 0, duration: 0.8, ease: 'back.out(1.6)' }, '-=0.25')
    .from('.talk-pad .talk', { y: 40, opacity: 0, duration: 0.7, stagger: 0.12, clearProps: 'transform,opacity' }, '-=0.45');
}

function centre(el) {
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

// A soft light carries the message from the speaker's card, through the orb,
// to the listener's card, changing colour on the way.
export function handover(from, to) {
  const gsap = g();
  const a = $(`talk-${from}`);
  const b = $(`talk-${to}`);
  const orb = $('orb');
  if (!gsap || !a || !b || !orb) return;
  const p0 = centre(a);
  const p1 = centre(orb);
  const p2 = centre(b);
  const dot = document.createElement('i');
  dot.className = 'handover-light';
  document.body.append(dot);
  gsap.set(dot, { x: p0.x, y: p0.y, xPercent: -50, yPercent: -50, backgroundColor: COLORS[from], scale: 0.4, opacity: 0 });
  gsap.timeline({ onComplete: () => dot.remove() })
    .to(dot, { opacity: 1, scale: 1, duration: 0.2 })
    .to(dot, { x: p1.x, y: p1.y, duration: 0.45, ease: 'power2.in' })
    .to('#orb', { scale: 1.12, duration: 0.15, yoyo: true, repeat: 1, ease: 'power1.inOut' }, '<0.35')
    .to(dot, { x: p2.x, y: p2.y, backgroundColor: COLORS[to], duration: 0.5, ease: 'power2.out' })
    .to(b, { boxShadow: `0 0 0 6px ${COLORS[to]}55, 0 22px 50px #13423422`, duration: 0.2, yoyo: true, repeat: 1 }, '-=0.1')
    .to(dot, { opacity: 0, scale: 2.2, duration: 0.3 }, '<');
}

// While Saathi speaks, the orb follows the real loudness of its voice.
let loop = 0;
export function startVoiceLoop() {
  if (reduced || loop) return;
  const stage = $('orb-stage');
  let smooth = 0;
  const tick = () => {
    loop = requestAnimationFrame(tick);
    if (stage.dataset.state !== 'speaking') {
      if (smooth) { smooth = 0; stage.style.setProperty('--say', 0); }
      return;
    }
    smooth += (Math.min(1, outputLevel() * 4) - smooth) * 0.25;
    stage.style.setProperty('--say', smooth.toFixed(3));
  };
  tick();
}

// The review card springs up from the doctor's card; the medical words glow in turn.
export function reviewIn() {
  const gsap = g();
  if (!gsap) return;
  gsap.fromTo('#pending', { y: 60, scale: 0.94, opacity: 0 }, { y: 0, scale: 1, opacity: 1, duration: 0.7, ease: 'back.out(1.5)', clearProps: 'transform,opacity' });
  if (has('#pending-text .word-fix')) gsap.fromTo('#pending-text .word-fix', { backgroundColor: '#ffd08a', boxShadow: '0 0 0 0 #ffb06600' },
    { backgroundColor: '', boxShadow: '0 0 0 6px #ffb06600', duration: 0.9, stagger: 0.12, delay: 0.35, ease: 'power2.out', clearProps: 'backgroundColor,boxShadow' });
}

// A green tick that draws itself.
export function tick(line) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'draw-tick');
  svg.innerHTML = '<circle cx="12" cy="12" r="10"/><path d="M7 12.5l3.2 3.2L17 9"/>';
  line.prepend(svg);
}

// Safety chips drop in with a small bounce; alerts pulse once.
export function chipsIn() {
  const gsap = g();
  if (!gsap) return;
  if (!has('#safety-chips .flag')) return;
  gsap.from('#safety-chips .flag', { y: -18, opacity: 0, scale: 0.8, duration: 0.6, stagger: 0.08, ease: 'back.out(3)', clearProps: 'all' });
  if (has('#safety-chips .flag.alert')) gsap.fromTo('#safety-chips .flag.alert', { boxShadow: '0 0 0 0 #d9452f66' }, { boxShadow: '0 0 0 12px #d9452f00', duration: 1, repeat: 2, delay: 0.5 });
}

// End summary: numbers count up, sections slide in.
export function summaryIn() {
  const gsap = g();
  if (!gsap) return;
  document.querySelectorAll('#agent-summary .count').forEach((el) => {
    const n = Number(el.textContent);
    const box = { v: 0 };
    gsap.to(box, { v: n, duration: 1.2, ease: 'power2.out', onUpdate: () => { el.textContent = Math.round(box.v); } });
  });
  if (has('#agent-summary > *')) gsap.from('#agent-summary > *, #agent-summary li', { y: 24, opacity: 0, duration: 0.6, stagger: 0.07, ease: 'power3.out', clearProps: 'all' });
}

// Language page: the panel rises, then the tiles arrive in a wave.
export function tilesIn() {
  const gsap = g();
  if (!gsap) return;
  gsap.fromTo('#setup', { y: 30, opacity: 0 }, { y: 0, opacity: 1, duration: 0.6, ease: 'power3.out', clearProps: 'transform,opacity' });
  if (has('#tiles .tile')) gsap.fromTo('#tiles .tile', { y: 26, opacity: 0, scale: 0.94 }, { y: 0, opacity: 1, scale: 1, duration: 0.55, stagger: { each: 0.04, from: 'start' }, ease: 'back.out(1.6)', delay: 0.15, clearProps: 'transform,opacity' });
}

// Consent page: the card rises and its parts follow.
export function consentIn() {
  const gsap = g();
  if (!gsap) return;
  gsap.fromTo('#consent', { y: 40, opacity: 0, scale: 0.97 }, { y: 0, opacity: 1, scale: 1, duration: 0.6, ease: 'power3.out', clearProps: 'transform,opacity' });
  gsap.fromTo('#consent > *', { y: 16, opacity: 0 }, { y: 0, opacity: 1, duration: 0.5, stagger: 0.05, delay: 0.1, ease: 'power2.out', clearProps: 'transform,opacity' });
}
