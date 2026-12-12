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

function init() {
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

    // Built for everyone: on wide screens the cards slide sideways as you scroll.
    if (wide) {
      const track = $('cards-track');
      gsap.to(track, { x: () => -(track.scrollWidth - track.parentElement.clientWidth + 40), ease: 'none',
        scrollTrigger: { trigger: '#story-everyone', start: 'top top', end: () => `+=${track.scrollWidth}`, pin: true, scrub: 0.6, invalidateOnRefresh: true } });
    }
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
