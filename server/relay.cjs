'use strict';
// Live picture from the same TP-Link cloud relay the Tapo app uses.
// One TLS socket carries a preview request out and MPEG-TS parts back.
const { allowedHost } = require('./cloud.cjs');
const { encodeAlaw, createTalkMux, FRAME } = require('./talk.cjs');

const CLIENT_BOUNDARY = '----client-stream-boundary--';
const DEVICE_BOUNDARY = Buffer.from('----device-stream-boundary--');

function part(payload, extra) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const headers = { 'Content-Type': 'application/json', ...(extra || {}), 'Content-Length': body.length };
  const lines = [CLIENT_BOUNDARY];
  for (const [key, value] of Object.entries(headers)) lines.push(key + ': ' + value);
  return Buffer.concat([Buffer.from(lines.join('\r\n') + '\r\n\r\n'), body, Buffer.from('\r\n')]);
}

function previewBody() {
  return JSON.stringify({
    type: 'request',
    seq: 1,
    params: {
      method: 'get',
      preview: { channels: [0], resolutions: ['HD'], audio: ['default'] },
    },
  });
}

function relayTarget(relayUrl) {
  let url;
  try {
    url = new URL(relayUrl);
  } catch {
    return null;
  }
  if (!allowedHost(relayUrl) || url.port) return null;
  const path = url.pathname + url.search;
  if (!url.pathname.startsWith('/') || path.length > 2048) return null;
  return { host: url.hostname, path };
}

function createDemuxer(onPart) {
  const state = { buffer: Buffer.alloc(0), done: false, failed: false };
  return {
    get done() {
      return state.done;
    },
    get failed() {
      return state.failed;
    },
    push(chunk) {
      if (state.done || state.failed) return;
      state.buffer = Buffer.concat([state.buffer, chunk]);
      if (state.buffer.length > 8_000_000) {
        state.failed = true;
        return;
      }
      while (!state.done && !state.failed) {
        const start = state.buffer.indexOf(DEVICE_BOUNDARY);
        if (start < 0) {
          if (state.buffer.length > DEVICE_BOUNDARY.length)
            state.buffer = state.buffer.slice(-DEVICE_BOUNDARY.length);
          return;
        }
        const after = state.buffer.slice(start + DEVICE_BOUNDARY.length);
        if (after[0] === 45 && after[1] === 45) {
          state.done = true;
          state.buffer = Buffer.alloc(0);
          return;
        }
        const headerEnd = after.indexOf('\r\n\r\n');
        if (headerEnd < 0) {
          state.buffer = state.buffer.slice(start);
          return;
        }
        const headers = {};
        for (const line of after.slice(0, headerEnd).toString('latin1').split('\r\n')) {
          const split = line.indexOf(':');
          if (split > 0) headers[line.slice(0, split).trim().toLowerCase()] = line.slice(split + 1).trim();
        }
        const length = Number(headers['content-length']);
        if (!Number.isInteger(length) || length < 0 || length > 2_000_000) {
          state.failed = true;
          return;
        }
        const bodyAt = headerEnd + 4;
        if (after.length < bodyAt + length) {
          state.buffer = state.buffer.slice(start);
          return;
        }
        const body = after.slice(bodyAt, bodyAt + length);
        state.buffer = after.slice(bodyAt + length);
        onPart(headers, body);
      }
    },
  };
}

function openPreview({ ticket, connect, write, onClose, onDrain, heartbeatMs = 20000, speakerOnly = false } = {}) {
  const target = relayTarget(ticket?.relayUrl);
  if (!target || !ticket.relayToken || !ticket.playerId) return Promise.reject(Error('TP-Link did not open a live picture.'));
  let socket;
  let timer;
  let stopped = false;
  let ready;
  let talkId = '';
  let talkOpen = null;
  let talkWait = null;
  let talkChain = Promise.resolve();
  let clientSeq = speakerOnly ? 0 : 2;
  const mux = createTalkMux();
  let headed = false;
  const untilReady = new Promise((resolve) => {
    ready = resolve;
  });
  const demux = createDemuxer((headers, body) => {
    if (stopped) return;
    const kind = (headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (kind.includes('json')) {
      let data;
      try {
        data = JSON.parse(body.toString('utf8'));
      } catch {
        return;
      }
      if (!data || typeof data !== 'object') return;
      const params = data.params && typeof data.params === 'object' ? data.params : {};
      const code = params.error_code ?? data.error_code;
      // A successful HTTP handshake can still carry a declined preview.
      // Only the preview's own response should end a healthy picture.
      if (!speakerOnly && Number(data.seq) === 1 && data.type !== 'notification' && code != null && Number(code) !== 0)
        return stop(true);
      if (!talkWait || Number(data.seq) !== talkWait.seq) return;
      const id = params.session_id ?? data.session_id;
      const wait = talkWait;
      talkWait = null;
      if (code != null && Number(code) !== 0)
        wait.reject(
          Error(Number(code) === -52411 ? 'The camera speaker is already in use.' : 'The camera did not open its speaker.')
        );
      else if (typeof id !== 'string' && typeof id !== 'number') wait.reject(Error('The camera did not open its speaker.'));
      else wait.resolve(String(id));
      return;
    }
    if (!speakerOnly && kind === 'video/mp2t' && body.length) {
      const paused = write(body) === false;
      if (paused && socket) {
        socket.pause();
        onDrain?.(() => {
          if (!stopped) socket.resume();
        });
      }
      const sequence = headers['x-data-sequence'];
      const session = headers['x-session-id'];
      if (session && sequence && /^\d+$/.test(sequence) && Number(sequence) % 25 === 0) {
        send(
          part('{"type":"notification","params":{"event_type":"stream_sequence"}}', {
            'X-Data-Received': sequence,
            'X-Session-Id': session,
          })
        );
      }
    }
  });
  function send(payload) {
    if (stopped || !socket) return;
    try {
      socket.write(payload);
    } catch {
      stop(true);
    }
  }
  function stop(notify) {
    if (stopped) return;
    if (talkId && socket) {
      try {
        socket.write(
          part(JSON.stringify({ type: 'request', seq: ++clientSeq, params: { method: 'do', stop: 'null' } }), {
            'X-Session-Id': talkId,
            'X-Data-Window-Size': '50',
          })
        );
      } catch {
        /* The picture is already closing. */
      }
      talkId = '';
    }
    stopped = true;
    clearInterval(timer);
    ready();
    talkWait?.reject(Error('The live picture closed.'));
    talkWait = null;
    socket?.destroy();
    if (notify) onClose?.();
  }
  function openTalk() {
    if (talkId) return Promise.resolve(talkId);
    if (talkOpen) return talkOpen;
    const seq = ++clientSeq;
    talkOpen = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (talkWait?.seq === seq) talkWait = null;
        talkOpen = null;
        reject(Error('The camera did not open its speaker.'));
      }, 5000);
      if (typeof timer.unref === 'function') timer.unref();
      talkWait = {
        seq,
        resolve: (id) => {
          clearTimeout(timer);
          talkId = id;
          talkOpen = null;
          send(part(mux.header(), { 'Content-Type': 'audio/mp2t', 'X-If-Encrypt': '0', 'X-Session-Id': id }));
          resolve(id);
        },
        reject: (error) => {
          clearTimeout(timer);
          talkOpen = null;
          reject(error);
        },
      };
      send(
        part(JSON.stringify({ type: 'request', seq, params: { method: 'get', talk: { mode: 'aec' } } }), {
          'X-Data-Window-Size': '50',
        })
      );
    });
    return talkOpen;
  }
  async function play(pcm) {
    // A speaker-only connection sends talk as its first command. Waiting
    // for response headers before sending that command can deadlock.
    if (!speakerOnly) await untilReady;
    if (stopped) throw Error('The live picture closed.');
    const encoded = encodeAlaw(pcm);
    const id = await openTalk();
    if (stopped) throw Error('The live picture closed.');
    for (let offset = 0; offset < encoded.length; offset += FRAME) {
      if (stopped) throw Error('The live picture closed.');
      send(
        part(mux.frame(encoded.subarray(offset, offset + FRAME)), {
          'Content-Type': 'audio/mp2t',
          'X-If-Encrypt': '0',
          'X-Session-Id': id,
        })
      );
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    if (stopped) throw Error('The camera speaker closed.');
  }
  function say(pcm) {
    const run = talkChain.then(() => play(pcm));
    talkChain = run.catch(() => {});
    return run;
  }
  return connect(target.host)
    .then((connected) => {
      socket = connected;
      if (socket.destroyed) throw Error('Camera connection closed.');
      const lines = [
        `POST ${target.path} HTTP/1.1`,
        'User-Agent: Client=TP-Link_Tapo_iOS iOS 3.23.105/1.3',
        'Keep-Relay: 3600',
        'Accept: */*',
        'Content-Type: multipart/mixed;boundary=--client-stream-boundary--',
        'Host: ' + target.host,
        'Content-Length: 9223372036854775807',
        'X-token: ' + ticket.relayToken,
        'X-Client-Model: iPad',
        'X-Client-UUID: ' + ticket.playerId,
        'X-Redirect-Times: 0',
        'X-Pull-Mode: 2',
        'X-Version: 2.0',
        'X-Arrive-Latency: 0',
      ];
      if (ticket.sessionToken && ticket.sessionToken !== ticket.relayToken)
        lines.push('X-Client-SessionID: ' + ticket.sessionToken);
      if (ticket.elbCookie) lines.push('Cookie: ' + ticket.elbCookie);
      if (heartbeatMs > 0) {
        const beat = part('{"type":"notification","params":{"event_type":"heartbeat"}}');
        timer = setInterval(() => send(beat), heartbeatMs);
        if (typeof timer.unref === 'function') timer.unref();
      }
      let pending = Buffer.alloc(0);
      socket.on('data', (chunk) => {
        if (stopped) return;
        if (!headed) {
          pending = Buffer.concat([pending, chunk]);
          const end = pending.indexOf('\r\n\r\n');
          if (end > 32768 || (end < 0 && pending.length > 32768)) return stop(true);
          if (end < 0) return;
          const status = Number(String(pending.slice(0, end)).split('\r\n')[0].split(' ')[1]);
          headed = true;
          const rest = pending.slice(end + 4);
          pending = Buffer.alloc(0);
          if (status !== 200) return stop(true);
          ready();
          if (rest.length) demux.push(rest);
        } else demux.push(chunk);
        if (demux.failed || demux.done) stop(true);
      });
      socket.on('timeout', () => stop(true));
      socket.on('error', () => stop(true));
      socket.on('end', () => stop(true));
      socket.on('close', () => stop(true));
      socket.write(Buffer.from(lines.join('\r\n') + '\r\n\r\n'));
      if (!speakerOnly) send(part(previewBody(), { 'X-Data-Window-Size': '50' }));
      return { stop: () => stop(false), say };
    })
    .catch((error) => {
      stop(false);
      if (error?.message === 'TP-Link did not open a live picture.') throw error;
      throw Error('The camera relay could not be reached.');
    });
}

module.exports = { openPreview, createDemuxer, part, previewBody, relayTarget };
