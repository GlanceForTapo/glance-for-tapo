'use strict';
(() => {
  const panel = document.getElementById('ptzPanel');
  const { icon, post } = window.Glance;
  const camera = () => window.Fleet.selected();
  const sizes = ['Small', 'Medium', 'Large'];
  const pin =
    '<svg class="glyph" viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>';
  panel.innerHTML = `
    <div class="ptzPad" role="group" aria-label="Move camera" hidden></div>
    <div class="ptzInfo">
      <p role="status"></p>
    </div>
    <div class="ptzDeck" hidden>
      <span id="stepLabel">Step size</span>
      <div class="ptzSize" role="group" aria-labelledby="stepLabel"></div>
      <div class="ptzRow">
        <button type="button" class="ptzPositions" aria-expanded="false" aria-controls="ptzSaved">${pin}Positions</button>
        <button type="button" class="ptzMark" hidden>${icon('plus')}Mark position</button>
      </div>
      <div id="ptzSaved" hidden>
        <form class="ptzCreate" hidden>
          <label>Position name<input type="text" placeholder="e.g. Window" autocomplete="off" maxlength="32" required></label>
          <div class="ptzRow">
            <button type="button" class="ptzCancel">Cancel</button>
            <button class="ptzSave primary" type="submit">Save position</button>
          </div>
        </form>
        <div class="ptzRow">
          <p class="ptzStatus" role="status"></p>
          <button type="button" class="ptzRefresh icon" aria-label="Refresh positions" title="Refresh positions">${icon('refresh')}</button>
        </div>
        <div class="ptzList"></div>
      </div>
    </div>`;
  const find = (q) => panel.querySelector(q);
  const message = find('.ptzInfo p'),
    recovery = window.Glance.recovery(check),
    pad = find('.ptzPad'),
    deck = find('.ptzDeck');
  const mark = find('.ptzMark'),
    positions = find('.ptzPositions'),
    saved = find('#ptzSaved'),
    list = find('.ptzList');
  const reload = find('.ptzRefresh'),
    status = find('.ptzStatus'),
    form = find('.ptzCreate'),
    input = find('.ptzCreate input');
  const size = find('.ptzSize');
  let active = '',
    query = 0,
    drive = 0,
    listing = 0,
    stepSize = 'Medium',
    locked = false,
    saving = false;
  try {
    const old = localStorage.getItem('glance.ptz.step');
    if (sizes.includes(old)) stepSize = old;
  } catch {}
  for (const name of sizes) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = name;
    button.setAttribute('aria-pressed', String(name === stepSize));
    button.onclick = () => {
      stepSize = name;
      for (const b of size.children) b.setAttribute('aria-pressed', String(b === button));
      try {
        localStorage.setItem('glance.ptz.step', name);
      } catch {}
    };
    size.append(button);
  }
  for (const action of ['up', 'left', 'stop', 'right', 'down']) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'ptz-' + action;
    const label = action === 'stop' ? 'Stop movement' : 'Move camera ' + action;
    button.setAttribute('aria-label', label);
    button.title = label;
    button.innerHTML = icon(action === 'stop' ? 'stop' : 'down');
    button.onclick = () =>
      step(
        action === 'stop' || stepSize === 'Medium' ? action : { kind: action, size: stepSize.toLowerCase() }
      );
    pad.append(button);
  }
  function lock(disabled) {
    locked = disabled;
    for (const b of panel.querySelectorAll('.ptzPad button:not(.ptz-stop), .ptzList button, .ptzSave'))
      b.disabled = disabled;
    mark.disabled = disabled || reload.disabled;
    input.disabled = find('.ptzCancel').disabled = saving;
  }
  function hideList() {
    listing++;
    list.replaceChildren();
    input.value = '';
    saved.hidden = form.hidden = true;
    positions.setAttribute('aria-expanded', 'false');
    positions.disabled = reload.disabled = false;
    mark.disabled = locked;
  }
  function currentKey() {
    const cam = camera();
    const { state, section } = window.Glance;
    return section === 'fleet' &&
      window.Fleet.panel() === 'ptz' &&
      state?.admin &&
      cam?.state === 'live'
      ? [state.accountKey, cam.id, cam.version, state.admin].join('/')
      : '';
  }
  async function invoke(action) {
    if (!active || active !== currentKey()) throw Error('Camera controls are unavailable.');
    const data = await post('ptz', { id: camera().id, action });
    if (!data.ok || !data.supported) {
      const error = Error(data.error || 'Camera controls are unavailable.');
      error.unsupported = data.supported === false;
      throw error;
    }
    return data;
  }
  async function check() {
    const ticket = ++query;
    recovery.cancel();
    message.textContent = 'Checking camera controls…';
    try {
      await invoke('check');
      if (query !== ticket || active !== currentKey()) return;
      recovery.reset();
      message.textContent = 'Tap an arrow to move. Tap the center to stop.';
      deck.hidden = pad.hidden = false;
      mark.hidden = !window.Glance.state.admin;
      window.GlanceMotion?.reveal(pad, 'fade');
    } catch (error) {
      if (query !== ticket) return;
      if (error.unsupported) {
        message.textContent = error.message;
        return;
      }
      message.textContent = 'Reconnecting to camera controls…';
      recovery.schedule();
    }
  }
  // Reveal only the requested controls. The camera and page stay put.
  function revealSaved() {
    const scroller = panel.closest('.drawerBody');
    if (!scroller) return;
    const top = saved.getBoundingClientRect().top;
    const bounds = scroller.getBoundingClientRect();
    const bottom = Math.min(saved.getBoundingClientRect().bottom, top + 208);
    if (bottom > bounds.bottom) scroller.scrollTop += Math.min(top - bounds.top, bottom - bounds.bottom + 12);
  }
  async function getPositions(create = false) {
    if (pad.hidden || !active || active !== currentKey() || saving || reload.disabled) return;
    const draft = create ? input.value : '';
    hideList();
    const ticket = listing;
    saved.hidden = false;
    positions.setAttribute('aria-expanded', 'true');
    mark.disabled = reload.disabled = true;
    status.textContent = 'Loading positions…';
    revealSaved();
    try {
      const data = await invoke('presets');
      if (ticket !== listing || active !== currentKey()) return;
      for (const position of data.positions) {
        const b = document.createElement('button');
        b.type = 'button';
        b.disabled = locked;
        b.innerHTML = pin;
        const label = document.createElement('span');
        label.textContent = position.name;
        b.append(label);
        b.onclick = async () => {
          if (ticket !== listing || locked || active !== currentKey()) return;
          const confirmed = await window.Glance.confirmAction({
            title: 'Move to “' + position.name + '”?',
            message: camera().name + ' will turn to the saved position.',
            action: 'Move camera',
            danger: false,
          });
          if (confirmed && ticket === listing) step({ kind: 'recall', id: position.id });
        };
        list.append(b);
      }
      status.textContent = data.truncated
        ? 'More positions are available in Tapo.'
        : data.positions.length
          ? 'Choose a position to move there.'
          : 'No saved positions yet.';
      if (create && window.Glance.state.admin) {
        if (data.canCreate) {
          form.hidden = false;
          input.value = draft;
          input.focus({ preventScroll: true });
        } else status.textContent = 'No slots available for new positions.';
      }
      window.GlanceMotion?.reveal(saved, 'fade');
    } catch (error) {
      if (ticket === listing) status.textContent = error.message;
    } finally {
      if (ticket === listing) {
        reload.disabled = false;
        mark.disabled = locked;
        revealSaved();
      }
    }
  }
  positions.onclick = () => {
    if (!saved.hidden) hideList();
    else getPositions();
  };
  reload.onclick = () => getPositions(!form.hidden);
  mark.onclick = () => getPositions(true);
  find('.ptzCancel').onclick = () => {
    form.hidden = true;
    input.value = '';
    mark.focus({ preventScroll: true });
  };
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (
      !window.Glance.state?.admin ||
      locked ||
      pad.hidden ||
      form.hidden ||
      !active ||
      active !== currentKey()
    )
      return;
    const name = input.value.trim();
    if (!name) {
      status.textContent = 'Enter a name for this position.';
      return;
    }
    const ticket = listing;
    const confirmed = await window.Glance.confirmAction({
      title: 'Save “' + name + '”?',
      message: 'Save the current view as a position on ' + camera().name + '.',
      action: 'Save position',
      danger: false,
    });
    if (!confirmed || ticket !== listing || locked || active !== currentKey() || form.hidden) return;
    status.textContent = 'Saving position…';
    saving = true;
    lock(true);
    reload.disabled = positions.disabled = true;
    try {
      await invoke({ kind: 'mark', name });
    } catch (error) {
      if (ticket === listing) status.textContent = error.message;
      return;
    } finally {
      if (ticket === listing) {
        saving = false;
        reload.disabled = positions.disabled = false;
        lock(false);
      }
    }
    if (ticket !== listing) return;
    message.textContent = 'Position saved on this camera.';
    positions.focus({ preventScroll: true });
    await getPositions();
  };
  async function step(action) {
    const stop = action === 'stop';
    if (pad.hidden || !active || active !== currentKey() || (locked && !stop)) return;
    const recall = action.kind === 'recall';
    const ticket = ++drive;
    const ready = Date.now() + (recall ? 1250 : 650);
    lock(true);
    message.textContent = stop ? 'Stopping…' : recall ? 'Moving to saved position…' : 'Moving…';
    try {
      await invoke(action);
      if (ticket !== drive) return;
      message.textContent = stop
        ? 'Movement stopped.'
        : 'Move sent. The picture may take a moment to catch up.';
    } catch (error) {
      if (ticket === drive) message.textContent = error.message;
    } finally {
      setTimeout(
        () => {
          if (ticket === drive && !saving) lock(false);
        },
        Math.max(0, ready - Date.now())
      );
    }
  }
  function update() {
    const key = currentKey();
    if (key === active) return;
    active = key;
    query++;
    drive++;
    saving = false;
    hideList();
    lock(false);
    recovery.reset();
    deck.hidden = pad.hidden = true;
    message.textContent = '';
    panel.hidden = !key;
    if (key) check();
  }
  for (const name of ['panel', 'camera', 'state', 'offline', 'section'])
    window.addEventListener('glance:' + name, update);
  update();
})();
