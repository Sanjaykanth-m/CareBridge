// Home page scroll story (Apple-style): pinned sections whose animation is
// driven by scrolling, numbers that count up, a sideways card gallery and a
// slim "Start with Saathi" button in the header once the hero is gone.
// Uses GSAP + ScrollTrigger + Lenis from public/vendor. With reduced motion,
// or if a library is missing, the story is shown fully drawn and still.

const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const $ = (id) => document.getElementById(id);

function start() {
  window.scrollTo(0, 0);
  window.__lenis?.scrollTo(0, { immediate: true });
  $('start-saathi').click();
}

// The patient's side of the demo cycles through languages (translated by Sarvam).
const DEMO = [
  ['ta', 'தமிழ்', 'உனக்கு எத்தனை நாட்களாக காய்ச்சல் இருக்கிறது?', 'மூன்று நாட்களாக, என்னால் இரவில் தூங்க முடியவில்லை.'],
  ['hi', 'हिन्दी', 'आपको कितने दिनों से बुखार है?', 'तीन दिनों से। मैं रात को सो नहीं पाती।'],
  ['bn', 'বাংলা', 'আপনার কত দিন ধরে জ্বর হয়েছে?', 'তিন দিন ধরে। রাতে আমার ঘুম আসে না।'],
  ['te', 'తెలుగు', 'నీకు ఎన్ని రోజులుగా జ్వరం ఉంది?', 'మూడు రోజులుగా. నాకు రాత్రిళ్ళు నిద్ర పట్టడం లేదు.'],
  ['mr', 'मराठी', 'किती दिवसांपासून तुला ताप आहे?', 'तीन दिवसांपासून. मला रात्री झोप येत नाही.'],
  ['kn', 'ಕನ್ನಡ', 'ನಿಮಗೆ ಎಷ್ಟು ದಿನಗಳಿಂದ ಜ್ವರವಿದೆ?', 'ಮೂರು ದಿನಗಳಿಂದ. ನನಗೆ ರಾತ್ರಿ ನಿದ್ದೆ ಬರುತ್ತಿಲ್ಲ.'],
  ['ml', 'മലയാളം', 'നിങ്ങൾക്ക് എത്ര ദിവസമായി പനിയുണ്ട്?', 'മൂന്ന് ദിവസമായി. എനിക്ക് രാത്രി ഉറങ്ങാൻ കഴിയുന്നില്ല.'],
  ['gu', 'ગુજરાતી', 'તમને કેટલા દિવસથી તાવ છે?', 'ત્રણ દિવસથી. હું રાત્રે ઊંઘી શકતી નથી.'],
  ['pa', 'ਪੰਜਾਬੀ', 'ਤੈਨੂੰ ਕਿੰਨੇ ਦਿਨਾਂ ਤੋਂ ਬੁਖਾਰ ਹੈ?', 'ਤਿੰਨ ਦਿਨਾਂ ਤੋਂ। ਮੈਨੂੰ ਰਾਤ ਨੂੰ ਨੀਂਦ ਨਹੀਂ ਆਉਂਦੀ।'],
  ['or', 'ଓଡ଼ିଆ', 'ତୁମକୁ କେତେ ଦିନ ହେଲା ଜ୍ୱର ହୋଇଛି?', 'ତିନି ଦିନ ଧରି। ମୁଁ ରାତିରେ ଶୋଇପାରୁନାହିଁ।'],
];

function languageCycle() {
  const strip = $('lang-strip');
  if (!strip) return;
  strip.replaceChildren(...DEMO.map(([code, name]) => { const li = document.createElement('li'); li.lang = code; li.textContent = name; return li; }));
  let i = 0;
  const show = (n) => {
    const [code, name, q, a] = DEMO[n];
    $('how-lang').textContent = name;
    $('how-q').textContent = `“${q}”`;
    $('how-a').textContent = a;
    document.querySelectorAll('#story-how .bubble.pat').forEach((b) => { b.lang = code; });
    [...strip.children].forEach((li, k) => li.classList.toggle('on', k === n));
  };
  show(0);
  if (reduced) return;
  setInterval(() => {
    if (document.hidden || $('agent-start').hidden) return;
    i = (i + 1) % DEMO.length;
    const parts = document.querySelectorAll('#story-how .swap, #how-lang');
    parts.forEach((el) => el.classList.add('out'));
    setTimeout(() => { show(i); parts.forEach((el) => el.classList.remove('out')); }, 350);
  }, 2600);
}

// "Built for everyone": a real sideways gallery. Trackpad swipe, drag on a
// phone, or the ‹ › buttons all move it.
function gallery() {
  const track = $('cards-track');
  if (!track) return;
  const step = () => (track.querySelector('.e-card')?.getBoundingClientRect().width || 300) + 22;
  $('paddle-prev')?.addEventListener('click', () => track.scrollBy({ left: -step(), behavior: 'smooth' }));
  $('paddle-next')?.addEventListener('click', () => track.scrollBy({ left: step(), behavior: 'smooth' }));
  const cards = [...track.querySelectorAll('.e-card')];
  const dots = $('gallery-dots');
  dots?.replaceChildren(...cards.map(() => document.createElement('i')));
  const update = () => {
    const near = cards.reduce((best, card, k) => (Math.abs(card.offsetLeft - track.scrollLeft - cards[0].offsetLeft) < Math.abs(cards[best].offsetLeft - track.scrollLeft - cards[0].offsetLeft) ? k : best), 0);
    const end = track.scrollLeft > track.scrollWidth - track.clientWidth - 8;
    [...(dots?.children || [])].forEach((d, k) => d.classList.toggle('on', end ? k === cards.length - 1 : k === near));
    $('paddle-prev').disabled = track.scrollLeft < 8;
    $('paddle-next').disabled = track.scrollLeft > track.scrollWidth - track.clientWidth - 8;
  };
  track.addEventListener('scroll', update, { passive: true });
  window.addEventListener('resize', update);
  update();
}

function init() {
  languageCycle();
  gallery();
  $('start-saathi-2')?.addEventListener('click', start);
  $('mini-start')?.addEventListener('click', start);
  const gsap = window.gsap;
  const ST = window.ScrollTrigger;
  if (reduced || !gsap || !ST) {
    document.body.classList.add('story-static');
    return;
  }
  gsap.registerPlugin(ST);
  const lenis = window.__lenis;
  if (lenis) lenis.on('scroll', ST.update);

  const mm = gsap.matchMedia();
  mm.add({ wide: '(min-width: 760px)', narrow: '(max-width: 759px)' }, (ctx) => {
    const { wide } = ctx.conditions;

    // Header: show the small Start button once the hero has scrolled away.
    ST.create({ trigger: '#agent-start', start: 'bottom 80px', onToggle: (self) => document.body.classList.toggle('past-hero', self.isActive || self.progress === 1), onLeave: () => document.body.classList.add('past-hero'), onEnterBack: () => document.body.classList.remove('past-hero') });

    // Hero: the headline lifts and fades as you scroll away from it.
    gsap.to('#agent-start .hero-stage', { scale: 0.86, opacity: 0.4, ease: 'none', scrollTrigger: { trigger: '#agent-start', start: 'top top', end: 'bottom top', scrub: true } });
    gsap.to('#hero-title, #agent-start .lede, #agent-start .hero-points', { y: -60, opacity: 0, ease: 'none', stagger: 0.05, scrollTrigger: { trigger: '#agent-start', start: '30% top', end: 'bottom top', scrub: true } });

    // How Saathi works: scrolling plays the conversation.
    const how = gsap.timeline({ scrollTrigger: { trigger: '#story-how', start: 'top top', end: '+=220%', pin: '#story-how .story-pin', scrub: 0.6 } });
    how.from('#story-how h2, #story-how .eyebrow', { y: 40, opacity: 0, duration: 0.6 })
      .from('#story-how .b1', { y: 30, opacity: 0, scale: 0.92, duration: 0.6 })
      .to('#story-how .mini-orb', { '--pulse': 1, duration: 0.4 }, '+=0.1')
      .fromTo('#story-how .mini-orb i', { x: wide ? -160 : 0, y: wide ? 0 : -90, opacity: 0 }, { x: 0, y: 0, opacity: 1, duration: 0.5 }, '<')
      .to('#story-how .mini-orb i', { x: wide ? 160 : 0, y: wide ? 0 : 90, opacity: 0, backgroundColor: '#e8913a', duration: 0.5 })
      .from('#story-how .b2', { y: 30, opacity: 0, scale: 0.92, duration: 0.6 }, '-=0.2')
      .from('#story-how .b3', { y: 30, opacity: 0, scale: 0.92, duration: 0.6 }, '+=0.4')
      .to('#story-how .mini-orb', { '--pulse': 0, duration: 0.3 })
      .fromTo('#story-how .mini-orb i', { x: wide ? 160 : 0, y: wide ? 0 : 90, opacity: 0, backgroundColor: '#e8913a' }, { x: 0, y: 0, opacity: 1, duration: 0.5 })
      .to('#story-how .mini-orb i', { x: wide ? -160 : 0, y: wide ? 0 : -90, opacity: 0, backgroundColor: '#2f9a7a', duration: 0.5 })
      .from('#story-how .b4', { y: 30, opacity: 0, scale: 0.92, duration: 0.6 }, '-=0.2')
      .from('#story-how .story-caption', { y: 20, opacity: 0, duration: 0.5 });

    // Safety: the medical words light up one by one, then the check and stamp.
    const safe = gsap.timeline({ scrollTrigger: { trigger: '#story-safety', start: 'top top', end: '+=180%', pin: '#story-safety .story-pin', scrub: 0.6 } });
    safe.from('#story-safety h2, #story-safety .eyebrow', { y: 40, opacity: 0, duration: 0.6 })
      .from('#story-safety .dose-card', { y: 80, opacity: 0, scale: 0.94, duration: 0.8 })
      .fromTo('#story-safety mark', { backgroundColor: '#ffffff00', color: 'inherit' }, { backgroundColor: '#ffe1b3', color: '#7a3d00', duration: 0.4, stagger: 0.35 })
      .fromTo('#story-safety .dose-check', { opacity: 0, y: 10 }, { opacity: 1, y: 0, duration: 0.4 })
      .fromTo('#story-safety .dose-check circle', { strokeDashoffset: 63 }, { strokeDashoffset: 0, duration: 0.5 }, '<')
      .fromTo('#story-safety .dose-check path', { strokeDashoffset: 16 }, { strokeDashoffset: 0, duration: 0.4 })
      .fromTo('#story-safety .dose-stamp', { opacity: 0, scale: 1.8, rotate: -18 }, { opacity: 1, scale: 1, rotate: -8, duration: 0.5, ease: 'back.out(2)' })
      .from('#story-safety .story-caption', { y: 20, opacity: 0, duration: 0.5 });

    // Numbers count up as they arrive.
    document.querySelectorAll('.story-numbers [data-count]').forEach((el) => {
      const n = Number(el.dataset.count);
      const box = { v: 0 };
      gsap.to(box, { v: n, duration: 1.4, ease: 'power2.out', onUpdate: () => { el.textContent = Math.round(box.v); },
        scrollTrigger: { trigger: el, start: 'top 85%', once: true } });
    });
    gsap.from('.story-numbers .num', { y: 50, opacity: 0, stagger: 0.12, duration: 0.8, ease: 'power3.out', scrollTrigger: { trigger: '.story-numbers', start: 'top 80%', once: true } });

    gsap.from('.story-features .hl-item', { y: 40, opacity: 0, stagger: 0.09, duration: 0.8, ease: 'power3.out', scrollTrigger: { trigger: '.hl-wrap', start: 'top 80%', once: true } });
    gsap.from('.hl-stage', { y: 60, opacity: 0, scale: 0.96, duration: 1, ease: 'power3.out', scrollTrigger: { trigger: '.hl-wrap', start: 'top 80%', once: true } });
    gsap.from('.privacy-card', { y: 60, opacity: 0, scale: 0.96, duration: 0.9, ease: 'power3.out', scrollTrigger: { trigger: '.story-privacy', start: 'top 75%', once: true } });
    gsap.from('.privacy-points li', { x: -24, opacity: 0, stagger: 0.12, duration: 0.6, delay: 0.3, ease: 'power2.out', scrollTrigger: { trigger: '.story-privacy', start: 'top 75%', once: true } });
    gsap.fromTo('.lock path', { y: -6 }, { y: 0, duration: 0.6, ease: 'bounce.out', delay: 0.6, scrollTrigger: { trigger: '.story-privacy', start: 'top 75%', once: true } });
    gsap.from('.e-card', { y: 60, opacity: 0, stagger: 0.1, duration: 0.8, ease: 'power3.out', scrollTrigger: { trigger: '#story-everyone', start: 'top 75%', once: true } });

    gsap.from('.story-end > *', { y: 40, opacity: 0, stagger: 0.12, duration: 0.8, ease: 'power3.out', scrollTrigger: { trigger: '.story-end', start: 'top 80%', once: true } });
  });

  // When a session starts, the story is gone: remove its scroll effects.
  new MutationObserver(() => {
    if ($('agent-start').hidden) {
      mm.revert();
      document.body.classList.remove('past-hero');
    }
  }).observe($('agent-start'), { attributes: true, attributeFilter: ['hidden'] });
}

// After load, so fonts and layout are final before pinned sections are measured.
if (document.readyState === 'complete') init();
else window.addEventListener('load', init, { once: true });

// Highlights: one topic open at a time; the picture on the right follows it.
{
  const list = document.getElementById('hl-list');
  if (list) {
    const open = (item) => {
      list.querySelectorAll('.hl-item').forEach((other) => {
        const on = other === item;
        other.classList.toggle('open', on);
        other.querySelector('.hl-head').setAttribute('aria-expanded', String(on));
      });
      document.querySelectorAll('.hl-scene').forEach((scene) => scene.classList.toggle('on', scene.dataset.scene === item.dataset.hl));
    };
    list.addEventListener('click', (event) => {
      const head = event.target.closest('.hl-head');
      if (head) open(head.closest('.hl-item'));
    });
  }
}
