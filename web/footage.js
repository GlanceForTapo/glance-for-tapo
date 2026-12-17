'use strict';
// Captures are explicit. A session owns its own storage handle, requests and blob URLs.
(() => {
  const MiB = 1024 * 1024,
    MAX_BYTES = 128 * MiB,
    MAX_COUNT = 250,
    MAX_ITEM = 24 * MiB;
  const full = 'Library is full. Delete older items to make space.';
  const unavailable = 'Local storage is unavailable. Allow site data in this browser and try again.';
  const two = (n) => String(n).padStart(2, '0');
  const day = (at) => {
    const d = new Date(at);
    return [d.getFullYear(), two(d.getMonth() + 1), two(d.getDate())].join('-');
  };
  const size = (n) => (n < 1024 * 1024 ? Math.ceil(n / 1024) + ' KB' : (n / MiB).toFixed(1) + ' MB');
  const seconds = (n) => (Number.isFinite(n) && n > 0 ? Math.round(n) : 0);
  const duration = (n) => Math.floor(n / 60) + ':' + two(n % 60);
  function describe(blob, name, title, clip) {
    const type = String(blob?.type || '')
      .split(';')[0]
      .trim()
      .toLowerCase();
    if (
      !blob?.size ||
      !Number.isSafeInteger(blob.size) ||
      blob.size < 1 ||
      !(clip ? ['video/mp4', 'video/webm'] : ['image/jpeg', 'image/png']).includes(type)
    )
      throw Error('This file cannot be saved to Library.');
    if (blob.size > MAX_ITEM) throw Error('Library accepts files up to 24 MB each.');
    const ext = type === 'image/jpeg' ? 'jpg' : type.split('/')[1];
    const stem = String(name || '')
      .replace(/\.[^.]+$/, '')
      .replace(/[^a-zA-Z0-9_-]+/g, '-')
      .slice(0, 74);
    const label =
      String(title || '')
        .replace(/[\x00-\x1f\x7f]/g, ' ')
        .trim()
        .slice(0, 64) || 'Camera';
    return {
      name: (stem || 'Glance') + '.' + ext,
      title: label,
      type,
      clip: !!clip,
      bytes: blob.size,
      at: Date.now(),
      favorite: false,
    };
  }
  function space(rows, item) {
    const used = rows.reduce((sum, r) => sum + r.bytes + (r.thumbnail?.byteLength || 0), 0);
    if (
      item &&
      (rows.length >= MAX_COUNT || used + item.bytes + (item.thumbnail?.byteLength || 0) > MAX_BYTES)
    )
      throw Error(full);
    return used;
  }
  function filtered(rows, kind, date, camera = '') {
    return rows.filter(
      (r) =>
        (!date || day(r.at) === date) &&
        (!camera || r.title === camera) &&
        (kind === 'all' ||
          (kind === 'photos' && !r.clip) ||
          (kind === 'videos' && r.clip) ||
          (kind === 'favorites' && r.favorite))
    );
  }
  function database(storeName) {
    return new Promise((resolve, reject) => {
      let opening,
        blocked = false;
      try {
        opening = window.indexedDB.open(storeName, 1);
      } catch {
        reject(Error(unavailable));
        return;
      }
      opening.onupgradeneeded = () => {
        const db = opening.result;
        db.createObjectStore('items', { keyPath: 'id', autoIncrement: true });
        db.createObjectStore('files');
      };
      opening.onsuccess = () => {
        const db = opening.result;
        if (blocked) {
          db.close();
          return;
        }
        db.onversionchange = () => db.close();
        resolve(db);
      };
      opening.onblocked = () => {
        blocked = true;
        reject(Error('Close other Glance for Tapo windows and try again.'));
      };
      opening.onerror = () => reject(Error(unavailable));
    });
  }
  // Keep preview generation best effort. A blocked video decode must not
  // prevent saving the original. The preview is never fetched remotely.
  function makePreview(blob, clip, signal) {
    return new Promise((resolve) => {
      const media = document.createElement(clip ? 'video' : 'img');
      let url,
        finished = false;
      const cancel = () => finish();
      const timer = setTimeout(cancel, 2500);
      signal.addEventListener('abort', cancel, { once: true });
      function finish(thumbnail) {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
        media.onerror = media.onload = media.onloadeddata = null;
        const length = clip ? seconds(media.duration) : 0;
        media.removeAttribute('src');
        if (clip) media.load();
        if (url) URL.revokeObjectURL(url);
        resolve({ length, thumbnail });
      }
      function render() {
        if (finished) return;
        try {
          const w = media.videoWidth || media.naturalWidth,
            h = media.videoHeight || media.naturalHeight;
          if (!w || !h) return finish();
          const canvas = document.createElement('canvas');
          canvas.width = 288;
          canvas.height = 162;
          const ratio = Math.max(288 / w, 162 / h);
          canvas
            .getContext('2d')
            .drawImage(media, (288 - ratio * w) / 2, (162 - ratio * h) / 2, w * ratio, h * ratio);
          canvas.toBlob(
            async (thumb) => {
              try {
                finish(thumb?.size <= 49152 ? await thumb.arrayBuffer() : undefined);
              } catch {
                finish();
              }
            },
            'image/jpeg',
            0.75
          );
        } catch {
          finish();
        }
      }
      try {
        media.onerror = () => finish();
        if (clip) {
          media.muted = true;
          media.playsInline = true;
          media.preload = 'auto';
          media.onloadeddata = render;
        } else media.onload = render;
        url = URL.createObjectURL(blob);
        media.src = url;
      } catch {
        finish();
      }
    });
  }
  const limit = 20 * 1024 * 1024,
    recordingLimit = 60000;
  function record(player, { elapsed, finish, failed }) {
    const Recorder = window.MediaRecorder;
    const started = Date.now();
    let parts = [],
      bytes = 0,
      stopped = false,
      canceled = false,
      released = false;
    let stream, captured, recorder, pump, clock, timeout;
    function release() {
      if (released) return;
      released = true;
      clearInterval(pump);
      clearInterval(clock);
      clearTimeout(timeout);
      for (const track of (captured || stream)?.getTracks() || []) track.stop();
    }
    function stop(discard = false) {
      if (discard) {
        canceled = true;
        parts = [];
      }
      if (stopped) return;
      stopped = true;
      if (recorder && recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          error();
        }
      }
      release();
    }
    function error() {
      if (canceled) return;
      stop(true);
      failed();
    }
    try {
      if (!Recorder || !player.videoWidth || !player.videoHeight || player.paused) throw Error();
      // Only copy a video track. A muted preview must never record private audio.
      if (player.captureStream && window.MediaStream) {
        try {
          captured = player.captureStream();
          const track = captured.getVideoTracks()[0];
          if (track && track.readyState === 'live' && !track.muted) stream = new window.MediaStream([track]);
        } catch {}
        if (!stream) {
          for (const track of captured?.getTracks() || []) track.stop();
          captured = null;
        }
      }
      if (!stream) {
        // iOS Safari may support canvas capture without media element capture.
        const canvas = document.createElement('canvas');
        canvas.width = Math.min(player.videoWidth, 1280);
        canvas.height = Math.max(
          2,
          2 * Math.round((canvas.width * player.videoHeight) / player.videoWidth / 2)
        );
        const cx = canvas.getContext('2d', { alpha: false });
        const draw = () => cx.drawImage(player, 0, 0, canvas.width, canvas.height);
        draw();
        stream = canvas.captureStream(15);
        pump = setInterval(() => {
          try {
            if (player.readyState >= 2) draw();
          } catch {
            error();
          }
        }, 1000 / 15);
      }
      const mimeType = ['video/mp4', 'video/webm;codecs=vp8', 'video/webm'].find((type) =>
        Recorder.isTypeSupported?.(type)
      );
      const options = { videoBitsPerSecond: 1700000 };
      if (mimeType) options.mimeType = mimeType;
      recorder = new Recorder(stream, options);
      recorder.ondataavailable = (e) => {
        if (canceled || !e.data?.size) return;
        bytes += e.data.size;
        if (bytes > limit + 4 * 1024 * 1024) return error();
        parts.push(e.data);
        if (bytes >= limit) stop();
      };
      recorder.onerror = error;
      recorder.onstop = () => {
        stopped = true;
        release();
        if (canceled) return;
        const type = recorder.mimeType || parts[0]?.type || mimeType;
        if (!parts.length || !/^video\/(?:mp4|webm)(?:;|$)/i.test(type)) return error();
        const file = new Blob(parts, { type });
        parts = [];
        finish(file);
      };
      recorder.start(1000);
      if (elapsed) clock = setInterval(() => elapsed(Math.floor((Date.now() - started) / 1000)), 500);
      timeout = setTimeout(() => stop(), recordingLimit);
      return { stop };
    } catch {
      stop(true);
      throw Error('This browser could not record the video.');
    }
  }
  function storage(key, signal) {
    if (!key || /[@\/\s]/.test(key)) throw Error('Sign in again to open Library.');
    // Capture this key once so an async save can never write into the next session.
    const name = 'glance-library-v1-' + key;
    async function run(mode, operation) {
      signal.throwIfAborted();
      const db = await database(name);
      let tx;
      const cancel = () => {
        try {
          tx.abort();
        } catch {}
      };
      try {
        signal.throwIfAborted();
        return await new Promise((resolve, reject) => {
          let result, reason;
          try {
            tx = db.transaction(['items', 'files'], mode);
          } catch {
            reject(Error(unavailable));
            return;
          }
          signal.addEventListener('abort', cancel, { once: true });
          tx.oncomplete = () => resolve(result);
          tx.onabort = () =>
            reject(reason || Error(tx.error?.name === 'QuotaExceededError' ? full : unavailable));
          const abort = (e) => {
            reason = e;
            cancel();
          };
          const next = (rq, fn) => {
            rq.onsuccess = () => {
              try {
                fn(rq.result);
              } catch (e) {
                abort(e);
              }
            };
          };
          try {
            operation(tx.objectStore('items'), tx.objectStore('files'), next, (value) => {
              result = value;
            });
          } catch (e) {
            abort(e);
          }
        });
      } finally {
        signal.removeEventListener('abort', cancel);
        db.close();
      }
    }
    const list = () =>
      run('readonly', (items, files, next, done) =>
        next(items.getAll(), (rows) => done(rows.sort((a, b) => b.at - a.at || b.id - a.id)))
      );
    const content = (id) => run('readonly', (items, files, next, done) => next(files.get(id), done));
    const change = (ids, action) =>
      run('readwrite', (items, files, next) => {
        for (const id of ids) {
          if (action === 'delete') {
            items.delete(id);
            files.delete(id);
          } else
            next(items.get(id), (item) => {
              if (item) {
                item.favorite = action === 'favorite';
                items.put(item);
              }
            });
        }
      });
    async function save(blob, name, title, clip, at = Date.now()) {
      signal.throwIfAborted();
      const info = describe(blob, name, title, clip);
      info.at = at;
      const bytes = await blob.arrayBuffer();
      if (bytes.byteLength !== info.bytes) throw Error('This file is incomplete.');
      signal.throwIfAborted();
      Object.assign(info, await makePreview(blob, clip, signal));
      // Capacity checks and both writes are atomic, even across tabs.
      return run('readwrite', (items, files, next, done) =>
        next(items.getAll(), (rows) => {
          space(rows, info);
          next(items.add(info), (key) => {
            files.add(bytes, key);
            done(key);
          });
        })
      );
    }
    return { list, content, change, save };
  }

  // STORE mode avoids re-compressing video and produces one user-initiated download.
  // The library's byte and item caps keep the archive well below ZIP32 limits.
  const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
    for (let i = 0; i < 8; i++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0);
    return n;
  });
  async function archive(items, read) {
    const body = [],
      directory = [];
    let offset = 0,
      dirSize = 0;
    for (const item of items) {
      const bytes = await read(item.id);
      if (!bytes || bytes.byteLength !== item.bytes)
        throw Error('A file is missing. Reopen Library and try again.');
      const name = new TextEncoder().encode(item.id + '-' + item.name.replace(/[^\w.-]/g, '-'));
      const data = new Uint8Array(bytes);
      let crc = 0xffffffff;
      for (let i = 0; i < data.length; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ data[i]) & 255];
      const time = new Date(item.at);
      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true);
      local.setUint16(4, 20, true);
      local.setUint16(
        10,
        (time.getHours() << 11) | (time.getMinutes() << 5) | (time.getSeconds() >> 1),
        true
      );
      local.setUint16(
        12,
        ((time.getFullYear() - 1980) << 9) | ((time.getMonth() + 1) << 5) | time.getDate(),
        true
      );
      local.setUint32(14, ~crc, true);
      local.setUint32(18, data.length, true);
      local.setUint32(22, data.length, true);
      local.setUint16(26, name.length, true);
      const header = new DataView(new ArrayBuffer(46));
      header.setUint32(0, 0x02014b50, true);
      header.setUint16(4, 20, true);
      new Uint8Array(header.buffer, 6, 26).set(new Uint8Array(local.buffer, 4));
      header.setUint32(42, offset, true);
      body.push(local, name, new Blob([data]));
      directory.push(header, name);
      offset += 30 + name.length + data.length;
      dirSize += 46 + name.length;
    }
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, items.length, true);
    end.setUint16(10, items.length, true);
    end.setUint32(12, dirSize, true);
    end.setUint32(16, offset, true);
    return new Blob([...body, ...directory, end], { type: 'application/zip' });
  }

  function snapshot(video) {
    if (video.readyState < 2 || !video.videoWidth || !video.videoHeight)
      throw Error('Wait for a live frame before taking a snapshot.');
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d').drawImage(video, 0, 0);
    return new Promise((resolve, reject) =>
      canvas.toBlob(
        (blob) => {
          if (blob) resolve(blob);
          else reject(Error('Could not capture this frame.'));
        },
        'image/jpeg',
        0.94
      )
    );
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { space, filtered, day, describe, duration, storage, record, archive, snapshot };
    return;
  }
  const root = document.getElementById('libraryRoot');
  if (!root) return;
  const el = (id) => document.getElementById('lib' + id);
  const toast = (message) => window.Glance.toast(message);
  const icon = window.Glance.icon;
  const recordings = new Map();
  let session = null;
  const changed = () => window.dispatchEvent(new CustomEvent('glance:recording'));
  async function capture(label, cam, getBlob, at = Date.now()) {
    const owner = session;
    if (!owner) {
      toast('Sign in again to save footage.');
      return false;
    }
    try {
      const blob = await getBlob(owner.controller.signal);
      if (owner !== session) return false;
      const filename = 'Glance-' + label + '-' + new Date(at).toISOString().slice(0, 19).replace(/:/g, '-');
      await owner.store.save(blob, filename, cam.name, label !== 'Snapshot', at);
      if (owner !== session) return false;
      toast(label + ' saved to Library.');
      if (open) refresh();
      return true;
    } catch (e) {
      if (owner === session) toast(e.name === 'Error' ? e.message : label + ' could not be saved.');
      return false;
    }
  }
  function toggleRecording(video, cam) {
    const previous = recordings.get(cam.id);
    if (previous) {
      previous.stop();
      return;
    }
    if (!session) return toast('Sign in again to record.');
    const at = Date.now();
    function done() {
      recordings.delete(cam.id);
      changed();
    }
    try {
      const { stop } = record(video, {
        failed() {
          done();
          toast('Recording failed. Check that the video is playing and try again.');
        },
        finish(blob) {
          done();
          capture('Recording', cam, () => blob, at);
        },
      });
      recordings.set(cam.id, { stop, version: cam.version });
      changed();
      toast('Recording video only. Stops after 60 seconds.');
    } catch (e) {
      toast(e.message);
    }
  }
  window.Footage = Object.freeze({
    snapshot: (video, cam) => capture('Snapshot', cam, () => snapshot(video)),
    record: toggleRecording,
    isRecording: (cam) => recordings.has(cam.id),
    clear,
  });

  root.innerHTML = `
    <div id="libTools" class="lib-row" hidden>
      <div id="libKinds" role="group" aria-label="Media type">
        <button data-kind="all" aria-pressed="true">All</button>
        <button data-kind="photos">Snapshots</button>
        <button data-kind="videos">Videos</button>
        <button data-kind="favorites">Favorites</button>
      </div>
      <select id="libCamera" aria-label="Filter by camera"></select>
      <input type="date" id="libDate" aria-label="Filter by date">
      <button id="libReset" hidden>All dates</button>
      <button id="libSelect">Select</button>
    </div>
    <div id="libBulk" class="lib-row" hidden>
      <button id="libAll">Select all</button>
      <span id="libCount" role="status"></span>
      <button id="libExport">Download</button>
      <button id="libDelete">Delete</button>
      <button id="libCancel">Cancel</button>
    </div>
    <div id="libEmpty" class="empty" hidden>
      <div class="emptyGraphic">${icon('library')}</div>
      <h2 id="libHeading"></h2>
      <p id="libMessage" role="status"></p>
      <button id="libAction" class="primary"></button>
    </div>
    <div id="libList"></div>
    <p id="libStorage" hidden></p>
    <dialog id="libPreview" aria-labelledby="libTitle">
      <div class="lib-row lib-head">
        <div><h2 id="libTitle"></h2><p id="libInfo"></p></div>
        <div class="lib-row" id="libBrowse" hidden>
          <button id="libPrevious" aria-label="Previous capture" title="Previous capture (←)">${icon('back')}</button>
          <button id="libNext" aria-label="Next capture" title="Next capture (→)">${icon('arrow')}</button>
        </div>
        <button class="icon" id="libClose" aria-label="Close preview" title="Close preview (Esc)">${icon('close')}</button>
      </div>
      <video controls playsinline muted hidden></video>
      <img alt="Camera snapshot" hidden>
      <div class="lib-row" id="libTransport" hidden>
        <button id="libBack" aria-label="Back 10 seconds">−10s</button>
        <button id="libForward" aria-label="Forward 10 seconds">+10s</button>
        <select id="libSpeed" aria-label="Playback speed">
          <option value=".5">0.5×</option>
          <option value="1" selected>1×</option>
          <option value="1.5">1.5×</option>
          <option value="2">2×</option>
          <option value="4">4×</option>
        </select>
      </div>
      <p id="libStatus" role="status"></p>
      <div class="lib-row" id="libActions">
        <button id="libStar" hidden>${icon('star')}<span>Favorite</span></button>
        <button id="libRemove" aria-label="Delete capture" title="Delete capture" hidden>${icon('trash')}</button>
        <a id="libSave" class="primary" hidden>Download</a>
      </div>
      <div id="libConfirm" class="decisionActions" role="group" aria-labelledby="libQuestion" hidden>
        <span id="libQuestion">Permanently delete this capture from this browser?</span>
        <button id="libKeep">Cancel</button>
        <button id="libErase" class="destructive">Delete</button>
      </div>
    </dialog>`;

  const dialog = el('Preview'),
    movie = dialog.querySelector('video'),
    photo = dialog.querySelector('img');
  const selected = new Set(),
    thumbs = [];
  let rows = [],
    shown = [],
    kind = 'all',
    selecting = false,
    open = false;
  let listTicket = 0,
    previewTicket = 0,
    previewURL = '',
    currentItem;
  const text = (tag, value, cls) => {
    const node = document.createElement(tag);
    node.textContent = value;
    if (cls) node.className = cls;
    return node;
  };
  function clearList() {
    el('List').replaceChildren();
    for (const url of thumbs) URL.revokeObjectURL(url);
    thumbs.length = 0;
  }
  function confirmDelete(visible) {
    el('Confirm').hidden = !visible;
    el('Actions').hidden = visible;
    updateBrowse();
    if (visible) {
      movie.pause();
      el('Keep').focus();
    }
  }
  el('Keep').onclick = () => {
    confirmDelete(false);
    el('Remove').focus();
  };
  dialog.oncancel = (event) => {
    if (el('Confirm').hidden) return;
    event.preventDefault();
    el('Keep').click();
  };
  el('Erase').onclick = () => {
    if (!el('Confirm').hidden && currentItem && dialog.open) remove([currentItem], true);
  };
  function releasePreview() {
    previewTicket++;
    confirmDelete(false);
    movie.onerror = photo.onerror = null;
    movie.pause();
    movie.removeAttribute('src');
    photo.removeAttribute('src');
    movie.load();
    movie.hidden = photo.hidden = el('Transport').hidden = true;
    currentItem = null;
    el('Browse').hidden = true;
    el('Remove').hidden = el('Star').hidden = el('Save').hidden = true;
    el('Star').onclick = el('Remove').onclick = null;
    el('Save').removeAttribute('href');
    el('Save').removeAttribute('download');
    el('Info').textContent = el('Title').textContent = el('Status').textContent = '';
    el('Title').removeAttribute('title');
    if (previewURL) URL.revokeObjectURL(previewURL);
    previewURL = '';
  }
  function closePreview() {
    if (dialog.open) dialog.close();
    releasePreview();
  }
  el('Close').onclick = () => dialog.close();
  dialog.onclose = () => {
    if (dialog.open) return;
    if (currentItem && open && !selecting) {
      const target = el('List').querySelector('[data-id="' + currentItem.id + '"]');
      (target || el('List').querySelector('button') || el('Action')).focus();
    }
    releasePreview();
  };
  function updateBrowse() {
    const index = shown.findIndex((item) => item.id === currentItem?.id);
    el('Browse').hidden = !el('Confirm').hidden || selecting || index < 0 || shown.length < 2;
    el('Previous').disabled = index <= 0;
    el('Next').disabled = index >= shown.length - 1;
  }
  function browse(step) {
    if (el('Browse').hidden) return;
    const index = shown.findIndex((item) => item.id === currentItem?.id);
    const next = shown[index + step];
    if (index < 0 || !next) return;
    releasePreview();
    preview([next]);
    if (el('Previous').disabled || el('Next').disabled)
      el(step > 0 ? 'Previous' : 'Next').focus({ preventScroll: true });
  }
  el('Previous').onclick = () => browse(-1);
  el('Next').onclick = () => browse(1);
  dialog.addEventListener('keydown', (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.target.closest('video, select')) return;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      browse(event.key === 'ArrowLeft' ? -1 : 1);
    }
  });
  function skip(delta) {
    const limit = Number.isFinite(movie.duration) ? movie.duration : Infinity;
    movie.currentTime = Math.max(0, Math.min(movie.currentTime + delta, limit));
  }
  el('Back').onclick = () => skip(-10);
  el('Forward').onclick = () => skip(10);
  el('Speed').onchange = (event) => {
    movie.playbackRate = Number(event.target.value);
  };

  async function preview(items) {
    const owner = session;
    const ticket = ++previewTicket;
    const single = items.length === 1 ? items[0] : null;
    currentItem = single;
    updateBrowse();
    const current = () => session === owner && ticket === previewTicket && dialog.open;
    el('Title').textContent = single ? single.title : 'Download ' + items.length + ' items';
    el('Title').title = el('Title').textContent;
    el('Info').textContent = single
      ? new Date(single.at).toLocaleString() + ' · ' + size(single.bytes)
      : 'Original files in one ZIP archive.';
    el('Status').textContent = single ? 'Opening…' : 'Preparing download…';
    if (!dialog.open) {
      dialog.showModal();
      el('Close').focus({ preventScroll: true });
    }
    dialog.scrollTop = 0;
    try {
      const bytes = async (id) => {
        if (!current()) throw Error('Canceled');
        return owner.store.content(id);
      };
      let blob;
      if (single) {
        const data = await bytes(single.id);
        if (data?.byteLength !== single.bytes) throw Error('File missing');
        blob = new Blob([data], { type: single.type });
      } else blob = await archive(items, bytes);
      if (!current()) return;
      previewURL = URL.createObjectURL(blob);
      const link = el('Save');
      link.download = single ? single.name : 'Glance-' + day(Date.now()) + '.zip';
      link.href = previewURL;
      link.textContent = single ? 'Download' : 'Download ZIP';
      link.hidden = false;
      el('Status').textContent = '';
      if (!single) return;
      const media = single.clip ? movie : photo;
      if (single.clip) {
        movie.muted = true;
        movie.playbackRate = 1;
        el('Speed').value = '1';
        el('Transport').hidden = false;
      }
      media.onerror = () => {
        if (!current()) return;
        el('Status').textContent = 'Preview unavailable. Download the original file to open it.';
        media.hidden = el('Transport').hidden = true;
      };
      media.hidden = false;
      media.src = previewURL;
      window.GlanceMotion?.reveal(media, 'fade');
      if (single.clip) movie.play().catch(() => {});
      el('Remove').hidden = el('Star').hidden = false;
      el('Remove').onclick = () => confirmDelete(true);
      const star = el('Star');
      function updateStar() {
        star.disabled = false;
        star.setAttribute('aria-pressed', String(!!single.favorite));
        star.title = single.favorite ? 'Remove from favorites' : 'Add to favorites';
      }
      updateStar();
      star.onclick = async () => {
        star.disabled = true;
        el('Status').textContent = '';
        try {
          await owner.store.change([single.id], single.favorite ? 'unfavorite' : 'favorite');
          if (session !== owner) return;
          single.favorite = !single.favorite;
          if (open) await refresh();
        } catch {
          if (current()) el('Status').textContent = 'Couldn’t update favorites. Try again.';
        } finally {
          if (current()) updateStar();
        }
      };
    } catch {
      if (current())
        el('Status').textContent = 'Could not load the original files. Reopen Library and try again.';
    }
  }

  function selection() {
    el('Count').textContent = selected.size + ' selected';
    el('All').textContent = selected.size === shown.length ? 'Clear selection' : 'Select all';
    el('Export').disabled = el('Delete').disabled = !selected.size;
    for (const tile of el('List').querySelectorAll('button')) {
      if (selecting) tile.setAttribute('aria-pressed', String(selected.has(Number(tile.dataset.id))));
      else tile.removeAttribute('aria-pressed');
    }
  }
  function tile(item) {
    const button = text('button', '', 'lib-tile');
    button.dataset.id = String(item.id);
    const frame = text('span', '', 'lib-frame');
    if (item.thumbnail) {
      const img = document.createElement('img');
      img.alt = '';
      img.loading = 'lazy';
      img.src = URL.createObjectURL(new Blob([item.thumbnail], { type: 'image/jpeg' }));
      thumbs.push(img.src);
      frame.append(img);
    }
    const label = item.clip ? (item.length ? 'Video · ' + duration(item.length) : 'Video') : 'Snapshot';
    frame.append(text('span', label, 'lib-type'));
    if (item.favorite) {
      const star = text('span', '', 'lib-favorite');
      star.innerHTML = icon('star');
      star.setAttribute('role', 'img');
      star.setAttribute('aria-label', 'Favorite');
      frame.append(star);
    }
    const meta = text('span', '', 'lib-caption');
    const date = new Date(item.at);
    const time = text('time', date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }));
    time.dateTime = date.toISOString();
    meta.append(text('strong', item.title), time);
    button.append(frame, meta);
    button.onclick = () => {
      if (!selecting) return preview([item]);
      if (selected.has(item.id)) selected.delete(item.id);
      else selected.add(item.id);
      selection();
    };
    return button;
  }
  function empty(title, message, action, label) {
    el('Heading').textContent = title;
    el('Message').textContent = message;
    el('Action').textContent = label;
    el('Action').onclick = action;
    el('Empty').hidden = false;
  }
  function render() {
    clearList();
    const filterDate = el('Date').value;
    shown = filtered(rows, kind, filterDate, el('Camera').value);
    const visible = new Set(shown.map((row) => row.id));
    for (const id of selected) if (!visible.has(id)) selected.delete(id);
    if (!shown.length) selecting = false;
    el('Bulk').hidden = !selecting;
    el('Tools').hidden = selecting || !rows.length;
    el('Select').disabled = !shown.length;
    el('Reset').hidden = !filterDate;
    el('Empty').hidden = !!shown.length;
    for (const button of el('Kinds').querySelectorAll('button')) {
      button.setAttribute('aria-pressed', String(kind === button.dataset.kind));
    }
    if (!rows.length) {
      empty(
        'No saved footage',
        'Open a camera in Fleet and choose Snapshot or Record. Your captures stay in this browser.',
        () => {
          window.Fleet?.showAll();
          location.hash = '#fleet';
        },
        'Open Fleet'
      );
    } else if (!shown.length) {
      empty(
        'No matching captures',
        'Try another camera, date or media type.',
        () => {
          kind = 'all';
          el('Date').value = '';
          el('Camera').value = '';
          applyFilters();
          el('Kinds').firstElementChild.focus();
        },
        'Clear filters'
      );
    }
    let date, group;
    for (const item of shown) {
      const d = day(item.at);
      if (date !== d) {
        date = d;
        const heading =
          d === day(Date.now())
            ? 'Today'
            : new Date(item.at).toLocaleDateString(undefined, { dateStyle: 'medium' });
        group = text('div', '', 'lib-grid');
        el('List').append(text('h2', heading), group);
      }
      group.append(tile(item));
    }
    selection();
    updateBrowse();
    el('Storage').hidden = !rows.length;
    const warning = 'Download important files before clearing site data.';
    el('Storage').textContent =
      size(space(rows)) + ' of 128 MB · ' + rows.length + ' of 250 items in this browser. ' + warning;
  }
  async function refresh() {
    const ticket = ++listTicket;
    try {
      const result = await session.store.list();
      if (!open || ticket !== listTicket) return;
      rows = result;
      const picker = el('Camera');
      const previous = picker.value;
      const cameras = [...new Set(rows.map((row) => row.title))].sort((a, b) => a.localeCompare(b));
      picker.replaceChildren(text('option', 'All cameras'));
      picker.firstChild.value = '';
      for (const name of cameras) {
        const option = text('option', name);
        option.value = name;
        picker.append(option);
      }
      picker.hidden = cameras.length <= 1;
      picker.value = cameras.includes(previous) && !picker.hidden ? previous : '';
      render();
    } catch {
      if (!open || ticket !== listTicket) return;
      rows = [];
      render();
      empty('Library unavailable', unavailable, refresh, 'Retry');
    }
  }
  async function remove(items, confirmed = false) {
    if (!items.length) return;
    const owner = session;
    const count = items.length === 1 ? '1 capture' : items.length + ' captures';
    if (
      !confirmed &&
      !(await window.Glance.confirmAction({
        title: 'Delete ' + count + '?',
        message: 'This permanently removes the selected footage from this browser.',
        action: 'Delete',
      }))
    )
      return;
    if (session !== owner || !open) return;
    const index = shown.indexOf(items[0]);
    closePreview();
    try {
      await owner.store.change(
        items.map((item) => item.id),
        'delete'
      );
      if (session === owner && open) {
        selecting = false;
        selected.clear();
        await refresh();
        if (session !== owner || !open || dialog.open) return;
        const tiles = el('List').querySelectorAll('button');
        (tiles[Math.min(index, tiles.length - 1)] || el('Action')).focus();
      }
    } catch {
      if (session === owner) toast('Library could not update those items. Try again.');
    }
  }
  function applyFilters() {
    render();
    window.GlanceMotion?.reveal(shown.length ? el('List') : el('Empty'), 'fade');
  }
  el('Camera').onchange = el('Date').onchange = applyFilters;
  el('Reset').onclick = () => {
    el('Date').value = '';
    applyFilters();
    el('Date').focus();
  };
  for (const button of el('Kinds').querySelectorAll('button')) {
    button.onclick = () => {
      kind = button.dataset.kind;
      applyFilters();
    };
  }
  function setSelecting(enabled) {
    selecting = enabled;
    selected.clear();
    el('Tools').hidden = enabled;
    el('Bulk').hidden = !enabled;
    selection();
    window.GlanceMotion?.reveal(el(enabled ? 'Bulk' : 'Tools'), 'fade');
    el(enabled ? 'All' : 'Select').focus();
  }
  el('Select').onclick = () => setSelecting(true);
  el('Cancel').onclick = () => setSelecting(false);
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && open && selecting && !document.querySelector('dialog[open]'))
      setSelecting(false);
  });
  el('All').onclick = () => {
    if (selected.size === shown.length) selected.clear();
    else for (const row of shown) selected.add(row.id);
    selection();
  };
  const chosen = () => shown.filter((item) => selected.has(item.id));
  el('Export').onclick = () => preview(chosen());
  el('Delete').onclick = () => remove(chosen());

  function closePage() {
    open = false;
    listTicket++;
    closePreview();
    clearList();
    selected.clear();
    rows = shown = [];
    selecting = false;
    kind = 'all';
    el('Date').value = '';
    el('Camera').replaceChildren();
    el('Count').textContent = el('Storage').textContent = '';
    el('Storage').hidden = el('Tools').hidden = el('Bulk').hidden = el('Empty').hidden = true;
  }
  function clear() {
    session?.controller.abort();
    session = null;
    for (const recorder of recordings.values()) recorder.stop(true);
    if (recordings.size) {
      recordings.clear();
      changed();
    }
    closePage();
  }
  function section(name) {
    if (name === 'library' && session) {
      if (!open) {
        open = true;
        refresh();
      }
    } else if (open) closePage();
  }
  window.addEventListener('glance:state', (event) => {
    const key = window.Glance.accountKey;
    if (session && session.key !== key) clear();
    if (!key) return;
    if (!session) {
      const controller = new AbortController();
      session = { key, controller, store: storage(key, controller.signal) };
      section(window.Glance.section);
    }
    for (const [id, recorder] of recordings) {
      if (
        event.detail.cameras.some((c) => c.id === id && c.state === 'live' && c.version === recorder.version)
      )
        continue;
      recorder.stop(true);
      recordings.delete(id);
      changed();
      toast('Recording canceled because the feed changed.');
    }
  });
  window.addEventListener('glance:section', (event) => section(event.detail.section));
  window.addEventListener('glance:offline', clear);
  window.addEventListener('pagehide', clear);
})();
