// The Program's eye. It's all the face she has, so it gets the care: two lids that close over a round eye (their edge is
// arched while it's open, straight at half and hangs down when it's shut), an eye that glides, and blinks that tell you
// what she thinks of you. The same eye wherever she is: at the top of the stories, dropping by, and in the camera body.
//   const eye = ProgramEye.make(parts, { x, y, r })   parts: { top, topEdge, low, lowEdge (paths), look, iris (groups) }
//   eye.face('annoyed'), eye.look(x, y) (-1 to 1), eye.blink(), eye.roll(), eye.pulse()
(() => {
  // How far each lid is down or up (0 to 1, the whole eye), how it tilts (deg), how big the eye is, how much the eye sinks
  // behind the lid, and how quickly she gets there: startled in a flash, annoyed with all the time in the world.
  const FACES = {
    open: { lid: 0, low: 0, speed: 15 },
    annoyed: { lid: 0.47, low: 0.05, tilt: 2.5, sink: 0.14, speed: 11 },
    wide: { lid: 0, low: 0, size: 1.32, speed: 30 },
    small: { lid: 0, low: 0, size: 0.72, speed: 34 },
    soft: { lid: 0.27, low: 0.19, size: 1.06, speed: 8 },
    smug: { lid: 0.39, low: 0.25, tilt: -3, speed: 10 },
    sus: { lid: 0.43, low: 0.33, speed: 12, scan: true },
    angry: { lid: 0.4, low: 0.1, tilt: 13, sink: 0.08, speed: 18 },
    sad: { lid: 0.41, low: 0.04, tilt: -13, sink: 0.12, speed: 7 },
    puzzled: { lid: 0.31, low: 0.08, tilt: 11, speed: 12 },
    tired: { lid: 0.6, low: 0.06, sink: 0.2, speed: 4 },
    flustered: { lid: 0.1, low: 0.3, size: 0.84, speed: 20, dart: true },
    closed: { lid: 0.72, low: 0.28, speed: 13 },
  };
  const SHUT = FACES.closed;

  const eyes = new Set();
  // (her own clock, so slow motion in the dev tool slows all of her)
  let running = false, last = 0, clock = 0, pace = 1;
  // (critically damped: quick off the mark, soft at the end, and never past it)
  const channel = (at = 0) => ({ at, v: 0, to: at });
  const ease = (c, speed, dt) => {
    c.v += (speed * speed * (c.to - c.at) - 2 * speed * c.v) * dt;
    c.at += c.v * dt;
    return Math.abs(c.to - c.at) > 0.0008 || Math.abs(c.v) > 0.004;
  };

  function wake() {
    if (running || document.hidden) return;
    running = true;
    last = performance.now();
    requestAnimationFrame(frame);
  }
  function frame(now) {
    // (the first frame's time can lie before the moment she was woken: count it as a short one, or she'd stop right there)
    const dt = Math.min(0.05, Math.max(0.004, (now - last) / 1000)) * pace;
    last = now;
    clock += dt * 1000;
    let busy = false;
    for (const e of eyes) {
      if (e.host && !e.host.isConnected) { e.gone(); continue; }
      for (let left = dt; left > 1e-5; left -= 0.004) if (e.step(Math.min(left, 0.004), clock)) busy = true;
      e.draw();
    }
    if (busy && !document.hidden) requestAnimationFrame(frame); else running = false;
  }
  document.addEventListener('visibilitychange', wake);

  const f = (n) => n.toFixed(2);
  function make(parts, { x: cx, y: cy, r, host = null, reach = 0.38 }) {
    const c = { lid: channel(), low: channel(), tilt: channel(), size: channel(1), sink: channel(), shut: channel(), x: channel(), y: channel() };
    let name = 'open', face = FACES.open, shutSpeed = 30, openAt = 0, slowly = false, rollAt = 0, pulseAt = 0, timer = 0, away = false;
    const want = { x: 0, y: 0 };

    const me = {
      host,
      get name() { return name; },
      face(next) {
        const to = FACES[next] ? next : 'open';
        if (to === name) return;
        name = to;
        face = FACES[to];
        // (an expression never waits for a blink)
        if (openAt) { openAt = 0; c.shut.to = 0; shutSpeed = 34; }
        c.lid.to = face.lid; c.low.to = face.low;
        c.tilt.to = face.tilt || 0; c.size.to = face.size || 1; c.sink.to = face.sink || 0;
        schedule();
        wake();
      },
      look(x, y) { want.x = x; want.y = y; wake(); },
      // a quick one, or the slow one: down, a moment of patience, and up again
      blink(slow = false) {
        if (openAt || rollAt || face === SHUT) return;
        slowly = slow;
        shutSpeed = slow ? 13 : 46;
        c.shut.to = 1;
        openAt = clock + (slow ? 430 : 105);
        wake();
      },
      roll() { openAt = 0; c.shut.to = 0; rollAt = clock + 1; wake(); },
      pulse() { pulseAt = clock + 1; wake(); },
      gone() { away = true; clearTimeout(timer); eyes.delete(me); },
      step(dt, now) {
        if (openAt && now >= openAt) { openAt = 0; shutSpeed = slowly ? 9 : 27; c.shut.to = 0; }
        let tx = want.x, ty = want.y, speed = 19;
        if (face.scan) { tx = Math.sin(now / 520) * 0.95; ty = 0.1; speed = 9; }
        // flustered: anywhere but at you
        if (face.dart) { tx = Math.floor(now / 1100) % 2 ? 0.85 : -0.85; ty = 0.45; speed = 15; }
        // the roll: off to one side, up under the lid, all the way across, and back to you. Really?
        const k = rollAt ? (now - rollAt) / 1250 : 1;
        if (k < 0.8) {
          const p = Math.min(1, Math.max(0, (k - 0.14) / 0.5)), a = Math.PI * p * p * (3 - 2 * p);
          tx = -Math.cos(a) * 1.05;
          ty = 0.1 - Math.sin(a) * 1.3;
          speed = 24;
        } else if (k >= 1) rollAt = 0;
        c.x.to = tx; c.y.to = ty;
        let busy = !!rollAt || !!openAt || !!face.scan || !!face.dart || (pulseAt && now - pulseAt < 300);
        for (const key of ['lid', 'low', 'tilt', 'size', 'sink']) if (ease(c[key], face.speed, dt)) busy = true;
        if (ease(c.shut, shutSpeed, dt)) busy = true;
        if (ease(c.x, speed, dt)) busy = true;
        if (ease(c.y, speed, dt)) busy = true;
        return busy;
      },
      draw() {
        // a lid goes along with the eye a little: up when she looks up, down when she looks down
        const shut = Math.max(0, Math.min(1, c.shut.at));
        const open = 1 - Math.max(0, Math.min(1, c.lid.at / SHUT.lid));
        const lid = Math.max(0, c.lid.at + c.y.at * 0.07 * (1 - open)) * (1 - shut) + SHUT.lid * shut;
        const low = Math.max(0, c.low.at) * (1 - shut) + SHUT.low * shut;
        const slope = Math.tan((c.tilt.at * (1 - shut) * Math.PI) / 180) * r;
        const L = cx - r * 1.12, R = cx + r * 1.12;
        const edge = (y, arch) => `M${f(L)} ${f(y - slope)} Q${f(cx)} ${f(y + arch * 2)} ${f(R)} ${f(y + slope)}`;
        const top = edge(cy - r * 1.06 + lid * 2.12 * r, (lid - 0.46) * 0.8 * r);
        const bottom = edge(cy + r * 1.06 - low * 2.12 * r, (0.54 - low) * 0.8 * r);
        parts.top.setAttribute('d', `${top} V${f(cy - r * 2.2)} H${f(L)} Z`);
        parts.low.setAttribute('d', `${bottom} V${f(cy + r * 2.2)} H${f(L)} Z`);
        parts.topEdge.setAttribute('d', top);
        parts.lowEdge.setAttribute('d', bottom);
        if (parts.look) parts.look.setAttribute('transform', `translate(${f(c.x.at * r * reach)} ${f(c.y.at * r * reach * 0.8 + c.sink.at * r)})`);
        if (parts.iris) {
          const p = pulseAt ? Math.min(1, Math.max(0, (clock - pulseAt) / 280)) : 1, size = c.size.at * (1 + Math.sin(p * Math.PI) * 0.1);
          parts.iris.setAttribute('transform', `translate(${cx} ${cy}) scale(${size.toFixed(3)}) translate(${-cx} ${-cy})`);
        }
      },
    };
    // She blinks by herself only while nothing's the matter: an expression stays on without one getting in the way.
    function schedule() {
      clearTimeout(timer);
      if (away || face !== FACES.open) return;
      timer = setTimeout(() => { if (!document.hidden && !me.still) me.blink(); schedule(); }, 3200 + Math.random() * 4200);
    }
    schedule();
    eyes.add(me);
    me.draw();
    return me;
  }

  // the lids as markup, for a socket with its middle at 0 0 of wherever they're put
  const LIDS = '<path class="pe-lid pe-low"/><path class="pe-edge pe-low-edge"/><path class="pe-lid pe-top"/><path class="pe-edge pe-top-edge"/>';
  const lidsOf = (el) => ({ top: el.querySelector('.pe-top'), topEdge: el.querySelector('.pe-top-edge'), low: el.querySelector('.pe-low'), lowEdge: el.querySelector('.pe-low-edge') });

  // ----- in the camera body: Snappy's expressions, as far as they are hers, too
  const FROM_HERS = { flat: 'annoyed', ew: 'annoyed', dollar: 'annoyed', happy: 'smug', smug: 'smug', proud: 'smug', shine: 'wide', star: 'wide', shock: 'small', shy: 'soft', heart: 'soft',
    puppy: 'sad', sad: 'sad', cry: 'sad', angry: 'angry', wince: 'angry', sus: 'sus', confused: 'puzzled', sleepy: 'tired', sleep: 'closed', wink: 'closed' };
  function adopt(el) {
    const skin = el.querySelector('.m-outfit:not(.off) .pg-skin');
    if (!skin || skin.dataset.live || el.classList.contains('frozen') || el.classList.contains('rack')) return;
    skin.dataset.live = '1';
    const eye = make({ ...lidsOf(skin), look: skin.querySelector('.pg-gl'), iris: skin.querySelector('.pg-il') }, { x: 100, y: 118, r: 31, host: skin, reach: 0.36 });
    let roll = false, mood = '';
    const read = () => {
      if (!skin.isConnected) { seen.disconnect(); return; }
      eye.face(FROM_HERS[el.dataset.eyes] || 'open');
      const rolling = el.classList.contains('act-roll');
      if (rolling && !roll) eye.roll();
      roll = rolling;
      // saving a clip: the lids go off like a shutter
      if (el.dataset.mood !== mood && el.dataset.mood === 'clipping') eye.blink();
      mood = el.dataset.mood;
      eye.look(Number(el.style.getPropertyValue('--lx')) || 0, Number(el.style.getPropertyValue('--ly')) || 0);
    };
    const seen = new MutationObserver(read);
    seen.observe(el, { attributes: true, attributeFilter: ['class', 'data-eyes', 'data-mood', 'style'] });
    read();
  }

  // ----- at the top of the stories: the lids over her glowing eye there, going by her panel's classes
  function panel(el) {
    const socket = el.querySelector('.program-eye');
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'pe-over');
    svg.setAttribute('viewBox', '0 0 40 40');
    svg.innerHTML = `<defs><clipPath id="pe-panel"><circle cx="20" cy="20" r="19.6"/></clipPath></defs><g clip-path="url(#pe-panel)">${LIDS}</g>`;
    socket.append(svg);
    const eye = make(lidsOf(svg), { x: 20, y: 20, r: 19.6, host: svg });
    const read = (changes) => {
      const said = el.dataset.face;
      if (said === 'roll') { if (changes?.some((c) => c.attributeName === 'data-face')) eye.roll(); return; }
      const is = (c) => el.classList.contains(c);
      eye.face(is('pg-tired') ? 'tired' : is('annoyed') ? 'annoyed' : is('wide') ? 'wide' : FACES[said] ? said : 'open');
    };
    new MutationObserver(read).observe(el, { attributes: true, attributeFilter: ['class', 'data-face'] });
    read();
    return eye;
  }

  window.ProgramEye = { make, adopt, panel, LIDS, lidsOf, faces: Object.keys(FACES), get speed() { return pace; }, set speed(v) { pace = Math.max(0.05, Math.min(2, v)); } };
})();
