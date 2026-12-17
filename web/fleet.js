'use strict';
(() => {
  const app = window.Glance;
  const { icon, toast } = app;
  const el = (id) => document.getElementById(id);
  const grid = el('grid');
  const pipHelp = el('pipHelp');
  const iosApp = () => pipHelp && document.documentElement.hasAttribute('data-ios-standalone');
  if (pipHelp) {
    // A normal /app/ link stays inside the installed app. Keep the clean
    // address visible too in case iOS doesn't handle the Safari URL scheme.
    el('pipAddress').textContent = location.host + '/app/';
    el('pipSafari').href = 'x-safari-https://' + location.host + '/app/';
    el('pipClose').onclick = () => pipHelp.close();
  }
  const fleet = el('fleet');
  const tools = el('focusTools');
  const drawer = el('cameraDrawer');
  const view = el('viewPanel');
  const disconnect = drawer.querySelector('[data-action=remove]');
  const triggers = { ptz: el('panTool'), settings: el('settingsTool') };
  const triggerFor = (key) => Object.hasOwn(triggers, key) ? triggers[key] : undefined;
  const canOpenSettings = (tile) => !!tile && (!!tile.player || app.state?.admin);
  const tiles = new Map();
  const inventoryRecovery = app.recovery(sync, 1200, 30000);
  let selected = '',
    openPanel = '',
    gridScroll = 0,
    favorites = false,
    account = '',
    inventory = [],
    loading = false,
    failed = false;
  let inventoryRequest = 0,
    inventoryView = '',
    fleetView = '',
    preferences = {},
    gridTrigger,
    viewKey = '';

  function button(action, glyph, title, text = '') {
    const label = text ? '<span>' + text + '</span>' : '';
    return (
      '<button type="button" data-action="' +
      action +
      '" title="' +
      title +
      '" aria-label="' +
      title +
      '">' +
      icon(glyph) +
      label +
      '</button>'
    );
  }
  const item = (action, glyph, text) => button(action, glyph, text, text);
  const captureCommands =
    item('snapshot', 'snapshot', 'Snapshot') +
    item('record', 'record', 'Record') +
    item('fullscreen', 'fullscreen', 'Full screen');
  tools.innerHTML = captureCommands;
  const record = tools.querySelector('[data-action=record]');
  const fullscreen = tools.querySelector('[data-action=fullscreen]');
  function canFullscreen(video) {
    return !!((video.requestFullscreen && document.fullscreenEnabled !== false) || video.webkitEnterFullscreen);
  }
  for (const button of tools.children) {
    button.onclick = () => {
      const active = tiles.get(selected);
      if (active?.player) act(active, button.dataset.action);
    };
  }
  function updateRecording(container, cam) {
    const b = container.querySelector('[data-action=record]');
    if (!b) return;
    const recording = window.Footage.isRecording(cam);
    if (b.classList.contains('danger') === recording) return;
    const label = recording ? 'Stop recording' : 'Record';
    b.classList.toggle('danger', recording);
    b.title = label;
    b.setAttribute('aria-label', label);
    b.innerHTML = icon(recording ? 'stop' : 'record') + '<span>' + label + '</span>';
  }
  const preferenceKey = () => 'glance.fleet.' + account;
  function persist() {
    try {
      localStorage.setItem(preferenceKey(), JSON.stringify(preferences));
    } catch {}
  }
  function preference(tile) {
    return (preferences[tile.key] ||= {});
  }
  // All tools use the same drawer. A shortcut on a tile returns
  // directly to that tile, while a tool opened in focus leaves focus intact.
  function dismissPanel() {
    if (gridTrigger) focus();
    else panel('');
  }
  function togglePanel(key) {
    if (openPanel === key) dismissPanel();
    else panel(key);
  }
  function panel(next) {
    if (next === undefined) return openPanel;
    const button = triggerFor(next);
    if (!selected || !button || button.hidden) next = '';
    if (openPanel === next) return openPanel;
    const previous = triggerFor(openPanel);
    previous?.setAttribute('aria-expanded', 'false');
    openPanel = next;
    if (next) button.setAttribute('aria-expanded', 'true');
    window.GlanceMotion.drawer({ panel: next, onChange: dismissPanel });
    renderView();
    app.emit('panel', openPanel);
    if (next) {
      drawer.querySelector('.drawerBody').scrollTop = 0;
      drawer.querySelector('.drawerClose').focus({ preventScroll: true });
    } else if (selected && app.section === 'fleet') {
      (previous && !previous.hidden ? previous : el('back')).focus({ preventScroll: true });
    }
    return openPanel;
  }
  for (const [key, trigger] of Object.entries(triggers)) trigger.onclick = () => togglePanel(key);

  function focus(id = '') {
    if (id && !tiles.has(id)) return;
    const previous = tiles.get(selected);
    const origin = gridTrigger;
    gridTrigger = null;
    if (!previous && id) gridScroll = window.scrollY;
    selected = id;
    layout();
    app.emit('camera');
    if (app.section !== 'fleet' || previous?.cam.id === id) return;
    if (id) {
      window.scrollTo(0, 0);
      el('back').focus({ preventScroll: true });
      window.GlanceMotion?.reveal(tiles.get(id).node, 'fade');
    } else if (previous) {
      window.scrollTo(0, gridScroll);
      if (previous.node.hidden) el('favorites').focus({ preventScroll: true });
      else (origin?.isConnected && !origin.hidden ? origin : previous.focus).focus({ preventScroll: true });
      window.GlanceMotion?.reveal(grid);
    }
  }
  function showAll() {
    const switching = favorites && !selected;
    favorites = false;
    focus();
    if (switching) window.GlanceMotion?.reveal(grid);
  }
  function audio(tile) {
    const unmute = tile?.video.muted;
    for (const t of tiles.values()) {
      t.video.muted = !(t === tile && unmute);
      if (!t.video.muted) {
        const player = t.player;
        t.video.play().catch(() => {
          if (t.video.muted || player !== t.player) return;
          t.video.muted = true;
          toast('Couldn’t start audio. Wait for the video to play and try again.');
        });
      }
      controls(t);
    }
    el('silence').hidden = !unmute;
  }
  function countLive() {
    let live = 0,
      total = 0;
    for (const t of tiles.values()) {
      if (t.node.hidden) continue;
      total++;
      if (t.player && !t.message) live++;
    }
    const counter = el('count');
    counter.hidden = !!selected || total < 2;
    counter.textContent = counter.hidden
      ? ''
      : live === total
        ? live + ' live'
        : live + ' of ' + total + ' live';
  }
  function controls(t) {
    const live = !!t.player;
    const pip = !!t.player?.isPip();
    const star = !!preference(t).favorite;
    const recording = !!window.Footage?.isRecording(t.cam);
    t.node.classList.toggle('inPip', pip);
    t.node.classList.toggle('recording', recording);
    t.node.classList.toggle('playing', live && !t.message);
    t.node.classList.toggle('failed', t.cam.state === 'error');
    t.flag.textContent = recording
      ? 'Recording'
      : !live
        ? t.cam.state === 'error'
          ? 'Offline'
          : 'Starting'
        : t.message
          ? 'Waiting'
          : 'Live';
    t.flag.hidden = !recording && (pip || live);
    t.star.setAttribute('aria-pressed', String(star));
    if (t.pip.getAttribute('aria-pressed') !== String(pip)) {
      t.pip.setAttribute('aria-pressed', String(pip));
      t.pip.querySelector('span').textContent = pip ? 'Return video here' : 'PiP';
      t.pip.title = pip ? 'Return video from Picture in Picture' : 'Picture in Picture';
      t.pip.setAttribute('aria-label', t.pip.title);
    }
    const audible = String(!t.video.muted);
    if (t.audio.getAttribute('aria-pressed') !== audible) {
      t.audio.setAttribute('aria-pressed', audible);
      t.audio.innerHTML = icon(t.video.muted ? 'mute' : 'volume');
      t.audio.title = t.video.muted ? 'Turn on audio' : 'Mute audio';
      t.audio.setAttribute('aria-label', t.audio.title);
    }
    t.audio.hidden = !live || !(window.AudioContext || window.webkitAudioContext);
    t.pip.hidden = !live || (!pip && !iosApp() && t.player.canPip?.() === false);
    t.pipHelp.hidden = !pip || !iosApp();
    t.pan.hidden = !!selected || !live || !app.state?.admin;
    t.settings.hidden = !!selected || !canOpenSettings(t);
    t.updateTalk?.(live && !t.message && !t.node.hidden);
    const play = live && t.message === 'Tap to play.';
    t.note.hidden = pip || !t.message || play;
    t.note.textContent = t.note.hidden ? '' : t.message;
    t.retry.hidden = pip || !play;
    t.retry.textContent = 'Play';
    t.focus.hidden = !!selected;
    t.focus.setAttribute('aria-label', 'Focus ' + t.cam.name);
  }
  function frame(t) {
    // Keep the angle continuous through 270° → 360°. Only persist a single turn.
    const scale = (t.angle % 180 ? 9 / 16 : 1) * t.zoom;
    const next = 'rotate(' + t.angle + 'deg) scale(' + scale + ')';
    const previous = t.video.style.transform;
    if (previous) window.GlanceMotion.transform(t.video, previous, next);
    else t.video.style.transform = next;
  }
  function dispose(t) {
    t.updateTalk?.(false);
    clearTimeout(t.pipTimer);
    t.player?.destroy();
    t.player = null;
    t.video.muted = true;
    t.timing = null;
  }
  function tile(cam) {
    const node = document.createElement('article');
    node.className = 'tile';
    node.dataset.id = cam.id;
    node.innerHTML = `
      <video muted playsinline autoplay></video>
      <button type="button" class="target" data-action="focus">
        <span class="focusHint" title="Focus">${icon('focus')}</span>
      </button>
      <div class="tileTop">
        <div class="caption"><strong></strong><span></span></div>
        <span class="flag"></span>
        <button type="button" data-action="pipHelp" hidden>Blank PiP?</button>
        ${button('star', 'star', 'Favorite')}
      </div>
      <div class="feedback"><span role="status"></span><button class="retry" hidden></button></div>
      <div class="tileBottom">
        ${button('audio', 'mute', 'Audio')}
        ${button('talk', 'mic', 'Hold to talk', 'Hold to talk')}
        ${button('pip', 'pip', 'Picture in Picture', 'PiP')}
        ${button('pan', 'move', 'Pan &amp; tilt', 'Pan &amp; tilt')}
        ${button('settings', 'settings', 'Camera settings', 'Settings')}
      </div>`;
    const find = (selector) => node.querySelector(selector);
    const t = {
      node,
      cam,
      key: 'cloud-' + cam.id,
      zoom: 1,
      message: '',
      video: find('video'),
      flag: find('.flag'),
      note: find('.feedback span'),
      retry: find('.retry'),
    };
    t.angle = Number(preference(t).rotation) || 0;
    frame(t);
    for (const b of node.querySelectorAll('[data-action]')) {
      t[b.dataset.action] = b;
      if (b.dataset.action !== 'talk') b.onclick = () => act(t, b.dataset.action);
    }
    t.pan.setAttribute('aria-controls', 'ptzPanel');
    t.talk.hidden = true;
    t.updateTalk = window.GlanceTalk?.attach(t.talk, () => t.cam);
    t.settings.setAttribute('aria-controls', 'cameraPanel');
    t.retry.onclick = async () => {
      try {
        await t.video.play();
      } catch {
        toast('Playback is blocked by this browser.');
      }
    };
    t.video.addEventListener('pipchange', () => {
      clearTimeout(t.pipTimer);
      controls(t);
    });
    t.video.addEventListener('volumechange', () => {
      controls(t);
      el('silence').hidden = ![...tiles.values()].some((tile) => !tile.video.muted);
    });
    grid.append(node);
    return t;
  }
  function update(t, cam) {
    const restart = t.cam.version !== cam.version || cam.state !== 'live';
    if (restart && t.player) dispose(t);
    t.cam = cam;
    t.node.setAttribute('aria-label', cam.name);
    t.node.querySelector('strong').textContent = cam.name;
    if (cam.state === 'live' && !t.player) {
      t.player = window.GlancePlayer.attach(t.video, cam, (message) => {
        t.message = message;
        controls(t);
        countLive();
      });
    } else if (cam.state !== 'live') t.message = cam.message || 'Waiting for camera…';
  }
  // Compare the 16:9 tile size for each layout using the full page width,
  // independent of the previous grid. Resizing never remounts a player.
  function fitGrid() {
    const count = grid.querySelectorAll('.tile:not([hidden])').length;
    if (fleet.hidden) return;
    if (count < 2) {
      grid.dataset.columns = '1';
      grid.dataset.rows = count;
      return;
    }
    let columns = innerWidth <= 740 ? 1 : 2;
    if (innerWidth > 900) {
      const head = fleet.querySelector('.pageHead');
      const pages = fleet.parentElement;
      const width = pages.clientWidth || innerWidth;
      const gap = parseFloat(getComputedStyle(grid).columnGap) || 0;
      const height = innerHeight - head.offsetTop - head.offsetHeight
        - (parseFloat(getComputedStyle(head).marginBottom) || 0)
        - (parseFloat(getComputedStyle(pages).paddingBottom) || 0);
      const tileWidth = (cols) => {
        const rows = Math.ceil(count / cols);
        return Math.min((width + gap) / cols - gap, ((height + gap) / rows - gap) * 16 / 9);
      };
      const manual = Number(el('layout').value);
      if (manual) columns = manual;
      else {
        for (let cols = 3; cols <= Math.min(5, count); cols++) {
          const gain = tileWidth(cols) - tileWidth(columns);
          // When the sizes tie, prefer fewer rows without adding empty columns.
          if (gain > 0 || (gain === 0 && Math.ceil(count / cols) < Math.ceil(count / columns))) columns = cols;
        }
      }
      const fitted = columns * tileWidth(columns) + (columns - 1) * gap;
      fleet.style.setProperty('--grid-width', Math.floor(fitted) + 'px');
    }
    grid.dataset.columns = columns;
    grid.dataset.rows = Math.ceil(count / columns);
  }
  function layout() {
    const data = app.state;
    if (!data) return;
    const active = tiles.get(selected);
    const count = tiles.size;
    let visible = 0;
    for (const t of tiles.values()) {
      t.node.hidden = active ? active !== t : favorites && !preference(t).favorite;
      if (t.node.hidden && !t.player?.isPip()) t.video.muted = true;
      if (!t.node.hidden) visible++;
      const info = [];
      if (t.zoom !== 1) info.push(t.zoom + '×');
      if (t.timing) info.push('Timed snapshots on');
      t.node.querySelector('.caption span').textContent = info.join(' · ');
      controls(t);
    }
    el('silence').hidden = ![...tiles.values()].some((t) => !t.video.muted);
    el('fleetTitle').textContent = active?.cam.name || 'Fleet';
    el('fleetTitle').title = active?.cam.name || '';
    countLive();
    fleet.classList.toggle('focused', !!active);
    fleet.classList.toggle('single', visible === 1);
    el('back').hidden = !active;
    el('fleetTools').hidden = !!active || !count;
    el('fleetTools').classList.toggle('oneCamera', count === 1 && !favorites);
    triggers.ptz.hidden = !active?.player || !data.admin;
    triggers.settings.hidden = !canOpenSettings(active);
    el('viewerActions').hidden = triggers.ptz.hidden && triggers.settings.hidden;
    if (openPanel && (!active || triggerFor(openPanel).hidden)) panel('');
    if (openPanel === 'settings') renderView();
    el('favorites').setAttribute('aria-pressed', String(favorites));
    el('all').setAttribute('aria-pressed', String(!favorites));
    grid.classList.toggle('solo', visible === 1);
    el('layout').parentElement.hidden = visible < 2;
    const layout = el('layout').value || 'auto';
    el('layoutLabel').textContent = layout === 'auto' ? 'Auto' : layout + ' columns';
    setup(data, active, visible);
    fitGrid();
    tools.hidden = !active?.player;
    if (active?.player) {
      // Only the compact action group moves. Every video stays mounted in its original tile.
      if (tools.parentNode !== active.audio.parentNode) active.audio.before(tools);
      record.hidden = !window.MediaRecorder ||
        !(active.video.captureStream && window.MediaStream || window.HTMLCanvasElement?.prototype.captureStream);
      fullscreen.hidden = !canFullscreen(active.video);
      updateRecording(tools, active.cam);
    } else if (tools.parentNode !== el('stage')) el('stage').append(tools);
  }
  function setup(data, active, visible) {
    const browse = data.admin && !active && !favorites;
    const ids = new Set([...tiles.values()].map((t) => t.cam.inventoryId));
    const choices = browse ? inventory.filter((cam) => !ids.has(cam.id)) : [];
    const full = tiles.size >= data.cameraLimit;
    const empty = !visible && !choices.length;
    el('inventory').hidden = !choices.length;
    el('empty').hidden = !empty;
    if (empty && browse) {
      el('emptyTitle').textContent = loading || failed ? 'Finding cameras…' : 'No cameras yet';
      el('emptyHint').textContent = loading || failed
        ? 'Your cameras will appear here automatically.'
        : 'Add a camera in the Tapo app and it will appear here.';
      el('emptyAction').hidden = true;
    } else if (empty) {
      el('emptyTitle').textContent = 'No favorites yet';
      el('emptyHint').textContent = 'Star a camera to keep it here.';
      el('emptyAction').hidden = false;
    }
    el('fleetActions').hidden = !browse || !!tiles.size;
    el('sync').hidden = !browse || !!tiles.size;
    el('sync').disabled = loading;
    el('sync').setAttribute('aria-busy', String(loading));
    const status = el('inventoryStatus');
    status.hidden = !browse || empty || !(failed || (loading && !visible));
    status.textContent = loading ? 'Checking your TP-Link account…' : 'Reconnecting to TP-Link…';
    const signature = JSON.stringify([choices, full]);
    if (signature === inventoryView) return;
    inventoryView = signature;
    el('inventoryNote').textContent = full
      ? 'Disconnect a camera to make room for a new feed.'
      : 'Select a camera to open its live view.';
    const list = el('inventoryList');
    list.replaceChildren();
    for (const camera of choices) {
      const row = document.createElement('button');
      row.innerHTML = icon('camera') + '<span><strong></strong><small></small></span>' + icon('plus');
      row.querySelector('strong').textContent = camera.name;
      row.querySelector('small').textContent = [
        camera.model,
        camera.online == null ? '' : camera.online ? 'Online' : 'Offline',
      ]
        .filter(Boolean)
        .join(' · ');
      row.disabled = full;
      row.onclick = async () => {
        row.disabled = true;
        try {
          await app.post('watch', { id: camera.id });
          await app.refresh();
        } catch (error) {
          toast(error.message);
        } finally {
          row.disabled = false;
        }
      };
      list.append(row);
    }
  }
  async function sync() {
    if (!app.state?.admin || loading) return false;
    inventoryRecovery.cancel();
    const ticket = ++inventoryRequest;
    loading = true;
    layout();
    try {
      const data = await app.request('signin/cameras');
      if (ticket !== inventoryRequest) return;
      if (!Array.isArray(data.cameras)) throw Error('Missing camera list');
      inventory = data.cameras;
      if (!inventory.length) inventoryRecovery.schedule();
      else inventoryRecovery.reset();
      failed = false;
      try {
        await app.refresh();
      } catch {
        /* The next state poll still picks up pictures that have started. */
      }
      return true;
    } catch {
      if (ticket === inventoryRequest) {
        failed = true;
        inventoryRecovery.schedule();
      }
    } finally {
      if (ticket === inventoryRequest) {
        loading = false;
        layout();
      }
    }
  }
  function renderView() {
    const t = tiles.get(selected);
    const open = openPanel === 'settings' && !!t;
    disconnect.hidden = !open || !app.state.admin;
    view.hidden = !open || !t.player;
    if (view.hidden) {
      viewKey = '';
      view.replaceChildren();
      return;
    }
    // Preserve in-progress timer edits through status polls and zoom changes.
    const key = t.cam.id;
    if (viewKey !== key) {
      viewKey = key;
      view.innerHTML =
        '<details class="camGroup" open><summary>' + icon('sliders') + 'Video tools' + icon('down') +
        '</summary><div class="row zoom"><span>Zoom</span>' +
        button('zoom-out', 'minus', 'Zoom out') +
        '<output aria-label="Zoom level"></output>' +
        button('zoom-in', 'plus', 'Zoom in') +
        '</div><div class="commands">' +
        item('rotate', 'rotate', 'Rotate') +
        item('reset', 'focus', 'Reset view') +
        '</div></details>' +
        '<details class="camGroup timer"><summary>' + icon('clock') + 'Timed snapshots' + icon('down') +
        '</summary><p class="small">Snapshots save to Library while Glance is visible and playing. Disconnecting stops the timer.</p>' +
        '<div class="row"><select aria-label="Snapshot interval"><option value="0">Off</option><option value="1">Every minute</option><option value="5">Every 5 minutes</option><option value="60">Every hour</option><option value="daily">Daily</option></select>' +
        '<input type="time" aria-label="Snapshot time" value="09:00" hidden>' +
        item('timer', 'check', 'Apply') +
        '</div></details>';
      for (const b of view.querySelectorAll('[data-action]')) b.onclick = () => act(t, b.dataset.action);
      const select = view.querySelector('select'),
        time = view.querySelector('input');
      const details = view.querySelector('.timer');
      select.value = t.timing?.interval || '0';
      time.value = t.timing?.time || '09:00';
      const updateTimer = () => {
        time.hidden = select.value !== 'daily';
        time.required = !time.hidden;
        if (details.open && details.isConnected)
          view.querySelector('[data-action=timer]').scrollIntoView?.({ block: 'nearest' });
      };
      select.onchange = details.ontoggle = updateTimer;
      updateTimer();
    }
    view.querySelector('output').textContent = t.zoom + '×';
    view.querySelector('[data-action=zoom-out]').disabled = t.zoom <= 1;
    view.querySelector('[data-action=zoom-in]').disabled = t.zoom >= 4;
    view.querySelector('[data-action=reset]').disabled = t.zoom === 1 && t.angle % 360 === 0;
  }
  function schedule(t) {
    const interval = view.querySelector('select').value;
    const time = view.querySelector('input').value;
    if (interval === 'daily' && !time) return view.querySelector('input').reportValidity();
    t.timing = interval === '0' ? null : { interval, time, next: Date.now() + Number(interval) * 60000 };
    dismissPanel();
    toast(t.timing ? 'Timed snapshots on while Glance is visible.' : 'Timed snapshots off.');
    layout();
  }
  setInterval(() => {
    const now = new Date();
    for (const t of tiles.values()) {
      const plan = t.timing;
      if (!plan) continue;
      if (plan.interval === 'daily') {
        if (now.toTimeString().slice(0, 5) !== plan.time || plan.last === now.toDateString()) continue;
        plan.last = now.toDateString();
      } else {
        if (+now < plan.next) continue;
        const late = now - plan.next > 10000;
        plan.next = +now + Number(plan.interval) * 60000;
        if (late) continue;
      }
      if (document.hidden || t.video.paused || t.video.readyState < 2 || t.message) continue;
      window.Footage.snapshot(t.video, t.cam).then((saved) => {
        if (!saved && t.timing === plan) {
          t.timing = null;
          layout();
        }
      });
    }
  }, 5000);
  async function togglePip(t) {
    const { player, video } = t;
    if (!player || player.isPip() || !iosApp()) return player?.pip();
    if (video.readyState < 2 || video.paused) return toast('Wait for live video before opening PiP.');
    function help() {
      clearTimeout(t.pipTimer);
      if (t.player !== player || player.isPip() || app.section !== 'fleet' || t.node.hidden) return;
      if (!document.querySelector('dialog[open]')) pipHelp.showModal();
    }
    if (!player.canPip()) return help();
    // Some installed WebKit versions neither enter PiP nor reject.
    clearTimeout(t.pipTimer);
    t.pipTimer = setTimeout(help, 2000);
    try {
      await player.pip();
    } catch {
      help();
    }
  }
  async function act(t, action) {
    const { cam, video } = t;
    try {
      if (action === 'timer') return schedule(t);
      if (action.startsWith('zoom-') || action === 'reset' || action === 'rotate') {
        if (action === 'reset' || action === 'rotate') {
          t.angle = action === 'reset' ? 0 : t.angle + 90;
          if (action === 'reset') t.zoom = 1;
          preference(t).rotation = t.angle % 360;
          persist();
        } else t.zoom = Math.max(1, Math.min(4, t.zoom + (action === 'zoom-in' ? 0.5 : -0.5)));
        frame(t);
        return layout();
      }
      switch (action) {
        case 'focus':
          if (!selected) focus(cam.id);
          return;
        case 'star':
          preference(t).favorite = !preference(t).favorite;
          persist();
          return layout();
        case 'pipHelp':
          return pipHelp.showModal();
        case 'pip':
          return await togglePip(t);
        case 'audio':
          return audio(t);
        case 'snapshot':
          return window.Footage.snapshot(video, cam);
        case 'record':
          return window.Footage.record(video, cam);
        case 'fullscreen':
          if (video.requestFullscreen && document.fullscreenEnabled !== false)
            await video.requestFullscreen();
          else if (video.webkitEnterFullscreen) video.webkitEnterFullscreen();
          else throw Error('Full screen is unavailable in this browser.');
          return;
        case 'pan':
        case 'settings':
          if (t[action].hidden) return;
          if (!selected) {
            focus(cam.id);
            gridTrigger = t[action];
          }
          return togglePanel(action === 'pan' ? 'ptz' : action);
        case 'remove':
          if (
            !(await app.confirmAction({
              title: 'Disconnect “' + cam.name + '”?',
              message: 'This closes the feed for this session. You can reopen it in Fleet. Your Library stays intact.',
              action: 'Disconnect',
            }))
          )
            return;
          if (!app.state?.admin || tiles.get(cam.id) !== t || t.cam.version !== cam.version) return;
          await app.post('remove', { id: cam.id });
          return app.refresh();
      }
    } catch (error) {
      toast(error.message);
    }
  }
  function state({ detail: data }) {
    // Player, recording, inventory and local control changes render independently.
    const signature = JSON.stringify([
      data.accountKey,
      data.admin,
      data.cameraLimit,
      data.cameras,
    ]);
    if (signature === fleetView) return;
    fleetView = signature;
    const changed = account !== data.accountKey;
    if (changed) {
      account = data.accountKey;
      try {
        preferences = JSON.parse(localStorage.getItem(preferenceKey())) || {};
      } catch {
        preferences = {};
      }
      el('layout').value = preferences.columns || 'auto';
      if (!el('layout').value) el('layout').value = 'auto';
    }
    for (const [id, t] of tiles) {
      if (!data.cameras.some((cam) => cam.id === id)) {
        dispose(t);
        t.node.remove();
        tiles.delete(id);
        if (selected === id) {
          selected = '';
          gridTrigger = null;
        }
      }
    }
    if (!tiles.size) favorites = false;
    for (const cam of data.cameras) {
      if (!tiles.has(cam.id)) tiles.set(cam.id, tile(cam));
      const current = tiles.get(cam.id);
      update(current, cam);
    }
    if (changed && data.admin) sync();
    else layout();
  }
  function clear() {
    inventoryRecovery.reset();
    inventoryRequest++;
    gridTrigger = null;
    for (const t of tiles.values()) dispose(t);
    tiles.clear();
    grid.replaceChildren();
    inventory = [];
    preferences = {};
    selected = account = inventoryView = fleetView = '';
    panel('');
    fleet.classList.remove('focused', 'single');
    loading = failed = favorites = false;
    el('inventoryList').replaceChildren();
    el('stage').append(tools);
    for (const id of [
      'inventory',
      'inventoryStatus',
      'sync',
      'fleetTools',
      'viewerActions',
      'fleetActions',
      'focusTools',
      'empty',
      'count',
      'back',
    ])
      el(id).hidden = true;
    el('fleetTitle').textContent = 'Fleet';
    el('fleetTitle').removeAttribute('title');
  }
  disconnect.onclick = () => {
    const active = tiles.get(selected);
    if (active && !disconnect.hidden) act(active, 'remove');
  };
  el('back').onclick = () => focus();
  el('emptyAction').onclick = el('all').onclick = showAll;
  el('favorites').onclick = () => {
    if (favorites) return;
    favorites = true;
    layout();
    window.GlanceMotion?.reveal(el('empty').hidden ? grid : el('empty'));
  };
  el('silence').onclick = () => audio();
  el('sync').onclick = sync;
  el('layout').onchange = () => {
    preferences.columns = el('layout').value;
    persist();
    layout();
    window.GlanceMotion?.reveal(grid);
  };
  for (const link of document.querySelectorAll('.bar a[href="#fleet"]')) {
    link.addEventListener('click', (event) => {
      if (app.section !== 'fleet' || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      if (selected) focus();
      else window.scrollTo(0, 0);
    });
  }
  window.addEventListener('resize', fitGrid);
  window.addEventListener('glance:state', state);
  window.addEventListener('glance:offline', clear);
  window.addEventListener('glance:recording', layout);
  window.addEventListener('glance:section', ({ detail }) => {
    if (detail.section === 'fleet') fitGrid();
    else if (selected) focus();
  });
  window.addEventListener('keydown', (e) => {
    if (
      app.section !== 'fleet' ||
      !app.state ||
      e.ctrlKey ||
      e.altKey ||
      e.metaKey ||
      e.defaultPrevented ||
      e.repeat ||
      document.querySelector('dialog[open]')
    )
      return;
    if (e.key === 'Escape' && selected) return openPanel ? dismissPanel() : focus();
    if (e.target.closest?.('input,select,textarea,[contenteditable]')) return;
    if (/^[1-9]$/.test(e.key)) {
      const t = [...tiles.values()].filter((t) => !favorites || preference(t).favorite)[Number(e.key) - 1];
      if (t) focus(t.cam.id);
    } else if (selected) {
      const action = { p: 'pip', m: 'audio', f: 'fullscreen' }[e.key.toLowerCase()];
      if (action && tiles.get(selected)?.player) act(tiles.get(selected), action);
    }
  });
  window.Fleet = {
    refreshInventory: sync,
    focus,
    panel,
    showAll,
    selected: () => tiles.get(selected)?.cam,
    video: (id) => tiles.get(id)?.video,
  };
})();
