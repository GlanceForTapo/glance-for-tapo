'use strict';
(() => {
  const panel = document.getElementById('devicePanel');
  if (!panel || !window.Glance || !window.Fleet) return;
  const camera = () => window.Fleet.selected();
  const groups = [
    [
      'Picture',
      'camera',
      [
        ['privacy', 'Privacy mode', 'toggle'],
        ['led', 'Status light', 'toggle'],
        [
          'night',
          'Night vision',
          'choice',
          [
            ['auto', 'Auto'],
            ['on', 'On'],
            ['off', 'Off'],
          ],
        ],
        ['flip', 'Flip image', 'toggle'],
        ['ldc', 'Lens correction', 'toggle'],
        [
          'flicker',
          'Anti-flicker',
          'choice',
          [
            ['auto', 'Auto'],
            ['50', '50 Hz'],
            ['60', '60 Hz'],
          ],
        ],
        ['light', 'Spotlight', 'toggle'],
        ['lampLevel', 'Spotlight brightness', 'range'],
      ],
    ],
    [
      'Sound',
      'volume',
      [
        ['micMute', 'Mute camera mic', 'toggle'],
        ['micVolume', 'Camera mic volume', 'range'],
        ['noise', 'Noise cancellation', 'toggle'],
        ['speaker', 'Camera speaker volume', 'range'],
        ['recordAudio', 'Record audio', 'toggle'],
        ['music', 'Play music', 'toggle'],
        ['musicVolume', 'Music volume', 'range'],
      ],
    ],
    [
      'Detection',
      'detection',
      [
        ['motion', 'Motion', 'detect'],
        ['person', 'Person', 'detect'],
        ['vehicle', 'Vehicle', 'detect'],
        ['pet', 'Pet', 'detect'],
        ['package', 'Package', 'detect'],
        ['line', 'Line crossing', 'detect'],
        ['tamper', 'Tamper', 'detect'],
        ['baby', 'Baby cry', 'detect'],
        ['bark', 'Dog bark', 'detect'],
        ['meow', 'Cat meow', 'detect'],
        ['glass', 'Glass break', 'detect'],
        ['pir', 'Motion sensor', 'toggle'],
        ['track', 'Auto tracking', 'toggle'],
        ['patrol', 'Patrol', 'toggle'],
      ],
    ],
    [
      'Light',
      'eye',
      [
        ['floodlight', 'Floodlight', 'toggle'],
        ['floodLevel', 'Floodlight brightness', 'range'],
        ['nightlight', 'Night light', 'toggle'],
        ['nightlightLevel', 'Night light brightness', 'range'],
      ],
    ],
    [
      'Storage',
      'library',
      [
        ['record', 'Record to memory card', 'toggle'],
        ['loop', 'Loop recording', 'toggle'],
      ],
    ],
    ['Device actions', 'settings'],
  ];
  const { icon } = window.Glance;
  panel.innerHTML = `
    <div class="camSettings"></div>
    <div class="camFooter">
      <div>
        <p class="camStatus" role="status"></p>
        <p class="camNote" id="camAbout" hidden></p>
      </div>
      <button type="button" class="camRefresh icon" aria-label="Refresh camera settings" title="Refresh camera settings" hidden>${icon('refresh')}</button>
    </div>`;
  const about = panel.querySelector('#camAbout');
  const status = panel.querySelector('.camStatus');
  const recovery = window.Glance.recovery(load, 2000, 30000);
  const refresh = panel.querySelector('.camRefresh');
  const root = panel.querySelector('.camSettings');
  let session = null;

  // Binding to the selected camera (not its stream version) keeps controls
  // available when privacy mode or a reconnect interrupts the picture.
  function cameraKey() {
    const cam = camera();
    const { state, section } = window.Glance;
    return section === 'fleet' && state?.admin && cam?.cloud ? state.accountKey + '/' + cam.id : '';
  }
  function current(view) {
    return view === session && view.key === cameraKey();
  }
  function visible(view) {
    return current(view) && window.Fleet.panel() === 'settings';
  }
  function note(data) {
    const parts = [];
    if (data?.info?.model) parts.push(data.info.model);
    if (data?.info?.firmware) parts.push('Firmware ' + data.info.firmware);
    if (data?.storage) {
      const card = [];
      if (data.storage.status) card.push(data.storage.status);
      if (data.storage.free != null && data.storage.total != null)
        card.push(data.storage.free + ' free of ' + data.storage.total);
      else if (data.storage.free != null) card.push(data.storage.free + ' free');
      if (card.length) parts.push('Card ' + card.join(', '));
    }
    about.textContent = parts.join(' · ');
    about.hidden = !parts.length;
  }
  function group([name, glyph, items]) {
    const section = document.createElement('details');
    section.className = 'camGroup';
    const summary = document.createElement('summary');
    summary.innerHTML = icon(glyph) + '<span></span>' + icon('down');
    summary.querySelector('span').textContent = name;
    const fields = document.createElement('div');
    section.append(summary, fields);
    root.append(section);
    return { section, fields, items };
  }
  function loading(view) {
    // Keep the summaries mounted so you can choose a section before the camera replies.
    view.groups ||= groups.map(group);
    root.setAttribute('aria-busy', 'true');
    for (const { section, fields } of view.groups) {
      section.hidden = false;
      fields.innerHTML = '<div class="camSkeleton" aria-hidden="true"><span></span><span></span></div>';
    }
    status.textContent = 'Loading camera settings…';
    refresh.hidden = about.hidden = true;
  }
  function field(name, kind, options) {
    if (kind === 'choice') {
      const select = document.createElement('select');
      for (const [value, label] of options) {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = label;
        select.append(option);
      }
      select.setAttribute('aria-label', name);
      return select;
    }
    const input = document.createElement('input');
    input.setAttribute('aria-label', name);
    if (kind === 'range') {
      input.type = 'range';
      input.min = '0';
      input.max = '100';
    } else {
      input.type = 'checkbox';
      input.setAttribute('role', 'switch');
    }
    return input;
  }
  function progress(view) {
    refresh.disabled = view.pending > 0;
    status.textContent = view.pending ? 'Saving changes…' : '';
  }
  async function change(view, row, control, value, restore) {
    if (!visible(view) || !root.contains(row) || row.hasAttribute('aria-busy')) return;
    row.setAttribute('aria-busy', 'true');
    // Keep unrelated controls available, especially Stop alarm and Stop patrol.
    const fields = row.matches('button') ? [row] : row.querySelectorAll('input,select');
    const focused = row.contains(document.activeElement) ? document.activeElement : null;
    for (const field of fields) field.disabled = true;
    view.pending++;
    progress(view);
    try {
      await window.Glance.post('camera', { id: camera().id, control, value });
      if (!current(view)) return;
      if (restore) view.settings[control] = value;
      else if (visible(view)) window.Glance.toast('Command sent to ' + camera().name + '.');
    } catch (error) {
      if (!current(view)) return;
      restore?.();
      window.Glance.toast(error.message);
    } finally {
      if (current(view)) {
        view.pending--;
        row.removeAttribute('aria-busy');
        for (const field of fields) field.disabled = false;
        if (focused && visible(view) && document.activeElement === document.body)
          focused.focus({ preventScroll: true });
        progress(view);
      }
    }
  }
  function row(view, id, label, kind, options) {
    const line = document.createElement('div');
    line.className = 'camRow';
    const name = document.createElement('label');
    name.textContent = label;
    const box = document.createElement('div');
    box.className = 'camControls';
    const input = field(label, kind, options);
    input.id = name.htmlFor = 'cam-' + id;
    input.dataset.control = id;
    let sensitivity, readout;
    if (kind === 'detect' && view.settings[id].sensitivity) {
      sensitivity = field(label + ' sensitivity', 'choice', [
        ['low', 'Low'],
        ['medium', 'Medium'],
        ['high', 'High'],
      ]);
      sensitivity.dataset.control = id;
      sensitivity.title = label + ' sensitivity';
      box.append(sensitivity);
    }
    box.append(input);
    if (kind === 'range') {
      readout = document.createElement('span');
      readout.className = 'camValue';
      input.oninput = () => {
        readout.textContent = input.value;
      };
      box.append(readout);
    }
    line.append(name, box);
    // Always restore the last successful value, including both detection fields.
    function restore() {
      const saved = view.settings[id];
      if (kind === 'detect') {
        input.checked = saved.enabled;
        if (sensitivity) sensitivity.value = saved.sensitivity;
      } else if (kind === 'toggle') input.checked = saved;
      else input.value = String(saved);
      if (readout) readout.textContent = input.value;
    }
    restore();
    line.addEventListener('change', () => {
      let next;
      if (kind === 'detect') {
        next = { enabled: input.checked };
        if (sensitivity) next.sensitivity = sensitivity.value;
      } else if (kind === 'toggle') next = input.checked;
      else next = kind === 'range' ? Number(input.value) : input.value;
      change(view, line, id, next, restore);
    });
    return line;
  }
  function actionButtons(view, actions) {
    const bar = document.createElement('div');
    bar.className = 'camActions';
    for (const [i, action] of actions.entries()) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = action.label;
      if (action.tone === 'danger') button.className = 'danger';
      if (actions[i - 1]?.control === action.control || actions[i + 1]?.control === action.control)
        button.classList.add('paired');
      button.onclick = async () => {
        if (!visible(view) || !root.contains(button)) return;
        const prompt =
          action.confirm ||
          (action.control === 'siren' &&
            action.value &&
            'The alarm will sound through the camera’s speaker.');
        if (
          prompt &&
          !(await window.Glance.confirmAction({
            title: camera().name,
            message: prompt,
            action: action.label,
            danger: action.control !== 'calibrate',
          }))
        )
          return;
        change(view, button, action.control, action.value);
      };
      bar.append(button);
    }
    return bar;
  }
  function paint(view, data) {
    view.settings = data.settings || {};
    const actions = data.actions || [];
    const rows = view.groups.map(({ items }) =>
      items
        ? items.filter(([id]) => view.settings[id] != null).map((item) => row(view, ...item))
        : actions.length ? [actionButtons(view, actions)] : []
    );
    if (!rows.some((list) => list.length)) throw Error('Empty camera response');
    for (const [index, { section, fields }] of view.groups.entries()) {
      fields.replaceChildren(...rows[index]);
      section.hidden = !rows[index].length;
    }
    root.removeAttribute('aria-busy');
    note(data);
    progress(view);
    window.GlanceMotion?.reveal(root, 'fade');
  }
  async function load() {
    const view = session;
    if (!view || !visible(view) || view.reading || view.pending) return;
    recovery.cancel();
    view.reading = true;
    view.readAt = 0;
    loading(view);
    try {
      const data = await window.Glance.post('camera', { id: camera().id, read: true });
      if (!current(view)) return;
      paint(view, data);
      recovery.reset();
      view.readAt = Date.now();
      refresh.hidden = false;
    } catch {
      if (!visible(view)) return;
      status.textContent = 'Reconnecting to camera settings…';
      recovery.schedule();
    } finally {
      view.reading = false;
    }
  }
  function update() {
    const key = cameraKey();
    const changed = key !== (session?.key || '');
    if (changed) {
      session = key ? { key, pending: 0, reading: false } : null;
      root.replaceChildren();
      root.removeAttribute('aria-busy');
      status.textContent = about.textContent = '';
      refresh.hidden = about.hidden = true;
    }
    const opening = changed || panel.hidden;
    panel.hidden = !session || !visible(session);
    if (changed || panel.hidden) recovery.reset();
    // A read can involve dozens of requests to the camera. Share an in-flight
    // read and reuse recent results when switching back from pan and tilt.
    if (opening && !panel.hidden && (!session.readAt || Date.now() - session.readAt > 15000)) load();
  }
  refresh.onclick = load;
  for (const name of ['panel', 'camera', 'state', 'offline', 'section'])
    window.addEventListener('glance:' + name, update);
  update();
})();
