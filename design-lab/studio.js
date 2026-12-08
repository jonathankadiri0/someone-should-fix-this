'use strict';
(() => {
  const samples = [
    { text: 'Freelancers lose hours each month chasing clients who pay their invoices late.', category: 'WORK & MONEY' },
    { text: "Tenants lose deposits because nobody records the flat’s condition on move-in day.", category: 'HOME & LIVING' },
    { text: "Small restaurants throw away food every night because they can’t predict how many customers will come.", category: 'LOCAL BUSINESS' }
  ];
  const concepts = { signal: ['FIX', 'THIS.'], editorial: ['WHAT', 'IF?'], depth: ['WORTH', 'FIXING.'] };
  let concept = 'signal', theme = 'light', index = 0;
  const reactions = new Set();
  function phoneMarkup(kind, cardIndex = 0) {
    const sample = samples[cardIndex % samples.length];
    return `
      <div class="phone-header"><span class="phone-wordmark">someone should<br>fix this.</span><span class="phone-symbol" aria-hidden="true">✳</span></div>
      <div class="phone-kicker">REAL PROBLEMS. UNTAPPED POSSIBILITIES.</div>
      <div class="back-type" aria-hidden="true">${concepts[kind].map(t => `<span>${t}</span>`).join('')}</div>
      <span class="phone-index">0${cardIndex % 3 + 1} / DISCOVER</span>
      <div class="under-card" aria-hidden="true"></div>
      <article class="sample-card${sample.text.length > 90 ? ' long-copy' : ''}">
        <div class="meta"><span>${sample.category}</span><span>↗</span></div>
        <h2>${sample.text}</h2>
        <p class="byline">A real problem. Your next starting point.</p>
        <div class="card-actions">
          <button class="same" aria-pressed="false">+ Same here</button>
          <button class="primary next">Next problem <span aria-hidden="true">↗</span></button>
        </div>
      </article>
      <p class="phone-hint"><strong>Don’t start with a solution.</strong><br>Start with something worth solving.</p>
      <div class="phone-bottom"><b>DISCOVER</b><span>TOP PROBLEMS</span><span>SPOTTERS</span></div>`;
  }
  function updatePhone() {
    const phone = document.getElementById('phone');
    phone.dataset.concept = concept; phone.dataset.theme = theme; phone.innerHTML = phoneMarkup(concept, index);
    const same = phone.querySelector('.same');
    same.setAttribute('aria-pressed', String(reactions.has(index)));
    same.textContent = reactions.has(index) ? '✓ Same here' : '+ Same here';
    document.querySelectorAll('[data-concept].direction').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.concept === concept)));
  }
  document.querySelectorAll('.direction').forEach(b => b.addEventListener('click', () => { concept = b.dataset.concept; updatePhone(); }));
  document.getElementById('theme').addEventListener('click', event => {
    theme = theme === 'light' ? 'dark' : 'light';
    event.currentTarget.setAttribute('aria-pressed', String(theme === 'dark'));
    event.currentTarget.innerHTML = `Switch to ${theme === 'light' ? 'dark' : 'light'} paper <span aria-hidden="true">◐</span>`;
    updatePhone();
  });
  document.getElementById('phone').addEventListener('click', event => {
    if (event.target.closest('.next')) {
      index = (index + 1) % samples.length;
      updatePhone();
      document.querySelector('#phone .next').focus({ preventScroll: true });
    }
    const same = event.target.closest('.same');
    if (same) { const selected = !reactions.has(index); if (selected) reactions.add(index); else reactions.delete(index); same.setAttribute('aria-pressed', String(selected)); same.textContent = selected ? '✓ Same here' : '+ Same here'; }
  });
  updatePhone();

  const params = new URLSearchParams(location.search);
  const exportRoot = document.getElementById('export-root');
  let film, currentMotion = 'signal';
  const clamp = n => Math.max(0, Math.min(1, n));
  const ease = n => 1 - Math.pow(1 - clamp(n), 3);
  function makeFilm(target, kind) {
    currentMotion = kind;
    target.innerHTML = '<div class="film"></div>';
    film = target.firstElementChild;
  }
  function renderFrame(seconds) {
    const t = Math.max(0, seconds);
    const isSignal = currentMotion === 'signal';
    const duration = isSignal ? 15 : 12;
    const stage = isSignal ? (t < 3 ? 0 : t < 7 ? 1 : t < 10.5 ? 2 : 3) : (t < 2.6 ? 0 : t < 5.2 ? 1 : t < 8.8 ? 2 : 3);
    film.classList.toggle('dark', isSignal && stage === 2);
    let content = '';
    let localTime = t;
    if (stage === 0) {
      content = isSignal ? '<p class="film-overline film-label">YOUR NEXT IDEA STARTS HERE.</p><h1 class="film-title"><span>Someone</span><span>should</span><span>fix this.</span></h1><p class="film-sub">You’ve said it.<br>Now find something worth building.</p>' : '<p class="film-overline film-label">A DIFFERENT STARTING POINT.</p><h1 class="film-title"><span>Don’t start</span><span>with</span><span>an app.</span></h1><p class="film-sub">Start with a real problem.</p>';
    } else if (stage === 1 || (isSignal && stage === 2)) {
      localTime = t - (isSignal ? stage === 1 ? 3 : 7 : 2.6);
      if (isSignal) {
        const kind = stage === 1 ? 'signal' : 'depth';
        content = `<div class="film-bg-type" aria-hidden="true"><span>${stage === 1 ? 'REAL' : 'YOUR'}</span><span>${stage === 1 ? 'LIFE.' : 'MOVE.'}</span></div><div class="film-phone"><div class="phone" data-concept="${kind}" data-theme="${stage === 1 ? 'light' : 'dark'}">${phoneMarkup(kind, stage === 1 ? 0 : 1)}</div></div>`;
      } else {
        content = '<p class="film-overline film-label">A REAL PROBLEM FROM THE DECK.</p><h1 class="film-title" style="font-size:73px"><span>Late</span><span>invoices.</span><span>Lost hours.</span></h1><div class="film-mini">WORK & MONEY<strong>Freelancers lose hours each month chasing clients who pay their invoices late.</strong></div>';
      }
    } else if (!isSignal && stage === 2) {
      localTime = t - 5.2;
      content = `<div class="film-bg-type"><span>WHAT</span><span>IF?</span></div><div class="film-phone"><div class="phone" data-concept="editorial" data-theme="light">${phoneMarkup('editorial')}</div></div>`;
    } else {
      localTime = t - (isSignal ? 10.5 : 8.8);
      content = '<p class="film-overline film-label">SOMEONE COULD BE YOU.</p><h1 class="film-end-word"><span>Find a</span><span>problem.</span><span>Make a</span><span>difference.</span></h1><p class="film-small-copy">Real problems.<br>Worth building for.</p><div class="film-cta"><span>someoneshouldfix.com</span><span>↗</span></div><div class="film-rule"></div>';
    }
    film.innerHTML = `<div class="film-brand"><span>someone should fix this.</span><span class="asterisk">✳</span></div>${content}<div class="film-foot"><span>${stage === 3 ? 'START WITH A REAL PROBLEM.' : isSignal && stage === 2 ? 'SWIPE. REACT. FIND YOUR START.' : 'REAL PROBLEMS. UNTAPPED POSSIBILITIES.'}</span><span>${String(Math.min(Math.floor(t), duration)).padStart(2,'0')} / ${duration}</span></div>${stage !== 0 && stage !== 3 ? '<div class="film-demo">UI CONCEPT / SAMPLE CONTENT</div>' : ''}`;
    const arrival = ease(localTime / .65);
    const subject = film.querySelector('.film-phone');
    if (subject) {
      // Phone stays above the background word and below its own action rail.
      subject.style.transform = `translateY(${(1-arrival)*90 - Math.min(localTime,4)*3}px) rotate(${(1-arrival)*7 + (stage === 2 && isSignal ? -4 : 3)}deg)`;
      subject.style.opacity = arrival;
    }
    const title = film.querySelector('.film-title, .film-end-word');
    if (title) { title.style.transform = `translateY(${(1-arrival)*40}px)`; title.style.opacity = arrival; }
    return { duration, stage, seconds: t };
  }
  window.renderFrame = renderFrame;
  const dialog = document.getElementById('motion-dialog');
  let raf = 0, start = 0, elapsed = 0, paused = false;
  function animate(now) {
    elapsed = (now - start) / 1000;
    const duration = currentMotion === 'signal' ? 15 : 12;
    renderFrame(Math.min(elapsed, duration - .001));
    if (elapsed < duration && !paused) raf = requestAnimationFrame(animate);
  }
  function replay() { cancelAnimationFrame(raf); paused = false; elapsed = 0; start = performance.now(); document.getElementById('pause').textContent = 'Pause'; document.getElementById('pause').setAttribute('aria-pressed', 'false'); raf = requestAnimationFrame(animate); }
  document.querySelectorAll('[data-motion]').forEach(button => button.addEventListener('click', () => {
    makeFilm(document.getElementById('motion-preview'), button.dataset.motion);
    document.getElementById('motion-title').textContent = button.dataset.motion === 'signal' ? 'Film A · The signal' : 'Film B · Problem first';
    dialog.showModal();
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) { paused = true; elapsed = 1; renderFrame(elapsed); document.getElementById('pause').textContent = 'Play'; document.getElementById('pause').setAttribute('aria-pressed', 'true'); }
    else replay();
  }));
  document.getElementById('close-motion').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => cancelAnimationFrame(raf));
  document.getElementById('replay').addEventListener('click', replay);
  document.getElementById('pause').addEventListener('click', event => {
    paused = !paused;
    event.currentTarget.textContent = paused ? 'Play' : 'Pause';
    event.currentTarget.setAttribute('aria-pressed', String(paused));
    if (paused) cancelAnimationFrame(raf);
    else { start = performance.now() - elapsed * 1000; raf = requestAnimationFrame(animate); }
  });
  if (params.has('export')) {
    document.body.classList.add('export-mode'); exportRoot.hidden = false;
    if (params.get('export') === 'ui') {
      const kind = Object.hasOwn(concepts, params.get('concept')) ? params.get('concept') : 'signal';
      const mode = params.get('theme') === 'dark' ? 'dark' : 'light';
      exportRoot.innerHTML = `<div class="phone" data-concept="${kind}" data-theme="${mode}">${phoneMarkup(kind)}</div>`;
    } else {
      makeFilm(exportRoot, params.get('film') === 'editorial' ? 'editorial' : 'signal');
      const requestedTime = params.has('t') ? Number(params.get('t')) : 1;
      renderFrame(Number.isFinite(requestedTime) ? requestedTime : 1);
    }
  }
})();
