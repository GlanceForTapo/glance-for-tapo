'use strict';
// Named, local icons. Only these fixed paths are used in HTML templates.
(() => {
  const paths = {
    camera: 'M3 6h12v12H3z M15 10l6-3v10l-6-3',
    grid: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
    layout: 'M3 4h18v16H3z M12 4v16 M3 12h18',
    pip: 'M9 20H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v3 M12 12h9v8h-9z M6.5 7.5l3 3 M7 10.5h2.5V8',
    focus: 'M8 4H4v4 M16 4h4v4 M20 16v4h-4 M8 20H4v-4 M9 12h6 M12 9v6',
    fullscreen: 'M3 9V3h6 M15 3h6v6 M21 15v6h-6 M9 21H3v-6',
    star: 'M12 2.75l2.85 5.83 6.4.92-4.62 4.53 1.1 6.39L12 17.41l-5.73 3.01 1.1-6.39L2.75 9.5l6.4-.92z',
    volume: 'M3 9h4l5-4v14l-5-4H3z M16 8a6 6 0 0 1 0 8 M19 5a10 10 0 0 1 0 14',
    mute: 'M3 9h4l5-4v14l-5-4H3z M16 10l5 5m0-5-5 5',
    mic: 'M12 14a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v5a3 3 0 0 0 3 3z M6 11a6 6 0 0 0 12 0 M12 18v3',
    snapshot:
      'M5 7h2.5l2-3h5l2 3H19a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2z M16 13a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
    record: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
    search: 'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0 M16 16l5 5',
    zoom: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0 M15 15l6 6 M7 10h6 M10 7v6',
    rotate: 'M3.5 10a8.6 8.6 0 1 1 2 8 M3.5 4v6h6',
    move: 'M3 12h18 M12 3v18 M9 6l3-3 3 3 M9 18l3 3 3-3 M6 9l-3 3 3 3 M18 9l3 3-3 3',
    settings:
      'M9.7 3h4.6l.6 2.25 2.55 1.47 2.3-.55 2.1 3.65-1.65 1.75v2.28l1.4 1.6-2.1 3.6-2.35-.62-2.3 1.33-.65 2.04H9.8l-.65-2.04-2.3-1.33-2.35.62-2.1-3.6 1.4-1.6v-2.28L2.15 9.82l2.1-3.65 2.3.55L9.1 5.25z M15.5 12.35a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0',
    detection: 'M2 12h5l3.5-9 4 18 3-9H22',
    bell: 'M4 17c1-1 2-2.5 2-7a6 6 0 1 1 12 0c0 4.5 1 6 2 7z M10 20a2.4 2.4 0 0 0 4 0',
    library: 'M3 8h18v12H3z M6 4h12 M10 11.5l4.75 2.5L10 16.5z',
    download: 'M12 3v12 M7 10l5 5 5-5 M4 16v4h16v-4',
    trash: 'M3 6h18 M9 6V3h6v3 M6 6l1 15h10l1-15 M10 10v7 M14 10v7',
    share: 'M12 15V3 M7 8l5-5 5 5 M6 11H4v10h16V11h-2',
    lock: 'M5 10h14v11H5z M8 10V7a4 4 0 1 1 8 0v3 M12 14v3',
    plus: 'M5 12h14M12 5v14',
    minus: 'M5 12h14',
    user: 'M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0 M4 21v-1a5 5 0 0 1 5-5h6a5 5 0 0 1 5 5v1',
    refresh: 'M3.5 11a8.5 8.5 0 0 1 15-4L21 10m0-6v6h-6 M20.5 13a8.5 8.5 0 0 1-15 4L3 14m0 6v-6h6',
    book: 'M12 6Q8 3 2 5v14q6-2 10 1 4-3 10-1V5q-6-2-10 1v14',
    eye: 'M2 12s3.25-7 10-7 10 7 10 7-3.25 7-10 7S2 12 2 12z M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
    eyeOff: 'M3 3l18 18 M10 5q8-1 12 7l-3 4 M6 7q-3 2-4 5 5 9 14 6 M10 10a3 3 0 0 0 4 4',
    arrow: 'M4 12h16m-6-6 6 6-6 6',
    back: 'M20 12H4m6-6-6 6 6 6',
    down: 'M6 9l6 6 6-6',
    sliders: 'M3 7h3m6 0h9M3 17h9m6 0h3 M12 7a3 3 0 1 1-6 0 3 3 0 1 1 6 0 M18 17a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
    close: 'M6 6l12 12M6 18 18 6',
    stop: 'M6 6h12v12H6z',
    check: 'M4 12l5 5L20 6',
    mail: 'M3 5h18v14H3z M3 6l9 7 9-7',
    play: 'M6 3l14 9-14 9z',
    logout: 'M10 4H4v16h6 M9 12h12m-5-5 5 5-5 5',
    clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M12 7v5l3 2',
    monitor: 'M3 4h18v13H3z M12 17v3 M8 20h8',
    tv: 'M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z M7 18l-2 3m12-3 2 3',
    watch: 'M9 5h6a4 4 0 0 1 4 4v6a4 4 0 0 1-4 4H9a4 4 0 0 1-4-4V9a4 4 0 0 1 4-4z M8 5l1-3h6l1 3 M8 19l1 3h6l1-3 M12 9v3l2 1',
  };
  window.glanceIcon = (name) =>
    '<svg class="glyph" width="18" height="18" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="' +
    (paths[name] || paths.camera) +
    '"/></svg>';
  for (const node of document.querySelectorAll('[data-icon]'))
    node.insertAdjacentHTML('afterbegin', window.glanceIcon(node.dataset.icon));
})();
