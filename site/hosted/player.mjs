import { transmux, pcmG711 } from './media.mjs';

function attach(video, camera, onStatus = () => {}) {
  let disposed = false,
    source,
    objectURL,
    sound,
    gain,
    mic = { codec: 'alaw', rate: 8000 };
  const Media = window.ManagedMediaSource || window.MediaSource;
  const recovery = window.Glance.recovery(connect, 350, 15000);
  let request,
    buffer,
    stalledSince,
    firstData,
    lastData,
    startupTimeout = 8000,
    lastTime,
    receivedVideo,
    blocked = false;
  let queue = [],
    bytes = 0,
    previousStatus;
  function status(value) {
    if (disposed || previousStatus === value) return;
    previousStatus = value;
    onStatus(value);
  }
  const isPip = () =>
    document.pictureInPictureElement === video || video.webkitPresentationMode === 'picture-in-picture';
  // Home Screen WebKit can advertise the standard API even when this
  // particular video cannot enter PiP (WebKit 303885). Probe after metadata.
  const standardPip = () => !!video.requestPictureInPicture && document.pictureInPictureEnabled !== false;
  function canPip() {
    if (!standardPip() && !video.webkitSetPresentationMode) return false;
    if (!video.readyState || !video.webkitSupportsPresentationMode) return true;
    return video.webkitSupportsPresentationMode('picture-in-picture');
  }
  const pip = async () => {
    if (document.pictureInPictureElement === video) return document.exitPictureInPicture();
    if (video.webkitPresentationMode === 'picture-in-picture')
      return video.webkitSetPresentationMode('inline');
    if (video.readyState < 2 || !video.videoWidth || video.paused)
      throw Error('Wait for live video before opening Picture in Picture.');
    if (!canPip()) throw Error('Picture in Picture is unavailable here.');
    if (standardPip()) return video.requestPictureInPicture();
    return video.webkitSetPresentationMode('picture-in-picture');
  };
  const changed = () => {
    if (isPip()) {
      // The system can pause inline autoplay while moving the layer into
      // its own window. Resume that element without reconnecting the feed.
      stalledSince = Date.now();
      play();
    }
    video.dispatchEvent(new Event('pipchange'));
  };
  for (const event of ['enterpictureinpicture', 'leavepictureinpicture', 'webkitpresentationmodechanged'])
    video.addEventListener(event, changed);
  const volume = () => {
    if (!video.muted && !sound) {
      const Audio = window.AudioContext || window.webkitAudioContext;
      if (Audio) {
        sound = new Audio();
        gain = sound.createGain();
        gain.connect(sound.destination);
      }
    }
    if (gain) gain.gain.value = video.muted ? 0 : video.volume;
    if (!video.muted) sound?.resume().catch(() => {});
  };
  video.addEventListener('volumechange', volume);
  let audioQueue = [];
  const audio = (bytes, mediaTime) => {
    if (!sound || video.muted || sound.state !== 'running') return;
    audioQueue.push({ bytes: bytes.slice(), mediaTime });
    while (audioQueue.length > 600 || audioQueue.at(-1).mediaTime - audioQueue[0].mediaTime > 15)
      audioQueue.shift();
  };
  function playAudio() {
    if (!sound || video.muted || video.paused) {
      audioQueue = [];
      return;
    }
    while (audioQueue.length && audioQueue[0].mediaTime < video.currentTime - 0.2) audioQueue.shift();
    while (audioQueue.length && audioQueue[0].mediaTime < video.currentTime + 0.4) {
      const { bytes, mediaTime } = audioQueue.shift(),
        pcm = pcmG711(bytes, mic.codec === 'mulaw');
      const b = sound.createBuffer(1, pcm.length, mic.rate);
      b.copyToChannel(pcm, 0);
      const node = sound.createBufferSource();
      node.buffer = b;
      node.connect(gain);
      node.start(sound.currentTime + Math.max(0.02, mediaTime - video.currentTime));
      node.onended = () => node.disconnect();
    }
  }
  // A relay expires every ten minutes. Reopen the network stream without
  // removing the video source, so PiP, audio and the last frames survive.
  function disconnect() {
    request?.abort();
    request = null;
    receivedVideo = false;
  }
  function releaseMedia() {
    source = buffer = null;
    queue = [];
    bytes = 0;
    audioQueue = [];
    if (!objectURL && !video.srcObject) return;
    video.pause();
    if (video.srcObject) video.srcObject = null;
    video.removeAttribute('src');
    video.load();
    if (objectURL) URL.revokeObjectURL(objectURL);
    objectURL = null;
  }
  function retry(resetMedia = false, minimum = 0) {
    if (disposed) return;
    disconnect();
    if (resetMedia) releaseMedia();
    status(minimum ? 'Waiting for a stream to become available…' : 'Reconnecting…');
    recovery.schedule(minimum);
  }
  function unsupported(message) {
    disconnect();
    recovery.reset();
    releaseMedia();
    status(message);
  }
  function play() {
    if (!video.paused || blocked || !receivedVideo || !request) return;
    const current = request;
    video.play().catch((error) => {
      if (current !== request || !video.paused || error.name === 'AbortError') return;
      if (error.name !== 'NotAllowedError') return retry(true);
      // A browser gesture requirement is the one case that needs a Play
      // button. Never restart a good network stream to satisfy it.
      if (!video.muted) {
        video.muted = true;
        return play();
      }
      blocked = true;
      status('Tap to play.');
    });
  }
  function progress() {
    if (!request || !receivedVideo || video.paused || video.readyState < 2) return;
    blocked = false;
    if (lastTime === video.currentTime) return;
    lastTime = video.currentTime;
    stalledSince = Date.now();
    startupTimeout = 8000;
    recovery.reset();
    status('');
  }
  function pump() {
    if (!buffer || buffer.updating || source.readyState !== 'open') return;
    try {
      const ranges = buffer.buffered;
      if (ranges.length && ranges.start(0) < video.currentTime - 20) {
        buffer.remove(ranges.start(0), video.currentTime - 10);
        return;
      }
      const end = ranges.length ? ranges.end(ranges.length - 1) : 0;
      const next = queue.shift();
      if (next) {
        // Each new transmuxer begins at t=0. Join on an idle SourceBuffer
        // after all preceding frames have actually been appended.
        if (next.timeline) {
          next.timeline.offset = end;
          buffer.timestampOffset = end;
        }
        bytes -= next.data.length;
        buffer.appendBuffer(next.data);
      }
      if (ranges.length) {
        const start = ranges.start(ranges.length - 1);
        if (video.currentTime < start || end - video.currentTime > 4)
          video.currentTime = Math.max(start, end - 0.7);
        play();
      }
    } catch {
      retry(true);
    }
  }
  async function readStream(current) {
    const { signal } = current;
    try {
      lastData = Date.now();
      // Browser fetch is half duplex. Keeping an upload open for possible
      // voice messages can indefinitely withhold the video response.
      const address = `media/${encodeURIComponent(camera.id)}/${encodeURIComponent(camera.version)}/stream`;
      const response = await window.glanceRequest(address, {
        method: 'GET',
        signal,
        cache: 'no-store',
        credentials: 'same-origin',
        redirect: 'error',
      });
      if (signal.aborted) return;
      if (!response.ok) {
        if ([401, 403, 404, 410].includes(response.status)) void window.Glance.refresh();
        if (response.status === 429) {
          const seconds = Number(response.headers.get('Retry-After'));
          return retry(false, seconds > 0 && seconds <= 60 ? seconds * 1000 : 5000);
        }
        return retry();
      }
      mic = {
        codec: response.headers.get('X-Glance-Audio') === 'mulaw' ? 'mulaw' : 'alaw',
        rate: Number(response.headers.get('X-Glance-Audio-Rate')) || 8000,
      };
      const timeline = { offset: 0 };
      const mux = transmux(
        (segment) => {
          if (signal.aborted) return;
          if (!buffer) {
            const mime = `video/mp4; codecs="${segment.codec}"`;
            if (!Media.isTypeSupported(mime)) {
              unsupported('This browser can’t play this camera’s video format.');
              return;
            }
            const target = (buffer = source.addSourceBuffer(mime));
            target.addEventListener('updateend', () => {
              if (buffer === target) pump();
            });
            target.addEventListener('error', () => {
              if (buffer === target) retry(true);
            });
          }
          if (!receivedVideo) {
            blocked = false;
            queue.push({ data: segment.init, timeline });
            bytes += segment.init.length;
            receivedVideo = true;
            stalledSince = Date.now();
          }
          queue.push({ data: segment.data });
          bytes += segment.data.length;
          if (bytes > 8_000_000) return retry(true);
          pump();
        },
        (data, time) => {
          if (!signal.aborted) audio(data, time + timeline.offset);
        }
      );
      const reader = response.body.getReader();
      while (!signal.aborted) {
        const part = await reader.read();
        if (signal.aborted) return;
        if (part.done) {
          mux.finish();
          break;
        }
        if (!part.value.byteLength) continue;
        lastData = Date.now();
        firstData ??= lastData;
        mux.push(part.value);
      }
    } catch {
      // The same recovery path handles dropped sockets and malformed segments.
    }
    if (!signal.aborted) retry();
  }
  function connect() {
    if (disposed || request) return;
    if (!Media)
      return unsupported('Live video is unavailable here. Open the compact view for camera controls.');
    const current = (request = new AbortController());
    firstData = undefined;
    lastData = stalledSince = Date.now();
    lastTime = -1;
    status(previousStatus === undefined ? 'Connecting…' : 'Reconnecting…');
    if (source?.readyState === 'open') return void readStream(current);
    releaseMedia();
    try {
      const local = (source = new Media());
      local.addEventListener(
        'sourceopen',
        () => {
          if (request === current) void readStream(current);
        },
        { once: true }
      );
      local.addEventListener('sourceclose', () => {
        if (local === source) retry(true);
      });
      // Safari can attach ManagedMediaSource directly. Other engines may
      // expose srcObject but only accept MediaStream, so retain the URL path.
      if ('srcObject' in video) {
        try {
          video.srcObject = local;
          if (video.srcObject === local) return;
        } catch {}
      }
      objectURL = URL.createObjectURL(local);
      video.src = objectURL;
    } catch {
      retry(true);
    }
  }
  function check() {
    if (!request || disposed) return;
    const now = Date.now();
    if (source?.readyState !== 'open') {
      if (now - stalledSince > 10000) retry(true);
      return;
    }
    // Allow a slow camera more time on the next attempt. Time waiting for a
    // keyframe starts with the first bytes, independently of relay setup.
    if (firstData === undefined && now - lastData >= startupTimeout) {
      startupTimeout = Math.min(20000, startupTimeout * 2);
      return retry();
    }
    if (firstData !== undefined && (now - lastData >= 8000 || (!receivedVideo && now - firstData >= 12000)))
      return retry();
    if (!receivedVideo || blocked || (document.hidden && !isPip())) return;
    progress();
    if (now - stalledSince > 12000) return retry(true);
    play();
  }
  function resume() {
    if (!request || (document.hidden && !isPip())) return;
    // Switching tabs during a cold handshake must not restart it.
    if (firstData === undefined) return check();
    if (Date.now() - lastData > 3500) {
      disconnect();
      connect();
    } else {
      stalledSince = Date.now();
      play();
    }
  }
  function mediaError() {
    if (source && video.error) retry(true);
  }
  video.playsInline = true;
  video.autoplay = true;
  video.muted = video.defaultMuted = true;
  video.disableRemotePlayback = true;
  video.addEventListener('playing', progress);
  video.addEventListener('timeupdate', progress);
  video.addEventListener('error', mediaError);
  window.addEventListener('online', resume);
  document.addEventListener('visibilitychange', resume);
  const watchdog = setInterval(check, 1000);
  const audioClock = setInterval(playAudio, 100);
  connect();
  return {
    pip,
    isPip,
    canPip,
    destroy() {
      disposed = true;
      recovery.reset();
      clearInterval(watchdog);
      clearInterval(audioClock);
      disconnect();
      releaseMedia();
      sound?.close().catch(() => {});
      window.removeEventListener('online', resume);
      document.removeEventListener('visibilitychange', resume);
      video.removeEventListener('playing', progress);
      video.removeEventListener('timeupdate', progress);
      video.removeEventListener('error', mediaError);
      video.removeEventListener('volumechange', volume);
      for (const event of ['enterpictureinpicture', 'leavepictureinpicture', 'webkitpresentationmodechanged'])
        video.removeEventListener(event, changed);
    },
  };
}
window.GlancePlayer = { attach };
