'use strict';

// A clip of every screen is one video per screen: the clip itself is the main screen (with all the sound), every other
// screen is a hidden file next to it. The player shows them side by side, laid out the way they sit on the desktop, or
// one at a time: the switch in the toolbar picks. The other screens follow the main video's clock (play, pause, seek,
// speed), each with its own offset. Nothing is merged into one picture; that only happens when you export "all side
// by side" in the editor.
// Uses globals from app.js: state, $, esc, video, togglePlay, toggleFullscreen.

const Screens = (() => {
  const stage = $('#stage');
  const KEY = 'snappy.screens.view';
  let wins = [], current = null;
  let view = localStorage.getItem(KEY) || 'side'; // 'side', or the file of the one screen to show ('' the main one)
  let forced = null; // the editor's say, over the person's choice for as long as it needs it

  // the screens of a clip saved one video per screen (older clips are a single picture with no files)
  const separate = (clip) => (clip?.screens || []).filter((s) => typeof s.file === 'string');
  function urlFor(clip, file) {
    const u = new URL(clip.videoUrl);
    const parts = u.pathname.split('/');
    const name = decodeURIComponent(parts.pop()).replace(/\.[^.]+$/, '');
    parts.push(encodeURIComponent(`${name}.${file}.mp4`));
    u.pathname = parts.join('/');
    return u.toString();
  }

  function attach(url) {
    release();
    const clip = state.current?.videoUrl === url ? state.current : state.library.clips.find((c) => c.videoUrl === url);
    current = clip;
    for (const s of separate(clip).filter((x) => x.file !== '')) {
      const el = document.createElement('div');
      el.className = 'screen-pane';
      el.innerHTML = '<video muted playsinline preload="auto"></video>';
      stage.insertBefore(el, video.nextSibling);
      const v = el.querySelector('video');
      v.src = urlFor(clip, s.file);
      v.addEventListener('loadedmetadata', () => sync(true), { once: true });
      wins.push({ el, v, s });
    }
    renderSwitch();
    layout();
  }

  function release() {
    for (const w of wins) { w.v.pause(); w.v.removeAttribute('src'); w.v.load(); w.el.remove(); }
    wins = [];
    current = null;
    layout();
    renderSwitch();
  }

  // ----- where everything goes
  const shownView = () => {
    if (!wins.length) return '';
    const v = forced ?? view;
    return v === 'side' || v === '' || wins.some((w) => w.s.file === v) ? v : 'side';
  };
  function layout() {
    const v = shownView();
    stage.classList.toggle('screens-side', v === 'side');
    for (const prop of ['left', 'top', 'width', 'height']) video.style[prop] = '';
    video.style.visibility = '';
    if (!wins.length) return;
    if (v === 'side') {
      // the desktop's layout, scaled to fit the player and centred, a small gap between screens
      const all = separate(current);
      const r = stage.getBoundingClientRect(), gap = 6;
      const fullW = Math.max(...all.map((s) => s.x + s.w)), fullH = Math.max(...all.map((s) => s.y + s.h));
      const k = Math.min((r.width - gap * 2) / fullW, (r.height - gap * 2) / fullH);
      const ox = (r.width - fullW * k) / 2, oy = (r.height - fullH * k) / 2;
      const box = (el, s) => Object.assign(el.style, {
        left: `${ox + s.x * k + gap / 2}px`, top: `${oy + s.y * k + gap / 2}px`, width: `${s.w * k - gap}px`, height: `${s.h * k - gap}px`,
      });
      box(video, all.find((s) => s.file === ''));
      for (const w of wins) { w.el.hidden = false; box(w.el, w.s); }
    } else {
      // one screen fills the player; the main one keeps playing underneath for the sound
      for (const w of wins) {
        w.el.hidden = w.s.file !== v;
        for (const prop of ['left', 'top', 'width', 'height']) w.el.style[prop] = '';
      }
      if (v !== '') video.style.visibility = 'hidden';
    }
  }
  new ResizeObserver(() => layout()).observe(stage);
  // side by side leaves black around and between the screens: a click anywhere in the player plays or pauses, like on
  // the main screen, and a double click goes fullscreen
  stage.addEventListener('click', (e) => { if (e.target === stage || e.target.closest('.screen-pane')) togglePlay(); });
  stage.addEventListener('dblclick', (e) => { if (e.target === stage || e.target.closest('.screen-pane')) toggleFullscreen(); });

  // ----- following the main video
  function sync(force) {
    for (const w of wins) {
      const v = w.v;
      if (!v.readyState) continue;
      const t = video.currentTime - (w.s.offset || 0);
      const before = t < 0, after = Number.isFinite(v.duration) && t > v.duration;
      w.el.classList.toggle('waiting', before || after);
      if (before || after) {
        if (!v.paused) v.pause();
        const hold = before ? 0 : v.duration;
        if (Math.abs(v.currentTime - hold) > 0.05) v.currentTime = hold;
        continue;
      }
      if (v.playbackRate !== video.playbackRate) v.playbackRate = video.playbackRate;
      if (force || Math.abs(v.currentTime - t) > (video.paused ? 0.03 : 0.15)) v.currentTime = t;
      if (video.paused && !v.paused) v.pause();
      else if (!video.paused && v.paused) v.play().catch(() => {});
    }
  }
  for (const e of ['play', 'pause', 'seeked', 'ratechange']) video.addEventListener(e, () => sync(e === 'seeked'));
  video.addEventListener('seeking', () => sync(true));
  video.addEventListener('timeupdate', () => sync(false));

  // ----- the switch in the toolbar: side by side, or one screen
  function renderSwitch() {
    const box = $('#screensSwitch');
    if (!box) return;
    const all = separate(current).slice().sort((a, b) => a.x - b.x || a.y - b.y);
    box.hidden = all.length < 2;
    if (box.hidden) { box.innerHTML = ''; return; }
    const v = shownView();
    box.innerHTML = `<button data-view="side" class="${v === 'side' ? 'active' : ''}" title="Every screen, next to each other">Side by side</button>${all.map((s) => `
      <button data-view="${esc(s.file)}" class="${v === s.file ? 'active' : ''}" title="Only ${esc(s.name)}${s.file === '' ? ' (the main one, with the sound)' : ''}">${esc(s.name)}</button>`).join('')}`;
  }
  $('#screensSwitch')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-view]');
    if (!b) return;
    view = b.dataset.view;
    localStorage.setItem(KEY, view);
    // (the switch always wins: whatever the editor was showing lets go)
    api.onSwitch?.();
    forced = null;
    layout();
    renderSwitch();
    document.dispatchEvent(new CustomEvent('snappy:changed'));
  });

  // The editor's say: null gives the view back to the switch, '' shows only the main screen (cropping measures it),
  // 'screen-2'... only that one, 'all' side by side.
  function pick(file) {
    forced = file === null || file === undefined ? null : file === 'all' ? 'side' : file;
    layout();
    renderSwitch();
  }

  const api = {
    attach, release, pick, separate, onSwitch: null,
    // the one screen in view ('' the main one), null with all of them side by side or nothing to switch
    get showing() { const v = shownView(); return !wins.length || v === 'side' ? null : v; },
  };
  return api;
})();
window.Screens = Screens;
