// The editor: videos made from clips (for YouTube, a montage, something funny to share). Projects live in
// "Snappy Projects" in the clips folder, one folder each, with whatever was imported into them. The workspace is laid
// out like a video editor: media on the left, the preview in the middle, the inspector and presets on the right, and
// the timeline along the bottom. Everything saves as you go; the video itself is made on export (ProjectExporter).
(() => {
  const view = document.getElementById('veditView');
  if (!view) return;
  const wait = (ms) => new Promise((res) => setTimeout(res, ms));

  // ---------------------------------------------------------------------------
  // What's on offer: transitions between clips, effects on a clip, and text
  // ---------------------------------------------------------------------------
  const TRANSITIONS = [['cut', 'Cut'], ['fade', 'Crossfade'], ['black', 'Dip to black'], ['white', 'Flash'], ['slide', 'Slide'], ['zoom', 'Zoom in'], ['whip', 'Whip']];
  const EFFECTS = [['bw', 'Black & white'], ['vintage', 'Vintage'], ['vivid', 'Vivid'], ['zoom', 'Slow zoom'], ['punch', 'Zoom punch'], ['shake', 'Shake'], ['mirror', 'Mirror']];
  const TEXTS = {
    title: { label: 'Title', text: 'My video', pos: 'center', size: 9, color: '#ffffff', font: 'display', anim: 'pop' },
    meme: { label: 'Meme', text: 'WHEN THE CLIP HITS', pos: 'top', size: 8, color: '#ffffff', font: 'impact', anim: 'none' },
    caption: { label: 'Caption', text: 'What just happened', pos: 'bottom', size: 5, color: '#ffffff', font: 'body', anim: 'fade' },
    wait: { label: 'Wait for it', text: 'wait for it...', pos: 'bottom', size: 6, color: '#ffe14d', font: 'display', anim: 'pop' },
    sub: { label: 'Subscribe', text: 'SUBSCRIBE!', pos: 'center', size: 10, color: '#ff3b30', font: 'display', anim: 'bounce' },
  };
  const ASPECTS = [['16:9', 1920, 1080, 'YouTube'], ['9:16', 1080, 1920, 'Shorts, TikTok'], ['1:1', 1080, 1080, 'Square']];

  // ---------------------------------------------------------------------------
  // State
  // ---------------------------------------------------------------------------
  const ve = { tab: 'projects', id: null, p: null, sel: null, t: 0, playing: false, zoom: 40, undo: [], redo: [], mediaTab: 'project', clipSearch: '', tool: 'select' };
  let saveTimer = 0, rendered = false;
  const uid = () => Math.random().toString(36).slice(2, 9);

  // the project's numbers. Every clip sits where it was put (its start), gaps are black. Two clips that touch can have
  // a transition: the one before keeps playing into the next one's first moments while it comes in.
  const dur = (it) => Math.max(0.1, (it.out - it.in) / (it.speed || 1));
  const joined = (i) => { const v = ve.p.video; return i > 0 && Math.abs(v[i].start - (v[i - 1].start + dur(v[i - 1]))) < 0.02; };
  const overlap = (i) => {
    const it = ve.p.video[i];
    if (!joined(i) || !it.tr || it.tr.type === 'cut') return 0;
    return Math.max(0.1, Math.min(it.tr.d || 0.5, dur(it) / 2));
  };
  const starts = () => ve.p.video.map((it) => it.start);
  const total = () => Math.max(0, ...(ve.p?.video || []).map((it) => it.start + dur(it)), ...(ve.p?.over || []).map((o) => o.start + overDur(o)));
  const order = () => ve.p.video.sort((a, b) => a.start - b.start);
  // where an item begins and ends on its track
  const span = (track, x) => {
    const len = track === 'text' ? x.dur : track === 'music' ? x.out - x.in : track === 'over' ? overDur(x) : dur(x);
    return [x.start, x.start + len];
  };
  // close to another item's edge, the playhead or the start, it snaps there (len: snaps its end too)
  function snap(t, self, len = 0) {
    const pts = [0, ve.t];
    for (const tr of ['video', 'over', 'text', 'music']) for (const x of ve.p[tr]) if (x !== self) pts.push(...span(tr, x));
    let best = t, gap = 10 / ve.zoom;
    for (const p of pts) {
      if (Math.abs(p - t) < gap) { gap = Math.abs(p - t); best = p; }
      if (len && Math.abs(p - (t + len)) < gap) { gap = Math.abs(p - (t + len)); best = p - len; }
    }
    return Math.max(0, best);
  }
  // clips on the main track never lie on top of each other: one dropped onto another moves to the nearest free spot
  function freeSpot(it) {
    const others = ve.p.video.filter((x) => x !== it), d = dur(it);
    const hits = (s) => others.some((x) => s < x.start + dur(x) - 0.01 && s + d > x.start + 0.01);
    if (!hits(it.start)) return it.start;
    const spots = [0, ...others.map((x) => x.start + dur(x)), ...others.map((x) => x.start - d)].filter((s) => s >= 0 && !hits(s));
    return spots.sort((a, b) => Math.abs(a - it.start) - Math.abs(b - it.start))[0] ?? Math.max(0, ...others.map((x) => x.start + dur(x)));
  }
  const media = (id) => ve.p.media.find((m) => m.id === id);
  const clipOf = (m) => (m?.src?.startsWith('clip:') ? state.library?.clips?.find((c) => c.id === m.src.slice(5)) : null);
  function urlOf(m) {
    if (!m) return '';
    if (m.src.startsWith('clip:')) return clipOf(m)?.videoUrl || '';
    const file = m.src.slice(5);
    return `https://clips.snappy/${encodeURIComponent('Snappy Projects')}/${encodeURIComponent(ve.id)}/media/${encodeURIComponent(file)}`;
  }
  const thumbOf = (m) => m?.thumb || (m?.src?.startsWith('clip:') ? clipOf(m)?.thumbUrl : m && (m.kind === 'image' || m.kind === 'gif') ? urlOf(m) : null);
  const fmt = (s) => { s = Math.max(0, s); const m = Math.floor(s / 60); return `${m}:${(s % 60).toFixed(1).padStart(4, '0')}`; };

  // ---------------------------------------------------------------------------
  // Saving, undo
  // ---------------------------------------------------------------------------
  function change(fn, { snapshot = true } = {}) {
    if (snapshot) {
      ve.undo.push(JSON.stringify(ve.p));
      if (ve.undo.length > 120) ve.undo.shift();
      ve.redo.length = 0;
    }
    fn(ve.p);
    order();
    scheduleSave();
    renderAll();
  }
  function scheduleSave() {
    clearTimeout(saveTimer);
    const label = view.querySelector('.vx-saved');
    if (label) label.textContent = 'Saving...';
    saveTimer = setTimeout(save, 700);
  }
  async function save() {
    clearTimeout(saveTimer);
    if (!ve.id || !ve.p) return;
    try {
      await snappy.call('project.save', { id: ve.id, json: JSON.stringify(ve.p, null, 1) });
      const label = view.querySelector('.vx-saved');
      if (label) label.textContent = 'Saved';
    } catch (err) {
      toast({ kind: 'error', title: "Couldn't save the project", sub: err.message });
    }
  }
  function undo(back = true) {
    const from = back ? ve.undo : ve.redo, to = back ? ve.redo : ve.undo;
    if (!from.length) return;
    to.push(JSON.stringify(ve.p));
    ve.p = JSON.parse(from.pop());
    if (ve.sel && !findItem(ve.sel)) ve.sel = null;
    scheduleSave();
    renderAll();
  }
  function findItem(id) {
    for (const track of ['video', 'over', 'text', 'music']) {
      const it = ve.p[track].find((x) => x.id === id);
      if (it) return { track, it };
    }
    return null;
  }

  // ---------------------------------------------------------------------------
  // Opening, the projects tab
  // ---------------------------------------------------------------------------
  async function open() {
    hideMenu();
    stopPreview();
    if (state.view === 'player') closePlayer(false);
    showView('vedit');
    if (!rendered || ve.tab === 'projects') await showProjects();
    else renderAll();
  }
  async function leave() {
    pause();
    await save();
  }

  async function showProjects() {
    pause();
    await save();
    ve.tab = 'projects';
    rendered = true;
    let list = [];
    try { list = await snappy.call('project.list'); } catch { /* none yet */ }
    view.innerHTML = `<header class="toolbar"><div class="title-block"><h1>Editor <span class="ea-pill big">Early access</span></h1><div class="subtitle">Make a video out of your clips. Projects are saved in your clips folder, under "Snappy Projects".</div></div></header>
      <p class="vx-ea">The editor is brand new and still being built: some things are missing, some may break. Your clips are never touched, and projects save as you go.</p>
      <div class="vx-projects">
        <button class="vx-new" data-vx="new"><span class="vx-plus">+</span><b>New video</b><small>Start from your clips</small></button>
        ${list.map((p) => `<div class="vx-proj" data-open="${esc(p.id)}">
          <div class="vx-proj-art">${icon('film')}</div>
          <div class="vx-proj-text"><b>${esc(p.name)}</b><small>${p.items} item${p.items === 1 ? '' : 's'} · ${fmtDuration(Math.round(p.duration))} · ${new Date(p.modified).toLocaleDateString()}</small></div>
          <div class="vx-proj-acts">
            <button class="icon-btn" data-rename="${esc(p.id)}" title="Rename">${icon('edit')}</button>
            <button class="icon-btn" data-reveal="${esc(p.id)}" title="Show in folder">${icon('folder')}</button>
            <button class="icon-btn" data-delete="${esc(p.id)}" title="Delete">${icon('trash')}</button>
          </div></div>`).join('')}
      </div>`;
  }

  async function openProject(id) {
    try {
      const json = await snappy.call('project.load', { id });
      ve.p = JSON.parse(json);
      ve.p.media ||= []; ve.p.video ||= []; ve.p.text ||= []; ve.p.music ||= []; ve.p.over ||= [];
      if (ve.p.video.some((v) => v.start == null)) { let t = 0; for (const v of ve.p.video) { v.start = t; t += dur(v); } }
      ve.id = id;
      ve.tab = 'edit';
      ve.sel = null; ve.t = 0; ve.undo = []; ve.redo = [];
      renderWorkspace();
    } catch (err) {
      toast({ kind: 'error', title: "Couldn't open the project", sub: err.message });
    }
  }

  // ---------------------------------------------------------------------------
  // The workspace
  // ---------------------------------------------------------------------------
  function renderWorkspace() {
    view.innerHTML = `<header class="toolbar vx-bar">
        <button class="icon-btn" data-vx="projects" title="All projects">${icon('back')}</button>
        <div class="title-block"><h1 class="vx-name" title="Click to rename">${esc(ve.p.name)}</h1><div class="subtitle"><span class="vx-saved">Saved</span> <span class="ea-pill">Early access</span></div></div>
        <div class="spacer"></div>
        <button class="icon-btn" data-vx="undo" title="Undo (Ctrl+Z)">${icon('undo')}</button>
        <button class="icon-btn" data-vx="redo" title="Redo (Ctrl+Y)">${icon('redo')}</button>
        <button class="btn" data-vx="export">${icon('upload')}<span>Export video</span></button>
      </header>
      <div class="vx">
        <aside class="vx-media">
          <div class="vx-tabs"><button data-mtab="project">Project</button><button data-mtab="clips">Clips</button></div>
          <div class="vx-media-body"></div>
        </aside>
        <section class="vx-center">
          <div class="vx-stage-wrap"><div class="vx-stage"><div class="vx-layers"></div><div class="vx-texts"></div><div class="vx-empty">Drag clips onto the timeline below</div></div></div>
          <div class="vx-transport">
            <button class="icon-btn" data-vx="start" title="To the start (Home)">${icon('skip-back')}</button>
            <button class="vx-play" data-vx="play" title="Play (Space)"></button>
            <span class="vx-time"></span>
          </div>
        </section>
        <aside class="vx-side"><div class="vx-inspector"></div><div class="vx-presets"></div></aside>
        <section class="vx-timeline">
          <div class="vx-tl-tools">
            <button class="btn ghost sm vx-tool" data-vx="tool-select" title="Select and move (V)">${icon('pointer')}<span>Select</span></button>
            <button class="btn ghost sm vx-tool" data-vx="tool-cut" title="Cut: click anything on the timeline to cut it there (C)">${icon('scissors')}<span>Cut</span></button>
            <button class="btn ghost sm" data-vx="split" title="Split what's under the playhead (S)">${icon('scissors')}<span>Split</span></button>
            <button class="btn ghost sm" data-vx="delete" title="Delete (Del)">${icon('trash')}<span>Delete</span></button>
            <div class="spacer"></div>
            <span class="hint">Zoom</span><input type="range" class="vx-zoom" min="8" max="200" value="${ve.zoom}">
          </div>
          <div class="vx-tl-scroll">
            <div class="vx-tl">
              <div class="vx-ruler"></div>
              <div class="vx-track" data-track="over"><span class="vx-track-name">Video 2 (on top)</span></div>
              <div class="vx-track" data-track="video"><span class="vx-track-name">Video</span></div>
              <div class="vx-track" data-track="audio"><span class="vx-track-name">Clip audio</span></div>
              <div class="vx-track" data-track="text"><span class="vx-track-name">Text</span></div>
              <div class="vx-track" data-track="music"><span class="vx-track-name">Music</span></div>
              <div class="vx-playhead"></div>
            </div>
          </div>
        </section>
      </div>`;
    fitStage();
    setTool(ve.tool);
    renderAll();
  }

  function renderAll() {
    if (ve.tab !== 'edit' || !ve.p) return;
    renderMedia();
    renderTimeline();
    renderInspector();
    renderPresets();
    renderPreview(true);
    view.querySelector('[data-vx="undo"]')?.toggleAttribute('disabled', !ve.undo.length);
    view.querySelector('[data-vx="redo"]')?.toggleAttribute('disabled', !ve.redo.length);
  }

  // ----- media: the project's own, and the clips library
  function renderMedia() {
    const body = view.querySelector('.vx-media-body');
    if (!body) return;
    view.querySelectorAll('[data-mtab]').forEach((b) => b.classList.toggle('on', b.dataset.mtab === ve.mediaTab));
    if (ve.mediaTab === 'project') {
      body.innerHTML = `<button class="btn sm vx-import" data-vx="import">${icon('plus')}<span>Import files</span></button>
        <p class="hint">Videos, pictures, GIFs and music. They're copied into the project, never into your clips.</p>
        <div class="vx-list">${ve.p.media.map((m) => card(m)).join('') || '<p class="hint">Nothing here yet.</p>'}</div>`;
    } else {
      const q = ve.clipSearch.toLowerCase();
      const clips = (state.library?.clips || []).filter((c) => !q || c.title.toLowerCase().includes(q) || c.folder.toLowerCase().includes(q)).slice(0, 200);
      body.innerHTML = `<input class="vx-search" type="search" placeholder="Search clips" value="${esc(ve.clipSearch)}">
        <div class="vx-list">${clips.map((c) => `<div class="vx-card" draggable="true" data-clip="${esc(c.id)}" title="Drag onto the timeline, or double-click to add it at the end">
          <div class="vx-thumb" style="${c.thumbUrl ? `background-image:url('${c.thumbUrl}')` : ''}"></div>
          <div class="vx-card-text"><div class="vx-card-name">${esc(c.title)}</div><small>${esc(c.folder)}</small></div>
          <span class="vx-card-len">${fmtDuration(Math.round(c.duration))}</span></div>`).join('') || '<p class="hint">No clips yet.</p>'}</div>`;
    }
  }
  const card = (m) => {
    const th = thumbOf(m);
    const badge = m.kind === 'audio' ? 'Music' : m.kind === 'image' ? 'Picture' : m.kind === 'gif' ? 'GIF' : fmtDuration(Math.round(m.duration || 0));
    return `<div class="vx-card${m.kind === 'audio' ? ' audio' : ''}" draggable="true" data-media="${m.id}" title="Drag onto the timeline, or double-click to add it">
      <div class="vx-thumb" style="${th ? `background-image:url('${th}')` : ''}">${m.kind === 'audio' ? icon('music') : ''}</div>
      <div class="vx-card-text"><div class="vx-card-name">${esc(m.name)}</div></div>
      <span class="vx-card-len">${esc(badge)}</span></div>`;
  };

  // a clip from the library becomes part of the project's media (once), so the project knows what it uses
  function mediaForClip(clipId) {
    let m = ve.p.media.find((x) => x.src === `clip:${clipId}`);
    if (m) return m;
    const c = state.library?.clips?.find((x) => x.id === clipId);
    if (!c) return null;
    m = { id: uid(), kind: 'video', src: `clip:${clipId}`, name: c.title, duration: c.duration, width: c.width, height: c.height, hasAudio: true, screens: (c.screens || []).filter((x) => typeof x.file !== 'string') }; // (screens in one picture only: a clip saved per screen brings its main one)
    ve.p.media.push(m);
    return m;
  }
  function itemFor(m) {
    if (m.kind === 'audio') return null;
    const still = m.kind === 'image' || m.kind === 'gif';
    return { id: uid(), media: m.id, start: 0, in: 0, out: still ? 3 : m.duration, speed: 1, volume: 1, muted: false, fx: [], tr: { type: 'cut', d: 0.5 }, crop: null };
  }
  function addMedia(m, at = null) {
    if (!m) return;
    if (m.kind === 'audio') {
      change((p) => { p.music.push({ id: uid(), media: m.id, start: at ?? ve.t, in: 0, out: m.duration, volume: 0.6, fadeIn: 1, fadeOut: 2, duck: true }); });
      return;
    }
    const it = itemFor(m);
    change((p) => {
      // at the end (before the outro, which moves along), or where it was dropped
      const outro = p.video.find((v) => v.brand === 'outro');
      const end = Math.max(0, ...p.video.filter((v) => v !== outro).map((v) => v.start + dur(v)));
      it.start = at == null ? end : snap(at, it, dur(it));
      p.video.push(it);
      it.start = freeSpot(it);
      if (outro && outro.start < it.start + dur(it) && it.start <= outro.start) outro.start = it.start + dur(it);
    });
    ve.sel = it.id;
    renderAll();
  }

  // ----- the timeline
  const tracks = () => Object.fromEntries(['video', 'over', 'audio', 'text', 'music'].map((k) => [k, view.querySelector(`[data-track="${k}"]`)]));
  const overDur = (o) => Math.max(0.1, (o.out - o.in) / (o.speed || 1));
  function renderTimeline() {
    const tl = view.querySelector('.vx-tl');
    if (!tl) return;
    const z = ve.zoom, len = Math.max(total(), ...ve.p.music.map((a) => a.start + (a.out - a.in)), ...ve.p.text.map((x) => x.start + x.dur), ...ve.p.over.map((o) => o.start + overDur(o)), 10) + 6;
    tl.style.width = `${Math.ceil(len * z) + 120}px`;
    // the ruler: a mark every second, a number every few
    const step = z > 60 ? 1 : z > 25 ? 2 : z > 12 ? 5 : 10;
    let ruler = '';
    for (let s = 0; s <= len; s += step) ruler += `<span style="left:${s * z}px">${fmtDuration(s)}</span>`;
    view.querySelector('.vx-ruler').innerHTML = ruler;
    const tr = tracks();
    const st = starts();
    tr.video.querySelectorAll('.vx-item').forEach((e) => e.remove());
    ve.p.video.forEach((it, i) => {
      const m = media(it.media), th = thumbOf(m);
      const el = document.createElement('div');
      el.className = `vx-item video${ve.sel === it.id ? ' sel' : ''}${m ? '' : ' missing'}`;
      el.dataset.item = it.id;
      Object.assign(el.style, { left: `${st[i] * z}px`, width: `${Math.max(6, dur(it) * z - 2)}px`, backgroundImage: th ? `url('${th}')` : '' });
      if (it.brand) el.classList.add('brand');
      el.innerHTML = `<i class="vx-h l" data-h="l"></i><span class="vx-label">${esc(it.brand ? 'Made with Snappy' : m?.name || 'Missing clip')}${it.speed !== 1 ? ` · ${it.speed}×` : ''}${it.fx.length ? ` · ${it.fx.length} fx` : ''}</span><i class="vx-h r" data-h="r"></i>
        ${overlap(i) ? `<b class="vx-tr" style="width:${overlap(i) * z}px" title="${esc(TRANSITIONS.find((x) => x[0] === it.tr.type)?.[1] || '')}"></b>` : ''}`;
      tr.video.appendChild(el);
    });
    // each clip's own sound, under it: click it to set its volume or mute it
    tr.audio.querySelectorAll('.vx-item').forEach((e) => e.remove());
    ve.p.video.forEach((it, i) => {
      const m = media(it.media);
      if (!m || m.kind !== 'video' || m.hasAudio === false) return;
      const end = st[i] + dur(it);
      const el = document.createElement('div');
      el.className = `vx-item clipaudio${ve.sel === it.id ? ' sel' : ''}${it.muted ? ' muted' : ''}`;
      el.dataset.item = it.id;
      el.dataset.audio = '1';
      Object.assign(el.style, { left: `${st[i] * z}px`, width: `${Math.max(6, (end - st[i]) * z - 2)}px` });
      el.innerHTML = `<span class="vx-label">${it.muted ? 'Muted' : `${Math.round((it.volume ?? 1) * 100)}%`}</span>`;
      tr.audio.appendChild(el);
    });
    // the second video track: free to place anywhere, drawn over the first
    tr.over.querySelectorAll('.vx-item').forEach((e) => e.remove());
    for (const o of ve.p.over) {
      const m = media(o.media), th = thumbOf(m);
      const el = document.createElement('div');
      el.className = `vx-item video over${ve.sel === o.id ? ' sel' : ''}${m ? '' : ' missing'}`;
      el.dataset.item = o.id;
      Object.assign(el.style, { left: `${o.start * z}px`, width: `${Math.max(6, overDur(o) * z)}px`, backgroundImage: th ? `url('${th}')` : '' });
      el.innerHTML = `<i class="vx-h l" data-h="l"></i><span class="vx-label">${esc(m?.name || 'Missing')}</span><i class="vx-h r" data-h="r"></i>`;
      tr.over.appendChild(el);
    }
    tr.text.querySelectorAll('.vx-item').forEach((e) => e.remove());
    for (const x of ve.p.text) {
      const el = document.createElement('div');
      el.className = `vx-item text${ve.sel === x.id ? ' sel' : ''}`;
      el.dataset.item = x.id;
      Object.assign(el.style, { left: `${x.start * z}px`, width: `${Math.max(6, x.dur * z)}px` });
      el.innerHTML = `<span class="vx-label">${esc(x.text)}</span><i class="vx-h r" data-h="r"></i>`;
      tr.text.appendChild(el);
    }
    tr.music.querySelectorAll('.vx-item').forEach((e) => e.remove());
    for (const a of ve.p.music) {
      const m = media(a.media);
      const el = document.createElement('div');
      el.className = `vx-item music${ve.sel === a.id ? ' sel' : ''}`;
      el.dataset.item = a.id;
      Object.assign(el.style, { left: `${a.start * z}px`, width: `${Math.max(6, (a.out - a.in) * z)}px` });
      el.innerHTML = `<i class="vx-h l" data-h="l"></i><span class="vx-label">${icon('music')}${esc(m?.name || 'Music')}</span><i class="vx-h r" data-h="r"></i>`;
      tr.music.appendChild(el);
    }
    placePlayhead();
  }
  function placePlayhead() {
    const ph = view.querySelector('.vx-playhead');
    if (ph) ph.style.left = `${ve.t * ve.zoom}px`;
    const time = view.querySelector('.vx-time');
    if (time) time.textContent = `${fmt(ve.t)} / ${fmt(total())}`;
  }

  // ----- the inspector: what's selected, or the project itself
  function renderInspector() {
    const box = view.querySelector('.vx-inspector');
    if (!box) return;
    const found = ve.sel && findItem(ve.sel);
    if (!found) {
      const a = ASPECTS.find((x) => x[1] === ve.p.width && x[2] === ve.p.height) || ASPECTS[0];
      box.innerHTML = `<h3>Video</h3>
        <label class="vx-field"><span>Shape</span><div class="segmented vx-seg">${ASPECTS.map((x) => `<button data-aspect="${x[0]}" class="${x === a ? 'active' : ''}" title="${x[3]}">${x[0]}</button>`).join('')}</div></label>
        <label class="vx-field"><span>Frame rate</span><div class="segmented vx-seg">${[30, 60].map((f) => `<button data-fps="${f}" class="${ve.p.fps === f ? 'active' : ''}">${f} fps</button>`).join('')}</div></label>
        <p class="hint">Click something on the timeline to change it. Presets below work on what's selected.</p>`;
      return;
    }
    const { track, it } = found;
    if (track === 'video') {
      const m = media(it.media);
      const screens = m?.screens?.length > 1 ? [...m.screens].sort((x, y) => x.x - y.x) : null;
      box.innerHTML = `<h3>${esc(m?.name || 'Clip')}</h3>
        <p class="hint">${fmt(it.in)} to ${fmt(it.out)} of the ${m?.kind === 'video' ? 'clip' : m?.kind || 'clip'}</p>
        ${m?.kind === 'video' ? `<label class="vx-field"><span>Speed</span><div class="segmented vx-seg">${[0.5, 1, 1.5, 2].map((s) => `<button data-speed="${s}" class="${it.speed === s ? 'active' : ''}">${s}×</button>`).join('')}</div></label>
        <label class="vx-field"><span>Volume</span><input type="range" min="0" max="200" step="5" value="${Math.round(it.volume * 100)}" data-prop="volume">
          <button class="btn ghost sm" data-mute>${it.muted ? 'Unmute' : 'Mute'}</button></label>` : ''}
        ${screens ? `<label class="vx-field"><span>Screen</span><div class="segmented vx-seg"><button data-screen="" class="${it.crop ? '' : 'active'}">All</button>${screens.map((s, i) => `<button data-screen="${i}" class="${it.crop && it.crop.x === s.x && it.crop.y === s.y ? 'active' : ''}">${i + 1}</button>`).join('')}</div></label>` : ''}
        ${joined(ve.p.video.indexOf(it)) ? `<label class="vx-field"><span>Into this clip</span><select class="select" data-tr>${TRANSITIONS.map(([k, l]) => `<option value="${k}"${it.tr?.type === k ? ' selected' : ''}>${l}</option>`).join('')}</select>
          ${it.tr?.type !== 'cut' ? `<input type="range" min="0.2" max="2" step="0.1" value="${it.tr.d}" data-trd title="How long the transition takes"><span class="hint">${it.tr.d}s</span>` : ''}</label>` : ''}
        ${it.fx.length ? `<div class="vx-field"><span>Effects</span><div class="vx-chips">${it.fx.map((f) => `<button class="vx-chip on" data-fx="${f}">${esc(EFFECTS.find((x) => x[0] === f)?.[1] || f)} ×</button>`).join('')}</div></div>` : ''}`;
    } else if (track === 'over') {
      const m = media(it.media);
      box.innerHTML = `<h3>${esc(m?.name || 'Video 2')}</h3>
        <p class="hint">On top of the main video, from ${fmt(it.start)} to ${fmt(it.start + overDur(it))}</p>
        <div class="vx-field"><span>Where</span><div class="vx-chips">${[['full', 'Full'], ['tl', 'Top left'], ['tr', 'Top right'], ['bl', 'Bottom left'], ['br', 'Bottom right'], ['center', 'Middle']].map(([k, l]) => `<button class="vx-chip${(it.place || 'br') === k ? ' on' : ''}" data-place="${k}">${l}</button>`).join('')}</div></div>
        ${(it.place || 'br') !== 'full' ? `<label class="vx-field"><span>Size</span><input type="range" min="15" max="80" step="1" value="${Math.round((it.size || 0.35) * 100)}" data-prop="size" data-pct><span class="hint">${Math.round((it.size || 0.35) * 100)}%</span></label>` : ''}
        ${m?.kind === 'video' ? `<label class="vx-field"><span>Volume</span><input type="range" min="0" max="200" step="5" value="${Math.round((it.volume ?? 1) * 100)}" data-prop="volume">
          <button class="btn ghost sm" data-mute>${it.muted ? 'Unmute' : 'Mute'}</button></label>` : ''}`;
    } else if (track === 'text') {
      box.innerHTML = `<h3>Text</h3>
        <textarea class="vx-textarea" data-prop="text" rows="2">${esc(it.text)}</textarea>
        <label class="vx-field"><span>Where</span><div class="segmented vx-seg">${['top', 'center', 'bottom'].map((p) => `<button data-pos="${p}" class="${it.pos === p ? 'active' : ''}">${p[0].toUpperCase() + p.slice(1)}</button>`).join('')}</div></label>
        <label class="vx-field"><span>Pops in</span><select class="select" data-anim>${[['none', 'Just there'], ['fade', 'Fade'], ['pop', 'Pop'], ['bounce', 'Bounce'], ['slide', 'Slide up']].map(([k, l]) => `<option value="${k}"${it.anim === k ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
        <label class="vx-field"><span>Size</span><input type="range" min="3" max="16" step="0.5" value="${it.size}" data-prop="size"></label>
        <label class="vx-field"><span>Colour</span><input type="color" value="${it.color}" data-prop="color"></label>
        <label class="vx-field"><span>Shows for</span><input type="range" min="0.5" max="15" step="0.5" value="${it.dur}" data-prop="dur"><span class="hint">${it.dur}s</span></label>`;
    } else {
      const m = media(it.media);
      box.innerHTML = `<h3>${esc(m?.name || 'Music')}</h3>
        <label class="vx-field"><span>Volume</span><input type="range" min="0" max="150" step="5" value="${Math.round(it.volume * 100)}" data-prop="volume"></label>
        <label class="vx-field"><span>Fade in</span><input type="range" min="0" max="5" step="0.5" value="${it.fadeIn}" data-prop="fadeIn"><span class="hint">${it.fadeIn}s</span></label>
        <label class="vx-field"><span>Fade out</span><input type="range" min="0" max="8" step="0.5" value="${it.fadeOut}" data-prop="fadeOut"><span class="hint">${it.fadeOut}s</span></label>
        <label class="vx-check"><input type="checkbox" data-duck ${it.duck ? 'checked' : ''}> Quieter while the clips are loud</label>`;
    }
  }

  // ----- presets: one click on what's selected
  // only what fits what's selected: a clip gets transitions and effects, a text gets text styles, nothing selected
  // gets the things for the whole video
  function renderPresets() {
    const box = view.querySelector('.vx-presets');
    if (!box) return;
    const found = ve.sel && findItem(ve.sel);
    const chips = (list) => `<div class="vx-chips">${list.join('')}</div>`;
    let html = '';
    if (found?.track === 'video' && !found.it.brand) {
      const first = !joined(ve.p.video.indexOf(found.it));
      html = `<h3>Transition into it</h3>
        ${first ? '<p class="hint">Transitions go between two clips that touch. Drag this one against the one before it: it snaps.</p>' : chips(TRANSITIONS.map(([k, l]) => `<button class="vx-chip${(found.it.tr?.type || 'cut') === k ? ' on' : ''}" data-preset-tr="${k}">${l}</button>`))}
        <h3>Effects</h3>
        ${chips([...EFFECTS.map(([k, l]) => `<button class="vx-chip${found.it.fx.includes(k) ? ' on' : ''}" data-preset-fx="${k}">${l}</button>`),
          '<button class="vx-chip" data-preset-speed="0.5">Slow-mo</button>', '<button class="vx-chip" data-preset-speed="2">Fast</button>'])}`;
    } else if (found?.track === 'text') {
      html = `<h3>Text style</h3>
        ${chips(Object.entries(TEXTS).map(([k, x]) => `<button class="vx-chip" data-text-style="${k}">${x.label}</button>`))}`;
    } else if (!found) {
      html = `<h3>Made with Snappy</h3>
        ${chips([['intro', 'Intro'], ['outro', 'Outro']].map(([k, l]) => `<button class="vx-chip${ve.p.video.some((v) => v.brand === k) ? ' on' : ''}" data-made="${k}" title="A short Snappy animation at the ${k === 'intro' ? 'start' : 'end'}">${l}</button>`))}
        <h3>Add text</h3>
        ${chips(Object.entries(TEXTS).map(([k, x]) => `<button class="vx-chip" data-preset-text="${k}">${x.label}</button>`))}
        <h3>All clips</h3>
        <button class="link-btn" data-preset-tr-all>Crossfade every clip</button>`;
    }
    box.innerHTML = html;
    box.hidden = !html;
  }

  // ---------------------------------------------------------------------------
  // The preview: the timeline played in the page, close to what the export makes
  // ---------------------------------------------------------------------------
  const pool = new Map(); // media id + slot -> element
  function elementFor(m, slot) {
    const key = `${m.id}:${slot}`;
    let el = pool.get(key);
    if (el) return el;
    if (m.kind === 'image' || m.kind === 'gif') { el = document.createElement('img'); el.src = urlOf(m); }
    else { el = document.createElement('video'); el.src = urlOf(m); el.preload = 'auto'; el.playsInline = true; }
    el.className = 'vx-layer';
    pool.set(key, el);
    view.querySelector('.vx-layers')?.appendChild(el);
    return el;
  }
  function fitStage() {
    const wrap = view.querySelector('.vx-stage-wrap'), stage = view.querySelector('.vx-stage');
    if (!wrap || !stage || !ve.p) return;
    const r = wrap.getBoundingClientRect();
    // (inside the wrap's padding)
    const k = Math.min((r.width - 24) / ve.p.width, (r.height - 24) / ve.p.height);
    Object.assign(stage.style, { width: `${ve.p.width * k}px`, height: `${ve.p.height * k}px` });
    stage.style.setProperty('--vh', `${ve.p.height * k / 100}px`);
  }
  new ResizeObserver(() => { if (ve.tab === 'edit') fitStage(); }).observe(view);

  // what each visible item looks like at time t: which element, its opacity and transform
  function renderPreview(seek = false) {
    const stage = view.querySelector('.vx-stage');
    if (!stage) return;
    const v = ve.p.video, st = starts(), t = ve.t;
    stage.querySelector('.vx-empty').hidden = v.length > 0;
    const shown = new Set();
    v.forEach((it, i) => {
      // (one with a transition after it plays on into the next one's first moments)
      const ovNext = v[i + 1] ? overlap(i + 1) : 0;
      const s = st[i], e = s + dur(it) + ovNext;
      if (t < s || t >= e) return;
      const m = media(it.media);
      if (!m) return;
      const el = elementFor(m, i % 2);
      shown.add(el);
      const local = t - s;
      // into this one: a transition in progress
      const ov = overlap(i), k = ov ? Math.min(1, local / ov) : 1;
      let opacity = 1, transform = '', filter = '';
      const tr = it.tr?.type || 'cut';
      if (k < 1) {
        if (tr === 'fade') opacity = k;
        else if (tr === 'black' || tr === 'white') opacity = k < 0.5 ? 0 : (k - 0.5) * 2;
        else if (tr === 'slide') transform = `translateX(${(1 - k) * 100}%)`;
        else if (tr === 'zoom') { opacity = k; transform = `scale(${0.6 + 0.4 * k})`; }
        else if (tr === 'whip') { transform = `translateX(${(1 - k) * 100}%)`; filter = `blur(${(1 - k) * 12}px)`; }
      }
      // out of this one, while the next one comes in
      const next = v[i + 1];
      if (ovNext) {
        const into = next.start;
        if (t >= into) {
          const kn = (t - into) / ovNext;
          if (next.tr.type === 'black' || next.tr.type === 'white') opacity = kn < 0.5 ? 1 - kn * 2 : 0;
          else if (next.tr.type === 'slide' || next.tr.type === 'whip') transform = `translateX(${-kn * 100}%)`;
        }
      }
      // effects
      const fx = it.fx || [];
      const scale = (fx.includes('zoom') ? 1 + 0.15 * local / dur(it) : 1) * (fx.includes('punch') ? 1 + 0.25 * Math.exp(-local / 0.25) : 1);
      if (scale !== 1) transform += ` scale(${scale})`;
      if (fx.includes('shake')) transform += ` translate(${Math.sin(t * 37) * 1.2}%, ${Math.cos(t * 29) * 1.2}%) scale(1.05)`;
      if (fx.includes('mirror')) transform += ' scaleX(-1)';
      if (fx.includes('bw')) filter += ' grayscale(1)';
      if (fx.includes('vintage')) filter += ' sepia(.65) contrast(1.1)';
      if (fx.includes('vivid')) filter += ' saturate(1.6) contrast(1.1)';
      // a multi-screen clip with one screen picked: that screen fills the picture
      if (it.crop && m.width) {
        const sx = m.width / it.crop.w, sy = m.height / it.crop.h;
        el.style.objectFit = 'fill';
        el.style.width = `${sx * 100}%`; el.style.height = `${sy * 100}%`;
        el.style.left = `${-it.crop.x / it.crop.w * 100}%`; el.style.top = `${-it.crop.y / it.crop.h * 100}%`;
      } else { el.style.objectFit = ''; el.style.width = el.style.height = el.style.left = el.style.top = ''; }
      Object.assign(el.style, { opacity, transform, filter: filter.trim(), zIndex: String(i + 1) });
      el.classList.toggle('flash', (tr === 'white' && k < 1) || (ovNext && next.tr.type === 'white' && t >= next.start));
      if (el.tagName === 'VIDEO') {
        const want = it.in + local * (it.speed || 1);
        el.playbackRate = it.speed || 1;
        el.volume = Math.min(1, (it.volume ?? 1));
        el.muted = !!it.muted;
        if (seek || Math.abs(el.currentTime - want) > 0.3) el.currentTime = want;
        if (ve.playing && el.paused) el.play().catch(() => {});
        if (!ve.playing && !el.paused) el.pause();
      }
    });
    ve.p.over.forEach((o, i) => {
      const local = t - o.start;
      if (local < 0 || local >= overDur(o)) return;
      const m = media(o.media);
      if (!m) return;
      const el = elementFor(m, `over${i}`);
      shown.add(el);
      const place = o.place || 'br', size = place === 'full' ? 1 : o.size || 0.35, pad = 4;
      const x = place === 'full' ? 0 : place.endsWith('l') ? pad : place.endsWith('r') ? 100 - pad - size * 100 : 50 - size * 50;
      const y = place === 'full' ? 0 : place.startsWith('t') ? pad : place.startsWith('b') ? 100 - pad - size * 100 : 50 - size * 50;
      Object.assign(el.style, { objectFit: 'contain', left: `${x}%`, top: `${y}%`, width: `${size * 100}%`, height: `${size * 100}%`, opacity: 1, transform: '', filter: '', zIndex: String(200 + i) });
      el.classList.remove('flash');
      if (el.tagName === 'VIDEO') {
        const want = o.in + local * (o.speed || 1);
        el.playbackRate = o.speed || 1;
        el.volume = Math.min(1, o.volume ?? 1);
        el.muted = !!o.muted;
        if (seek || Math.abs(el.currentTime - want) > 0.3) el.currentTime = want;
        if (ve.playing && el.paused) el.play().catch(() => {});
        if (!ve.playing && !el.paused) el.pause();
      }
    });
    for (const el of pool.values()) {
      // (visibility, not display: a video taken out of the layout loses its frame and comes back black)
      if (shown.has(el)) { el.style.visibility = ''; continue; }
      el.style.visibility = 'hidden';
      if (el.tagName === 'VIDEO' && !el.paused) el.pause();
    }
    // music
    for (const a of ve.p.music) {
      const m = media(a.media);
      if (!m) continue;
      const el = elementFor(m, 'music');
      el.hidden = true;
      const local = t - a.start, len = a.out - a.in;
      if (local < 0 || local >= len) { if (!el.paused) el.pause(); continue; }
      let vol = a.volume;
      if (a.fadeIn && local < a.fadeIn) vol *= local / a.fadeIn;
      if (a.fadeOut && len - local < a.fadeOut) vol *= (len - local) / a.fadeOut;
      el.volume = Math.max(0, Math.min(1, vol));
      if (seek || Math.abs(el.currentTime - (a.in + local)) > 0.3) el.currentTime = a.in + local;
      if (ve.playing && el.paused) el.play().catch(() => {});
      if (!ve.playing && !el.paused) el.pause();
    }
    // text
    const texts = stage.querySelector('.vx-texts');
    texts.innerHTML = ve.p.text.filter((x) => t >= x.start && t < x.start + x.dur).map((x) => {
      const local = t - x.start;
      const k = Math.min(1, local / 0.35), out = Math.min(1, (x.start + x.dur - t) / 0.25);
      let style = `font-size:calc(var(--vh) * ${x.size});color:${x.color};`;
      const a = x.anim;
      if (a === 'fade') style += `opacity:${Math.min(k, out)};`;
      if (a === 'pop') style += `transform:scale(${0.4 + 0.6 * (1 - (1 - k) ** 3) + (k < 1 ? 0.12 * Math.sin(k * Math.PI) : 0)});opacity:${out};`;
      if (a === 'bounce') style += `transform:translateY(${(1 - k) * -60}%) scale(${1 + 0.1 * Math.sin(local * 6)});opacity:${out};`;
      if (a === 'slide') style += `transform:translateY(${(1 - k) * 40}%);opacity:${Math.min(k, out)};`;
      return `<div class="vx-text ${x.pos} f-${x.font}" style="${style}">${esc(x.text)}</div>`;
    }).join('');
    placePlayhead();
  }

  // playback: one clock for everything, the elements follow it
  let raf = 0, last = 0;
  function play() {
    if (!ve.p?.video.length) return;
    if (ve.t >= total() - 0.05) ve.t = 0;
    ve.playing = true;
    last = performance.now();
    view.querySelector('.vx-play')?.classList.add('on');
    renderPreview(true);
    const tick = (now) => {
      if (!ve.playing) return;
      ve.t += (now - last) / 1000;
      last = now;
      if (ve.t >= total()) { ve.t = total(); pause(); renderPreview(); return; }
      renderPreview();
      keepPlayheadInView();
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
  }
  function pause() {
    ve.playing = false;
    cancelAnimationFrame(raf);
    view.querySelector('.vx-play')?.classList.remove('on');
    for (const el of pool.values()) if (el.tagName !== 'IMG' && !el.paused) el.pause();
  }
  function seek(t) {
    ve.t = Math.max(0, Math.min(t, Math.max(total(), 0)));
    renderPreview(true);
  }
  // zooming always zooms into the playhead: it ends up in the middle
  function zoomTo(z) {
    const sc = view.querySelector('.vx-tl-scroll');
    z = Math.max(8, Math.min(200, Math.round(z)));
    if (!sc || z === ve.zoom) return;
    ve.zoom = z;
    renderTimeline();
    sc.scrollLeft = Math.max(0, ve.t * z - sc.clientWidth / 2);
    const slider = view.querySelector('.vx-zoom');
    if (slider) slider.value = z;
  }
  // the wheel over the timeline zooms (with Shift it scrolls sideways)
  view.addEventListener('wheel', (e) => {
    if (e.shiftKey || !e.target.closest('.vx-timeline')) return;
    e.preventDefault();
    zoomTo(ve.zoom * (e.deltaY < 0 ? 1.2 : 1 / 1.2));
  }, { passive: false });

  function keepPlayheadInView() {
    const sc = view.querySelector('.vx-tl-scroll');
    if (!sc) return;
    const x = ve.t * ve.zoom;
    if (x > sc.scrollLeft + sc.clientWidth - 60) sc.scrollLeft = x - 120;
    else if (x < sc.scrollLeft + 20) sc.scrollLeft = Math.max(0, x - sc.clientWidth / 2);
  }

  // ---------------------------------------------------------------------------
  // Editing on the timeline: select, seek, trim, move, reorder, drop
  // ---------------------------------------------------------------------------
  // cuts one item in two at time t (timeline time); false if t isn't inside it
  function cutAt(track, it, t) {
    const p = ve.p;
    const copy = () => ({ ...JSON.parse(JSON.stringify(it)), id: uid() });
    if (track === 'video') {
      const st = starts(), i = p.video.indexOf(it);
      if (t <= st[i] + 0.05 || t >= st[i] + dur(it) - 0.05) return false;
      change(() => {
        const at = it.in + (t - st[i]) * (it.speed || 1);
        const second = { ...copy(), start: t, in: at, tr: { type: 'cut', d: 0.5 }, brand: undefined };
        it.out = at;
        p.video.splice(i + 1, 0, second);
      });
    } else if (track === 'text') {
      if (t <= it.start + 0.05 || t >= it.start + it.dur - 0.05) return false;
      change(() => { const second = { ...copy(), start: t, dur: it.start + it.dur - t }; it.dur = t - it.start; p.text.push(second); });
    } else {
      const len = track === 'over' ? overDur(it) : it.out - it.in;
      if (t <= it.start + 0.05 || t >= it.start + len - 0.05) return false;
      change(() => {
        const at = it.in + (t - it.start) * (it.speed || 1);
        const second = { ...copy(), start: t, in: at };
        it.out = at;
        p[track].push(second);
      });
    }
    return true;
  }
  function split() {
    const found = ve.sel && findItem(ve.sel);
    if (found && cutAt(found.track, found.it, ve.t)) { renderAll(); return; }
    const st = starts();
    const i = ve.p.video.findIndex((it, j) => ve.t > st[j] + 0.05 && ve.t < st[j] + dur(it) - 0.05);
    if (i >= 0 && cutAt('video', ve.p.video[i], ve.t)) renderAll();
  }
  // the cut tool shows where it will cut: a line in the item under the mouse
  view.addEventListener('pointermove', (e) => {
    const line = view.querySelector('.vx-cutline');
    const item = ve.tool === 'cut' && e.target.closest?.('.vx-item');
    if (!item) { line?.remove(); return; }
    const el = line || Object.assign(document.createElement('i'), { className: 'vx-cutline' });
    if (el.parentNode !== item) item.appendChild(el);
    el.style.left = `${e.clientX - item.getBoundingClientRect().left}px`;
  });
  function setTool(tool) {
    if (tool !== 'cut') view.querySelector('.vx-cutline')?.remove();
    ve.tool = tool;
    view.querySelector('.vx-timeline')?.classList.toggle('cutting', tool === 'cut');
    view.querySelectorAll('.vx-tool').forEach((b) => b.classList.toggle('on', b.dataset.vx === `tool-${tool}`));
  }
  function removeSelected() {
    const found = ve.sel && findItem(ve.sel);
    if (!found) return;
    change((p) => { p[found.track] = p[found.track].filter((x) => x.id !== ve.sel); });
    ve.sel = null;
    renderAll();
  }

  view.addEventListener('pointerdown', (e) => {
    if (ve.tab !== 'edit') return;
    const ruler = e.target.closest('.vx-ruler, .vx-playhead');
    const itemEl = e.target.closest('.vx-item');
    const tl = view.querySelector('.vx-tl');
    if (!tl || (!ruler && !itemEl && !e.target.closest('.vx-track'))) return;
    const x0 = e.clientX, tlLeft = () => tl.getBoundingClientRect().left;
    const timeAt = (cx) => (cx - tlLeft()) / ve.zoom;
    if (ruler || (!itemEl && e.target.closest('.vx-track'))) {
      // seek (and keep seeking while dragged)
      pause();
      seek(timeAt(e.clientX));
      if (!itemEl && !ruler) { ve.sel = null; renderInspector(); renderPresets(); renderTimeline(); }
      // dragged past either edge, the timeline scrolls along with it
      const sc = view.querySelector('.vx-tl-scroll');
      let lastX = e.clientX, follow = 0;
      const edge = () => {
        const r = sc.getBoundingClientRect();
        const over = lastX > r.right - 30 ? lastX - (r.right - 30) : lastX < r.left + 30 ? lastX - (r.left + 30) : 0;
        if (over) { sc.scrollLeft += over * 0.4; seek(Math.max(0, timeAt(Math.min(Math.max(lastX, r.left), r.right)))); }
        follow = requestAnimationFrame(edge);
      };
      follow = requestAnimationFrame(edge);
      const move = (ev) => { lastX = ev.clientX; seek(Math.max(0, timeAt(ev.clientX))); };
      const up = () => { cancelAnimationFrame(follow); removeEventListener('pointermove', move); removeEventListener('pointerup', up); };
      addEventListener('pointermove', move);
      addEventListener('pointerup', up);
      return;
    }
    const found = findItem(itemEl.dataset.item);
    if (!found) return;
    if (ve.tool === 'cut') {
      const at = timeAt(e.clientX);
      if (cutAt(found.track, found.it, at)) { seek(at); renderAll(); }
      return;
    }
    const handle = e.target.closest('[data-h]')?.dataset.h;
    const { track, it } = found;
    const before = JSON.stringify(ve.p);
    const orig = JSON.parse(JSON.stringify(it));
    let moved = false;
    const z = ve.zoom;
    const move = (ev) => {
      const dt = (ev.clientX - x0) / z;
      if (!moved && Math.abs(ev.clientX - x0) < 4) return;
      moved = true;
      const m = track !== 'text' ? media(it.media) : null;
      const still = m && (m.kind === 'image' || m.kind === 'gif');
      const max = still ? 600 : m?.duration ?? 600;
      const sp = it.speed || 1;
      // on the main track a trim stops at the clip next to it
      const vi = track === 'video' ? ve.p.video.indexOf(it) : -1;
      const prevEnd = vi > 0 ? ve.p.video[vi - 1].start + dur(ve.p.video[vi - 1]) : 0;
      const nextStart = vi >= 0 && vi < ve.p.video.length - 1 ? ve.p.video[vi + 1].start : Infinity;
      if (handle === 'l' && track !== 'text') {
        // the left edge moves, the right one stays
        let s = snap(orig.start + dt, it);
        s = Math.max(s, prevEnd, orig.start - orig.in / sp);
        s = Math.min(s, orig.start + (orig.out - orig.in) / sp - 0.2);
        it.in = orig.in + (s - orig.start) * sp;
        it.start = s;
      } else if (handle === 'r') {
        const [s0, e0] = span(track, orig);
        let e = Math.min(snap(e0 + dt, it), nextStart);
        if (track === 'text') it.dur = Math.max(0.3, e - s0);
        else it.out = Math.min(max, Math.max(it.in + 0.2, orig.in + (e - s0) * sp));
      } else {
        const [s0, e0] = span(track, orig);
        it.start = snap(Math.max(0, s0 + dt), it, e0 - s0);
      }
      renderTimeline();
      renderPreview(true);
    };
    const up = () => {
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', up);
      if (moved && track === 'video') { it.start = freeSpot(it); order(); }
      if (moved) {
        ve.undo.push(before);
        ve.redo.length = 0;
        scheduleSave();
      }
      ve.sel = it.id;
      if (!moved && track === 'video') {
        // clicking a clip also puts the playhead in it, so you see it
        const st = starts(), i = ve.p.video.indexOf(it);
        if (ve.t < st[i] || ve.t >= st[i] + dur(it)) seek(st[i] + 0.01);
      }
      renderAll();
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
  });

  // dragging media in from the left
  view.addEventListener('dragstart', (e) => {
    const c = e.target.closest('[data-media], [data-clip]');
    if (!c) return;
    e.dataTransfer.setData('text/x-snappy', JSON.stringify(c.dataset.media ? { media: c.dataset.media } : { clip: c.dataset.clip }));
    e.dataTransfer.effectAllowed = 'copy';
  });
  view.addEventListener('dragover', (e) => {
    if (e.target.closest('.vx-track, .vx-stage-wrap')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; }
  });
  view.addEventListener('drop', (e) => {
    const raw = e.dataTransfer.getData('text/x-snappy');
    if (!raw) return;
    e.preventDefault();
    const d = JSON.parse(raw);
    let m = d.media ? media(d.media) : null;
    if (d.clip) { const before = ve.p.media.length; m = mediaForClip(d.clip); if (ve.p.media.length !== before) scheduleSave(); }
    if (!m) return;
    const tl = view.querySelector('.vx-tl');
    const at = tl ? (e.clientX - tl.getBoundingClientRect().left) / ve.zoom : ve.t;
    if (e.target.closest('[data-track="over"]') && m.kind !== 'audio') {
      const o = { ...itemFor(m), start: Math.max(0, at), place: 'br', size: 0.35 };
      delete o.tr;
      change((p) => { p.over.push(o); });
      ve.sel = o.id;
      renderAll();
      return;
    }
    if (m.kind === 'audio' || e.target.closest('[data-track="music"]')) {
      if (m.kind === 'audio') addMedia(m, Math.max(0, at));
      return;
    }
    if (!e.target.closest('.vx-track')) { addMedia(m); return; }
    addMedia(m, Math.max(0, at));
  });
  view.addEventListener('dblclick', (e) => {
    const c = e.target.closest('[data-media], [data-clip]');
    if (c) addMedia(c.dataset.media ? media(c.dataset.media) : mediaForClip(c.dataset.clip));
    if (e.target.closest('.vx-name')) renameProject();
  });

  // ---------------------------------------------------------------------------
  // Buttons, the inspector's controls, presets
  // ---------------------------------------------------------------------------
  view.addEventListener('click', async (e) => {
    const t = e.target;
    const act = t.closest('[data-vx]')?.dataset.vx;
    if (act === 'new') {
      const id = await snappy.call('project.create', { name: 'My video' });
      await openProject(id);
      return;
    }
    const opn = t.closest('[data-open]');
    if (t.closest('[data-rename]')) { await renameProject(t.closest('[data-rename]').dataset.rename); return; }
    if (t.closest('[data-reveal]')) { snappy.call('project.reveal', { id: t.closest('[data-reveal]').dataset.reveal }); return; }
    if (t.closest('[data-delete]')) {
      const id = t.closest('[data-delete]').dataset.delete;
      if (!(await modal({ title: `Delete "${id}"?`, text: 'The project and everything imported into it go to the Recycle Bin. Your clips stay where they are.', ok: 'Delete', danger: true }))) return;
      await snappy.call('project.delete', { id });
      await showProjects();
      return;
    }
    if (opn) { await openProject(opn.dataset.open); return; }
    if (act === 'projects') { await showProjects(); return; }
    if (act === 'play') { ve.playing ? pause() : play(); return; }
    if (act === 'start') { pause(); seek(0); return; }
    if (act === 'undo') { undo(true); return; }
    if (act === 'redo') { undo(false); return; }
    if (act === 'split') { split(); return; }
    if (act?.startsWith('tool-')) { setTool(act.slice(5)); return; }
    if (act === 'delete') { removeSelected(); return; }
    if (act === 'export') { exportDialog(); return; }
    if (act === 'import') {
      const added = await snappy.call('project.import', { id: ve.id });
      if (added?.length) change((p) => { for (const f of added) p.media.push({ id: uid(), kind: f.kind, src: `file:${f.file}`, name: f.name, duration: f.duration, width: f.width, height: f.height, hasAudio: f.hasAudio }); });
      return;
    }
    const mtab = t.closest('[data-mtab]');
    if (mtab) { ve.mediaTab = mtab.dataset.mtab; renderMedia(); return; }
    const found = ve.sel && findItem(ve.sel);
    const it = found?.it;
    const asp = t.closest('[data-aspect]');
    if (asp) { const a = ASPECTS.find((x) => x[0] === asp.dataset.aspect); change((p) => { p.width = a[1]; p.height = a[2]; }); fitStage(); return; }
    const fps = t.closest('[data-fps]');
    if (fps) { change((p) => { p.fps = Number(fps.dataset.fps); }); return; }
    if (t.closest('[data-speed]') && it) { change(() => { it.speed = Number(t.closest('[data-speed]').dataset.speed); }); return; }
    if (t.closest('[data-mute]') && it) { change(() => { it.muted = !it.muted; }); return; }
    if (t.closest('[data-place]') && it) { change(() => { it.place = t.closest('[data-place]').dataset.place; }); return; }
    if (t.closest('[data-pos]') && it) { change(() => { it.pos = t.closest('[data-pos]').dataset.pos; }); return; }
    const scr = t.closest('[data-screen]');
    if (scr && it) {
      const m = media(it.media), screens = [...(m.screens || [])].sort((x, y) => x.x - y.x);
      change(() => { it.crop = scr.dataset.screen === '' ? null : { ...screens[Number(scr.dataset.screen)] }; });
      return;
    }
    const fx = t.closest('[data-fx], [data-preset-fx]');
    if (fx && found?.track === 'video') {
      const k = fx.dataset.fx || fx.dataset.presetFx;
      change(() => { it.fx = it.fx.includes(k) ? it.fx.filter((x) => x !== k) : [...it.fx, k]; });
      return;
    }
    const sp = t.closest('[data-preset-speed]');
    if (sp && found?.track === 'video') { change(() => { it.speed = it.speed === Number(sp.dataset.presetSpeed) ? 1 : Number(sp.dataset.presetSpeed); }); return; }
    const tr = t.closest('[data-preset-tr]');
    if (tr) {
      if (found?.track !== 'video') { toast({ title: 'Select a clip first', sub: 'The transition goes in front of the clip you pick. Or use "Crossfade every clip".' }); return; }
      if (!joined(ve.p.video.indexOf(it))) { toast({ title: 'Nothing right before it', sub: 'A transition goes between two clips that touch. Drag this one against the one before it: it snaps.' }); return; }
      change(() => { it.tr = { type: tr.dataset.presetTr, d: it.tr?.d || 0.5 }; });
      return;
    }
    const made = t.closest('[data-made]');
    if (made) { toggleMade(made.dataset.made, made); return; }
    if (t.closest('[data-preset-tr-all]')) { change((p) => { p.video.forEach((v, i) => { if (i) v.tr = { type: 'fade', d: 0.5 }; }); }); return; }
    const ts = t.closest('[data-text-style]');
    if (ts && found?.track === 'text') {
      const preset = TEXTS[ts.dataset.textStyle];
      change(() => { Object.assign(it, { pos: preset.pos, size: preset.size, color: preset.color, font: preset.font, anim: preset.anim }); });
      renderAll();
      return;
    }
    const tx = t.closest('[data-preset-text]');
    if (tx) {
      const preset = TEXTS[tx.dataset.presetText];
      const x = { id: uid(), text: preset.text, start: ve.t, dur: 3, pos: preset.pos, size: preset.size, color: preset.color, font: preset.font, anim: preset.anim };
      change((p) => { p.text.push(x); });
      ve.sel = x.id;
      renderAll();
    }
  });
  view.addEventListener('input', (e) => {
    const found = ve.sel && findItem(ve.sel);
    if (e.target.classList.contains('vx-zoom')) { zoomTo(Number(e.target.value)); return; }
    if (e.target.classList.contains('vx-search')) { ve.clipSearch = e.target.value; const pos = e.target.selectionStart; renderMedia(); const s = view.querySelector('.vx-search'); s.focus(); s.setSelectionRange(pos, pos); return; }
    if (!found) return;
    const prop = e.target.dataset.prop;
    if (prop) {
      // live while dragging a slider or typing; one undo step for the whole drag
      if (!e.target._snap) { e.target._snap = true; ve.undo.push(JSON.stringify(ve.p)); ve.redo.length = 0; }
      const v = e.target.type === 'range' ? Number(e.target.value) : e.target.value;
      found.it[prop] = prop === 'volume' || e.target.dataset.pct != null ? v / 100 : v;
      scheduleSave();
      renderTimeline();
      renderPreview();
      const hint = e.target.nextElementSibling;
      if (hint?.classList.contains('hint')) hint.textContent = e.target.dataset.pct != null ? `${v}%` : `${v}s`;
    }
    if (e.target.matches('[data-trd]')) { found.it.tr.d = Number(e.target.value); scheduleSave(); renderTimeline(); e.target.nextElementSibling.textContent = `${e.target.value}s`; }
  });
  view.addEventListener('change', (e) => {
    const found = ve.sel && findItem(ve.sel);
    if (e.target._snap) e.target._snap = false;
    if (!found) return;
    if (e.target.matches('[data-tr]')) change(() => { found.it.tr = { type: e.target.value, d: found.it.tr?.d || 0.5 }; });
    if (e.target.matches('[data-anim]')) change(() => { found.it.anim = e.target.value; });
    if (e.target.matches('[data-duck]')) change(() => { found.it.duck = e.target.checked; });
  });
  addEventListener('keydown', (e) => {
    // the dialogs are always in the page, hidden: only an open one counts. A slider with focus doesn't keep the keys
    if (state.view !== 'vedit' || ve.tab !== 'edit' || document.querySelector('.modal-backdrop:not([hidden])')) return;
    if (e.target.closest?.('textarea, select, input:not([type=range]):not([type=checkbox])')) return;
    if (e.target.matches?.('input')) e.target.blur();
    const k = e.key.toLowerCase();
    if (k === ' ') { e.preventDefault(); ve.playing ? pause() : play(); }
    else if (k === 's' && !e.ctrlKey) split();
    else if (k === 'c' && !e.ctrlKey) setTool(ve.tool === 'cut' ? 'select' : 'cut');
    else if (k === 'v' && !e.ctrlKey) setTool('select');
    else if (k === 'escape' && ve.tool === 'cut') setTool('select');
    else if (k === 'delete' || k === 'backspace') removeSelected();
    else if (k === 'z' && e.ctrlKey && e.shiftKey) undo(false);
    else if (k === 'z' && e.ctrlKey) undo(true);
    else if (k === 'y' && e.ctrlKey) undo(false);
    else if (k === 'home') seek(0);
    else if (k === 'end') seek(total());
    else if (k === 'arrowleft') seek(ve.t - 1 / (ve.p.fps || 60));
    else if (k === 'arrowright') seek(ve.t + 1 / (ve.p.fps || 60));
    else return;
    e.preventDefault();
    if (['home', 'end', 'arrowleft', 'arrowright'].includes(k)) keepPlayheadInView();
  });

  // ---------------------------------------------------------------------------
  // "Made with Snappy": her popping in, blinking, a happy little hop, the words under her. Drawn here on a canvas and
  // recorded (with a few soft sounds), then kept in the project's media as an MP4, once per size.
  // ---------------------------------------------------------------------------
  const MADE_LEN = 2.6;
  async function madeWithVideo(w, h) {
    const [open, shut, happy] = await Promise.all([Mascot.portrait('open', 1024), Mascot.portrait('sleep', 1024), Mascot.portrait('happy', 1024)]);
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const g = canvas.getContext('2d');
    const font = getComputedStyle(document.body).getPropertyValue('--font-display').trim() || 'sans-serif';
    const short = Math.min(w, h), S = short * 0.42, fs = Math.round(short * 0.062);
    const back = (x) => { const c = 1.9; return 1 + (c + 1) * (x - 1) ** 3 + c * (x - 1) ** 2; };
    const clamp = (x) => Math.max(0, Math.min(1, x));
    const letters = [];
    for (const [text, color, weight] of [['Made with ', 'rgba(255,255,255,.62)', 600], ['Snappy', '#fff', 800]]) for (const ch of text) letters.push({ ch, color, weight });
    for (const l of letters) { g.font = `${l.weight} ${fs}px ${font}`; l.w = g.measureText(l.ch).width; }
    const lineWidth = letters.reduce((a, l) => a + l.w, 0);
    function draw(t) {
      g.globalAlpha = 1;
      g.fillStyle = '#0b0b0d';
      g.fillRect(0, 0, w, h);
      const fade = clamp((MADE_LEN - t) / 0.35) * clamp(t / 0.12);
      g.globalAlpha = fade;
      const cx = w / 2, cy = h / 2 - fs * 0.9;
      // a soft light behind her
      const glow = g.createRadialGradient(cx, cy, 0, cx, cy, S * 0.9);
      glow.addColorStop(0, `rgba(255,255,255,${0.09 * clamp(t / 0.4)})`);
      glow.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = glow;
      g.fillRect(0, 0, w, h);
      // pop in, land with a squash, then a happy hop
      const k = back(clamp(t / 0.45));
      const land = t > 0.4 && t < 0.7 ? Math.sin(((t - 0.4) / 0.3) * Math.PI) : 0;
      const hop = t > 1.55 && t < 2.0 ? Math.sin(((t - 1.55) / 0.45) * Math.PI) : 0;
      const sx = k * (1 + 0.08 * land - 0.04 * hop), sy = k * (1 - 0.08 * land + 0.06 * hop);
      const y = cy - hop * S * 0.12;
      const eyes = t > 1.5 ? happy : (t > 1.0 && t < 1.12) || (t > 1.24 && t < 1.34) ? shut : open;
      g.save();
      g.translate(cx, y + S / 2);
      g.scale(sx, sy);
      g.drawImage(eyes, -S / 2, -S, S, S);
      g.restore();
      // the words, letter by letter
      g.textBaseline = 'middle';
      let x = cx - lineWidth / 2;
      const ty = cy + S * 0.62 + fs * 0.4;
      letters.forEach((l, i) => {
        const p = clamp((t - 0.5 - i * 0.028) / 0.32);
        if (p > 0) {
          g.save();
          g.globalAlpha = fade * clamp(p * 3);
          g.translate(x + l.w / 2, ty + (1 - back(p)) * fs * 0.6);
          g.scale(back(p), back(p));
          g.font = `${l.weight} ${fs}px ${font}`;
          g.fillStyle = l.color;
          g.fillText(l.ch, -l.w / 2, 0);
          g.restore();
        }
        x += l.w;
      });
      g.globalAlpha = 1;
    }
    // a pop, two blinks, a happy chime
    const ac = new AudioContext();
    // (without a click to allow sound it stays silent rather than waiting)
    await Promise.race([ac.resume(), new Promise((res) => setTimeout(res, 300))]);
    const dest = ac.createMediaStreamDestination();
    const tone = (at, f0, f1, len, type, vol) => {
      const o = ac.createOscillator(), v = ac.createGain();
      o.type = type;
      o.frequency.setValueAtTime(f0, at);
      o.frequency.exponentialRampToValueAtTime(f1, at + len);
      v.gain.setValueAtTime(0.0001, at);
      v.gain.exponentialRampToValueAtTime(vol, at + 0.012);
      v.gain.exponentialRampToValueAtTime(0.0001, at + len);
      o.connect(v).connect(dest);
      o.start(at);
      o.stop(at + len + 0.05);
    };
    draw(0);
    const stream = canvas.captureStream(60);
    dest.stream.getAudioTracks().forEach((tr) => stream.addTrack(tr));
    const type = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'].find((x) => MediaRecorder.isTypeSupported(x));
    const rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 20e6 });
    const chunks = [];
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    const done = new Promise((res) => { rec.onstop = res; });
    rec.start();
    const t0 = performance.now(), a0 = ac.currentTime + 0.02;
    tone(a0 + 0.05, 260, 820, 0.16, 'sine', 0.35);
    tone(a0 + 1.0, 1900, 1500, 0.05, 'sine', 0.12);
    tone(a0 + 1.24, 1900, 1500, 0.05, 'sine', 0.12);
    tone(a0 + 1.55, 880, 880, 0.35, 'triangle', 0.16);
    tone(a0 + 1.68, 1320, 1320, 0.45, 'triangle', 0.14);
    await new Promise((res) => {
      const step = () => {
        const t = (performance.now() - t0) / 1000;
        draw(Math.min(t, MADE_LEN));
        if (t < MADE_LEN + 0.1) requestAnimationFrame(step); else res();
      };
      requestAnimationFrame(step);
    });
    rec.stop();
    await done;
    ac.close();
    // a small picture for the timeline and the media list
    const th = document.createElement('canvas');
    th.width = 160;
    th.height = Math.round((160 * h) / w);
    draw(1.3);
    th.getContext('2d').drawImage(canvas, 0, 0, th.width, th.height);
    const buf = new Uint8Array(await new Blob(chunks).arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return { data: btoa(bin), thumb: th.toDataURL('image/jpeg', 0.8) };
  }
  let making = false;
  async function toggleMade(kind, btn) {
    const has = ve.p.video.find((v) => v.brand === kind);
    if (has) {
      change((p) => {
        p.video = p.video.filter((v) => v.brand !== kind);
        // taking the intro away moves everything back to where it was
        if (kind === 'intro' && has.start === 0) for (const tr of ['video', 'over', 'text', 'music']) for (const x of p[tr]) x.start = Math.max(0, x.start - dur(has));
      });
      if (ve.sel === has.id) ve.sel = null;
      renderAll();
      return;
    }
    if (making) return;
    const name = `Made with Snappy ${ve.p.width}x${ve.p.height}`;
    let m = ve.p.media.find((x) => x.name === name && x.made);
    if (!m) {
      making = true;
      btn.disabled = true;
      btn.textContent = 'Making it...';
      try {
        const { data, thumb } = await madeWithVideo(ve.p.width, ve.p.height);
        const f = await snappy.call('project.madeWith', { id: ve.id, name, data });
        m = { id: uid(), kind: 'video', src: `file:${f.file}`, name, duration: f.duration, width: f.width, height: f.height, hasAudio: f.hasAudio, made: true, thumb };
        ve.p.media.push(m);
      } catch (err) {
        toast({ kind: 'error', title: "Couldn't make the animation", sub: err.message });
        renderPresets();
        return;
      } finally {
        making = false;
      }
    }
    const it = { ...itemFor(m), brand: kind };
    change((p) => {
      if (kind === 'intro') {
        // everything moves along to make room at the start
        const d = dur(it);
        for (const tr of ['video', 'over', 'text', 'music']) for (const x of p[tr]) x.start += d;
        it.start = 0;
      } else it.start = Math.max(0, ...p.video.map((v) => v.start + dur(v)));
      p.video.push(it);
    });
    renderAll();
  }

  async function renameProject(id = ve.id) {
    const name = await modal({ title: 'Rename the video', input: id, ok: 'Rename' });
    if (!name || name === id) return;
    const next = await snappy.call('project.rename', { id, name });
    if (ve.id === id) { ve.id = next; ve.p.name = next; renderWorkspace(); } else await showProjects();
  }

  // ---------------------------------------------------------------------------
  // Export
  // ---------------------------------------------------------------------------
  function exportDialog() {
    if (!ve.p.video.length) { toast({ title: 'Nothing to export yet', sub: 'Drag some clips onto the timeline first.' }); return; }
    pause();
    const land = ve.p.width >= ve.p.height;
    const sizes = [[720, 'Small'], [1080, 'Full HD'], [1440, 'Sharp'], [2160, '4K']];
    const el = document.createElement('div');
    el.className = 'modal-backdrop';
    el.innerHTML = `<div class="modal vx-export"><h3>Export video</h3><p>${fmt(total())} long, ${ve.p.width >= ve.p.height ? 'landscape' : 'portrait'}. It's saved in your clips, in a folder called Videos.</p>
      <label class="vx-field"><span>Size</span><div class="segmented vx-seg">${sizes.map(([h, l]) => `<button data-size="${h}" class="${h === 1080 ? 'active' : ''}" title="${l}">${land ? h : Math.round(h * ve.p.width / ve.p.height / 2) * 2}${land ? 'p' : ''}</button>`).join('')}</div></label>
      <label class="vx-field"><span>Quality</span><div class="segmented vx-seg">${[['good', 'Good'], ['high', 'High'], ['best', 'Best']].map(([k, l]) => `<button data-q="${k}" class="${k === 'high' ? 'active' : ''}">${l}</button>`).join('')}</div></label>
      <div class="vx-progress" hidden><i></i><span></span></div>
      <div class="modal-actions"><button class="btn ghost" data-x>Cancel</button><button class="btn" data-go>Export</button></div></div>`;
    document.body.appendChild(el);
    Feel.perch(el);
    let size = 1080, quality = 'high', busy = false;
    const close = () => { if (!busy) el.remove(); };
    el.addEventListener('click', async (e) => {
      const s = e.target.closest('[data-size]'), q = e.target.closest('[data-q]');
      if (s) { size = Number(s.dataset.size); el.querySelectorAll('[data-size]').forEach((b) => b.classList.toggle('active', b === s)); }
      if (q) { quality = q.dataset.q; el.querySelectorAll('[data-q]').forEach((b) => b.classList.toggle('active', b === q)); }
      if (e.target.closest('[data-x]') || e.target === el) { if (busy) snappy.call('project.exportCancel').catch(() => {}); else close(); }
      if (e.target.closest('[data-go]') && !busy) {
        busy = true;
        await save();
        el.querySelector('.vx-progress').hidden = false;
        el.querySelector('[data-go]').disabled = true;
        el.querySelector('[data-x]').textContent = 'Stop';
        try {
          const out = await snappy.call('project.export', { id: ve.id, json: JSON.stringify(ve.p), size, quality, clips: clipPaths() });
          busy = false;
          el.remove();
          Feel.exported(Infinity);
          toast({ kind: 'success', title: 'Your video is ready', sub: 'It is in your clips, in the Videos folder.' });
          await refreshLibrary?.();
          void out;
        } catch (err) {
          busy = false;
          el.remove();
          if (!/cancel/i.test(err.message)) toast({ kind: 'error', title: "Couldn't export the video", sub: err.message });
        }
      }
    });
  }
  // the clips the project uses, by their id in the library, for the exporter to find
  const clipPaths = () => Object.fromEntries(ve.p.media.filter((m) => m.src.startsWith('clip:')).map((m) => [m.id, m.src.slice(5)]));
  snappy.on?.('projectExportProgress', (p) => {
    const bar = document.querySelector('.vx-progress');
    if (!bar) return;
    bar.querySelector('i').style.width = `${Math.round(p.progress * 100)}%`;
    bar.querySelector('span').textContent = `${Math.round(p.progress * 100)}%`;
  });

  window.VEdit = { open, leave, get state() { return ve; } };
})();
