import {mount} from './entry.mjs';
import {renderView} from './compact.mjs';
import {cameraSnapshot} from './snapshot.mjs';

mount(cameraSnapshot, render);
const screen = document.getElementById('screen');
const call = (key,body) => window.glanceRequest(key,body ? {method:'POST',body:JSON.stringify(body)} : {});
let image, expiry, expiresAt, busy = false, revision = 0;
function clear() {
  ++revision;
  clearTimeout(expiry);
  expiresAt = undefined;
  screen.textContent = '';
  if (image) URL.revokeObjectURL(image);
  image = undefined;
}
async function render(error) {
  clear();
  const current = revision;
  let view;
  try { view = await renderView(call,new URL(location.href),error); }
  catch {
    if (current === revision) screen.textContent = 'Could not open the private viewer. Enable browser storage and reload.';
    return;
  }
  if (current !== revision) return;
  expiresAt = view.expiresAt;
  if (expiresAt != null) {
    const remaining = expiresAt - Date.now();
    expiry = setTimeout(render, Math.max(0, remaining));
    if (remaining <= 0) return;
  }
  document.body.className = view.signedIn ? 'viewer' : 'auth';
  screen.innerHTML = view.content;
  const picture = screen.querySelector('[data-picture]');
  if (!picture) return;
  try {
    const res = await call(picture.dataset.picture);
    if (!res.ok) throw Error();
    const blob = await res.blob();
    if (current === revision && Date.now() < expiresAt) picture.src = image = URL.createObjectURL(blob);
  } catch { picture.alt = 'Picture unavailable. Try refreshing.'; }
}
screen.addEventListener('submit', async event => {
  event.preventDefault();
  if (busy) return;
  busy = true;
  const form = event.target, values = new FormData(form,event.submitter);
  const action = values.get('action') || event.submitter?.value;
  const [key,body] = {
    login:['signin/login',{email:values.get('email'),password:values.get('password')}],
    code:['signin/code',{code:values.get('code')}],
    logout:['signin/logout',{}],
    move:['ptz',{id:values.get('id'),action:event.submitter?.value}],
  }[action];
  form.reset();
  if (action === 'logout') clear();
  const current = revision;
  try {
    const result = await (await call(key,body)).json();
    if (current === revision) void render(result.error);
  } catch { if (current === revision) void render('Check your connection and try again.'); }
  finally { busy = false; }
});
window.addEventListener('pagehide',clear);
window.addEventListener('pageshow',event => { if (event.persisted) void render(); });
document.addEventListener('visibilitychange',async () => {
  if (document.hidden || expiresAt == null) return;
  if (Date.now() >= expiresAt) return render();
  const current = revision;
  // Check local session continuity without fetching another camera picture.
  const sign = await call('signin/state').then(res => res.json()).catch(() => null);
  if (current === revision && sign?.expiresAt !== expiresAt) void render();
});
void render();
