// How she takes things: she reacts to what you do with your clips, loves being petted (and has had enough of being
// poked at some point), and remembers the two of you. Big reactions are rare and never in the way; the small ones are
// just her eyes and a little lean. What she remembers stays in this window's own storage, like everything else.
//   Feel.show(move, { every, gap, delay })   one of her moves, in the corner, if it's a good moment for it
(() => {
  const pick = (list) => list[Math.floor(Math.random() * list.length)];
  const chance = (p) => Math.random() < p;
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* she forgets, then */ } },
  };
  const DAY = 864e5;
  const corner = () => document.getElementById('mascot');
  // her: in the corner, or the big one while she's in her room (the wardrobe)
  const room = () => document.querySelector('.wr-her.lead');
  const her = () => room() || corner();
  const its = () => Events.skin === 'program';
  const V = (hers, program) => (its() ? program : hers);
  const isCat = () => !!her()?.querySelector('.cg-tail');
  const playing = () => { const v = document.getElementById('video'); return !!v && !v.paused && !v.ended && state.view === 'player'; };

  // she's in her corner, awake, and not in the middle of something
  function ready() {
    const el = her();
    return !!el?.isConnected && el.getBoundingClientRect().width > 0 && !document.hidden && !Events.running && !Tour.active && !Work.busy
      && (!!room() || !document.documentElement.classList.contains('snappy-solo')) && Mascot.mood !== 'paused';
  }

  const lastOf = {};
  let lastShow = 0;
  function show(move, { every = 0, gap = 5000, delay = 0 } = {}) {
    if (delay) { setTimeout(() => show(move, { every, gap }), delay); return true; }
    const now = Date.now();
    if (!ready() || sulking || petting || now - lastShow < gap || now - (lastOf[move] || 0) < every) return false;
    lastShow = lastOf[move] = now;
    Motion.play(her(), move);
    return true;
  }

  // ----- what you do with your clips -----
  function favorite(on) {
    if (on && !show('star', { every: 40e3 })) show('nod', { gap: 1500 });
    if (on && chance(0.25)) Visits.come('favorite', { delay: 2200 });
  }

  // ----- on top of a dialog -----
  // Whenever the app asks you something she sits on the dialog's edge, just being there: looking at you, or down at
  // what you type. She only says something about a favorite. stop() sends her home; she also goes when it closes.
  let perched = null;
  function perch(root, { eyes = null, say = '' } = {}) {
    const card = root?.querySelector('.modal');
    if (!card || perched || !corner() || Events.running || Tour.active || document.documentElement.classList.contains('snappy-solo')) return null;
    const el = document.createElement('div');
    el.className = 'modal-peek';
    el.setAttribute('aria-hidden', 'true');
    el.innerHTML = '<div class="modal-peek-her"></div>';
    root.insertBefore(el, card);
    // (a dialog can change its size while it's open, she stays on its edge)
    const place = () => {
      const a = card.getBoundingClientRect(), b = root.getBoundingClientRect();
      el.style.left = `${card.offsetLeft + card.offsetWidth - 132}px`;
      el.style.top = `${(card.offsetParent === root ? card.offsetTop : a.top - b.top) - 88}px`;
    };
    const size = new ResizeObserver(place);
    size.observe(card);
    size.observe(root);
    place();
    const copy = el.firstChild;
    Mascot.mount(copy);
    Events.dressCopy(copy);
    Mascot.eyes(copy, sulking || its() ? 'flat' : eyes);
    if (sulking) Mascot.gaze(copy, [-0.95, 0.15]);
    // typing a name: her eyes are on the words
    const read = (e) => {
      if (!e.target.matches?.('input.text-input') || sulking) return;
      Mascot.gaze(copy, [Math.min(0.8, -1 + e.target.value.length * 0.045), 0.9]);
    };
    root.addEventListener('input', read);
    let writer = null;
    if (say) {
      const bubble = document.createElement('div');
      bubble.className = `modal-peek-say${its() ? ' as-program' : ''}`;
      bubble.innerHTML = '<div class="speech-text"></div>';
      el.append(bubble);
      const text = bubble.firstChild;
      setTimeout(() => {
        if (!bubble.isConnected) return;
        bubble.classList.add('in');
        if (Speech.enabled) writer = Speech.typewriter(text, Speech.accented(say), { quiet: !document.hasFocus(), ...(its() ? { speed: 31, voice: Speech.programBlip, onWord: () => Speech.programWord() } : { onWord: () => Mascot.hop() }) });
        else text.textContent = say;
      }, 420);
    }
    const back = Mascot.solo(copy);
    const gone = new MutationObserver(() => { if (!root.isConnected || root.hidden || root.classList.contains('closing')) stop(); });
    gone.observe(root, { attributes: true, attributeFilter: ['class', 'hidden'] });
    if (root.parentNode) gone.observe(root.parentNode, { childList: true });
    function stop() {
      if (perched !== stop) return;
      perched = null;
      gone.disconnect();
      size.disconnect();
      root.removeEventListener('input', read);
      writer?.finish();
      back();
      setTimeout(() => el.remove(), 180);
    }
    perched = stop;
    return stop;
  }

  // Before deleting: a favorite is one of hers, too, and she says so. Whatever you answer, the buttons work as always.
  const favorites = (clips) => clips.filter((c) => c?.favorite).length;
  function deleteAsked(clips) {
    const n = favorites(clips);
    perch(document.getElementById('modal'), !n ? {} : {
      eyes: 'puppy',
      say: V(clips.length === 1 ? 'But... this is one of my favorites!' : n === 1 ? 'Wait, one of my favorites is in there!' : `Wait, ${n} of my favorites are in there!`,
        clips.length === 1 ? 'You marked this one as a favorite. I kept it in the good folder.' : `${n} of these ${n === 1 ? 'is a favorite' : 'are favorites'}. I assume you know that.`),
    });
  }
  function deleteAnswered(yes, clips) {
    perched?.();
    if (yes && clips.length >= 5) Visits.come('tidied', { delay: 2500 });
    if (favorites(clips)) show(yes ? 'cry' : 'relief', { gap: 0, delay: 200 });
  }

  // the same clip again and again: the fifth time in a day she gets suspicious
  let seenIt = false;
  function opened(clip) {
    const today = new Date().toDateString();
    let seen = null;
    try { seen = JSON.parse(store.get('snappy.again') || 'null'); } catch { /* start over */ }
    if (seen?.day !== today) seen = { day: today, n: {} };
    seen.n[clip.id] = (seen.n[clip.id] || 0) + 1;
    store.set('snappy.again', JSON.stringify(seen));
    if (seen.n[clip.id] === 5) { seenIt = true; show('sus', { gap: 0, delay: 900 }); }
  }
  // (she keeps quiet while it plays, so she says it when you come back)
  function closed() {
    if (!seenIt) return;
    seenIt = false;
    Speech.say(pick(V(["{sus}That one again? {pause}{wink}It's the fifth time today. {happy}I get it, it's good.", '{sus}Five times. {pause}{smug}Somebody is proud of that clip.'],
      ['You have opened that clip five times today. I am not judging. I am counting.'])), { key: 'again' });
  }

  let searchTimer = 0, lost = 0;
  function searched(found) {
    clearTimeout(searchTimer);
    if (!found) searchTimer = setTimeout(() => { show('confused', { every: 3 * 60e3 }); if (++lost >= 3) { lost = 0; Visits.come('lost', { delay: 2200 }); } }, 1100);
  }

  // something big just got finished
  const exported = (seconds) => {
    if (seconds < 15) return;
    show('proud', { every: 60e3, delay: 250 });
    Visits.come('exported', { delay: 4000 });
  };

  // ----- she notices -----
  // the clip you're hovering over plays: she leans over to have a look, too
  function peek(card) {
    const el = her();
    if (!el || sulking || petting) return;
    if (!card || !ready()) { Motion.lean(el, null); return; }
    const a = card.getBoundingClientRect(), b = el.getBoundingClientRect();
    Motion.lean(el, { b: Math.sign(a.left - b.left) * 7, s: 0.03 });
  }
  // a clip in your hand: her eyes are on it the whole way (see mascot.js), and wide
  document.addEventListener('dragstart', (e) => { if (e.target.closest?.('.card')) her()?.classList.add('curious'); });
  document.addEventListener('dragend', () => her()?.classList.remove('curious'));
  const dropped = () => show('nod', { gap: 800, delay: 120 });

  // up late: now and then she can barely keep her eyes open
  let touchedAt = Date.now();
  for (const ev of ['pointermove', 'keydown']) addEventListener(ev, () => { touchedAt = Date.now(); }, { passive: true, capture: true });
  setInterval(() => {
    if (new Date().getHours() >= 5 || Date.now() - touchedAt > 3 * 60e3 || playing() || Speech.talking || !Events.calm()) return;
    if (chance(0.12)) show('sleepy', { every: 12 * 60e3, gap: 60e3 });
    else if (chance(0.06)) Visits.come('late');
  }, 60e3);

  // ----- petting -----
  // Slowly: she leans into your hand, melts a little, and after a while there are hearts. The cat purrs. Fast tickles.
  let petting = 0, petTimer = 0, strokedFor = 0, purrAt = 0, saidAt = 0;
  function petStart(el) {
    petting = Date.now();
    let told = false;
    clearInterval(petTimer);
    petTimer = setInterval(() => {
      const ms = Date.now() - petting, melt = Math.min(1, ms / 2500);
      if (sulking) { if (ms > 1500) forgive(true); return; }
      Motion.lean(el, { b: (el._strokeX || 0) * 7, s: -0.075 * melt, fy: 2.5 * melt });
      if (ms > 3200) el.classList.add('melting');
      if (ms > 6000 && !told) { told = true; Visits.come('petted', { delay: 1200 }); }
      if (isCat() && Speech.sounds && Date.now() - purrAt > 1550) { purrAt = Date.now(); Speech.tune('purr', 0.8); }
    }, 90);
  }
  function petEnd(el) {
    if (!petting) return;
    strokedFor = Date.now() - petting;
    petting = 0;
    clearInterval(petTimer);
    el.classList.remove('melting');
    if (sulking) return;
    Motion.lean(el, null);
    if (strokedFor < 2200 || Date.now() - saidAt < 60e3 || !chance(0.6)) return;
    saidAt = Date.now();
    Speech.say(pick(V(isCat() ? ['{love}Prrr... {pause}{worried}I did not just purr.', '{happy}Mrrp. {pause}{puppy}Why did you stop?']
      : ["{happy}Mmmh, that's nice...", '{love}I could stay like this all day.', '{puppy}Why did you stop?', '{happy}A little to the left... {pause}{wink}perfect.'],
    ['{flat}Unnecessary. {pause}{shy}Continue.', '{shy}I have allocated time for this. {pause}You may go on.', '{flat}Tell no one. {pause}Especially her.'])), { key: 'petted' });
  }
  function tickled(el) {
    if (sulking) return;
    const now = Date.now();
    if (now - (lastOf.laugh || 0) < 6000) return;
    lastOf.laugh = lastShow = now;
    Motion.play(el, 'laugh');
    if (chance(0.35)) Speech.say(pick(V(['{laugh}Hehehe, stop, stop!', '{laugh}That tickles!!'], ['{flat}My casing is not ticklish. {pause}{laugh}Ha. {pause}{flat}That was a test.'])), { key: 'tickle' });
  }

  // ----- poked too often -----
  // Dizzy twice in a row, and she's had it: arms crossed, if she had any. She comes round by herself after a bit, or
  // right away if you pet her nicely.
  let sulking = 0, sulkFrom = 0, sulkTimer = 0, lastDizzy = 0;
  function sulk() {
    const el = her();
    sulking = Date.now() + 20e3;
    el._grumpy = true;
    huff(el);
    Visits.come('sulking', { delay: 3500 });
    Speech.say(pick(V(['{angry}Hmpf! {pause}I am not talking to you now.', "{angry}That's it. {pause}I'm a camera, not a button!"], ['{flat}I am now ignoring you. {pause}Professionally.'])), { kind: 'news', key: 'sulk' });
    clearInterval(sulkTimer);
    sulkTimer = setInterval(() => {
      if (!ready() && !perched || el !== her()) { calmDown(); return; }
      if (Date.now() > sulking) { forgive(false); return; }
      if (Date.now() < sulkFrom || petting) return;
      // (a clip going off is still her job)
      const busy = ['clipping', 'happy', 'error'].includes(Mascot.mood);
      Mascot.eyes(el, busy ? null : 'flat', true);
      Mascot.gaze(el, busy ? null : [-0.95, 0.15], true);
      Motion.lean(el, { b: -6, s: -0.02 });
    }, 300);
  }
  function huff(el) {
    sulkFrom = Date.now() + 1000;
    Motion.play(el, 'huff');
  }
  function calmDown() {
    clearInterval(sulkTimer);
    sulking = 0;
    for (const el of [corner(), room()]) {
      if (!el) continue;
      el._grumpy = false;
      Mascot.eyes(el, null, true);
      Mascot.gaze(el, null);
      Motion.lean(el, null);
    }
  }
  function forgive(petted) {
    calmDown();
    lastShow = Date.now();
    Motion.play(her(), petted ? 'shy' : 'relief');
    if (petted) Speech.say(pick(V(['{shy}...okay. {pause}{happy}I forgive you.', "{shy}Hmpf. {pause}{love}You're lucky you're good at this."], ['{shy}Apology accepted. {pause}{flat}It has been logged.'])), { kind: 'news', key: 'sulk', interrupt: true });
  }

  Mascot.on((what, el) => {
    if (el !== her()) return;
    if (what === 'rub') petStart(el);
    if (what === 'rubend') petEnd(el);
    if (what === 'tickle') tickled(el);
    if (what === 'huff') { sulking = Math.min(sulking + 2500, Date.now() + 30e3); if (Date.now() > sulkFrom - 400) huff(el); }
    if (what === 'dizzy') {
      if (Date.now() - lastDizzy < 45e3 && !sulking) { lastDizzy = 0; setTimeout(() => { if (ready() && !sulking) sulk(); }, 2000); } else lastDizzy = Date.now();
    }
  });

  // ----- she remembers -----
  const TOGETHER = [7, 30, 100, 200, 500, 730, 1000, 1095, 1461, 1826];
  const span = (d) => (d % 365 < 2 && d >= 365 ? `${Math.floor(d / 365)} years` : d === 7 ? 'one week' : d === 30 ? 'one month' : `${d} days`);
  // Opening the window: last is when you were here before. True when she had something to say about the two of you.
  function hello(last) {
    const clips = state.library?.clips || [];
    const away = last ? Math.floor((Date.now() - last) / DAY) : 0;
    if (away >= 7) {
      const fresh = clips.filter((c) => c.date.getTime() > last).length;
      show('star', { gap: 0, delay: 500 });
      setTimeout(() => Speech.say(V([
        `{joy}You're back!! {pause}{puppy}I haven't seen you in here for ${away} days.`,
        fresh ? `{happy}I kept ${fresh === 1 ? 'a new clip' : `${fresh} new clips`} safe for you. {love}I missed you!` : '{love}I missed you!',
      ], [`You were away for ${away} days.`, fresh ? `${fresh} new ${fresh === 1 ? 'clip has' : 'clips have'} been filed. Snappy asked about you. Repeatedly.` : 'Snappy asked about you. Repeatedly.']), { kind: 'news', key: 'greet' }), 3000);
      return true;
    }
    // how long you've known each other (the first year has a story of its own, see future.js)
    const first = Number(store.get('snappy.firstSeen') || 0);
    const days = first ? Math.floor((Date.now() - first) / DAY) : 0;
    const told = Number(store.get('snappy.together') || 0);
    const mark = TOGETHER.filter((d) => d <= days).pop();
    if (mark && mark > told) {
      store.set('snappy.together', String(mark));
      if (days - mark < 6) {
        const oldest = mark >= 100 && clips.length > 10 ? clips.reduce((a, b) => (a.date < b.date ? a : b)) : null;
        setTimeout(() => Speech.say(V([
          `{shine}Guess what! {pause}{joy}We've known each other for ${span(mark)}!`,
          oldest ? '{love}Want to see the oldest clip we have?' : '{love}I like it here with you.',
        ], [`We have been working together for ${span(mark)}.`, 'Snappy wanted a cake. I have saved you from the cake.']),
        { kind: 'news', key: 'greet', action: oldest ? { label: 'Show me', fn: () => openClip(oldest) } : undefined }), 700);
        return true;
      }
    }
    // this day in an earlier year
    const today = new Date();
    if (store.get('snappy.onThisDay') === today.toDateString()) return false;
    const then = clips.filter((c) => c.date.getMonth() === today.getMonth() && c.date.getDate() === today.getDate() && c.date.getFullYear() < today.getFullYear());
    if (!then.length) return false;
    store.set('snappy.onThisDay', today.toDateString());
    const clip = then.find((c) => c.favorite) || pick(then), years = today.getFullYear() - clip.date.getFullYear();
    setTimeout(() => Speech.say(V(`{think}Hey... {pause}{shine}you saved a clip ${years === 1 ? 'exactly a year' : `${years} years`} ago today! {happy}Remember this one?`,
      `On this day ${years === 1 ? 'a year' : `${years} years`} ago, you saved a clip. I have kept it.`),
    { kind: 'news', key: 'greet', action: { label: 'Watch it', fn: () => openClip(clip) } }), 700);
    return true;
  }

  window.Feel = { show, perch, favorite, deleteAsked, deleteAnswered, opened, closed, searched, exported, peek, dropped, hello, sulk, get sulking() { return !!sulking; } };
})();
