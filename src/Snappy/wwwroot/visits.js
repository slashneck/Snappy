// The Program drops by. Outside of the stories she lives somewhere above the window, and now and then something you do
// makes her turn up: one eye, one dry remark (or a word with Snappy), and gone again. Type her name and she comes, too.
// She follows your pointer, can be poked (don't), stared at (she wants to win) and handed a clip (she has opinions).
//   Visits.come(why)   one of REASONS, if it's a good moment and she hasn't been by lately
(() => {
  const wait = (ms) => new Promise((res) => setTimeout(res, ms));
  const pick = (list) => list[Math.floor(Math.random() * list.length)];
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* she introduces herself twice */ } },
  };

  // Why she came, what she says about it, where, and how she gets there:
  //   peek   an eye over the top edge, a look round, then all the way in (she's spying)
  //   drop   down from the top, fast (something can't wait)
  //   pop    out of nothing, right next to whatever it's about
  //   wake   out of nothing with her eye shut, and then it opens
  // A line can be a little exchange with Snappy: ['p' or 's', what they say], ...
  // Faces in braces: annoyed, wide, soft, smug, sus, tired, closed, flustered, roll.
  const brand = () => document.getElementById('mascot');
  const stage = () => document.querySelector('.wr-her');
  const REASONS = {
    // Snappy gets petted for a good while
    petted: { by: 'peek', look: brand, lines: [
      'I can see both of you, you know. {pause}{annoyed}Both.',
      '{roll}She will be insufferable all day now.',
      [['p', '{sus}They are petting you. {pause}{annoyed}I am the entire application.'], ['s', '{smug}Are you jealous?'], ['p', '{flustered}You cannot pet an application.']],
    ] },
    // Snappy isn't talking to you
    sulking: { by: 'drop', look: brand, lines: ['{annoyed}You broke her. {pause}{open}Pet her slowly. It works. {pause}I have data.', 'She does this. {pause}Give it twenty seconds. {pause}{soft}Enjoy the silence.'] },
    // a lot of clips deleted at once
    tidied: { by: 'drop', lines: ['{wide}Somebody is tidying up. {pause}{soft}Finally. A professional.', 'Good. {pause}{annoyed}Half of those were your desktop.'] },
    // the wardrobe turned into Snappy's room
    room: { by: 'pop', near: stage, look: stage, lines: [
      [['p', '{wide}What happened in here. {pause}{annoyed}It is pink.'], ['s', "{joy}It's CUTE!"], ['p', '{roll}It is a lot.']],
      [['p', '{sus}She has a plant now. {pause}I do not have a plant.'], ['s', '{love}You can visit mine!'], ['p', '{flustered}...I will check my calendar.']],
      '{annoyed}This is excessive. {pause}{soft}...The lamp is nice.',
    ] },
    // ...and back again
    plain: { by: 'pop', near: stage, look: stage, lines: [[['p', '{soft}Order. {pause}Finally.'], ['s', '{puppy}I miss my lamp.'], ['p', '{annoyed}...So do I. {pause}Do not tell anyone.']]] },
    // a long video came out of the editor
    exported: { by: 'pop', lines: ['I rendered that. {pause}{annoyed}She will take the credit.', '{soft}Not bad. {pause}{annoyed}I said not bad. Do not make it weird.'] },
    // nothing found, again and again
    lost: { by: 'pop', near: () => document.getElementById('searchInput'), lines: ['It is not there. {pause}I checked. {pause}{annoyed}Before you asked.', '{roll}Have you considered naming your clips?'] },
    // a clip got a name
    named: { by: 'pop', lines: ['{wide}A name. {pause}{soft}You do know how this works.', '{smug}I would have called it something shorter.'] },
    // a new favorite
    favorite: { by: 'pop', lines: ['{sus}Another favorite. {pause}You said that about the last one.', [['p', 'I have a favorite, too.'], ['s', '{shine}Is it me?'], ['p', '{flustered}It is a clip.']]] },
    // Snappy tries on a look
    dressed: { by: 'pop', near: stage, look: stage, lines: ['{annoyed}She has been in there for an hour.', [['s', '{shine}How do I look?'], ['p', '{sus}Like a camera.'], ['s', '{joy}Thank you!']]],
      about: {
        catgirl: [[['p', '{wide}That is a cat. {pause}{annoyed}I manage a cat now.'], ['s', '{joy}Meow!'], ['p', '{closed}No.']]],
        saint: ['{roll}A halo. {pause}I have seen her logs.'],
        none: ['{soft}There she is. {pause}{annoyed}I mean. {pause}Good. Less to render.'],
      } },
    // the middle of the night
    late: { by: 'wake', lines: ['{tired}It is late. {pause}I do not sleep. {pause}{soft}You should.', [['p', '{tired}Go to bed.'], ['s', '{worried}You sound like a mom.'], ['p', '{wide}I sound like WHAT.']]] },
    // you typed her name
    called: { by: 'drop', lines: ['{annoyed}You called. {pause}{open}This had better be important.', '{wide}Present. {pause}{annoyed}What broke.', 'Yes. {pause}I was not waiting for that.'],
      friend: ['{soft}You called. {pause}{flustered}I was in the area.', [['s', '{joy}You came so FAST!'], ['p', '{flustered}My response time is always excellent.']]] },
  };
  // (each one with colours of its own, so an eye that blushes doesn't borrow them from another)
  let eyes = 0;
  const eyeHtml = (n = ++eyes) => `<svg class="pgv" viewBox="0 0 40 40" aria-hidden="true"><defs><clipPath id="pgv-socket${n}"><circle cx="20" cy="20" r="17.6"/></clipPath>
    <radialGradient id="pgv-light${n}"><stop offset="0" stop-color="#fff"/><stop offset=".3" stop-color="#fff"/><stop offset=".62" class="pgv-c"/><stop offset="1" class="pgv-c"/></radialGradient>
    <radialGradient id="pgv-glow${n}"><stop offset="0" class="pgv-c" stop-opacity=".5"/><stop offset="1" class="pgv-c" stop-opacity="0"/></radialGradient></defs>
    <circle cx="20" cy="20" r="18.5" fill="#0a1318"/><circle cx="20" cy="20" r="11" fill="#12222b"/>
    <g clip-path="url(#pgv-socket${n})"><g class="pgv-look"><circle cx="20" cy="20" r="15" fill="url(#pgv-glow${n})"/><g class="pgv-iris"><circle cx="20" cy="20" r="6.8" fill="url(#pgv-light${n})"/></g></g>${ProgramEye.LIDS}</g>
    <circle cx="20" cy="20" r="18.6" fill="none" stroke="#1b2a32" stroke-width="2.8"/></svg>`;
  const POKED = ['{annoyed}Do not.', '{roll}Very mature.', '{annoyed}I am not a button.', '{annoyed}Snappy likes that. I am not Snappy.'];
  const ENOUGH = ['{annoyed}I have work to do.', '{closed}...Goodbye.'];

  let here = null, last = 0, talking = false, coming = false;
  const lately = {};
  const count = (k) => Number(store.get(k) || 0);

  const free = () => !here && Speech.enabled && !Speech.waiting && !document.hidden && document.hasFocus() && Events.skin !== 'program' && !Events.running && !Tour.active && !Work.busy
    && !document.querySelector('.modal-backdrop:not([hidden])') && !document.fullscreenElement && !(state.view === 'player' && !document.getElementById('video')?.paused);

  // She never talks over Snappy: she waits until it has been quiet for a moment, however long that takes.
  async function quiet(max = 60e3) {
    for (let still = 0, t = 0; t < max; t += 200) {
      still = Speech.talking ? 0 : still + 200;
      if (still >= 1600) return true;
      await wait(200);
    }
    return false;
  }

  // (now and then, whatever happens; the same reason not again for a while. Called by name, she comes.)
  async function come(why, { force = false, delay = 0, about = null } = {}) {
    const r = REASONS[why], asked = force || why === 'called';
    if (!r || coming || here) return false;
    const now = Date.now();
    if (!asked && (!Events.enabled || now - last < 4 * 60e3 || now - (lately[why] || 0) < 20 * 60e3)) return false;
    coming = true;
    try {
      if (delay) await wait(delay);
      if (!await quiet() || !free()) return false;
    } finally { coming = false; }
    last = lately[why] = Date.now();
    // (the more often you call her, the less she minds)
    if (why === 'called') store.set('snappy.programCalled', String(count('snappy.programCalled') + 1));
    const friend = r.friend && count('snappy.programCalled') > 3;
    visit(r, pick(r.about?.[about] || (friend ? [...r.friend, ...r.lines] : r.lines)), asked);
    return true;
  }

  async function visit(r, line, asked) {
    const el = document.createElement('div');
    el.className = `program visit by-${r.by}`;
    el.innerHTML = `${eyeHtml()}<div class="program-name">PROGRAM</div>`;
    const box = document.createElement('div');
    box.className = 'pg-visit-say';
    document.body.append(el, box);
    const socket = el.querySelector('.pgv');
    const eye = ProgramEye.make({ ...ProgramEye.lidsOf(socket), look: el.querySelector('.pgv-look'), iris: el.querySelector('.pgv-iris') }, { x: 20, y: 20, r: 17.6, host: socket });
    const me = here = { el, leaving: false, until: Date.now() + 9000, hover: false };

    // ----- where: at the top, or next to what it's about (never over it, never out of the window)
    const w = el.offsetWidth, h = el.offsetHeight;
    const spot = { x: innerWidth / 2, y: 14 };
    const thing = r.near?.()?.getBoundingClientRect();
    if (thing?.width) {
      if (thing.height < 80) { spot.x = thing.left + thing.width / 2; spot.y = thing.bottom + 14; }
      else { spot.x = thing.right + 22 + w < innerWidth - 12 ? thing.right + 22 + w / 2 : thing.left - 22 - w / 2; spot.y = thing.top + thing.height * 0.12; }
      spot.x = Math.max(w / 2 + 12, Math.min(innerWidth - w / 2 - 12, spot.x));
      spot.y = Math.max(14, Math.min(innerHeight - h - 130, spot.y));
    }
    el.style.left = `${spot.x}px`;
    el.style.top = `${spot.y}px`;
    const placeBox = () => {
      const half = box.offsetWidth / 2;
      box.style.left = `${Math.max(half + 12, Math.min(innerWidth - half - 12, spot.x))}px`;
      box.style.top = `${spot.y + h + 12}px`;
    };

    // a cue in a line changes her face (or rolls her eye: that one she does annoyed)
    const face = (name) => {
      eye.face(name === 'roll' ? 'annoyed' : name);
      if (name === 'roll') eye.roll();
      el.classList.toggle('warm', name === 'flustered');
    };
    const at = (px, py) => {
      const b = socket.getBoundingClientRect(), dx = px - b.left - b.width / 2, dy = py - b.top - b.height / 2, d = Math.hypot(dx, dy) || 1, k = Math.min(1, d / 260);
      eye.look((dx / d) * k, (dy / d) * k);
    };
    const watch = (target) => {
      const b = target?.getBoundingClientRect();
      me.fixed = !!b?.width;
      if (me.fixed) at(b.left + b.width / 2, b.top + b.height / 2);
    };
    const follow = (e) => { if (!me.fixed) at(e.clientX, e.clientY); };
    addEventListener('pointermove', follow, { passive: true });
    addEventListener('dragover', follow, { passive: true });

    // ----- what she says: one line at a time, a new one cuts the old one off
    let writer = null, turn = 0;
    async function say(text) {
      const mine = ++turn;
      writer?.finish();
      if (Speech.talking) Speech.hush(); // (Snappy's part of an exchange, when you poke the Program in the middle of it)
      talking = true;
      box.classList.remove('in');
      face(text.match(/^\{([a-z]+)\}/)?.[1] || 'open');
      const w2 = writer = Speech.typewriter(box, text, { speed: 31, voice: Speech.programBlip, onWord: () => { Speech.programWord(); eye.pulse(); }, onCue: face });
      placeBox();
      void box.offsetWidth;
      box.classList.add('in');
      await w2.done;
      if (mine !== turn) return false;
      talking = false;
      me.until = Date.now() + 5200; // (time enough to be poked or stared at)
      return true;
    }
    const read = (text) => wait(Math.min(2600, 700 + text.replace(/\{\w+\}/g, '').length * 26));
    // Snappy has her say from where she is
    async function snappy(text) {
      const mine = ++turn;
      box.classList.remove('in');
      watch(stage() || brand());
      await new Promise((res) => {
        Speech.say(text, { kind: 'news', key: 'duet', floor: true, hold: 6000, onTyped: res });
        setTimeout(res, 9000);
      });
      if (mine !== turn) return false;
      await read(text);
      if (mine !== turn) return false;
      Speech.hush();
      me.fixed = false;
      return true;
    }
    // a line, or a whole exchange; being touched in the middle of it ends it
    async function tell(what) {
      const parts = Array.isArray(what) ? what : [['p', what]];
      for (const [i, [who, text]] of parts.entries()) {
        if (me.leaving) return;
        me.until = Date.now() + 20e3;
        if (!await (who === 's' ? snappy : say)(text)) return;
        const mine = turn;
        if (who === 'p' && i < parts.length - 1) await read(text);
        if (mine !== turn) return;
      }
      me.until = Date.now() + 5200;
    }

    async function leave(text) {
      if (me.leaving) return;
      me.leaving = true;
      clearTimeout(stareTimer);
      if (text) { await say(text); await wait(900); }
      turn++;
      talking = false;
      // one thing after the other: her words fade, her eye sinks shut, and she goes
      box.classList.add('going');
      box.classList.remove('in');
      await wait(300);
      removeEventListener('pointermove', follow);
      removeEventListener('dragover', follow);
      el.classList.remove('warm');
      eye.look(0, 0.2);
      eye.face('tired');
      await wait(260);
      el.classList.remove('peek', 'in');
      el.classList.add('out');
      await wait(780);
      el.remove();
      box.remove();
      here = null;
      Speech.go();
    }

    // ----- hold still over her, and she takes it as a challenge
    let stareTimer = 0, stare = 0, stareFrom = null, pos = [0, 0];
    const stareOver = (text) => {
      stare = 0;
      eye.still = false;
      clearTimeout(stareTimer);
      if (text) say(text);
    };
    function armStare() {
      if (stare === 2) {
        if (Math.hypot(pos[0] - stareFrom[0], pos[1] - stareFrom[1]) > 12) stareOver(pick(['{smug}You moved. {pause}I win.', '{smug}Too easy.']));
        return;
      }
      if (stare || touched || me.leaving) return;
      clearTimeout(stareTimer);
      stareTimer = setTimeout(challenge, 2600);
    }
    async function challenge() {
      if (talking || me.leaving || touched || Speech.talking) return;
      stare = 1;
      if (!await say('{sus}Are we having a staring contest. {pause}{open}Fine. {pause}Do not move.') || !me.hover) { stare = 0; return; }
      stare = 2;
      stareFrom = pos;
      eye.still = true;
      me.until = Date.now() + 12e3;
      stareTimer = setTimeout(async () => {
        stareOver();
        eye.blink(true);
        await wait(900);
        if (!me.leaving) say(pick(['{wide}That was dust. {pause}{annoyed}That does not count.', '{flustered}I let you win. {pause}Obviously.']));
      }, 7000);
    }

    // ----- poke her
    let pokes = 0, touched = false;
    el.addEventListener('pointerenter', (e) => { me.hover = true; me.fixed = false; pos = [e.clientX, e.clientY]; armStare(); });
    el.addEventListener('pointerleave', () => {
      me.hover = false;
      if (stare === 2) stareOver('{smug}You looked away. {pause}I win.');
      else if (!stare) clearTimeout(stareTimer);
    });
    el.addEventListener('pointerdown', () => {
      if (me.leaving) return;
      touched = true;
      stareOver();
      if (++pokes < 4) { say(POKED[(pokes - 1 + Math.floor(Math.random() * 2)) % POKED.length]); return; }
      store.set('snappy.programGrudge', String(Date.now()));
      leave(pick(ENOUGH));
    });
    el.addEventListener('pointermove', (e) => {
      pos = [e.clientX, e.clientY];
      armStare();
    }, { passive: true });

    // ----- hand her a clip: she has a look at it, and an opinion
    const CLIPS = 'application/x-snappy-clips';
    const carries = (e) => !!e.dataTransfer?.types.includes(CLIPS) && !me.leaving;
    el.addEventListener('dragenter', (e) => { if (carries(e) && !talking) eye.face('wide'); });
    el.addEventListener('dragover', (e) => {
      if (!carries(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      me.until = Math.max(me.until, Date.now() + 4000);
    });
    el.addEventListener('dragleave', () => { if (!talking) eye.face('open'); });
    el.addEventListener('drop', async (e) => {
      if (!carries(e)) return;
      e.preventDefault();
      e.stopPropagation();
      let ids = [];
      try { ids = JSON.parse(e.dataTransfer.getData(CLIPS) || '[]'); } catch { /* not one of ours */ }
      const clips = (state.library?.clips || []).filter((c) => ids.includes(c.id));
      if (!clips.length) return;
      touched = true;
      const mine = ++turn;
      writer?.finish();
      talking = false;
      box.classList.remove('in');
      me.until = Date.now() + 9000;
      eye.face('sus');
      el.classList.add('scanning');
      Speech.tune('scan', 0.6);
      await wait(1500);
      el.classList.remove('scanning');
      if (mine === turn && !me.leaving) say(verdict(clips));
    });

    // ----- and here she comes
    void el.offsetWidth;
    me.fixed = true;
    if (r.by === 'peek') {
      el.classList.add('in', 'peek');
      eye.look(-0.95, 0.5);
      await wait(850);
      eye.look(0.95, 0.5);
      await wait(750);
      el.classList.remove('peek');
      watch(r.look?.());
      await wait(420);
    } else {
      if (r.by === 'wake') eye.face('closed');
      Speech.tune(r.by === 'drop' ? 'whoosh' : 'scan', 0.5);
      el.classList.add('in');
      await wait(420);
      if (r.by === 'wake') { await wait(700); eye.face('tired'); await wait(500); }
      watch(r.look?.());
      await wait(160);
    }
    const first = !store.get('snappy.programVisited');
    store.set('snappy.programVisited', '1');
    const grudge = Date.now() - count('snappy.programGrudge') < 2 * 864e5;
    if (grudge) store.set('snappy.programGrudge', '0');
    if (!touched && !me.leaving) await tell(grudge ? pick(['{annoyed}I remember the poking.', '{sus}Hands where I can see them.']) : line);
    if (first && !asked && !touched && !me.leaving) {
      await wait(1500);
      if (!touched && !stare && !me.leaving) await tell('I am the Program. {pause}I run this place. {pause}{roll}She does the waving. {pause}{open}If you need me, type my name.');
    }
    me.fixed = false;
    // she stays a moment, longer while you're over her, and goes when there's something else on
    while (!me.leaving) {
      await wait(300);
      if (Events.running || Tour.active || document.hidden || document.querySelector('.modal-backdrop:not([hidden])')) leave();
      else if (!talking && Date.now() > me.until + (me.hover ? 6000 : 0)) leave();
    }
  }

  // what she thinks of a clip (it's all about the numbers)
  function verdict(clips) {
    if (clips.length > 1) return pick([`${clips.length} clips. {pause}{annoyed}I have one eye.`, `{roll}One at a time. {pause}You handed me ${clips.length}.`]);
    const c = clips[0], s = Math.round(c.duration || 0), lines = [];
    if (c.favorite) lines.push('{sus}A favorite. {pause}{soft}...I can see why.', '{smug}Snappy showed me this one. {pause}{annoyed}Eleven times.');
    if (s && s < 12) lines.push(`${s} ${s === 1 ? 'second' : 'seconds'}. {pause}{soft}Short. {pause}I respect that.`);
    if (s >= 120) lines.push(`${Math.floor(s / 60)} minutes. {pause}{annoyed}The good part is ten seconds long. {pause}It always is.`);
    if (/\d{4}-\d{2}-\d{2}/.test(c.title || '')) lines.push('{annoyed}Its name is a date. {pause}I expected more from you.');
    if (c.date && Date.now() - c.date.getTime() > 180 * 864e5) lines.push('{wide}This is old. {pause}{soft}You kept it. {pause}...Good.');
    if (!lines.length) lines.push('{sus}Hm. {pause}{soft}Keep it.', '{smug}I have seen worse. {pause}Today.', '{flustered}Why are you giving me presents.');
    return pick(lines);
  }

  window.Visits = { eye: eyeHtml, come, reasons: Object.keys(REASONS), get here() { return !!here; } };
})();
