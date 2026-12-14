// Snappy's body: where she is, how she moves, how she settles. Every copy of her gets one.
//
// She always knows her own pose and how fast each part of it is changing: how high she is, how squashed, how far her
// body bends (feet planted, the top swinging over), how far she's slid, how much she's turned (only a flip or a
// tumble turns her; everything else bends). A move is a short timed curve per channel, always starting from that
// pose, so a move started in the middle of another never jumps. When it ends, stiff, well damped springs settle her.
// Her body is a real shape: it bends and bulges, and her face, button and lens ride along with the bend and lag a
// moment behind. Her eyes act: a move can ask for an expression and a look, and gives them back when it's done.
// Thrown or dropped, she flies under gravity and lands once, as hard as she came down.
//   Motion.of(el)                her body (made on first use)
//   Motion.play(el, name, opts)  a move; Motion.moves lists them
//   Motion.params, Motion.speed  the tunables, and time (1 normal, 0.25 slow motion)
// It runs only while something moves, and never while the window is minimized or hidden.
(() => {
  const params = {
    gravity: 3200,      // her units/s² (she's 180 wide)
    height: 1,          // jump height
    tempo: 1,           // how quick the moves are
    bend: 1,            // how far her body bends in a move
    bounce: 0,          // what comes back from a hard landing (0: she lands once and stays down)
    landing: 1,         // how hard a landing squashes her
    settle: 900,        // spring back to rest: stiffness...
    settleDamp: 0.92,   // ...and damping, 1 = no overshoot at all
    parts: 0.5,         // how much her face and button lag behind
    partsStiff: 900,
  };
  const DEFAULTS = { ...params };
  let speed = 1, away = false;
  // her body: a rounded box from (10, 54), 180 by 128, corners of 44; she stands on its bottom edge
  const BX = 10, BY = 54, BW = 180, BH = 128, BR = 44, FEET = BY + BH, MID = BX + BW / 2, SHADOW_Y = 194;
  const MAX_SQUASH = 0.24;
  const CH = ['h', 's', 'r', 'x', 'b', 'fy'];
  const bodies = new Map();

  const E = {
    lin: (t) => t,
    in2: (t) => t * t,
    out2: (t) => 1 - (1 - t) * (1 - t),
    io2: (t) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2),
    in3: (t) => t * t * t,
    out3: (t) => 1 - (1 - t) ** 3,
    io3: (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2),
    hold: (t) => (t < 1 ? 0 : 1), // stays put, then it's there
    back: (t) => { const c = 1.6; return 1 + (c + 1) * (t - 1) ** 3 + c * (t - 1) ** 2; },
  };
  const part = () => ({ x: 0, y: 0, vx: 0, vy: 0 });

  // ----- her outline: the rounded box, as points all the way round (so it can bend)
  const OUTLINE = (() => {
    const pts = [], arc = (cx, cy, a0) => { for (let i = 0; i <= 10; i++) { const a = a0 + (i / 10) * (Math.PI / 2); pts.push([cx + Math.cos(a) * BR, cy + Math.sin(a) * BR]); } };
    const edge = (x0, y0, x1, y1) => { for (let i = 1; i < 8; i++) pts.push([x0 + ((x1 - x0) * i) / 8, y0 + ((y1 - y0) * i) / 8]); };
    arc(BX + BW - BR, BY + BH - BR, 0); edge(BX + BW - BR, FEET, BX + BR, FEET);
    arc(BX + BR, BY + BH - BR, Math.PI / 2); edge(BX, BY + BH - BR, BX, BY + BR);
    arc(BX + BR, BY + BR, Math.PI); edge(BX + BR, BY, BX + BW - BR, BY);
    arc(BX + BW - BR, BY + BR, Math.PI * 1.5); edge(BX + BW, BY + BR, BX + BW, BY + BH - BR);
    return pts;
  })();
  // A bend curves her along her spine, a line from her feet up through her middle: her feet stay put, every slice of
  // her keeps its width and turns with the spine, so she curves like a body and keeps her round corners. bend is how
  // far her top ends up to the side. bent(bend, x, y) is where a point of her goes; turn(bend, y) how far it turns (deg).
  const curve = (bend) => (2 * bend) / (BH * BH);
  function bent(bend, x, y) {
    const c = curve(bend), t = FEET - y, u = x - MID;
    if (Math.abs(c) < 1e-7) return [x, y];
    const a = c * t;
    return [MID + (1 - Math.cos(a)) / c + u * Math.cos(a), FEET - Math.sin(a) / c + u * Math.sin(a)];
  }
  const turn = (bend, y) => (curve(bend) * (FEET - y) * 180) / Math.PI;

  function of(el) {
    let b = bodies.get(el);
    if (b) return b;
    const phys = el.querySelector('.m-phys');
    if (!phys) return null;
    b = {
      el, phys, shadow: el.querySelector('.m-phys-shadow'), rect: el.querySelector('.m-body'), path: el.querySelector('.m-body-bend'),
      parts: { face: el.querySelector('.m-j-face'), shutter: el.querySelector('.m-j-shutter'), rec: el.querySelector('.m-j-rec'), view: el.querySelector('.m-j-view') },
      h: 0, s: 0, r: 0, x: 0, b: 0, fy: 0, v: { h: 0, s: 0, r: 0, x: 0, b: 0, fy: 0 },
      rest: { s: 0, r: 0, x: 0, b: 0, fy: 0 },
      air: false, held: false, flying: false, stay: false, range: Infinity, ceiling: Infinity, grab: null,
      anim: null, queued: null, clock: 0, tasks: [], onLand: null, acting: false,
      jig: { face: part() }, last: { vh: 0, vx: 0, vs: 0, vb: 0 }, rides: [], dressed: 0, prop: null,
    };
    bodies.set(el, b);
    return b;
  }

  const after = (b, ms, fn) => b.tasks.push({ at: b.clock + ms / 1000 / params.tempo, fn });
  const still = (b) => !b.anim && !b.air && !b.held && !b.tasks.length && !b.queued
    && ['s', 'r', 'x', 'b', 'fy'].every((c) => Math.abs(b[c] - b.rest[c]) < (c === 's' ? 0.0008 : 0.03))
    && CH.every((c) => Math.abs(b.v[c]) < 0.05)
    && Object.values(b.jig).every((p) => Math.abs(p.x) + Math.abs(p.y) + Math.abs(p.vx) + Math.abs(p.vy) < 0.05);

  // ----- her eyes in a move: an expression and a look, for a while or until the move gives them back
  // (blink: the change hides behind a blink, for the emotes; a quick move has no time for that)
  function act(b, eyes, look, ms = 0, blink = false) {
    if (eyes !== undefined) window.Mascot?.eyes(b.el, eyes, blink);
    if (look !== undefined) window.Mascot?.gaze(b.el, look);
    b.acting = true;
    if (ms) after(b, ms, () => calm(b));
  }
  function calm(b, blink = false) {
    if (!b.acting) return;
    b.acting = false;
    window.Mascot?.eyes(b.el, null, blink);
    window.Mascot?.gaze(b.el, null);
  }
  // something of her outfit joins in (its look while it does is in the css, under this class)
  function prop(b, cls) {
    if (b.prop) b.el.classList.remove(b.prop);
    b.prop = cls;
    if (cls) { void b.el.getBoundingClientRect(); b.el.classList.add(cls); }
  }

  // A move: per channel, keys [ms, value, easing]. The first key is always where she is right now.
  function start(b, tracks, then = null) {
    const t = {};
    for (const [ch, keys] of Object.entries(tracks)) {
      const k = keys.map(([ms, v, e]) => [ms / 1000 / params.tempo, v, e || 'io2']);
      k.unshift([0, b[ch], 'lin']);
      t[ch] = k;
    }
    b.anim = { t: 0, tracks: t, end: Math.max(...Object.values(t).map((k) => k[k.length - 1][0])), then };
  }
  function sample(keys, t) {
    if (t >= keys[keys.length - 1][0]) return keys[keys.length - 1][1];
    for (let i = 1; i < keys.length; i++) {
      if (t <= keys[i][0]) {
        const [t0, v0] = keys[i - 1], [t1, v1, e] = keys[i];
        const k = t1 > t0 ? (t - t0) / (t1 - t0) : 1;
        return v0 + (v1 - v0) * E[e](k);
      }
    }
    return keys[keys.length - 1][1];
  }
  function settle(b, ch, k, dt, rest = b.rest[ch]) {
    const d = 2 * Math.sqrt(k) * params.settleDamp;
    b.v[ch] += ((rest - b[ch]) * k - b.v[ch] * d) * dt;
    b[ch] += b.v[ch] * dt;
  }

  // (planned: the end of one of her own jumps, nothing to wince about)
  function land(b, impact, planned = false) {
    b.h = 0;
    if (impact > 900 && params.bounce > 0) { b.v.h = impact * params.bounce; b.air = true; return; }
    b.v.h = 0;
    b.air = false;
    const sq = Math.min(MAX_SQUASH, impact * 0.0001 * params.landing);
    const tracks = sq > 0.02 ? { s: [[45, -sq, 'out2'], [75, -sq * 0.9, 'lin']] } : {};
    const hard = impact > 1500;
    if (b.flying) {
      b.flying = false;
      b.rest.x = b.stay ? b.x : 0;
      b.v.x *= 0.2;
      b.v.r = 0;
      // however she was tumbling, she rolls back onto her feet the short way
      b.r = ((b.r % 360) + 540) % 360 - 180;
      if (Math.abs(b.r) > 4) tracks.r = [[Math.min(380, 120 + Math.abs(b.r) * 1.4), 0, 'out3']];
    }
    if (Object.keys(tracks).length) start(b, tracks);
    const then = b.onLand;
    b.onLand = null;
    if (then) then(impact);
    else if (hard && !planned) {
      // that hurt a little: eyes shut tight, then she shakes it off
      act(b, 'wince', [0, 0.2]);
      after(b, 380, () => { shakeOff(b); act(b, null, null, 380); });
    }
  }
  // a flip cut short: turn round her feet again from here on, moved so she doesn't jump, and let her land upright
  function unspin(b) {
    if (!b.spin) return;
    b.spin = false;
    const a = (b.r * Math.PI) / 180, k = BH / 2;
    b.x -= k * Math.sin(a);
    b.h += k * (1 - Math.cos(a));
    b.v.r = 0;
    if (b.h > 0) { b.air = true; b.flying = true; }
  }
  const shakeOff = (b) => start(b, { b: [[80, 5, 'out2'], [180, -4, 'io2'], [280, 0, 'io2']] });

  function step(b, dt) {
    b.clock += dt;
    for (const t of b.tasks.filter((x) => x.at <= b.clock)) { b.tasks.splice(b.tasks.indexOf(t), 1); t.fn(); }
    if (b.queued && !b.air && !b.held && !(b.anim && b.anim.tracks.h)) { const q = b.queued; b.queued = null; q(); }
    const before = Object.fromEntries(CH.map((c) => [c, b[c]]));
    const driven = new Set();
    if (b.anim) {
      const a = b.anim;
      a.t += dt;
      for (const [ch, keys] of Object.entries(a.tracks)) { b[ch] = sample(keys, a.t); driven.add(ch); }
      // (her speed comes from the move itself, taken before the move hands over: a flip ending at 360 and starting
      // again from 0 is not a spin)
      for (const ch of driven) b.v[ch] = (b[ch] - before[ch]) / dt;
      if (a.t >= a.end) {
        b.anim = null;
        if (a.tracks.h) { b.h = 0; b.v.h = 0; }
        a.then?.();
      }
    }
    if (!driven.has('h') && !b.held && (b.air || b.h > 0)) {
      b.air = true;
      b.v.h -= params.gravity * dt;
      b.h += b.v.h * dt;
      if (b.h > b.ceiling) { b.h = b.ceiling; b.v.h = -Math.abs(b.v.h) * 0.3; }
      if (b.h <= 0) land(b, -b.v.h);
    }
    if (!driven.has('s')) settle(b, 's', params.settle, dt, b.air && !b.held ? Math.min(0.1, Math.abs(b.v.h) * 0.00005) : b.rest.s);
    if (!driven.has('r')) {
      if (b.flying && b.air) b.r += b.v.r * dt;
      else settle(b, 'r', params.settle * 0.45, dt);
    }
    if (!driven.has('x') && !b.held) {
      if (b.flying && b.air) {
        b.x += b.v.x * dt;
        if (Math.abs(b.x) > b.range) { b.x = Math.sign(b.x) * b.range; b.v.x *= -0.4; b.v.r *= -0.6; }
      } else settle(b, 'x', params.settle * 0.35, dt);
    }
    // the bend: held or flying sideways, her top trails behind
    if (!driven.has('b')) settle(b, 'b', params.settle * 0.55, dt, b.held || b.flying ? Math.max(-26, Math.min(26, -b.v.x * 0.02)) : b.rest.b);
    if (!driven.has('fy')) settle(b, 'fy', params.settle * 0.7, dt);
    b.s = Math.max(-MAX_SQUASH, Math.min(MAX_SQUASH, b.s));

    // ----- her parts lag behind, pushed the opposite way to how her body speeds up and bends
    const clamp = (v, m) => Math.max(-m, Math.min(m, v));
    const ay = clamp((b.v.h - b.last.vh) / dt, 30000);
    const ax = clamp((b.v.x - b.last.vx) / dt, 30000);
    const as = clamp((b.v.s - b.last.vs) / dt, 400);
    const ab = clamp((b.v.b - b.last.vb) / dt, 30000);
    b.last = { vh: b.v.h, vx: b.v.x, vs: b.v.s, vb: b.v.b };
    const k = params.partsStiff, d = 2 * Math.sqrt(k) * 0.9;
    for (const [name, [lever, give, max, y]] of Object.entries({ face: [62, 0.15, 3, 125] })) {
      const p = b.jig[name];
      const up = ay + as * lever, side = ax + ab * ((FEET - y) / BH) ** 2;
      p.vy += (-p.y * k - p.vy * d + up * give * params.parts) * dt;
      p.vx += (-p.x * k - p.vx * d - side * give * params.parts) * dt;
      p.y = clamp(p.y + p.vy * dt, max);
      p.x = clamp(p.x + p.vx * dt, max);
    }
  }

  // What she's wearing, piece by piece. data-ride="face" moves with her eyes (a mouth, whiskers), data-ride="x y" sits
  // on that point of her. Everything else is worked out from where it's drawn: something small (a hat, a lens, a badge)
  // is carried along whole from its middle, something as big as she is (a new body) is bent exactly like her own.
  const SVGNS = 'http://www.w3.org/2000/svg';
  const LEAF = 'path, rect, circle, ellipse, line, polygon, polyline, text, image, foreignObject';
  function ridesOf(el) {
    const out = [];
    const carry = (node, box) => {
      const g = document.createElementNS(SVGNS, 'g');
      g.setAttribute('class', 'm-ride');
      node.replaceWith(g);
      g.appendChild(node);
      out.push({ el: g, x: box.x + box.width / 2, y: box.y + box.height / 2 });
    };
    const walk = (node) => {
      if (node.matches('clipPath, defs, mask, style, title, linearGradient, radialGradient') || node.classList.contains('m-ride')) return;
      const box = node.getBBox();
      if (!box.width && !box.height) return;
      const big = box.width > 100 || box.height > 75;
      if (node.matches('g') && big && !node.hasAttribute('clip-path') && !node.hasAttribute('transform')) { for (const c of [...node.children]) walk(c); return; }
      if (!big || node.matches('g') || node.hasAttribute('transform')) { carry(node, box); return; }
      if (node.matches('image, foreignObject')) {
        // a picture can't be bent: it leans over from her feet instead
        carry(node, box);
        out[out.length - 1].lean = true;
        return;
      }
      const path = outlineOf(node);
      if (path) out.push(path); else carry(node, box);
    };
    for (const g of el.querySelectorAll('.m-outfit:not(.off) > .m-ride')) {
      const parts = [...g.querySelectorAll('[data-ride]')];
      for (const p of parts) {
        const [x, y] = p.dataset.ride.split(' ').map(Number);
        out.push(p.dataset.ride === 'face' ? { el: p, face: true } : { el: p, x, y });
      }
      if (parts.length) continue;
      const box = g.getBBox();
      // (one small thing, a hat say, stays in one piece)
      if (!g.querySelector(LEAF) || (box.width <= 130 && box.height <= 75)) out.push({ el: g, x: MID, y: box.y + box.height / 2 });
      else for (const c of [...g.children]) walk(c);
    }
    return out;
  }
  // a big shape as points along its edge, so it can bend; a box becomes a path that looks just the same
  function outlineOf(node) {
    let path = node;
    if (node.matches('rect')) {
      const n = (a) => Number(node.getAttribute(a) || 0), x = n('x'), y = n('y'), w = n('width'), h = n('height'), r = Math.min(n('rx'), w / 2, h / 2);
      path = document.createElementNS(SVGNS, 'path');
      for (const a of node.attributes) if (!['x', 'y', 'width', 'height', 'rx', 'ry'].includes(a.name)) path.setAttribute(a.name, a.value);
      path.setAttribute('d', r ? `M${x + r} ${y} H${x + w - r} A${r} ${r} 0 0 1 ${x + w} ${y + r} V${y + h - r} A${r} ${r} 0 0 1 ${x + w - r} ${y + h} H${x + r} A${r} ${r} 0 0 1 ${x} ${y + h - r} V${y + r} A${r} ${r} 0 0 1 ${x + r} ${y} Z`
        : `M${x} ${y} H${x + w} V${y + h} H${x} Z`);
      node.replaceWith(path);
    } else if (!node.matches('path')) return null;
    const d = path.getAttribute('d'), subs = d.split(/(?=M)/).filter((t) => t.trim());
    if (/m/.test(d)) return null;
    const probe = document.createElementNS(SVGNS, 'path');
    const lines = subs.map((sub) => {
      probe.setAttribute('d', sub);
      const len = probe.getTotalLength(), count = Math.max(2, Math.min(260, Math.ceil(len / 2.5))), pts = [];
      for (let i = 0; i <= count; i++) { const q = probe.getPointAtLength((len * i) / count); pts.push([q.x, q.y]); }
      return { pts, closed: /z\s*$/i.test(sub) };
    });
    return { el: path, d, lines };
  }
  const bentPath = (lines, bend, bulge) => lines.map(({ pts, closed }) => pts.map(([x, y], i) => {
    const [px, py] = bent(bend, x + swell(bulge, x, y), y);
    return `${i ? 'L' : 'M'}${f(px)} ${f(py)}`;
  }).join('') + (closed ? 'Z' : '')).join('');
  // squashed, her sides bulge out
  const swell = (bulge, x, y) => (y <= BY || y >= FEET ? 0
    : bulge * Math.sin((Math.PI * (y - BY)) / BH) * Math.min(1, Math.abs(x - MID) / (BW / 2)) ** 3 * (x < MID ? -1 : 1));

  const f = (n, d = 2) => n.toFixed(d);
  function draw(b) {
    // squash and stretch from her feet; her sides bulge a little when squashed
    const sy = 1 + b.s, sx = 1 - b.s * 0.42;
    // a flip turns her round her middle; standing, tilting or tumbling, she turns round her feet
    const py = b.spin ? BY + BH / 2 : FEET;
    b.phys.setAttribute('transform', `translate(${f(b.x)} ${f(-b.h)}) translate(${MID} ${py}) rotate(${f(b.r)}) translate(${-MID} ${-py}) translate(${MID} ${FEET}) scale(${f(sx, 4)} ${f(sy, 4)}) translate(${-MID} ${-FEET})`);
    if (b.dressed !== b.el._dressed) { b.dressed = b.el._dressed; b.rides = ridesOf(b.el); }
    const bend = b.b, bulge = Math.max(0, -b.s) * 16;
    const shaped = Math.abs(bend) > 0.05 || bulge > 0.3;
    if (b.path && b.rect) {
      if (shaped) {
        let d = '';
        for (const [x, y] of OUTLINE) {
          const [px, py] = bent(bend, x + swell(bulge, x, y), y);
          d += `${d ? 'L' : 'M'}${f(px)} ${f(py)}`;
        }
        b.path.setAttribute('d', `${d}Z`);
        b.path.style.display = '';
        b.rect.style.visibility = 'hidden';
      } else if (b.path.style.display !== 'none') {
        b.path.style.display = 'none';
        b.rect.style.visibility = '';
      }
    }
    if (b.shadow) {
      const k = 1 / (1 + b.h / 160);
      b.shadow.setAttribute('transform', `translate(${f(b.x)} 0) translate(${MID} ${SHADOW_Y}) scale(${f(k * sx, 4)} ${f(k, 4)}) translate(${-MID} ${-SHADOW_Y})`);
      b.shadow.style.opacity = f(0.35 + 0.65 * k, 3);
    }
    // her parts go where the bend carries them, tilted with it, plus their own lag
    const { face, shutter, rec, view } = b.parts, j = b.jig;
    // (each part moves with the point of her it sits on, and turns with it: the face a little less, so she reads well)
    const at = (y, ox, oy, cx, k = 1) => { const [px, py] = bent(bend, cx, y); return `translate(${f(px - cx + ox)} ${f(py - y + oy)}) rotate(${f(turn(bend, y) * k)} ${cx} ${y})`; };
    // the button, the lens and the viewfinder are built into her: they go exactly where her body goes, no lag at all.
    // Only her eyes are soft enough to trail a touch behind.
    face?.setAttribute('transform', at(125, j.face.x, j.face.y + b.fy, MID));
    rec?.setAttribute('transform', at(82, 0, 0, 158));
    view?.setAttribute('transform', at(82, 0, 0, 53));
    shutter?.setAttribute('transform', at(BY, 0, 0, 62));
    // and what she's wearing: each piece stays where it sits on her
    for (const r of b.rides) {
      if (r.lines) { if (shaped) r.el.setAttribute('d', bentPath(r.lines, bend, bulge)); else if (r.shaped) r.el.setAttribute('d', r.d); r.shaped = shaped; }
      else if (r.lean) r.el.setAttribute('transform', `matrix(1 0 ${f(-bend / BH, 4)} 1 ${f((bend * FEET) / BH)} 0)`);
      else r.el.setAttribute('transform', r.face ? at(125, j.face.x, j.face.y + b.fy, MID) : at(r.y, 0, 0, r.x));
    }
  }

  // ----- the loop: only while something moves, never while nobody can see her
  let running = false, last = 0;
  const visible = () => !document.hidden && !away;
  function wake() {
    if (running || !visible()) return;
    running = true;
    last = performance.now();
    requestAnimationFrame(frame);
  }
  function frame(now) {
    if (!visible()) { running = false; return; }
    const dt = Math.min(0.05, (now - last) / 1000) * speed;
    last = now;
    let busy = false;
    for (const [el, b] of bodies) {
      if (!el.isConnected) { bodies.delete(el); continue; }
      for (let left = dt; left > 1e-6; left -= 1 / 240) step(b, Math.min(left, 1 / 240));
      draw(b);
      if (!still(b)) busy = true;
    }
    if (busy) requestAnimationFrame(frame); else running = false;
  }
  document.addEventListener('visibilitychange', () => { if (visible()) wake(); });
  window.snappy?.on?.('windowMinimized', (m) => { away = !!m; if (!away) wake(); });

  // ----- moves. Times in ms at tempo 1; B() scales a bend. A move that needs the ground waits until she's on it.
  const H = () => 150 * params.height;
  const B = (v) => v * params.bend;
  const MOVES = {
    jump(b, { power = 1 } = {}) {
      const h = H() * power;
      // eyes down to gather herself, up as she goes, bright at the top
      act(b, undefined, [0, 0.5]);
      after(b, 110, () => act(b, undefined, [0, -0.7]));
      after(b, 380, () => act(b, 'joy'));
      start(b, {
        s: [[110, -0.14 * Math.min(1.3, power), 'out2'], [170, 0.09, 'out2'], [420, 0.01, 'io2'], [560, 0.04, 'in2'], [600, 0.06, 'lin']],
        h: [[110, 0, 'lin'], [420, h, 'out3'], [470, h, 'lin'], [600, 0, 'in3']],
        fy: [[110, 2.5, 'out2'], [170, -2.5, 'out2'], [420, 0, 'io2']],
      }, () => { land(b, 900 + 700 * power, true); after(b, 220, () => calm(b)); });
    },
    bigjump(b) { MOVES.jump(b, { power: 1.6 }); },
    hop(b) { start(b, { s: [[50, 0.06, 'out2'], [150, 0.02, 'io2']], h: [[80, 22, 'out2'], [160, 0, 'in2']] }, () => land(b, 650, true)); },
    flip(b) {
      const h = H() * 1.5;
      b.spin = true;
      act(b, undefined, [0, -0.6]);
      after(b, 150, () => act(b, 'shock'));
      start(b, {
        s: [[120, -0.22, 'out2'], [180, 0.14, 'out2'], [470, 0, 'io2'], [640, 0.08, 'lin']],
        h: [[120, 0, 'lin'], [470, h, 'out3'], [510, h, 'lin'], [690, 0, 'in3']],
        r: [[150, 0, 'lin'], [640, 360, 'io3'], [690, 360, 'lin']],
      }, () => { b.r = 0; b.v.r = 0; b.spin = false; land(b, 1800, true); act(b, 'joy', [0, 0], 700); });
    },
    // pressed flat: eyes squeezed shut, her sides bulge
    squish(b) {
      act(b, 'wince');
      start(b, { s: [[70, -0.17, 'out2'], [260, -0.17, 'lin']], fy: [[70, 3, 'out2'], [260, 3, 'lin']] }, () => act(b, null, null, 120));
    },
    // reaching up, eyes closed, a little shiver at the top, then letting it all out
    stretch(b) {
      act(b, 'happy', [0, -0.4]);
      start(b, {
        s: [[120, -0.04, 'out2'], [450, 0.11, 'io2'], [900, 0.12, 'lin'], [1080, -0.04, 'in2'], [1280, 0, 'io2']],
        fy: [[450, -2, 'io2'], [900, -2, 'lin'], [1080, 2, 'in2'], [1280, 0, 'io2']],
      }, () => act(b, null, null, 150));
    },
    // a happy wiggle, her top swinging from her planted feet
    wobble(b) {
      act(b, 'joy');
      start(b, { b: [[110, B(8), 'out2'], [280, B(-6), 'io2'], [430, B(2.5), 'io2'], [560, 0, 'io2']], s: [[110, -0.02, 'out2'], [560, 0, 'io2']] }, () => act(b, null, null, 120));
    },
    nod(b) {
      act(b, 'happy', [0, 0.3]);
      start(b, {
        fy: [[100, 5, 'out2'], [210, 0, 'io2'], [310, 4, 'out2'], [440, 0, 'io2']],
        s: [[100, -0.04, 'out2'], [210, 0, 'io2'], [310, -0.03, 'out2'], [440, 0, 'io2']],
      }, () => act(b, null, null, 100));
    },
    // no, no, no: eyes shut tight, her top swinging side to side
    shake(b) {
      act(b, 'sleep');
      start(b, { b: [[80, B(8), 'out2'], [200, B(-8), 'io2'], [320, B(5), 'io2'], [440, 0, 'io2']] }, () => act(b, 'flat', [0, 0], 450));
    },
    // leaning over to have a look, eyes first
    lean(b, { dir = 1 } = {}) {
      act(b, 'shine', [dir, 0.1]);
      start(b, {
        b: [[320, B(13 * dir), 'out3'], [1000, B(13 * dir), 'lin'], [1250, 0, 'io2']],
        x: [[320, 3 * dir, 'out3'], [1000, 3 * dir, 'lin'], [1250, 0, 'io2']],
      }, () => act(b, null, null, 80));
    },
    bounce(b) {
      let n = 0;
      act(b, 'joy');
      const again = () => {
        if (++n > 3) { after(b, 200, () => calm(b)); return; }
        start(b, {
          s: [[90, -0.1, 'out2'], [140, 0.07, 'out2'], [320, 0.01, 'io2'], [420, 0.04, 'lin']],
          h: [[90, 0, 'lin'], [300, 80 * params.height, 'out3'], [330, 80 * params.height, 'lin'], [420, 0, 'in3']],
        }, () => { land(b, 1000, true); after(b, 40, again); });
        act(b, 'joy');
      };
      again();
    },
    // seeing stars: spiral eyes, her top going round in circles that slowly die down
    dizzy(b) {
      act(b, 'dizzy');
      const bend = [], s = [], fy = [];
      for (let i = 1; i <= 10; i++) {
        const k = 1 - i / 11, t = i * 150, a = i * 1.3;
        bend.push([t, B(Math.sin(a) * 7 * k), 'io2']);
        s.push([t, Math.cos(a) * 0.02 * k, 'io2']);
        fy.push([t, Math.cos(a) * 1.5 * k, 'io2']);
      }
      bend.push([1750, 0, 'io2']); s.push([1750, 0, 'io2']); fy.push([1750, 0, 'io2']);
      start(b, { b: bend, s, fy }, () => act(b, null, null, 300));
    },
    // from way up: eyes wide all the way down
    drop(b) {
      b.anim = null; b.h = 420; b.v.h = 0; b.air = true; b.flying = false;
      act(b, 'shock', [0, 0.6]);
      b.onLand = (impact) => {
        act(b, 'wince', [0, 0.2]);
        after(b, 380, () => { shakeOff(b); act(b, null, null, 380); });
        void impact;
      };
    },
  };

  // ----- emotes: little performances. Each has a beginning, something that happens, and an end; her eyes lead and her
  // body follows. Bends stay small, what makes them read is the timing.
  const feel = (b, eyes, look) => act(b, eyes, look, 0, true);
  const done = (b) => calm(b, true);
  const EMOTES = {
    // it starts as a giggle, gets her completely, and leaves her out of breath
    laugh(b) {
      feel(b, 'happy', [0, 0]);
      after(b, 420, () => feel(b, 'laugh'));
      const s = [], fy = [], bend = [[420, 0, 'lin'], [620, B(-5), 'out2'], [1500, B(4), 'io2'], [2000, 0, 'io2']];
      let t = 0;
      for (let i = 0; i < 13; i++) {
        const big = i < 3 ? 0.35 : i < 10 ? 1 : 0.5, ms = i < 10 ? 70 : 95;
        s.push([t + ms, 0.045 * big, 'out2'], [t + ms * 2, -0.05 * big, 'in2']);
        fy.push([t + ms, -2.5 * big, 'out2'], [t + ms * 2, 2 * big, 'in2']);
        t += ms * 2;
      }
      // the big breath after
      s.push([t + 330, 0.07, 'io2'], [t + 700, -0.03, 'io2'], [t + 900, 0, 'io2']);
      fy.push([t + 330, -2, 'io2'], [t + 700, 1, 'io2'], [t + 900, 0, 'io2']);
      after(b, t + 60, () => feel(b, 'happy'));
      start(b, { s, fy, b: bend }, () => done(b));
    },
    // holding it back, a wobble, and then the rivers: three sobs and a sniff
    cry(b) {
      feel(b, 'puppy', [0, 0.5]);
      after(b, 750, () => feel(b, 'cry', [0, 0]));
      const s = [[500, -0.05, 'io2'], [750, 0.05, 'out2']], fy = [[500, 4, 'io2'], [750, -1, 'out2']];
      let t = 750;
      for (let i = 0; i < 3; i++) {
        s.push([t + 120, -0.12, 'out2'], [t + 430, -0.07, 'lin'], [t + 520, 0.02, 'out2'], [t + 590, -0.01, 'lin']);
        fy.push([t + 120, 6, 'out2'], [t + 430, 5, 'lin'], [t + 520, 1, 'out2'], [t + 590, 2, 'lin']);
        t += 590;
      }
      after(b, t + 60, () => feel(b, 'sad', [0.3, 0.6]));
      s.push([t + 500, -0.04, 'io2'], [t + 570, 0.03, 'out2'], [t + 760, -0.03, 'io2'], [t + 1200, 0, 'io2']);
      fy.push([t + 500, 3, 'io2'], [t + 570, 0, 'out2'], [t + 760, 2, 'io2'], [t + 1200, 0, 'io2']);
      start(b, { s, fy }, () => done(b));
    },
    // makes herself small, looks up, and waits... a tiny bob: please?
    puppy(b) {
      feel(b, 'puppy', [0, -0.55]);
      start(b, {
        s: [[380, -0.1, 'io2'], [1100, -0.1, 'lin'], [1210, -0.05, 'out2'], [1330, -0.1, 'io2'], [1440, -0.05, 'out2'], [1560, -0.1, 'io2'], [2200, -0.1, 'lin'], [2500, 0, 'io2']],
        fy: [[380, 3, 'io2'], [2200, 3, 'lin'], [2500, 0, 'io2']],
        b: [[1650, 0, 'lin'], [1950, B(6), 'io2'], [2200, B(6), 'lin'], [2500, 0, 'io2']],
      }, () => done(b));
    },
    // turns away, risks a peek, gets caught and looks away again
    shy(b) {
      feel(b, 'shy', [-0.9, 0.7]);
      after(b, 1050, () => act(b, 'shy', [0.15, -0.1]));
      after(b, 1550, () => act(b, 'shy', [-1, 0.85]));
      start(b, {
        b: [[350, B(-7), 'out2'], [1050, B(-7), 'lin'], [1300, B(-3), 'io2'], [1550, B(-3), 'lin'], [1680, B(-9), 'out2'], [2400, B(-8), 'lin'], [2750, 0, 'io2']],
        s: [[350, -0.05, 'out2'], [1050, -0.05, 'lin'], [1300, -0.01, 'io2'], [1550, -0.01, 'lin'], [1680, -0.1, 'out2'], [2400, -0.08, 'lin'], [2750, 0, 'io2']],
      }, () => done(b));
    },
    // a little hop into the pose, eyes closed: that was me. One eye opens: you did see that, right? Good. Nods to herself
    proud(b) {
      act(b, 'happy', [0, 0]);
      after(b, 980, () => feel(b, 'proud', [0.25, 0.1]));
      after(b, 1900, () => feel(b, 'happy', [0, 0]));
      start(b, {
        s: [[100, -0.1, 'out2'], [160, 0.07, 'out2'], [270, 0.01, 'io2'], [370, 0.04, 'lin']],
        h: [[100, 0, 'lin'], [240, 34, 'out3'], [270, 34, 'lin'], [370, 0, 'in3']],
      }, () => {
        land(b, 900, true);
        start(b, {
          s: [[60, -0.08, 'out2'], [300, 0.05, 'io2'], [1500, 0.05, 'lin'], [1620, -0.02, 'io2'], [1760, 0.04, 'io2'], [1880, -0.02, 'io2'], [2100, 0, 'io2']],
          b: [[60, 0, 'lin'], [320, B(-6), 'out3'], [620, B(-6), 'lin'], [820, B(-2), 'io2'], [1400, B(-2), 'lin'], [1560, 0, 'io2']],
          fy: [[60, 2, 'out2'], [300, -4, 'out3'], [620, -4, 'lin'], [820, 0, 'io2'], [1500, -2, 'io2'], [1620, 4, 'io2'], [1760, -1, 'io2'], [1880, 4, 'io2'], [2100, 0, 'io2']],
        }, () => done(b));
      });
    },
    // hmm... the other side... and then she's got it
    think(b) {
      feel(b, 'think', [0.8, -0.8]);
      after(b, 1150, () => act(b, 'think', [-0.7, -0.8]));
      after(b, 2150, () => act(b, 'shock', [0, -0.2]));
      start(b, {
        b: [[400, B(6), 'io2'], [1150, B(6), 'lin'], [1550, B(-5), 'io2'], [2130, B(-5), 'lin'], [2230, 0, 'out2']],
        s: [[400, -0.02, 'io2'], [2130, -0.03, 'lin'], [2230, 0.08, 'out2'], [2420, 0.05, 'lin']],
        fy: [[400, -1, 'io2'], [2130, 1, 'lin'], [2230, -3, 'out2'], [2420, -2, 'lin']],
      }, () => { act(b, 'joy', [0, 0]); MOVES.hop(b); after(b, 700, () => done(b)); });
    },
    // tries it from one side, blinks, tries it from the other. No.
    confused(b) {
      feel(b, 'confused', [0.4, -0.2]);
      after(b, 950, () => act(b, 'confused', [-0.4, -0.2]));
      start(b, {
        b: [[260, B(9), 'out3'], [950, B(9), 'lin'], [1230, B(-9), 'io2'], [1950, B(-9), 'lin'], [2250, 0, 'io2']],
        s: [[120, -0.03, 'out2'], [260, 0.02, 'io2'], [950, 0.02, 'lin'], [1090, -0.03, 'io2'], [1230, 0.02, 'io2'], [1950, 0.02, 'lin'], [2250, 0, 'io2']],
      }, () => done(b));
    },
    // gets low, checks one side, slowly the other, then stares right at you
    sus(b) {
      feel(b, 'sus', [-1, 0]);
      after(b, 950, () => act(b, 'sus', [1, 0]));
      after(b, 1900, () => act(b, 'sus', [0, 0.1]));
      start(b, {
        s: [[350, -0.07, 'io2'], [1900, -0.07, 'lin'], [2080, 0.03, 'out2'], [2900, 0.03, 'lin'], [3150, 0, 'io2']],
        b: [[350, B(-4), 'io2'], [950, B(-4), 'lin'], [1500, B(5), 'io2'], [1900, B(5), 'lin'], [2080, 0, 'out2']],
      }, () => done(b));
    },
    // sinking, sinking... asleep. Jolts up: was not! And it starts again
    sleepy(b) {
      feel(b, 'sleepy', [0, 0.4]);
      after(b, 1350, () => feel(b, 'sleep'));
      after(b, 2150, () => act(b, 'shock', [0, 0]));
      after(b, 2450, () => act(b, 'shock', [-0.8, 0]));
      after(b, 2800, () => act(b, 'shock', [0.8, 0]));
      after(b, 3200, () => feel(b, 'sleepy', [0, 0.3]));
      start(b, {
        s: [[700, -0.05, 'io2'], [850, -0.03, 'out2'], [1500, -0.12, 'io2'], [2130, -0.13, 'lin'], [2220, 0.1, 'out3'], [2400, 0.03, 'io2'], [3200, 0.02, 'lin'], [3900, -0.04, 'io2'], [4300, 0, 'io2']],
        fy: [[700, 4, 'io2'], [850, 2, 'out2'], [1500, 8, 'io2'], [2130, 9, 'lin'], [2220, -4, 'out3'], [2400, 0, 'io2'], [3200, 0, 'lin'], [3900, 3, 'io2'], [4300, 0, 'io2']],
        b: [[700, B(2), 'io2'], [1500, B(7), 'io2'], [2130, B(7), 'lin'], [2220, 0, 'out3']],
      }, () => done(b));
    },
    // sees it, can't believe it, rises up trembling, and has to jump
    star(b) {
      act(b, 'shock', [0, -0.2]);
      after(b, 380, () => feel(b, 'star', [0, 0]));
      const s = [[90, 0.05, 'out2'], [380, 0.03, 'lin']], bend = [[380, 0, 'lin']];
      for (let i = 0; i < 12; i++) { s.push([440 + i * 60, 0.03 + i * 0.005, 'lin']); bend.push([440 + i * 60, B(i % 2 ? 1.1 : -1.1), 'io2']); }
      bend.push([1180, 0, 'io2']); s.push([1180, 0.08, 'lin']);
      const h = H() * 0.5;
      start(b, { s, b: bend }, () => start(b, {
        s: [[90, -0.12, 'out2'], [150, 0.08, 'out2'], [310, 0.01, 'io2'], [450, 0.05, 'lin']],
        h: [[90, 0, 'lin'], [310, h, 'out3'], [340, h, 'lin'], [450, 0, 'in3']],
      }, () => { land(b, 1100, true); after(b, 650, () => done(b)); }));
    },
  };

  // ----- the rare looks each have a move of their own
  const SPECIALS = {
    // Washes herself: licks her paw, wipes it over her ear and her face, licks it again, and notices you're watching.
    // Tongue still out. (the paw, the tongue and the ear are in events.css, on the same clock)
    cat(b) {
      feel(b, 'happy', [0, 0]);
      prop(b, 'act-groom');
      after(b, 3480, () => act(b, 'open', [0, 0]));
      after(b, 4480, () => act(b, 'smug', [-0.5, 0]));
      start(b, {
        s: [[300, -0.05, 'io2'], [1300, -0.05, 'lin'], [1680, -0.02, 'io2'], [2000, -0.06, 'io2'], [2260, -0.02, 'io2'], [2580, -0.06, 'io2'], [3480, -0.05, 'lin'], [3560, 0, 'out2'], [4900, 0, 'lin']],
        b: [[300, B(-3), 'io2'], [1300, B(-3), 'lin'], [1680, B(6), 'io2'], [2000, B(1), 'io2'], [2260, B(6), 'io2'], [2580, B(1), 'io2'], [2880, B(-3), 'io2'], [3480, B(-3), 'lin'], [3600, 0, 'out2'], [4900, 0, 'lin']],
        fy: [[300, 1, 'io2'], [500, -2, 'io2'], [700, 1.5, 'io2'], [900, -2, 'io2'], [1100, 1.5, 'io2'], [1300, -2, 'io2'], [1680, 2, 'io2'], [2000, 4, 'io2'], [2260, 2, 'io2'], [2580, 4, 'io2'], [2880, 1.5, 'io2'], [3080, -2, 'io2'], [3280, 1.5, 'io2'], [3480, 0, 'io2']],
      }, () => { prop(b, null); after(b, 500, () => done(b)); });
    },
    // The heavens open: light behind her, she rises into it with her eyes shut, shines for a moment, and comes down as if
    // nothing had happened
    saint(b) {
      feel(b, 'sleep', [0, 0]);
      after(b, 250, () => prop(b, 'act-holy'));
      after(b, 2300, () => act(b, 'shine', [0, -0.4]));
      after(b, 4300, () => act(b, 'sleep'));
      after(b, 5150, () => act(b, 'wink', [0, 0]));
      start(b, {
        h: [[300, 0, 'lin'], [2000, 40, 'io2'], [2600, 36, 'io2'], [3200, 41, 'io2'], [3800, 37, 'io2'], [5100, 0, 'io2']],
        s: [[300, -0.05, 'io2'], [900, 0.04, 'io2'], [4400, 0.03, 'lin'], [5100, -0.02, 'io2'], [5350, 0, 'io2'], [5900, 0, 'lin']],
        b: [[2000, 0, 'lin'], [2700, B(2), 'io2'], [3500, B(-2), 'io2'], [4200, 0, 'io2']],
      }, () => { prop(b, null); done(b); });
    },
    // her other one: something only she can see. Down low, bottom wiggling, and pounce
    pounce(b) {
      feel(b, 'sus', [0.6, 0.2]);
      after(b, 900, () => act(b, 'shine', [0.4, 0.1]));
      after(b, 1560, () => act(b, 'joy', [0.4, 0.3]));
      const bend = [[300, 0, 'lin']];
      for (let i = 0; i < 7; i++) bend.push([960 + i * 75, B(i % 2 ? 3.5 : -3.5), 'io2']);
      bend.push([1540, B(-4), 'out2'], [1760, B(7), 'io2'], [1960, 0, 'io2']);
      start(b, {
        s: [[420, -0.15, 'io2'], [1480, -0.16, 'lin'], [1560, 0.12, 'out2'], [1760, 0.02, 'io2'], [1960, 0.06, 'lin']],
        b: bend,
        h: [[1500, 0, 'lin'], [1740, 62, 'out3'], [1960, 0, 'in3']],
        x: [[1500, -6, 'io2'], [1960, 10, 'out2']],
      }, () => {
        land(b, 1300, true);
        act(b, 'happy', [0, 0]);
        after(b, 1100, () => done(b));
      });
    },
    // sinks out of sight, and is suddenly right there. Boo
    ghost(b) {
      feel(b, 'smug', [0.7, 0]);
      after(b, 350, () => prop(b, 'act-vanish'));
      after(b, 1350, () => { act(b, 'shock', [0, 0]); prop(b, 'act-appear'); });
      after(b, 2050, () => { feel(b, 'joy'); });
      start(b, {
        h: [[350, 6, 'io2'], [900, 0, 'io2'], [1330, 0, 'lin'], [1335, 26, 'hold'], [1700, 30, 'io2'], [2300, 12, 'io2'], [2800, 0, 'io2']],
        x: [[350, 0, 'lin'], [900, 12, 'io2'], [1330, 12, 'lin'], [1335, -14, 'hold'], [2100, -14, 'lin'], [2800, 0, 'io2']],
        s: [[900, -0.08, 'io2'], [1330, -0.08, 'lin'], [1420, 0.14, 'out3'], [2000, 0.05, 'io2'], [2800, 0, 'io2']],
        b: [[2050, 0, 'lin'], [2250, B(-5), 'io2'], [2480, B(5), 'io2'], [2800, 0, 'io2']],
      }, () => { prop(b, null); done(b); });
    },
    // click, a picture comes out, and she shakes it like you're not supposed to
    instant(b) {
      act(b, 'wince', [0, 0]);
      prop(b, 'act-photo');
      after(b, 300, () => act(b, 'open', [0, 1]));
      after(b, 1150, () => act(b, 'happy', [0, 0.6]));
      after(b, 2050, () => act(b, 'shine', [0, 1]));
      const bend = [[1150, 0, 'lin']];
      for (let i = 0; i < 8; i++) bend.push([1240 + i * 95, B(i % 2 ? 5 : -5), 'io2']);
      bend.push([2020, 0, 'io2']);
      start(b, {
        s: [[70, -0.12, 'out2'], [180, 0.04, 'io2'], [320, 0, 'io2'], [1150, -0.02, 'io2'], [2020, 0, 'io2'], [2300, -0.05, 'io2'], [2900, -0.05, 'lin'], [3100, 0, 'io2']],
        b: bend,
      }, () => { prop(b, null); done(b); });
    },
    // winds the film, click by click by click, and takes one
    disposable(b) {
      feel(b, 'flat', [0.9, -0.9]);
      prop(b, 'act-wind');
      const bend = [], fy = [];
      for (let i = 0; i < 6; i++) { const t = 160 + i * 170; bend.push([t, B(3.5), 'out2'], [t + 80, B(0.5), 'io2']); fy.push([t, -1.5, 'out2'], [t + 80, 0.5, 'io2']); }
      after(b, 1200, () => { act(b, 'open', [0, 0]); });
      after(b, 1500, () => { act(b, 'wince'); prop(b, 'act-flash'); });
      after(b, 1850, () => act(b, 'happy'));
      bend.push([1300, 0, 'io2']); fy.push([1300, 0, 'io2']);
      start(b, { b: bend, fy, s: [[1400, 0, 'lin'], [1500, -0.12, 'out2'], [1620, 0.05, 'io2'], [1800, 0, 'io2'], [2400, 0, 'lin']] }, () => { prop(b, null); done(b); });
    },
    // a jump in eight steps, with a coin at the top. Twice
    pixel(b) {
      act(b, 'open', [0, -0.5]);
      const h = [], s = [[90, -0.08, 'hold'], [180, 0, 'hold']];
      const steps = [0, 0, 20, 38, 52, 60, 60, 52, 38, 20, 0, 0];
      for (let n = 0; n < 2; n++) steps.forEach((v, i) => h.push([(n * steps.length + i + 1) * 60, v, 'hold']));
      s.push([660, 0, 'hold'], [720, -0.1, 'hold'], [840, 0, 'hold'], [1380, 0, 'hold'], [1440, -0.1, 'hold'], [1560, 0, 'hold']);
      for (const t of [330, 1050]) { after(b, t, () => { act(b, 'joy'); prop(b, 'act-coin'); }); after(b, t + 330, () => { prop(b, null); act(b, 'open'); }); }
      after(b, 1500, () => act(b, 'happy'));
      start(b, { h, s }, () => after(b, 600, () => done(b)));
    },
    // jumps. Freezes. Is back on the ground, jumps again, is somewhere else, and lands before she has come down
    lag(b) {
      act(b, 'joy');
      after(b, 250, () => act(b, 'open', [0.5, 0]));
      after(b, 900, () => act(b, 'shock', [0, 0]));
      after(b, 1500, () => act(b, 'dizzy'));
      prop(b, 'act-lag');
      start(b, {
        h: [[90, 0, 'lin'], [240, 58, 'out2'], [720, 58, 'lin'], [724, 0, 'hold'], [840, 0, 'lin'], [980, 64, 'out2'], [1200, 64, 'lin'], [1204, 30, 'hold'], [1320, 30, 'lin'], [1324, 74, 'hold'], [1480, 74, 'lin'], [1484, 0, 'hold']],
        x: [[720, 0, 'lin'], [724, -14, 'hold'], [1200, -14, 'lin'], [1204, 16, 'hold'], [1320, 16, 'lin'], [1324, -8, 'hold'], [1480, -8, 'lin'], [1484, 0, 'hold']],
        s: [[90, -0.12, 'out2'], [150, 0.06, 'out2'], [720, 0.06, 'lin'], [724, -0.12, 'hold'], [840, -0.12, 'lin'], [900, 0.06, 'out2'], [1480, 0.06, 'lin'], [1484, -0.18, 'hold'], [1700, 0, 'out2']],
        b: [[1484, 0, 'lin'], [1700, B(4), 'io2'], [1950, B(-3), 'io2'], [2200, 0, 'io2']],
      }, () => { prop(b, null); done(b); });
    },
    // types it out, a line at a time, thinks, and is quietly pleased with it
    claude(b) {
      act(b, 'open', [0, 0.6]);
      prop(b, 'act-type');
      const fy = [], s = [];
      for (let i = 0; i < 11; i++) { const t = 100 + i * 105 + (i > 5 ? 180 : 0); fy.push([t, 1.8, 'out2'], [t + 50, 0, 'io2']); s.push([t, -0.012, 'out2'], [t + 50, 0, 'io2']); }
      after(b, 1480, () => act(b, 'flat', [0.3, -0.4]));
      after(b, 2000, () => act(b, 'happy', [0, 0]));
      fy.push([2000, 0, 'lin'], [2140, 4, 'io2'], [2340, 0, 'io2'], [2800, 0, 'lin']);
      start(b, { fy, s, b: [[1480, 0, 'lin'], [1750, B(4), 'io2'], [1980, B(4), 'lin'], [2200, 0, 'io2']] }, () => { prop(b, null); done(b); });
    },
    // once all the way round, in the air
    '3d'(b) {
      const v = b.el.querySelector('.s3-turn video');
      if (v && !v.getAttribute('src')) { v.preload = 'auto'; v.src = 'media/skin3d/turn.webm'; }
      const turns = 26, from = 130, ms = 620;
      after(b, from, () => { if (v && v.readyState >= 2) prop(b, 'spinning'); });
      for (let i = 0; i <= turns; i++) after(b, from + (i / turns) * ms, () => { if (v && v.readyState >= 2) v.currentTime = (E.io2(i / turns) * 359 + 0.5) / 30; });
      after(b, from + ms + 70, () => { prop(b, null); act(b, 'wink', [0, 0]); });
      const h = H() * 0.75;
      start(b, {
        s: [[120, -0.16, 'out2'], [180, 0.08, 'out2'], [440, 0, 'io2'], [690, 0.05, 'lin']],
        h: [[120, 0, 'lin'], [430, h, 'out3'], [460, h, 'lin'], [700, 0, 'in3']],
      }, () => { land(b, 1300, true); after(b, 1000, () => done(b)); });
    },
    // scans the room, left to right, in exact steps. One nod. Acceptable
    program(b) {
      act(b, 'flat', [-1, 0]);
      prop(b, 'act-scan');
      after(b, 700, () => act(b, 'flat', [0, 0]));
      after(b, 1100, () => act(b, 'flat', [1, 0]));
      after(b, 1800, () => act(b, 'flat', [0, 0]));
      start(b, {
        b: [[160, B(-6), 'io3'], [700, B(-6), 'lin'], [820, 0, 'io3'], [1100, 0, 'lin'], [1220, B(6), 'io3'], [1800, B(6), 'lin'], [1920, 0, 'io3']],
        s: [[2100, 0, 'lin'], [2180, -0.06, 'io3'], [2420, -0.06, 'lin'], [2500, 0, 'io3'], [2800, 0, 'lin']],
      }, () => { prop(b, null); done(b); });
    },
    // acts natural. Looks around, gets noticed, whistles, and the mustache needs straightening
    disguise(b) {
      feel(b, 'flat', [1, 0]);
      after(b, 650, () => act(b, 'flat', [-1, 0]));
      after(b, 1300, () => act(b, 'shock', [0, 0]));
      after(b, 1800, () => { feel(b, 'open', [0.8, -0.9]); prop(b, 'act-stache'); });
      start(b, {
        b: [[260, B(5), 'io2'], [650, B(5), 'lin'], [920, B(-5), 'io2'], [1290, B(-5), 'lin'], [1380, 0, 'out3'], [1900, 0, 'lin'], [2150, B(4), 'io2'], [2450, B(-4), 'io2'], [2750, B(3), 'io2'], [3000, 0, 'io2']],
        s: [[260, -0.06, 'io2'], [1290, -0.07, 'lin'], [1380, 0.1, 'out3'], [1750, 0.08, 'lin'], [2000, 0, 'io2'], [3000, 0, 'lin']],
      }, () => { prop(b, null); done(b); });
    },
  };
  // ----- short answers to something you did
  const REACTS = {
    // turns her back on you with a jerk, chin up
    huff(b) {
      act(b, 'angry', [-0.6, -0.3]);
      start(b, {
        b: [[90, B(4), 'out2'], [260, B(-11), 'out3'], [700, B(-9), 'lin'], [950, B(-6), 'io2']],
        s: [[90, -0.07, 'out2'], [240, 0.09, 'out3'], [420, 0.03, 'io2'], [700, 0.03, 'lin'], [950, -0.02, 'io2']],
        fy: [[260, -4, 'out3'], [700, -4, 'lin'], [950, 0, 'io2']],
      }, () => done(b));
    },
    // can't watch: eyes shut tight, turned away. One eye opens... is it over?
    lookaway(b) {
      feel(b, 'wince', [-0.5, 0.2]);
      after(b, 1150, () => feel(b, 'wink', [0.7, 0]));
      after(b, 1850, () => feel(b, null, [0.4, 0]));
      start(b, {
        b: [[240, B(-10), 'out3'], [1150, B(-9), 'lin'], [1500, B(-3), 'io2'], [1850, B(-3), 'lin'], [2250, 0, 'io2']],
        s: [[240, -0.11, 'out3'], [1150, -0.1, 'lin'], [1500, -0.03, 'io2'], [2250, 0, 'io2']],
      }, () => done(b));
    },
    // phew: a deep breath in, and out
    relief(b) {
      feel(b, 'open', [0, -0.2]);
      after(b, 520, () => feel(b, 'happy', [0, 0]));
      start(b, {
        s: [[480, 0.07, 'io2'], [1000, -0.07, 'io2'], [1450, 0, 'io2']],
        fy: [[480, -3, 'io2'], [1000, 3, 'io2'], [1450, 0, 'io2']],
      }, () => done(b));
    },
  };
  // The Program in the camera body doesn't hop for joy. The same moments as Snappy's, done her way: small, exact, and as
  // if she'd rather not.
  const roll = (b) => { act(b, 'flat', [0, 0]); prop(b, 'act-roll'); };
  const ITS = {
    roll(b) {
      roll(b);
      start(b, { b: [[220, B(-3), 'io2'], [700, B(3), 'io2'], [1150, 0, 'io2']], s: [[500, 0.02, 'io2'], [1150, -0.03, 'io2'], [1400, 0, 'io2']] }, () => { prop(b, null); done(b); });
    },
    // for a second she's impressed. She hopes nobody saw
    star(b) {
      act(b, 'shock', [0, 0]);
      after(b, 160, () => act(b, 'star', [0, 0]));
      after(b, 1150, () => act(b, 'flat', [-0.9, 0.1]));
      after(b, 1950, () => act(b, 'flat', [0, 0]));
      start(b, {
        s: [[120, 0.05, 'out3'], [1100, 0.05, 'lin'], [1250, -0.02, 'io3'], [2500, 0, 'io2']],
        b: [[1120, 0, 'lin'], [1300, B(-5), 'io3'], [1950, B(-5), 'lin'], [2150, 0, 'io3']],
      }, () => done(b));
    },
    // two short ones. Ha. Ha.
    laugh(b) {
      act(b, 'flat', [0, 0]);
      after(b, 420, () => act(b, 'laugh'));
      after(b, 1300, () => act(b, 'flat', [0.9, 0]));
      start(b, { s: [[420, 0, 'lin'], [500, 0.05, 'out2'], [620, -0.02, 'io2'], [800, -0.02, 'lin'], [880, 0.05, 'out2'], [1000, 0, 'io2'], [2000, 0, 'lin']] }, () => done(b));
    },
    // looks away, so you can't tell
    cry(b) {
      feel(b, 'sad', [0, 0.5]);
      after(b, 1500, () => act(b, 'sad', [-1, 0.6]));
      start(b, { s: [[700, -0.05, 'io2'], [2900, -0.05, 'lin'], [3300, 0, 'io2']], b: [[1500, 0, 'lin'], [1900, B(-8), 'io2'], [2900, B(-8), 'lin'], [3300, 0, 'io2']] }, () => done(b));
    },
    shy(b) {
      feel(b, 'shy', [-0.9, 0.4]);
      after(b, 1200, () => act(b, 'shy', [0.3, 0]));
      after(b, 1600, () => act(b, 'flat', [-0.9, 0.2]));
      start(b, { b: [[300, B(-6), 'io3'], [1500, B(-6), 'lin'], [1700, B(-8), 'io3'], [2300, B(-8), 'lin'], [2600, 0, 'io2']] }, () => done(b));
    },
    // of course it worked
    proud(b) {
      feel(b, 'proud', [0, 0]);
      start(b, { s: [[450, 0.05, 'io2'], [1500, 0.05, 'lin'], [1800, 0, 'io2']], fy: [[450, -3, 'io2'], [1500, -3, 'lin'], [1800, 0, 'io2']] }, () => done(b));
    },
    // tilts until it makes sense. It doesn't
    confused(b) {
      feel(b, 'confused', [0.3, 0]);
      after(b, 1400, () => roll(b));
      start(b, { b: [[260, B(9), 'io3'], [1400, B(9), 'lin'], [1650, 0, 'io3'], [2600, 0, 'lin']] }, () => { prop(b, null); done(b); });
    },
    sus(b) {
      feel(b, 'sus', [0, 0]);
      start(b, { s: [[500, 0.03, 'io2'], [2400, 0.03, 'lin'], [2700, 0, 'io2']], b: [[500, B(5), 'io3'], [2400, B(5), 'lin'], [2700, 0, 'io2']] }, () => done(b));
    },
    // she does not get tired. She saves power, in steps. And restarts
    sleepy(b) {
      feel(b, 'sleepy', [0, 0.3]);
      after(b, 1700, () => act(b, 'sleep'));
      after(b, 2600, () => { act(b, 'shock', [0, 0]); prop(b, 'act-scan'); });
      after(b, 3400, () => act(b, 'flat', [-0.8, 0]));
      start(b, { s: [[700, -0.04, 'hold'], [1200, -0.07, 'hold'], [1700, -0.1, 'hold'], [2600, -0.1, 'lin'], [2680, 0.05, 'out3'], [2900, 0, 'io2'], [4200, 0, 'lin']] }, () => { prop(b, null); done(b); });
    },
    huff(b) {
      act(b, 'flat', [-0.9, -0.2]);
      start(b, { b: [[200, B(-9), 'io3'], [900, B(-6), 'io2']] }, () => done(b));
    },
    // closes the shutter. Tell her when it's over
    lookaway(b) {
      act(b, 'sleep');
      after(b, 1300, () => feel(b, 'flat', [0.4, 0]));
      start(b, { s: [[140, -0.04, 'io3'], [1300, -0.04, 'lin'], [1900, 0, 'io2']] }, () => done(b));
    },
    relief(b) {
      act(b, 'flat', [0, 0]);
      start(b, { s: [[450, 0.04, 'io2'], [1000, -0.04, 'io2'], [1400, 0, 'io2']] }, () => done(b));
    },
    // asked to jump, she thinks about it. There. She left the ground
    jump(b) {
      act(b, 'flat', [0, -0.8]);
      after(b, 700, () => act(b, 'flat', [0, 0]));
      start(b, { h: [[700, 0, 'lin'], [770, 7, 'out2'], [840, 0, 'in2']] }, () => { roll(b); after(b, 1150, () => { prop(b, null); done(b); }); });
    },
  };
  // a flip? No
  ITS.flip = (b) => {
    act(b, 'shock', [0, 0]);
    after(b, 450, () => act(b, 'flat', [0, 0]));
    start(b, { b: [[700, 0, 'lin'], [880, B(-4), 'io3'], [1120, B(4), 'io3'], [1320, 0, 'io3'], [2000, 0, 'lin']] }, () => done(b));
  };
  Object.assign(ITS, { bigjump: ITS.jump, bounce: ITS.jump, puppy: ITS.sus });
  // what in her outfit tells which one she has on
  const LOOKS = { cat: '.cg-tail', saint: '.cg-halo', ghost: '.sk-ghost', instant: '.sk-instant', disposable: '.sk-disposable', pixel: '.sk-pixel', lag: '.sk-lag',
    claude: '.sk-claude', '3d': '.sk-3d', program: '.pg-skin', disguise: '.dg-stache' };
  const specialOf = (el) => Object.keys(LOOKS).find((k) => el?.querySelector(`.m-outfit:not(.off) ${LOOKS[k]}`)) || null;
  Object.assign(MOVES, EMOTES, REACTS, Object.fromEntries(Object.entries(SPECIALS).map(([k, fn]) => [`special-${k}`, fn])));
  MOVES.roll = MOVES.nod; // (only she can roll her eye)
  const NEEDS_GROUND = new Set(['jump', 'bigjump', 'hop', 'flip', 'bounce', ...Object.keys(EMOTES), ...Object.keys(REACTS), ...Object.keys(SPECIALS).map((k) => `special-${k}`)]);

  function play(el, name, opts) {
    const b = of(el);
    const move = (specialOf(el) === 'program' && Object.hasOwn(ITS, name) && ITS[name]) || MOVES[name];
    if (!b || !move || document.documentElement.classList.contains('snappy-still')) return;
    // a new move takes over from whatever she was doing, eyes included
    const go = () => { b.tasks = []; calm(b); prop(b, null); unspin(b); move(b, opts); };
    if (NEEDS_GROUND.has(name) && (b.air || b.held || (b.anim && b.anim.tracks.h))) b.queued = go;
    else go();
    wake();
  }

  // How she holds herself until told otherwise (null: straight again): b to the side, s squash or stretch, fy her face.
  // Moves still play on top, and she settles back into it after.
  function lean(el, at) {
    const b = of(el);
    if (!b || (at && document.documentElement.classList.contains('snappy-still'))) return;
    for (const ch of ['b', 's', 'fy']) b.rest[ch] = at?.[ch] || 0;
    if (!still(b)) wake();
  }

  // picked up with the mouse: held where it is, eyes wide; let go with the speed she was moving at
  function hold(el, dx, h) {
    const b = of(el);
    if (!b) return;
    if (!b.held) { b.tasks = []; prop(b, null); act(b, 'shock'); }
    unspin(b);
    b.held = true; b.anim = null; b.queued = null; b.onLand = null;
    const now = performance.now(), dt = b.grab ? Math.max(0.004, (now - b.grab) / 1000) : 0;
    b.grab = now;
    const nx = Math.max(-b.range, Math.min(b.range, dx)), nh = Math.max(0, Math.min(b.ceiling, h));
    if (dt) { b.v.x = b.v.x * 0.5 + ((nx - b.x) / dt) * 0.5; b.v.h = b.v.h * 0.5 + ((nh - b.h) / dt) * 0.5; } else { b.v.x = 0; b.v.h = 0; }
    b.x = b.rest.x = nx; b.h = nh;
    b.air = b.h > 0;
    wake();
  }
  function letGo(el) {
    const b = of(el);
    if (!b) return;
    b.held = false;
    if (performance.now() - (b.grab || 0) > 90) { b.v.x = 0; b.v.h = 0; }
    b.grab = null;
    const cap = 2400;
    b.v.x = Math.max(-cap, Math.min(cap, b.v.x)); b.v.h = Math.max(-cap, Math.min(cap, b.v.h));
    b.v.r = b.v.x * 0.12;
    b.flying = true; b.air = true; b.rest.r = 0;
    // a gentle drop is no big deal; a real throw ends in a wince
    b.onLand = (impact) => {
      if (impact > 1500 || Math.abs(b.v.r) > 60) { act(b, 'wince', [0, 0.2]); after(b, 380, () => { shakeOff(b); act(b, null, null, 380); }); }
      else act(b, null, null, 150);
    };
    wake();
  }

  function reset(el) {
    const b = of(el);
    if (!b) return;
    Object.assign(b, {
      h: 0, s: 0, r: 0, x: 0, b: 0, fy: 0, v: { h: 0, s: 0, r: 0, x: 0, b: 0, fy: 0 }, rest: { s: 0, r: 0, x: 0, b: 0, fy: 0 },
      air: false, held: false, flying: false, spin: false, anim: null, queued: null, tasks: [], onLand: null, jig: { face: part() },
    });
    b.acting = true;
    calm(b);
    prop(b, null);
    draw(b);
  }

  window.Motion = {
    // in the middle of a move, or holding a face
    busy(el) { const b = bodies.get(el); return !!b && !!(b.anim || b.acting || b.air || b.held || b.tasks.length); },
    of, play, lean, hold, letGo, reset, wake,
    // the move that belongs to the rare look she has on, if she has one on: plays it, or says there isn't one
    // (the cat has two: now and then it's the pounce. main: never that one)
    special(el, main = false) { const k = specialOf(el); if (k) play(el, `special-${k === 'cat' && !main && Math.random() < 0.3 ? 'pounce' : k}`); return !!k; },
    moves: Object.keys(MOVES),
    emotes: Object.keys(EMOTES),
    reacts: Object.keys(REACTS),
    params, defaults: DEFAULTS,
    get speed() { return speed; },
    set speed(v) { speed = Math.max(0.05, Math.min(2, v)); },
    get running() { return running; },
  };
})();
