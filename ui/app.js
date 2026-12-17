import './motion.jsx';

(() => {
  const get = (id) => document.getElementById(id);
  const emit = (name, detail) => window.dispatchEvent(new CustomEvent('glance:' + name, { detail }));
  let state = null,
    section = '',
    active = false,
    session = 0,
    requestId = 0;
  let poll,
    notice,
    wakeLock,
    acquiring = false;
  const sections = ['fleet', 'library', 'settings'];

  // Only schedule reads. Never replay credentials, device commands or edits.
  const waiting = new Set();
  function recovery(read, initial = 750, ceiling = 15000) {
    let timer, delay = initial;
    function cancel() {
      clearTimeout(timer);
      waiting.delete(run);
    }
    function run() {
      cancel();
      read();
    }
    return {
      cancel,
      reset() {
        cancel();
        delay = initial;
      },
      schedule(minimum = 0) {
        if (waiting.has(run)) return;
        waiting.add(run);
        timer = setTimeout(run, Math.max(minimum, delay) + Math.random() * delay * 0.2);
        delay = Math.min(delay * 2, ceiling);
      },
    };
  }
  function resume() {
    for (const run of [...waiting]) run();
  }
  window.addEventListener('online', resume);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) resume();
  });

  // A separate dialog per decision keeps a queued close event from approving
  // a later action. A canceled, disconnected or expired session never accepts.
  function confirmAction({ title, message, action, danger = true }) {
    if (!state || document.querySelector('dialog[open]')) return Promise.resolve(false);
    const epoch = session;
    const dialog = document.createElement('dialog');
    dialog.id = 'decision';
    dialog.setAttribute('aria-labelledby', 'decisionTitle');
    dialog.setAttribute('aria-describedby', 'decisionMessage');
    dialog.innerHTML = `
      <h2 id="decisionTitle"></h2>
      <p id="decisionMessage"></p>
      <div class="decisionActions">
        <button type="button" autofocus>Cancel</button>
        <button type="button" id="decisionAccept"></button>
      </div>`;
    dialog.querySelector('h2').textContent = title;
    dialog.querySelector('p').textContent = message;
    const [cancel, accept] = dialog.querySelectorAll('button');
    accept.textContent = action;
    accept.className = danger ? 'destructive' : 'primary';
    document.body.append(dialog);
    return new Promise((resolve) => {
      dialog.onclose = () => {
        dialog.remove();
        resolve(dialog.returnValue === 'accept' && epoch === session && !!state);
      };
      cancel.onclick = () => dialog.close();
      accept.onclick = () => dialog.close('accept');
      dialog.showModal();
      cancel.focus({ preventScroll: true });
    });
  }

  function toast(message) {
    if (!active) return;
    clearTimeout(notice);
    const node = get('toast');
    node.textContent = message;
    node.hidden = false;
    window.GlanceMotion?.reveal(node, 'slide');
    notice = setTimeout(() => {
      if (window.GlanceMotion) window.GlanceMotion.dismiss(node);
      else node.hidden = true;
    }, 4200);
  }
  async function request(path, data) {
    const epoch = session;
    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(),
      path === 'state' ? 8000 : path === 'camera' || path === 'talk' ? 45000 : 24000
    );
    try {
      const response = await window.glanceRequest(path, {
        method: data ? 'POST' : 'GET',
        cache: 'no-store',
        credentials: 'same-origin',
        redirect: 'error',
        signal: controller.signal,
        headers: data ? { 'Content-Type': 'application/json', 'X-Perch': '1' } : {},
        body: data ? JSON.stringify(data) : undefined,
      });
      if (epoch === session && response.status === 428 && path === 'state') {
        leave();
        location.reload();
        return;
      }
      const reply = await response.json().catch(() => null);
      if (!response.ok || !reply) {
        if (epoch === session && (response.status === 401 || response.status === 410)) {
          window.SignIn.expired();
        }
        throw Error(reply?.error || 'Check your connection to Glance.');
      }
      return reply;
    } catch (error) {
      if (controller.signal.aborted) throw Error('Glance took too long to respond.');
      if (error instanceof TypeError) throw Error('Check your connection to Glance.');
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }

  async function screen() {
    const requested = active && state && section === 'fleet' && get('awake').checked && !document.hidden;
    if (!requested) {
      const lock = wakeLock;
      wakeLock = null;
      await lock?.release().catch(() => {});
      return;
    }
    if (wakeLock || acquiring || !navigator.wakeLock) return;
    acquiring = true;
    try {
      const lock = await navigator.wakeLock.request('screen');
      wakeLock = lock;
      lock.addEventListener('release', () => {
        if (wakeLock === lock) wakeLock = null;
      });
      if (section !== 'fleet' || !active || document.hidden || !get('awake').checked) screen();
    } catch {
      toast('This device couldn’t keep the screen awake. Check your power settings.');
    } finally {
      acquiring = false;
    }
  }
  if (!navigator.wakeLock) {
    get('display').hidden = true;
  } else {
    try {
      get('awake').checked = localStorage.getItem('glance.awake') === '1';
    } catch {}
    get('awake').onchange = () => {
      try {
        localStorage.setItem('glance.awake', get('awake').checked ? '1' : '0');
      } catch {}
      screen();
    };
  }
  function revealSetting(id) {
    if (!id || !state) return;
    let panel = get(id);
    if (!panel?.matches('#settings [data-setting]')) return;
    if (!panel || panel.closest('[hidden]')) return;
    if (panel.tagName === 'DETAILS') {
      panel.open = true;
      panel = panel.querySelector('summary');
    } else panel.tabIndex = -1;
    panel.focus({ preventScroll: true });
    panel.scrollIntoView?.({ block: 'center' });
  }
  function navigate() {
    if (!active) return;
    const [hash, target] = location.hash.slice(1).split('/');
    const next = sections.includes(hash) ? hash : 'fleet';
    if (hash && !sections.includes(hash)) history.replaceState(null, '', location.pathname + location.search + '#fleet');
    if (section === next && section !== 'settings') return;
    const changed = section !== next;
    // Back/Forward may change sections while a dialog has made the page inert.
    if (changed) {
      for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
    }
    section = next;
    for (const id of sections) get(id).hidden = id !== section;
    for (const link of document.querySelectorAll('.bar nav a')) {
      if (link.hash === '#' + section) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    document.title = section[0].toUpperCase() + section.slice(1) + ' · Glance';
    window.scrollTo(0, 0);
    // Move keyboard and screen-reader navigation into the newly visible page.
    if (changed && !document.querySelector('dialog[open]')) {
      const heading = get(section).querySelector('h1');
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
    }
    emit('section', { section });
    if (section === 'settings') revealSetting(target);
    screen();
  }
  function clear() {
    state = null;
    clearTimeout(notice);
    for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
    get('toast').hidden = true;
    emit('offline');
    screen();
  }
  function leave() {
    active = false;
    session++;
    clearTimeout(poll);
    get('dashboard').hidden = true;
    get('identity').textContent = '';
    get('gate').hidden = false;
    document.title = 'Glance for Tapo';
    section = '';
    clear();
    window.scrollTo(0, 0);
  }
  async function refresh() {
    if (!active) return;
    const seq = ++requestId,
      epoch = session;
    clearTimeout(poll);
    try {
      const data = await request('state');
      if (epoch !== session || seq !== requestId) return;
      if (!Array.isArray(data.cameras) || !data.accountKey) throw Error('Invalid state');
      if (state && state.accountKey !== data.accountKey) {
        leave();
        return window.SignIn.read();
      }
      const first = !state;
      state = data;
      get('outage').hidden = true;
      get('connection').classList.remove('lost', 'connecting');
      get('sessionKind').textContent = '';
      emit('state', data);
      if (first) {
        if (section === 'settings') revealSetting(location.hash.split('/')[1]);
        screen();
      }
    } catch {
      if (epoch !== session || seq !== requestId) return;
      // A status request can fail while video is still flowing. Keep the
      // current session mounted until sign-out, revocation or an account change.
      get('connection').classList.remove('connecting');
      get('connection').classList.add('lost');
      get('sessionKind').textContent = 'Reconnecting…';
      get('outage').textContent = 'Reconnecting to Glance…';
      get('outage').hidden = !!state;
    } finally {
      if (epoch === session && active && seq === requestId)
        poll = setTimeout(refresh, document.hidden ? 7500 : state ? 2400 : 1000);
    }
  }
  function enter(email) {
    if (active && get('identity').textContent === email) return refresh();
    if (active) leave();
    session++;
    active = true;
    get('identity').textContent = email;
    get('connection').classList.remove('lost');
    get('connection').classList.add('connecting');
    get('sessionKind').textContent = 'Connecting';
    get('outage').hidden = true;
    get('gate').hidden = true;
    get('dashboard').hidden = false;
    navigate();
    return refresh();
  }
  function focus(id) {
    if (!state?.cameras.some((cam) => cam.id === id)) return toast('This camera is no longer connected.');
    if (location.hash !== '#fleet') location.hash = '#fleet';
    navigate();
    window.Fleet.focus(id);
  }
  window.Glance = {
    enter,
    leave,
    refresh,
    recovery,
    request,
    post: (path, data = {}) => request(path, data),
    icon: window.glanceIcon,
    focus,
    toast,
    confirmAction,
    emit,
    get state() {
      return state;
    },
    get section() {
      return section;
    },
    get accountKey() {
      return state?.accountKey || '';
    },
  };
  // Only a deliberate click entirely on the backdrop can dismiss a dialog.
  // Forms with edits opt out of light dismissal.
  let backdrop;
  function backdropAt({ target, clientX, clientY }) {
    if (!target.matches?.('dialog[open]:not([data-edited])')) return;
    const { left, right, top, bottom } = target.getBoundingClientRect();
    if (clientX < left || clientX > right || clientY < top || clientY > bottom) return target;
  }
  document.addEventListener('pointerdown', (event) => {
    backdrop = event.button === 0 && backdropAt(event);
  });
  document.addEventListener('pointercancel', () => {
    backdrop = undefined;
  });
  document.addEventListener('click', (event) => {
    if (backdrop && backdropAt(event) === backdrop) {
      const cancel = new Event('cancel', { cancelable: true });
      if (backdrop.dispatchEvent(cancel)) backdrop.close();
    }
    backdrop = undefined;
  });
  window.addEventListener('hashchange', navigate);
  window.addEventListener('pagehide', leave);
  document.addEventListener('visibilitychange', screen);
})();
