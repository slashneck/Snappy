// The wardrobe: click her name in the corner and she jumps out onto a stage, with everything she has found
// on the racks beside her, dark like the rest of the app. A switch makes it cute: then it's her own room. On the racks: outfits and skins, aftermaths, achievements, and the show's backgrounds once Claude has
// made them. Click something she has and she twirls into it; something still locked shows a lock and only its outline
// (a rare skin not even that). Leaving, she jumps back to her corner.
(() => {
  const view = document.getElementById('wardrobeView');
  if (!view) return;
  const wait = (ms) => new Promise((res) => setTimeout(res, ms));
  const TABS = [['outfits', 'Outfits'], ['aftermaths', 'Aftermaths'], ['achievements', 'Achievements'], ['backgrounds', 'Backgrounds']];
  // the show's stills (media/wallpapers; LibraryWindow's wallpapers.saveAs saves one where the person picks)
  const WALLS = [['Kawaii', 'kawaii'], ['Pour femme', 'perfume'], ['Flash intro', 'flash'], ['End card', 'endcard'], ['Graffiti wall', 'wall'],
    ['CRT wall', 'crt'], ['Styles', 'styles']];
  const LOCK = '<svg class="wr-lock" viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5"/></svg>';
  const CHECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 12.5 4 4 8-9"/></svg>';
  let tab = 'outfits', open = false, busy = false;
  let box = null, body = null, her = null, unsolo = null, back = 'library';
  const corner = () => document.getElementById('mascot');
  const hasWalls = () => Events.has('cutcontent');
  const isRare = (o) => !!(o?.skin || o?.rare);
  // every look has a colour of its own: her walls take it on, and so does its tile
  const PAPER = '#ffd0c2';
  const COLOURS = { crown: '#ffd977', maid: '#ffc6da', wings: '#cfe0ff', bowtie: '#ffb9b3', future: '#b9d3e6', witch: '#f6bd8b', santa: '#ffb3ab', party: '#ffe08a', bow: '#ffb6cc',
    jester: '#d9c2f5', detective: '#e6cfa8', littleclip: '#c5dcf7', shades: '#ffd3a1', tie: '#bcd0ea', headset: '#bfe3c8', beret: '#f3bcc0', tophat: '#d3c3ee', hardhat: '#ffdb85',
    saint: '#fff0b8', catgirl: '#ffc0cf', disguise: '#e2cdb4', programskin: '#b5d6e3', ghostskin: '#d3dcf5', instantskin: '#c3e4ee', disposableskin: '#ffe39a', pixelskin: '#c3e6b2',
    lagskin: '#c9cdf2', claudeskin: '#f2c3a7', skin3d: '#dccbf8' };
  const its = () => Events.skin === 'program';
  const colourOf = (id) => COLOURS[id] || PAPER;
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* next time it's as it was */ } },
  };
  const cute = () => store.get('snappy.room') === '1';
  // (in her room a secret look is a present, until she finds it)
  const PRESENT = '<svg class="wr-box" viewBox="0 0 82 82" aria-hidden="true"><path d="M16 38 H66 V66 Q66 71 61 71 H21 Q16 71 16 66 Z"/><path d="M11 27 H71 V39 H11 Z"/><path class="wr-ribbon" d="M36 27 H46 V71 H36 Z"/><path class="wr-ribbon" d="M41 27 C30 27 22 21 26 14 C31 8 40 16 41 27 C42 16 51 8 56 14 C60 21 52 27 41 27 Z"/></svg>';
  // what's on: a check when it's kept, a "Today" tag when it only lasts until midnight
  const onMark = (kept) => (kept ? `<span class="wr-on">${CHECK}</span>` : '<span class="wr-today">Today</span>');

  // ---------------------------------------------------------------------------
  // The page
  // ---------------------------------------------------------------------------
  function render() {
    const tabs = TABS.filter(([id]) => id !== 'backgrounds' || hasWalls());
    if (!tabs.some(([id]) => id === tab)) tab = 'outfits';
    view.innerHTML = `<header class="toolbar"><div class="title-block"><h1>Wardrobe</h1><div class="subtitle">${cute() ? 'Her room, and everything she has found.' : 'Everything she has found, ready to wear.'}</div></div>
      <div class="spacer"></div><button class="wr-cute" role="switch" aria-checked="${cute()}" data-wr="cute">Make it cute<i></i></button><button class="btn ghost" data-wr="done">Done</button></header>
      <div class="wd">
        <div class="wr-stage">${cute() ? roomHtml() : '<div class="wr-glow"></div>'}<div class="wr-spot"><i class="wr-shadow"></i></div><div class="wr-sparks"></div>
          <div class="wr-caption"><span class="wr-rarity"></span><div class="wr-wearing"></div><div class="wr-note"></div></div></div>
        <div class="wr-side">
          <div class="wr-tabs" role="tablist">${tabs.map(([id, label]) => `<button class="wr-tab${id === tab ? ' on' : ''}" role="tab" data-tab="${id}">${label}</button>`).join('')}</div>
          <div class="wr-panel"></div>
        </div>
      </div>`;
    view.classList.toggle('cute', cute());
    view.classList.toggle('dim', cute() && store.get('snappy.roomDim') === '1');
    panel();
    caption();
  }

  // ---------------------------------------------------------------------------
  // Her room: a window with the time of day in it, a plant you can water (once a day, it grows), a lamp that makes it
  // cosy, and your newest favorite clip in a frame. Everything in it does something, and she watches.
  // ---------------------------------------------------------------------------
  const favorite = () => (state.library?.clips || []).filter((c) => c.favorite && c.thumbUrl).sort((a, b) => b.date - a.date)[0];
  const sky = () => { const h = new Date().getHours(); return h >= 21 || h < 6 ? 'night' : h < 9 || h >= 18 ? 'dusk' : 'day'; };
  const plant = () => { try { return { n: 0, day: '', ...JSON.parse(store.get('snappy.plant') || '{}') }; } catch { return { n: 0, day: '' }; } };
  // a leaf or two more every time, and flowers once it's big
  function plantSvg() {
    const n = Math.min(plant().n, 12);
    const leaf = (a, len, i) => `<g transform="translate(50 92) rotate(${a})"><path class="rm-leaf${i % 2 ? ' b' : ''}" d="M0 0 C-${len * 0.3} -${len * 0.35} -${len * 0.22} -${len * 0.85} 0 -${len} C${len * 0.22} -${len * 0.85} ${len * 0.3} -${len * 0.35} 0 0 Z"/></g>`;
    const leaves = [[0, 40], [-34, 34], [34, 34], [-17, 50], [18, 52], [-52, 34], [52, 34], [-28, 60], [29, 60], [0, 68]].slice(0, 3 + Math.floor(n * 0.7));
    const flowers = [[50, 22], [26, 40], [74, 38]].slice(0, Math.max(0, Math.floor((n - 4) / 2)));
    const flower = ([x, y]) => `<g transform="translate(${x} ${y})">${[0, 72, 144, 216, 288].map((r) => `<ellipse class="rm-petal" cx="0" cy="-7" rx="5" ry="6.5" transform="rotate(${r})"/>`).join('')}<circle class="rm-heart" r="4"/></g>`;
    return `<svg viewBox="0 0 100 140"><g class="rm-sway">${leaves.map(([a, l], i) => leaf(a, l, i)).reverse().join('')}${flowers.map(flower).join('')}</g>
      <path class="rm-pot" d="M25 90 H75 L69 130 Q68 136 62 136 H38 Q32 136 31 130 Z"/><path class="rm-pot" d="M21 84 H79 V97 H21 Z"/></svg>`;
  }
  function windowSvg(s) {
    const stars = [[30, 40], [44, 70], [92, 78], [28, 92], [70, 24], [66, 100]].map(([x, y]) => `<circle class="rm-star" cx="${x}" cy="${y}" r="1.8"/>`).join('');
    const night = s === 'night';
    return `<svg viewBox="0 0 120 140"><defs><clipPath id="rm-glass"><path d="M12 128 V56 Q12 12 60 12 Q108 12 108 56 V128 Z"/></clipPath></defs>
      <g clip-path="url(#rm-glass)"><rect class="rm-sky" width="120" height="140"/><circle class="rm-sun" cx="80" cy="44" r="14"/>
        ${night ? `<circle class="rm-moon" cx="74" cy="39" r="12"/>${stars}` : '<path class="rm-cloud" d="M22 74 Q22 64 33 65 Q37 54 49 59 Q58 56 60 66 Q69 67 68 74 Z"/>'}
        <path class="rm-hill" d="M0 118 Q32 96 62 112 T122 104 V140 H0 Z"/>
        <g class="rm-flyby">${night ? '<path class="rm-comet" d="M0 0 L26 -10"/>' : '<path class="rm-bird" d="M-9 -4 Q-4 -9 0 0 Q4 -9 9 -4"/>'}</g></g>
      <path class="rm-frame out" d="M12 128 V56 Q12 12 60 12 Q108 12 108 56 V128 Z M60 12 V128 M12 74 H108"/><path class="rm-frame" d="M12 128 V56 Q12 12 60 12 Q108 12 108 56 V128 Z M60 12 V128 M12 74 H108"/>
      <path class="rm-sill" d="M3 128 H117 V137 H3 Z"/></svg>`;
  }
  const SHELF = `<svg class="rm-shelf" viewBox="0 0 140 64" aria-hidden="true"><path d="M14 20 h11 v32 h-11 z" fill="#f08a9b"/><path d="M25 14 h10 v38 h-10 z" fill="#86b8e8"/><path d="M36 22 l10 -3 8 31 -10 3 z" fill="#ffd15c"/>
    <path d="M66 28 h-6 q0 9 8 9 M86 28 h6 q0 9 -8 9" fill="none"/><path d="M76 42 V50 M68 51 H84" fill="none"/><path d="M66 22 h20 v11 q0 9 -10 9 t-10 -9 z" fill="#ffd15c"/>
    <path d="M109 32 v-5 h6 v5" fill="#fff"/><path d="M104 52 V36 q0 -4 4 -4 h16 q4 0 4 4 v16 z" fill="#fff"/><circle cx="116" cy="42" r="5.5" fill="#9ad0e6"/><path d="M3 52 H137 V60 H3 Z" fill="#b97f55"/></svg>`;
  function roomHtml() {
    const clip = favorite(), s = sky();
    // (the bulbs hang on the curve of their wire)
    const bulbs = Array.from({ length: 9 }, (_, i) => {
      const t = (i + 0.5) / 9, x = -4 + 408 * t, y = 2 + 2 * 56 * t * (1 - t);
      return `<g transform="translate(${x.toFixed(1)} ${y.toFixed(1)})"><path class="rm-wire" d="M0 0 V4"/><circle class="rm-bulb" r="5.5" cy="9" style="--i:${i}"/></g>`;
    }).join('');
    return `<div class="wr-room" data-sky="${s}"><div class="rm-wall"></div>
      <svg class="rm-lights" viewBox="0 0 400 56" aria-hidden="true"><path class="rm-wire" d="M-4 2 Q200 58 404 2"/>${bulbs}</svg>
      <button class="rm-window" data-room="window" title="Look outside">${windowSvg(s)}</button>
      <button class="rm-photo${clip ? '' : ' bare'}" data-room="photo" title="${clip ? esc(clip.title) : 'A place for your favorite clip'}">${clip ? `<img src="${esc(clip.thumbUrl)}" alt="">`
        : '<svg viewBox="0 0 40 40"><path d="M20 33 C6 23 5 13 12 10 C16 8.5 19 11 20 14 C21 11 24 8.5 28 10 C35 13 34 23 20 33 Z"/></svg>'}</button>
      ${SHELF}<div class="rm-floor"></div><div class="rm-rug"></div>
      <button class="rm-plant" data-room="plant" title="Water the plant">${plantSvg()}</button>
      <button class="rm-lamp" data-room="lamp" title="Turn the light on or off"><i class="rm-light"></i><svg viewBox="0 0 80 200"><path class="rm-pole" d="M40 62 V188"/><path class="rm-foot" d="M20 188 Q40 178 60 188 V194 H20 Z"/><path class="rm-shade" d="M24 12 H56 L72 64 H8 Z"/><path class="rm-cord" d="M54 64 V82"/><circle class="rm-knob" cx="54" cy="85" r="3.5"/></svg></button></div>`;
  }
  // The switch: her room spreads out from it over the whole window, and she can't believe it's hers.
  let redoing = false;
  async function redecorate(btn) {
    if (redoing || busy) return;
    redoing = true;
    const on = !cute(), r = btn.getBoundingClientRect(), html = document.documentElement;
    store.set('snappy.room', on ? '1' : '0');
    const change = () => { render(); relayout(); };
    Speech.hush();
    html.style.setProperty('--wx', `${Math.round(r.right - 30)}px`);
    html.style.setProperty('--wy', `${Math.round(r.top + r.height / 2)}px`);
    if (document.startViewTransition && !html.classList.contains('snappy-still')) {
      html.classList.add('wr-reveal');
      try { await document.startViewTransition(change).finished; } catch { /* it's changed either way */ }
      html.classList.remove('wr-reveal');
    } else change();
    redoing = false;
    if (!open || !her) return;
    const first = !store.get('snappy.roomThanked');
    if (on) store.set('snappy.roomThanked', '1');
    if (!her.classList.contains('spin-only')) Motion.play(her, on ? Talk.V(first ? 'star' : 'jump', 'sus') : 'nod');
    Speech.say(on ? Talk.V(first ? ['{star}Is this... {pause}my own room?!', '{love}Thank you! {pause}{happy}Look, I even have a plant!'] : pick(['{love}My room! {happy}Thank you!', '{joy}Home sweet home!', "{happy}Yay! {wink}Don't forget my plant."]),
      ['{shock}The walls have changed.', '{sus}There is a plant. {pause}{shy}...It may stay.'])
      : Talk.V("{happy}Back to the studio. {wink}I'll keep my plant watered... {pause}{puppy}you'll do it, right?", '{flat}Better. {pause}I can hear myself think again.'), { kind: 'news', key: 'room', interrupt: true });
    // (and the Program comes to see what all the pink is about)
    Visits.come(on ? 'room' : 'plain', { delay: 2500 });
  }
  const pick = (list) => list[Math.floor(Math.random() * list.length)];

  // her eyes go to whatever you touched, for a moment
  let lookTimer = 0;
  function watch(el, ms) {
    if (!her || !box) return;
    const a = el.getBoundingClientRect(), b = box.getBoundingClientRect();
    const dx = a.left + a.width / 2 - (b.left + b.width / 2), dy = a.top + a.height / 2 - (b.top + b.height / 2), d = Math.hypot(dx, dy) || 1;
    Mascot.gaze(her, [dx / d, dy / d]);
    Motion.lean(her, { b: Math.sign(dx) * 6 });
    clearTimeout(lookTimer);
    lookTimer = setTimeout(() => { if (her) { Mascot.gaze(her, null); Motion.lean(her, null); } }, ms);
  }
  const again = (el, cls) => { el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls); };
  const tell = (text, news = true) => Speech.say(text, news ? { kind: 'news', key: 'room', interrupt: true } : { key: 'room' });
  function touch(el) {
    const what = el.dataset.room;
    if (what === 'photo') {
      const clip = favorite();
      if (clip) close().then(() => openClip(clip));
      else { again(el, 'nope'); tell(Talk.V("{happy}That spot is for your favorite clip! {open}Give one a star, {wink}and I'll hang it up.", 'An empty frame. {pause}Mark a clip as a favorite and it will be displayed here.')); }
      return;
    }
    if (busy) return;
    if (what === 'lamp') {
      const dim = !view.classList.contains('dim');
      view.classList.toggle('dim', dim);
      store.set('snappy.roomDim', dim ? '1' : '0');
      again(el, 'pulled');
      if (Speech.sounds) Speech.tune('tick');
      Motion.play(her, dim ? 'sleepy' : 'relief');
    } else if (what === 'window') {
      watch(el, 1900);
      again(el, 'fly');
      if (sky() === 'night' && Math.random() < 0.5) tell(Talk.V('{star}A shooting star! {pause}{happy}Quick, make a wish.', 'A meteor. {pause}{shy}I wished for more storage.'), false);
    } else if (what === 'plant') {
      const p = plant(), today = new Date().toDateString();
      watch(el, 1500);
      if (p.day === today) { again(el, 'wiggle'); tell(Talk.V('{happy}It had its water today. {open}Tomorrow again!', 'The plant is at capacity. {pause}Return tomorrow.'), false); return; }
      store.set('snappy.plant', JSON.stringify({ n: p.n + 1, day: today }));
      again(el, 'water');
      setTimeout(() => { if (el.isConnected) { el.innerHTML = plantSvg(); again(el, 'wiggle'); } }, 800);
      tell(its() ? pick(['{proud}Plant hydrated. {pause}I have told it you came by.', '{flat}It grew. {pause}{shy}I measured.']) : !p.n ? '{shine}You watered my plant! {happy}Come back tomorrow, it grows a little every time.'
        : p.n === 5 ? '{star}It has a flower! {pause}{joy}We grew that!'
        : p.n % 2 ? '{love}You remembered!' : '{happy}Thank you! {shine}It got bigger, see?');
    }
  }

  // what she has on, at the bottom of the stage, the way a game's locker shows it
  function caption() {
    const id = Events.wearing;
    const o = id && Events.wardrobe.find((x) => x.id === id);
    const stage = view.querySelector('.wr-stage');
    if (!stage) return;
    stage.classList.toggle('rare', isRare(o));
    view.style.setProperty('--look', colourOf(o?.id));
    view.querySelector('.wr-rarity').textContent = !o ? 'Classic' : o.skin ? 'Rare skin' : o.rare ? 'Rare' : 'Outfit';
    view.querySelector('.wr-wearing').textContent = o ? o.name : 'Just her';
    view.querySelector('.wr-note').textContent = o?.skin === '3d' ? 'Grab her and give her a spin.'
      : !state.settings?.mascotOutfit && o ? 'Her own pick for today.' : 'Click her. She likes it.';
  }

  // (keep: after picking something, stay where you were in the list)
  function panel(keep = false) {
    const el = view.querySelector('.wr-panel');
    if (!el) return;
    const at = el.scrollTop;
    el.innerHTML = tab === 'outfits' ? outfits() : tab === 'aftermaths' ? aftermaths() : tab === 'achievements' ? achievements() : backgrounds();
    // the pictures: her, still, in each thing (a locked one's outline; a secret one only her own)
    for (const pic of el.querySelectorAll('[data-pic]')) Mascot.picture(pic, pic.dataset.pic ? Events.markup(pic.dataset.pic) : null);
    el.scrollTop = keep ? at : 0;
  }

  // ----- outfits and skins
  function outfits() {
    const all = Events.wardrobe;
    const on = Events.wearing || '';
    const have = all.filter((o) => o.owned);
    const not = all.filter((o) => !o.owned).sort((a, b) => !!a.secret - !!b.secret);
    const tile = (o) => {
      const rare = isRare(o);
      if (!o.owned) {
        return `<button class="wr-tile locked${rare ? ' rare' : ''}" data-locked="${esc(o.hint)}" style="--look: ${o.secret ? '#dccbf8' : colourOf(o.id)}">
          ${o.secret && cute() ? PRESENT : `<div class="wr-pic${o.secret ? ' secret' : ''}" data-pic="${o.secret ? '' : esc(o.id)}"></div>${cute() ? '<span class="wr-q">?</span>' : LOCK}`}
          <span class="wr-name">${o.secret ? 'A rare look' : '???'}</span></button>`;
      }
      // on: whatever she has on, picked or only for today (that one says so)
      const worn = o.id === on;
      return `<button class="wr-tile${rare ? ' rare' : ''}${worn ? ' on' : ''}" data-outfit="${esc(o.id)}" style="--look: ${colourOf(o.id)}">
        <div class="wr-pic" data-pic="${esc(o.id)}"></div><span class="wr-name">${esc(o.name)}</span>${worn ? onMark(o.id === picked) : ''}</button>`;
    };
    const picked = state.settings?.mascotOutfit || '';
    // her plain self first, on its own: picking it takes off whatever she has on
    const plain = `<div class="wr-grid wr-default"><button class="wr-tile${on ? '' : ' on'}" data-outfit="none" style="--look: ${PAPER}"><div class="wr-pic" data-pic=""></div>
      <span class="wr-name">Just her</span>${on ? '' : onMark(true)}</button></div>`;
    const section = (title, items) => (items.length ? `<h3 class="wr-h">${title}</h3><div class="wr-grid">${items.map(tile).join('')}</div>` : '');
    const count = cute() ? `<div class="wr-ach-head"><p class="wr-count">${have.length} of ${all.length} found</p><div class="wr-found"><i style="width:${(have.length / Math.max(1, all.length)) * 100}%"></i></div></div>`
      : `<p class="wr-count">${have.length} of ${all.length} found.</p>`;
    return `${count}${plain}
      ${section('Outfits', have.filter((o) => !isRare(o)))}${section('Rare', have.filter(isRare))}${section('Still to find', not)}`;
  }

  // ----- aftermaths: what an event leaves behind in the app, each shown on a little copy of her corner
  function corner_(m) {
    const at = (sel) => (m.marks || []).filter((k) => k.at === sel).map((k) => `<i class="af-mark ${k.cls} in" aria-hidden="true">${k.html || ''}</i>`).join('');
    const other = (m.marks || []).filter((k) => !['.brand', '.brand-name'].includes(k.at));
    const where = (sel) => other.some((k) => k.at === sel);
    return `<div class="wr-mock${m.cls ? ` ${m.cls}` : ''}">
      <div class="brand"><div class="wr-mock-her" data-pic=""></div><div class="brand-text"><div class="brand-name">${esc(m.name || 'Snappy')}${at('.brand-name')}</div>
        ${m.tag ? `<div class="af-tags"><span class="af-tag in${m.tone ? ` ${m.tone}` : ''}">${esc(m.tag)}</span></div>` : '<div class="wr-mock-rec"><i></i>Recording</div>'}</div>${at('.brand')}</div>
      ${where('#libraryView .title-block') ? `<div class="wr-mock-title">All clips${at('#libraryView .title-block')}</div>` : ''}
      ${where('.save-clip') ? `<div class="wr-mock-save">Save clip${at('.save-clip')}</div>` : ''}
      ${where('.sidebar-foot') ? `<div class="wr-mock-foot">${at('.sidebar-foot')}</div>` : ''}
      ${where('body') ? `<div class="wr-mock-body">${at('body')}</div>` : ''}</div>`;
  }
  function aftermaths() {
    const pick = state.settings?.mascotAftermath || '';
    const all = Events.allAftermaths;
    // on: whatever is showing right now, kept for good or only until midnight (that one says so)
    const shown = Events.aftermathsOn;
    // (not buttons: a preview can hold a button of its own, like the scream button, and buttons can't nest)
    const card = (value, title, sub, preview, on, kept) => `<div class="wr-card${on ? ' on' : ''}" role="button" tabindex="0" data-after="${esc(value)}">
      <div class="wr-af">${preview}</div><div class="wr-card-text"><b>${esc(title)}</b><span>${esc(sub)}</span></div>${on ? onMark(kept) : ''}</div>`;
    return `<p class="wr-count">Some events leave a little something behind until midnight. Pick one to keep for good.</p>
      <div class="wr-list">
        ${card('off', 'Just Snappy', 'Nothing left behind.', corner_({}), !shown.length, true)}
        ${all.map((m) => (m.owned ? card(m.id, m.label, m.from ? `From "${m.from}"` : '', corner_(m), shown.includes(m.id), pick === m.id)
          : `<div class="wr-card locked" role="button" tabindex="0" data-locked="${esc(m.hint)}"><div class="wr-af wr-af-locked">${LOCK}</div><div class="wr-card-text"><b>???</b><span>${esc(m.hint)}</span></div></div>`)).join('')}
      </div>`;
  }

  // ----- achievements (the same as their window)
  function achievements() {
    const a = Events.achievements();
    return `<div class="wr-ach-head"><p class="wr-count">${a.count ? `${a.count} of ${a.total} unlocked.` : 'Nothing unlocked yet.'}</p>
      <div class="ach-progress"><i style="width:${(a.count / Math.max(1, a.total)) * 100}%"></i></div></div><div class="wr-ach">${a.html}</div>`;
  }

  // ----- the show's backgrounds: each for a desktop and a phone
  const wallSrc = (title, kind) => `media/wallpapers/${encodeURIComponent(`${title} (${kind}).jpg`)}`;
  function backgrounds() {
    return `<div class="wr-walls-head"><p class="wr-count">Stills from her show, for a desktop and for a phone. Open one to save it.</p></div>
      <div class="wr-walls">${WALLS.map(([title, key], i) => `<button class="wr-wall" data-wall="${i}">
        <span class="wr-wall-pics"><img class="wr-wall-desk" alt="" loading="lazy" src="media/wallpapers/thumbs/${key}.jpg">
          <img class="wr-wall-phone" alt="" loading="lazy" src="media/wallpapers/thumbs/${key}-phone.jpg"></span>
        <span class="wr-wall-name">${esc(title)}</span></button>`).join('')}</div>`;
  }
  // a viewer for them: one at a time, desktop or phone, arrows to go through them
  function viewer(start) {
    let i = start, kind = 'desktop';
    const el = document.createElement('div');
    el.className = 'modal-backdrop wr-viewer';
    const draw = () => {
      const [title] = WALLS[i];
      el.innerHTML = `<div class="wr-v">
        <div class="wr-v-bar"><b>${esc(title)}</b><span class="wr-v-count">${i + 1} / ${WALLS.length}</span>
          <div class="wr-tabs wr-v-kind"><button class="wr-tab${kind === 'desktop' ? ' on' : ''}" data-kind="desktop">Desktop</button><button class="wr-tab${kind === 'phone' ? ' on' : ''}" data-kind="phone">Phone</button></div>
          <button class="btn" data-v="save">Save picture</button><button class="btn ghost" data-v="close">Close</button></div>
        <div class="wr-v-pic ${kind}"><button class="wr-v-nav" data-nav="-1" aria-label="Previous">&#8249;</button><img alt="" src="${wallSrc(title, kind)}"><button class="wr-v-nav" data-nav="1" aria-label="Next">&#8250;</button></div></div>`;
    };
    const go = (d) => { i = (i + d + WALLS.length) % WALLS.length; draw(); };
    const close = () => { el.remove(); removeEventListener('keydown', onKey, true); };
    const onKey = (e) => {
      if (e.key === 'Escape') close();
      else if (e.key === 'ArrowLeft') go(-1);
      else if (e.key === 'ArrowRight') go(1);
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    el.addEventListener('click', (e) => {
      const nav = e.target.closest('[data-nav]');
      if (nav) { go(Number(nav.dataset.nav)); return; }
      const k = e.target.closest('[data-kind]');
      if (k) { kind = k.dataset.kind; draw(); return; }
      if (e.target.closest('[data-v="save"]')) { save(`${WALLS[i][0]} (${kind}).jpg`); return; }
      if (e.target === el || e.target.closest('[data-v="close"]')) close();
    });
    addEventListener('keydown', onKey, true);
    draw();
    document.body.appendChild(el);
  }

  // ---------------------------------------------------------------------------
  // Trying things on: a twirl, and halfway round (side on) she's in the new thing, swapped in one go
  // ---------------------------------------------------------------------------
  async function wear(id) {
    if (busy || !her) return;
    busy = true;
    const b = body;
    try {
      sparks();
      b.classList.remove('wr-twirl');
      void b.offsetWidth;
      b.classList.add('wr-twirl');
      await wait(270);
      if (her) Mascot.dress(her, id === 'none' ? null : Events.markup(id), true);
      Events.pickedNow();
      await saveSettings((s) => { s.mascotOutfit = id; });
      await wait(350);
    } finally {
      b.classList.remove('wr-twirl');
      busy = false;
    }
    if (!open) return;
    if (tab === 'outfits') panel(true);
    caption();
    // a rare look has its own move, in anything else she's just happy with it
    if (her && !her.classList.contains('spin-only') && !Motion.special(her)) Motion.play(her, ['jump', 'proud', 'star'][Math.floor(Math.random() * 3)]);
    Talk.settingChanged('mascotOutfit', id === 'none' ? '' : id);
    if (Math.random() < (['catgirl', 'saint'].includes(id) ? 0.6 : 0.25)) Visits.come('dressed', { delay: 3500, about: id });
  }
  function sparks() {
    const host = view.querySelector('.wr-sparks');
    if (!host) return;
    for (let i = 0; i < 10; i++) {
      const s = document.createElement('i');
      const a = (i / 10) * Math.PI * 2 + Math.random() * 0.4;
      s.style.setProperty('--x', `${Math.cos(a) * (90 + Math.random() * 40)}px`);
      s.style.setProperty('--y', `${Math.sin(a) * (60 + Math.random() * 30) - 30}px`);
      s.style.animationDelay = `${Math.random() * 120}ms`;
      host.appendChild(s);
      setTimeout(() => s.remove(), 1100);
    }
  }
  async function pickAftermath(value) {
    await saveSettings((s) => { s.mascotAftermath = value || null; });
    Events.remark(true);
    Talk.settingChanged('mascotAftermath', value);
    panel(true);
  }
  // a locked one: a little shake, and its hint
  function nope(el) {
    el.classList.remove('nope');
    void el.offsetWidth;
    el.classList.add('nope');
    const hint = el.dataset.locked;
    if (hint) toast({ title: 'Not found yet', sub: hint });
  }

  view.addEventListener('click', (e) => {
    const t = e.target.closest('[data-tab]');
    if (t) { tab = t.dataset.tab; view.querySelectorAll('.wr-tab').forEach((b) => b.classList.toggle('on', b === t)); panel(); return; }
    const locked = e.target.closest('.locked');
    if (locked) { nope(locked); return; }
    const o = e.target.closest('[data-outfit]');
    if (o) { if (!o.classList.contains('on')) wear(o.dataset.outfit); return; }
    const af = e.target.closest('[data-after]');
    if (af) { pickAftermath(af.dataset.after); return; }
    const wall = e.target.closest('[data-wall]');
    if (wall) { viewer(Number(wall.dataset.wall)); return; }
    const replay = e.target.closest('[data-replay]');
    if (replay) { const id = replay.dataset.replay; close().then(() => setTimeout(() => Events.replay(id), 300)); return; }
    const thing = e.target.closest('[data-room]');
    if (thing) { touch(thing); return; }
    const act = e.target.closest('[data-wr]')?.dataset.wr;
    if (act === 'done') close();
    if (act === 'cute') redecorate(e.target.closest('[data-wr]'));
  });
  // one picture, wherever the person wants it (a save dialog; nothing is put anywhere on its own)
  async function save(file) {
    const ok = await snappy.call('wallpapers.saveAs', { file }).catch(() => false);
    if (ok) toast({ kind: 'success', title: 'Picture saved' });
  }

  // ---------------------------------------------------------------------------
  // Her: out of the corner onto the stage, and back
  // ---------------------------------------------------------------------------
  const spot = () => view.querySelector('.wr-spot')?.getBoundingClientRect();
  const place = (r) => Object.assign(box.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
  function relayout() {
    const r = spot();
    if (box && r?.width && open) place(r);
  }
  // Between her corner and the stage in one jump: she grows (or shrinks) on the way along a low arc, never above the
  // window's top. The box sits on the stage the whole time; the jump is a transform from the corner, no turning.
  function jump(corner, out, to) {
    const k = corner.width / to.width;
    const dx = corner.left - to.left, dy = corner.top - to.top;
    const frames = [];
    for (let i = 0; i <= 20; i++) {
      const t = i / 20;
      const e = out ? t * t * (3 - 2 * t) : 1 - (1 - t) ** 3;    // out: ease in and out; in: a quick start, a soft landing
      const u = out ? e : 1 - e;                                 // 1 in the corner, 0 on the stage
      const y = dy * u - Math.min(48, to.top + dy * u - 8) * Math.sin(u * Math.PI);
      frames.push({ transform: `translate(${dx * u}px, ${y}px) scale(${1 + (k - 1) * u})`, offset: t });
    }
    box.style.transformOrigin = '0 0';
    return box.animate(frames, { duration: out ? 460 : 560, easing: 'linear', fill: 'forwards' }).finished;
  }
  function squash(cls) {
    body.classList.remove('wr-land', 'wr-crouch');
    void body.offsetWidth;
    body.classList.add(cls);
  }

  // (t: the tab to open on)
  async function show(t) {
    if (open) { if (t && t !== tab) { tab = t; render(); } return; }
    if (t) tab = t;
    if (!ready()) return;
    open = true;
    busy = false;
    back = ['library', 'settings', 'studio'].includes(state.view) ? state.view : 'library';
    hideMenu();
    stopPreview();
    if (state.view === 'player') closePlayer(false);
    showView('wardrobe');
    render();
    box = document.createElement('div');
    box.className = 'wr-snappy';
    box.innerHTML = '<div class="wr-body"><div class="wr-her"></div></div>';
    body = box.firstChild;
    her = body.firstChild;
    document.body.appendChild(box);
    Mascot.mount(her);
    Events.dressCopy(her);
    window.Skins?.spinnable(her);
    const from = corner()?.getBoundingClientRect(), to = spot();
    place(to);
    addEventListener('resize', relayout);
    view.addEventListener('scroll', relayout, true);
    // she takes over from the corner in the same frame, so there's only ever one of her
    if (from?.width) {
      box.style.transformOrigin = '0 0';
      box.style.transform = `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width})`;
    }
    Mascot.swap(() => { unsolo = Mascot.solo(her); });
    if (from?.width) {
      squash('wr-crouch');
      await wait(110);
      body.classList.remove('wr-crouch');
      const flight = jump(from, false, to);
      box.style.transform = '';
      await flight;
    }
    squash('wr-land');
  }

  // back to the corner; `to` is the view to show instead (none when another view is already taking over)
  async function close(to = back) {
    if (!open) return;
    open = false;
    removeEventListener('resize', relayout);
    view.removeEventListener('scroll', relayout, true);
    const b = box, un = unsolo, home = corner()?.getBoundingClientRect(), from = b?.getBoundingClientRect();
    if (to && state.view === 'wardrobe') showView(to);
    view.innerHTML = '';
    if (b && home?.width && from?.width) {
      squash('wr-crouch');
      await wait(90);
      body.classList.remove('wr-crouch');
      await jump(home, true, from);
    }
    box = body = her = unsolo = null;
    Mascot.swap(() => { b?.remove(); un?.(); });
  }

  // her name opens it (clicking her is for petting her)
  document.querySelector('.brand-name')?.addEventListener('click', () => (open ? close() : show()));
  addEventListener('keydown', (e) => {
    if (open && e.key === 'Escape' && !document.querySelector('.modal-backdrop')) { e.preventDefault(); close(); }
  });
  // (the aftermath cards aren't buttons, so Enter and Space press them here)
  view.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('.wr-card')) { e.preventDefault(); e.target.click(); }
  });

  // (not while something's playing, a tour's on, or another big her is out)
  const ready = () => !Events.running && !window.Tour?.active && !document.documentElement.classList.contains('snappy-solo');
  window.Wardrobe = { show, close, ready, get open() { return open; } };
})();
