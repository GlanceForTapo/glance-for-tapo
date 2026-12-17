import {createViewer} from './viewer.mjs';

export function mount(cameraSnapshot, onSessionChange) {
  const viewer = createViewer({cameraSnapshot});
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('glance-viewer') : null;
  const changeKey = 'glance.sessionChange';
  const changed = () => {
    viewer.stopAll();
    if (onSessionChange) onSessionChange();
    else if (window.SignIn) void window.SignIn.read();
    else location.reload();
  };
  if (channel) channel.onmessage = changed;
  else window.addEventListener('storage', event => { if (event.key === changeKey) changed(); });
  window.addEventListener('pagehide', viewer.stopAll);
  window.glanceRequest = async (key,options) => {
    const result = await viewer(key,options);
    if (result.ok && ['signin/login','signin/logout','signin/code'].includes(key)) {
      if (channel) channel.postMessage('changed');
      else {
        try { localStorage.setItem(changeKey, crypto.randomUUID()); } catch {}
      }
    }
    return result;
  };
}
