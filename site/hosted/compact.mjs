const esc = (value) =>
  String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
const root = '/app/compact/';
const icon = (path) => `<svg class="glyph" width="18" height="18" aria-hidden="true" viewBox="0 0 24 24"
  fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`;
const chevron = icon('M6 9l6 6 6-6');
const refresh = icon('M3.5 11a8.5 8.5 0 0 1 15-4L21 10m0-6v6h-6 M20.5 13a8.5 8.5 0 0 1-15 4L3 14m0 6v-6h6');

export const compactPage = () => `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="disabled-adaptations" content="watch">
  <meta name="theme-color" content="#ffffff">
  <title>Compact view · Glance for Tapo</title>
  <link rel="icon" href="/app/icon.svg" type="image/svg+xml">
  <link rel="apple-touch-icon" sizes="180x180" href="/app/touch-180.png?v=2">
  <link rel="stylesheet" href="/app/style.css">
  <link rel="stylesheet" href="/app/compact.css">
</head>
<body id="gate" class="auth">
  <header class="mast">
    <span class="brand"><img src="/app/icon.svg" width="32" height="32" alt="">Glance <span>for Tapo</span></span>
    <a class="full-view" href="/app/">Standard view ${icon('M5 19 19 5M6 5h13v13')}</a>
  </header>
  <div id="screen"><p>Opening Glance…</p></div>
  <noscript>Open Glance in a browser with JavaScript to connect securely to TP-Link.</noscript>
  <script src="/app/compact.js" defer></script>
</body>
</html>`;

const logout = (label) => `<form method="post">
  <button class="plain" name="action" value="logout">${label}</button>
</form>`;

const login = `<h1>Welcome home</h1>
  <p id="signHint">Sign in with your TP-Link ID to see camera snapshots.</p>
  <form method="post">
    <input type="hidden" name="action" value="login">
    <label class="signNotice">
      <span id="signDisclaimer">
        <strong>Glance uses your Tapo account directly.</strong>
        Your email and password give Glance access to your cameras. Tapo hasn’t reviewed or approved this
        third-party app. It uses unsupported, undocumented TP-Link protocols and may stop working.
      </span>
      <span class="acknowledge">
        <input type="checkbox" aria-labelledby="consent" aria-describedby="signDisclaimer" autocomplete="off" required>
        <span id="consent">I understand</span>
      </span>
    </label>
    <label for="email">Email</label>
    <input id="email" name="email" type="email" autocomplete="username" autocapitalize="off"
      spellcheck="false" maxlength="254" placeholder="you@example.com" required>
    <label for="password">Password</label>
    <input id="password" name="password" type="password" autocomplete="current-password"
      maxlength="128" placeholder="Enter your password" required>
    <button class="primary submit">Sign in ${icon('M4 12h16m-6-6 6 6-6 6')}</button>
  </form>
  <p class="small privacy">Your browser encrypts your sign-in details for TP-Link.
    Your session lasts up to 12 hours. <a href="/privacy/">Privacy</a></p>`;

function verify(sign) {
  const hint =
    sign.codeSent === false
      ? 'TP-Link couldn’t confirm delivery. Enter the code if it arrived, or sign in again.'
      : sign.hint
        ? `Enter the 6-digit code sent to ${esc(sign.hint)}.`
        : 'Enter the 6-digit code from TP-Link.';
  return `<h1>Check your email</h1>
    <p id="signHint">${hint}</p>
    <form method="post">
      <input type="hidden" name="action" value="code">
      <input id="signMfa" name="code" aria-label="Verification code" aria-describedby="signHint"
        inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="one-time-code" placeholder="000000" required>
      <button class="primary submit">Verify</button>
    </form>
    ${logout('Back to sign in')}`;
}

// Only the position goes in the URL. Camera IDs come from the signed-in session.
const cameraUrl = (number) => root + '?camera=' + number;
function snapshot(cameras, number) {
  if (!cameras.length)
    return `<h1>No cameras selected</h1>
    <p>Open Standard view to refresh your camera list.</p>`;
  const current = number <= cameras.length ? number : 1;
  const camera = cameras[current - 1];
  const total = cameras.length;
  const previous = current === 1 ? total : current - 1;
  const next = current === total ? 1 : current + 1;
  return `<div class="snapshot-label">Snapshot ${total > 1 ? `<span>${current} of ${total}</span>` : ''}</div>
    <h1>${esc(camera.name || 'Camera ' + current)}</h1>
    <img class="picture" alt="Snapshot of ${esc(camera.name || 'camera')}"
      data-picture="media/${esc(camera.id)}/${esc(camera.version)}/snapshot.png">
    <nav aria-label="Snapshots">
      ${total > 1 ? `<a class="previous" href="${cameraUrl(previous)}" aria-label="Previous camera">${chevron}</a>` : ''}
      <a class="primary" href="${cameraUrl(current)}" aria-label="Refresh snapshot">${refresh}<span>Refresh</span></a>
      ${total > 1 ? `<a class="next" href="${cameraUrl(next)}" aria-label="Next camera">${chevron}</a>` : ''}
    </nav>
    ${camera.cloudOnline === false ? '<p class="small">TP-Link last reported this camera offline.</p>' : ''}
    <form method="post" action="${cameraUrl(current)}">
      <input type="hidden" name="action" value="move">
      <input type="hidden" name="id" value="${esc(camera.id)}">
      <div class="ptzPad" role="group" aria-label="Pan and tilt">
        ${['up', 'left', 'right', 'down']
          .map(
            (direction) => `<button class="ptz-${direction}"
          name="direction" value="${direction}" aria-label="Move ${direction}">${chevron}</button>`
          )
          .join('')}
      </div>
    </form>`;
}

export async function renderView(call, url, error = '') {
  const position = Number(url.searchParams.get('camera'));
  const number = Number.isSafeInteger(position) && position > 0 ? position : 1;
  const sign = await (await call('signin/state')).json();
  const signedIn = sign.status === 'signedIn';
  let content;
  if (signedIn) {
    const state = await (await call('compact-state')).json();
    const view = state.error
      ? `<p role="alert">${esc(state.error)}</p>`
      : snapshot(state.cameras || [], number);
    content = `<main>${alertMessage(error)}${view}${logout('Sign out')}</main>`;
  } else {
    content = `<main class="entry">
      <section class="signin">${alertMessage(error || sign.error)}${sign.status === 'mfa' ? verify(sign) : login}</section>
      <div id="optics" aria-hidden="true"></div>
    </main>`;
  }
  return {content,signedIn,expiresAt:sign.expiresAt};
}

function alertMessage(error) {
  return error ? `<p role="alert" id="signFailure">${esc(error)}</p>` : '';
}
