'use strict';
(() => {
  const get = id => document.getElementById(id);
  const refresh = get('hostedRefresh');
  refresh.onclick = async () => {
    refresh.disabled = true;
    const account = window.Glance.accountKey;
    try {
      const ok = await window.Fleet.refreshInventory();
      if (account && account === window.Glance.accountKey)
        window.Glance.toast(ok ? 'Camera list refreshed.' : 'Reconnecting to TP-Link…');
    } finally {
      refresh.disabled = false;
    }
  };
  const standardView = get('standardView');
  const tvView = get('tvView');
  let tv;
  function syncDisplayMode() {
    tv = new URLSearchParams(location.search).get('display') === 'tv';
    document.documentElement.classList.toggle('tv', tv);
    (tv ? tvView : standardView).setAttribute('aria-current', 'true');
    (tv ? standardView : tvView).removeAttribute('aria-current');
  }
  // These layouts share the same player. Keep it mounted, and let the
  // separate, script-free Watch page and modified link clicks navigate normally.
  for (const link of [standardView, tvView]) {
    link.addEventListener('click', event => {
      if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      if (link.hasAttribute('aria-current')) return;
      const url = new URL(location.href);
      if (link === tvView) url.searchParams.set('display', 'tv');
      else url.searchParams.delete('display');
      history.pushState(null, '', url);
      syncDisplayMode();
    });
  }
  window.addEventListener('popstate', syncDisplayMode);
  syncDisplayMode();

  // Spatial focus for TV remotes; standard Tab/Enter and touch still work.
  document.addEventListener('keydown', event => {
    if (!tv || !['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(event.key) ||
      document.activeElement?.matches('input:not([type="checkbox"]),textarea,select')) return;
    const current = document.activeElement?.getBoundingClientRect();
    const items = [...document.querySelectorAll('a,button,input,[tabindex="0"]')].filter(el => !el.disabled && el.getClientRects().length);
    if (!items.length) return;
    const x = current ? current.left + current.width / 2 : 0, y = current ? current.top + current.height / 2 : 0;
    const horizontal = /Left|Right/.test(event.key), sign = /Right|Down/.test(event.key) ? 1 : -1;
    const candidates = items.map(el => {
      const r = el.getBoundingClientRect(), dx = r.left + r.width/2 - x, dy = r.top + r.height/2 - y;
      const forward = (horizontal ? dx : dy) * sign;
      return {el, forward, distance: Math.abs(horizontal ? dy : dx) * 3 + Math.abs(forward)};
    }).filter(v => v.forward > 1).sort((a,b) => a.distance - b.distance);
    if (candidates[0]) { event.preventDefault(); event.stopImmediatePropagation(); candidates[0].el.focus(); }
  }, true);
})();
