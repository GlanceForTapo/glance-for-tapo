(() => {
  'use strict';
  const ua = navigator.userAgent || '';
  const platform = navigator.userAgentData?.platform || navigator.platform || '';
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Mac/.test(platform) && navigator.maxTouchPoints > 1);
  const android = !ios && /Android/i.test(ua);
  const mac = !ios && /Mac/i.test(platform);
  const safari = /Safari/.test(ua) && !/Chrome|Chromium|CriOS|Edg|OPR|FxiOS/.test(ua);
  const embedded = /FBAN|FBAV|Instagram|; wv\)|Line\//i.test(ua);
  const device = ios ? (/iPad/.test(ua) || /Mac/.test(platform) ? 'iPad' : 'iPhone')
    : android ? 'Android device' : mac ? 'Mac' : /Win/.test(platform) ? 'Windows PC'
      : /CrOS/.test(ua) ? 'Chromebook' : /Linux/.test(platform) ? 'Linux computer' : 'device';
  const inApp = location.pathname === '/app/' || location.pathname === '/app/index.html';
  const mode = window.matchMedia('(display-mode: standalone)');
  const minimal = window.matchMedia('(display-mode: minimal-ui)');
  let installed = mode.matches || minimal.matches || navigator.standalone === true;
  let deferred = null;
  let busy = false;
  let opener = null;
  let requested = inApp && new URLSearchParams(location.search).get('install') === '1';
  const make = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  const buttons = [...document.querySelectorAll('[data-install]')];
  const dialog = make('dialog', '', 'install-dialog');
  dialog.id = 'glanceInstall';
  dialog.setAttribute('aria-labelledby', 'installTitle');
  dialog.setAttribute('aria-describedby', 'installDescription');
  const icon = make('img', '', 'install-app-icon');
  icon.src = '/app/touch-180.png'; icon.alt = ''; icon.width = icon.height = 64;
  const title = make('h2', 'Install Glance'); title.id = 'installTitle';
  const description = make('p'); description.id = 'installDescription';
  const steps = make('ol', '', 'install-steps');
  const status = make('p', '', 'install-status'); status.setAttribute('role', 'status');
  const actions = make('div', '', 'install-actions');
  const native = make('button', 'Install Glance', 'install-confirm'); native.type = 'button';
  const close = make('button', 'Close', 'install-close'); close.type = 'button'; close.autofocus = true;
  actions.append(native, close);
  dialog.append(icon, title, description, steps, status, actions);
  document.body.append(dialog);
  const canInstall = () => window.isSecureContext && !embedded &&
    (typeof navigator.install === 'function' || !!deferred);
  function render() {
    document.documentElement.toggleAttribute('data-glance-installed', installed);
    document.documentElement.toggleAttribute('data-ios-standalone', ios && installed);
    for (const button of buttons) {
      button.hidden = installed;
      button.disabled = busy;
      button.setAttribute('aria-label', 'Install Glance on your ' + device);
      button.title = 'Install Glance on your ' + device;
    }
    native.hidden = installed || !canInstall();
    native.disabled = busy;
    native.textContent = busy ? 'Opening installer…' : 'Install Glance';
  }
  function instructions(message = '') {
    title.textContent = 'Glance on your ' + device;
    description.textContent = ios || android
      ? 'Keep your cameras a tap away. Glance opens as an app and fits your screen.'
      : 'Keep Glance in its own window, ready from your Dock, desktop or app launcher.';
    steps.replaceChildren();
    const add = (heading, text) => {
      const item = make('li'); item.append(make('strong', heading), make('span', text)); steps.append(item);
    };
    if (embedded) {
      add('Open in your browser', 'Use this app’s menu to open Glance in ' + (ios ? 'Safari.' : 'Chrome or Edge.'));
      add('Tap Install again', 'Continue from the browser to add Glance to this device.');
    } else if (ios) {
      if (!safari) add('Open Glance in Safari', 'Use Safari if this browser does not offer Add to Home Screen.');
      add('Open Share', 'Tap the Share button in your browser. It may be inside the page menu.');
      add('Add to Home Screen', 'For Picture in Picture, turn off Open as Web App if shown. The shortcut will open in your browser.');
      add('Tap Add', 'Open the Glance icon on your Home Screen and sign in.');
    } else if (mac && safari) {
      add('Add to Dock', 'In Safari, choose File, then Add to Dock.');
      add('Confirm Glance', 'Click Add, then open Glance from your Dock.');
      add('No Add to Dock option?', 'Update Safari or open Glance in Chrome or Edge and choose Install.');
    } else if (android) {
      add('Open the browser menu', 'In Chrome, Edge, Firefox or Samsung Internet, open the main menu.');
      add('Install Glance', 'Choose Install app or Add to Home screen, then confirm Install or Add.');
    } else {
      add('Install from your browser', 'Use the install icon in the address bar or the browser’s Install app menu option.');
      add('Open Glance', 'Find Glance in your app launcher. You can pin it to your Dock or taskbar.');
      add('No install option?', 'Open this page in Chrome or Edge' + (mac ? ', or use Safari’s File → Add to Dock.' : ' and choose Install.'));
    }
    status.textContent = message;
    render();
  }
  function show(message = '') {
    instructions(message);
    if (!dialog.open) dialog.showModal();
  }
  close.onclick = () => { requested = false; dialog.close(); };
  dialog.addEventListener('cancel', () => { requested = false; });
  dialog.addEventListener('close', () => {
    if (opener?.isConnected && !opener.hidden) opener.focus({preventScroll: true});
  });
  async function install() {
    if (busy || installed) return;
    if (!canInstall()) return show();
    busy = true; render();
    try {
      if (deferred) {
        const event = deferred;
        deferred = null; // Browser prompts are single-use, including dismissals.
        const choice = await event.prompt();
        const result = event.userChoice ? await event.userChoice : choice;
        if (result?.outcome === 'accepted') installed = true;
      } else {
        await navigator.install();
        installed = true; // The API rejects cancellations and resolves a successful installation.
      }
      if (dialog.open) dialog.close();
    } catch (error) {
      if (error?.name !== 'AbortError') {
        if (!inApp) return location.assign('/app/?install=1');
        show('The installer couldn’t open. You can still add Glance from your browser menu.');
      }
    } finally { busy = false; render(); }
  }
  for (const button of buttons) button.addEventListener('click', () => {
    opener = button;
    // Always install the viewer, never a marketing page or a billing return URL.
    if (!inApp && !canInstall()) return location.assign('/app/?install=1');
    install();
  });
  native.onclick = install;
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault(); deferred = event; render();
  });
  window.addEventListener('appinstalled', () => {
    installed = true; deferred = null;
    if (dialog.open) dialog.close();
    render();
  });
  for (const query of [mode, minimal]) query.addEventListener?.('change', () => {
    installed = mode.matches || minimal.matches || navigator.standalone === true;
    if (installed && dialog.open) dialog.close();
    render();
  });
  render();
  if (requested && !installed) show();
  // The first Fleet navigation closes dialogs; keep a requested install visible after it.
  window.addEventListener('glance:section', () => {
    if (!requested || installed) return;
    requested = false;
    show();
  });

  if (inApp && window.isSecureContext && navigator.serviceWorker?.register) {
    navigator.serviceWorker.register('/app/sw.js', {scope: '/app/', updateViaCache: 'none'})
      .catch(() => { /* Browsers without service workers can still use the online app. */ });
  }
})();
