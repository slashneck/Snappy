// The playground (developer mode, Settings, About): a big Snappy on a stage with every move, mood, expression and
// reaction of hers on a button, the motion engine's numbers on sliders, slow motion, and her body to pick up and throw.
//   Play.open()   Play.leave()
(() => {
  const view = document.getElementById('playView');
  const MOODS = [['idle', 'Idle'], ['recording', 'Recording'], ['paused', 'Paused'], ['starting', 'Starting'], ['working', 'Working'], ['problem', 'Problem']];
  const ONE_SHOTS = [['clipping', 'Clip saved'], ['happy', 'Happy'], ['error', 'Error']];
  const EYES = ['wink', 'shine', 'worried', 'happy', 'love', 'joy', 'dollar', 'flat', 'shock', 'angry', 'sad', 'smug', 'ew', 'load', 'sleep'];
  const MOVES = {
    jump: 'Jump', bigjump: 'Big jump', hop: 'Hop', flip: 'Flip', bounce: 'Bounce x3', drop: 'Drop in', squish: 'Squish', stretch: 'Stretch',
    wobble: 'Wiggle', nod: 'Nod', shake: 'Shake no', dizzy: 'Dizzy', leanl: 'Lean left', leanr: 'Lean right',
  };
  const EMOTES = { laugh: 'Laugh', cry: 'Cry', puppy: 'Puppy eyes', shy: 'Shy', proud: 'Proud', think: 'Think', confused: 'Confused', sus: 'Suspicious', sleepy: 'Sleepy', star: 'Starstruck' };
  const SLIDERS = [
    ['tempo', 'Tempo', 0.4, 2, 0.05], ['height', 'Jump height', 0.3, 2.5, 0.05], ['bend', 'Bend', 0, 2, 0.05], ['gravity', 'Gravity (throws)', 800, 8000, 50],
    ['landing', 'Landing squash', 0, 2, 0.05], ['bounce', 'Bounce back', 0, 0.6, 0.01], ['settle', 'Settle stiffness', 200, 3000, 10],
    ['settleDamp', 'Settle damping', 0.3, 1.2, 0.01], ['parts', 'Parts lag', 0, 3, 0.05], ['partsStiff', 'Parts stiffness', 150, 2000, 10],
  ];
  let her = null, unsolo = null, readout = false, outfit = null;

  function render() {
    const P = Motion.params;
    view.innerHTML = `<header class="toolbar">
        <button class="icon-btn" data-pl="back" title="Back">${icon('back')}</button>
        <div class="title-block"><h1>Playground</h1><div class="subtitle">Every move of hers, live. Grab her and throw her.</div></div>
        <div class="spacer"></div>
        <div class="segmented">${[[1, '1x'], [0.5, '0.5x'], [0.25, '0.25x'], [0.1, '0.1x']].map(([v, l]) => `<button data-speed="${v}" class="${Motion.speed === v ? 'active' : ''}">${l}</button>`).join('')}</div>
        <button class="btn ghost" data-pl="readout">${readout ? 'Hide numbers' : 'Show numbers'}</button>
        <button class="btn ghost" data-pl="reset">Reset</button>
      </header>
      <div class="pl">
        <section class="pl-stage">
          <div class="pl-ground"></div>
          <div class="pl-her"></div>
          <pre class="pl-readout" ${readout ? '' : 'hidden'}></pre>
        </section>
        <aside class="pl-panel">
          <h3>Wearing</h3>
          <div class="pl-chips">${[['', 'Nothing'], ...Events.outfits.map((o) => [o.id, o.name]), ...(Events.markup('catgirl') && !Events.outfits.some((o) => o.id === 'catgirl') ? [['catgirl', 'Cat']] : [])].map(([k, l]) => `<button class="vx-chip" data-wear="${k}">${esc(l)}</button>`).join('')}</div>
          <div class="pl-chips"><button class="vx-chip" data-pl="special" title="Only with a rare look on">Her special move</button></div>
          <h3>Emotes</h3>
          <div class="pl-chips">${Object.entries(EMOTES).map(([k, l]) => `<button class="vx-chip" data-move="${k}">${l}</button>`).join('')}</div>
          <h3>The Program drops by</h3>
          <div class="pl-chips">${Visits.reasons.map((k) => `<button class="vx-chip" data-visit="${k}">${k}</button>`).join('')}</div>
          <h3>Reactions</h3>
          <div class="pl-chips">${[['huff', 'Huff'], ['lookaway', "Can't watch"], ['relief', 'Phew']].map(([k, l]) => `<button class="vx-chip" data-move="${k}">${l}</button>`).join('')}</div>
          <h3>Moves</h3>
          <div class="pl-chips">${Object.entries(MOVES).map(([k, l]) => `<button class="vx-chip" data-move="${k}">${l}</button>`).join('')}</div>
          <h3>Moods</h3>
          <div class="pl-chips">${MOODS.map(([k, l]) => `<button class="vx-chip" data-mood="${k}">${l}</button>`).join('')}${ONE_SHOTS.map(([k, l]) => `<button class="vx-chip" data-flash="${k}">${l}</button>`).join('')}</div>
          <h3>Eyes</h3>
          <div class="pl-chips"><button class="vx-chip" data-face="">Plain</button>${[...EYES, ...Object.keys(EMOTES)].map((k) => `<button class="vx-chip" data-face="${k}">${k}</button>`).join('')}</div>
          <h3>Old animations (not on the engine yet)</h3>
          <div class="pl-chips">${['pet', 'love', 'dizzy'].map((k) => `<button class="vx-chip" data-act="${k}">${k}</button>`).join('')}${['stretch', 'wiggle', 'peek'].map((k) => `<button class="vx-chip" data-fidget="${k}">${k}</button>`).join('')}<button class="vx-chip" data-pl="talk">Talk</button></div>
          <h3>Physics <button class="link-btn" data-pl="defaults">Defaults</button></h3>
          ${SLIDERS.map(([k, l, min, max, st]) => `<label class="pl-slider"><span>${l}</span><input type="range" min="${min}" max="${max}" step="${st}" value="${P[k]}" data-param="${k}"><b>${fmtNum(P[k])}</b></label>`).join('')}
        </aside>
      </div>`;
    her = view.querySelector('.pl-her');
    // (grabbing her is for the engine: the old tap reactions stay out of it)
    her.classList.add('physical');
    Mascot.mount(her);
    if (outfit) Mascot.dress(her, Events.markup(outfit), true);
    requestAnimationFrame(() => {
      const b = Motion.of(her);
      if (b) { b.stay = true; fitRange(); }
    });
  }
  const fmtNum = (v) => (Math.abs(v) < 0.01 && v ? v.toExponential(1) : Number.isInteger(v) ? v : v.toFixed(2));
  // px to her own units (her picture is 232 units wide)
  const unit = () => 232 / (her?.clientWidth || 232);
  function fitRange() {
    const b = Motion.of(her), st = view.querySelector('.pl-stage');
    if (!b || !st) return;
    b.range = Math.max(0, (st.clientWidth / 2) * unit() - 110);
    // from the ground to the top of the stage, less her own height
    b.ceiling = Math.max(0, (her.offsetTop + her.offsetHeight * 0.9) * unit() - 160);
  }

  // the numbers, while they're shown
  function tick() {
    if (!readout || state.view !== 'play') return;
    const b = Motion.of(her);
    const r = view.querySelector('.pl-readout');
    if (b && r) r.textContent = `height  ${b.h.toFixed(1)}\nspeed   ${b.vh.toFixed(0)}\nsquash  ${b.s.toFixed(3)}\nlean    ${b.r.toFixed(1)} deg\nslide   ${b.x.toFixed(1)}\nengine  ${Motion.running ? 'running' : 'asleep'}`;
    requestAnimationFrame(tick);
  }

  function talk() {
    Mascot.talking(true);
    let n = 0;
    const word = () => {
      if (++n > 12 || state.view !== 'play') { Mascot.talking(false); return; }
      Motion.play(her, 'hop');
      setTimeout(word, 170 + Math.random() * 120);
    };
    word();
  }

  view.addEventListener('click', (e) => {
    const t = e.target;
    const pl = t.closest('[data-pl]')?.dataset.pl;
    if (pl === 'back') { showView('library'); return; }
    if (pl === 'reset') { Motion.reset(her); Mascot.reset(); Mascot.face(null); return; }
    if (pl === 'readout') { readout = !readout; render(); tick(); return; }
    if (pl === 'talk') { talk(); return; }
    if (pl === 'special') { if (!Motion.special(her)) toast({ title: 'Put a rare look on her first' }); return; }
    if (pl === 'defaults') { Object.assign(Motion.params, Motion.defaults); render(); return; }
    const sp = t.closest('[data-speed]');
    if (sp) { Motion.speed = Number(sp.dataset.speed); view.querySelectorAll('[data-speed]').forEach((b) => b.classList.toggle('active', b === sp)); return; }
    const visit = t.closest('[data-visit]')?.dataset.visit;
    if (visit) { Visits.come(visit, { force: true }); return; }
    const mv = t.closest('[data-move]')?.dataset.move;
    if (mv) { Motion.play(her, mv === 'leanl' || mv === 'leanr' ? 'lean' : mv, { dir: mv === 'leanl' ? -1 : 1 }); return; }
    const wear = t.closest('[data-wear]');
    if (wear) { outfit = wear.dataset.wear || null; Mascot.dress(her, outfit ? Events.markup(outfit) : null); return; }
    const mood = t.closest('[data-mood]')?.dataset.mood;
    if (mood) { Mascot.setBase(mood); return; }
    const fl = t.closest('[data-flash]')?.dataset.flash;
    if (fl) { Mascot.flash(fl, fl === 'clipping' ? 1600 : 1400); return; }
    const face = t.closest('[data-face]');
    if (face) { Mascot.face(face.dataset.face || null); return; }
    const act = t.closest('[data-act]')?.dataset.act;
    if (act) { Mascot.act(act); return; }
    const fid = t.closest('[data-fidget]')?.dataset.fidget;
    if (fid) Mascot.fidget(her, fid);
  });
  view.addEventListener('input', (e) => {
    const k = e.target.dataset.param;
    if (!k) return;
    Motion.params[k] = Number(e.target.value);
    e.target.nextElementSibling.textContent = fmtNum(Motion.params[k]);
  });

  // pick her up and throw her
  view.addEventListener('pointerdown', (e) => {
    if (!her || !e.target.closest('.pl-her')) return;
    const b = Motion.of(her);
    if (!b) return;
    const u = unit(), x0 = e.clientX, y0 = e.clientY, bx = b.x, bh = b.h;
    let dragging = false;
    const move = (ev) => {
      if (!dragging && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 6) return;
      dragging = true;
      Motion.hold(her, bx + (ev.clientX - x0) * u, bh + (y0 - ev.clientY) * u);
    };
    const up = () => {
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', up);
      if (dragging) Motion.letGo(her);
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
  });
  addEventListener('resize', () => { if (state.view === 'play') fitRange(); });

  function open() {
    if (typeof hideMenu === 'function') hideMenu();
    showView('play');
    render();
    unsolo = Mascot.solo(her);
    tick();
  }
  function leave() {
    unsolo?.();
    unsolo = null;
    Motion.speed = 1;
    Mascot.talking(false);
    Mascot.face(null);
    view.innerHTML = '';
    her = null;
  }
  document.addEventListener('click', (e) => { if (e.target.closest('[data-action="playground"]')) open(); });

  window.Play = { open, leave };
})();
