import {openTunnel} from './socket.mjs';
import { EventEmitter } from 'node:events';
import { Buffer } from 'node:buffer';
import { makeTLSClient, loadX509FromPem, setCryptoImplementation } from '@reclaimprotocol/tls';
import { webcryptoCrypto } from '@reclaimprotocol/tls/webcrypto';
import cloudModule from '../../server/cloud.cjs';

// TP-Link uses a private CA. Verify the requested hostname and certificate
// chain inside the browser before releasing any application data.
setCryptoImplementation(webcryptoCrypto);
const roots = [loadX509FromPem(cloudModule.TRUST.at(-1))];
const quiet = Object.fromEntries(['trace', 'debug', 'info', 'warn', 'error'].map(k => [k, () => {}]));

export async function browserSocket(host, connectOverride, signal) {
  if (!cloudModule.allowedHost('https://' + host)) throw Error('Invalid TP-Link host.');
  const connect = connectOverride || openTunnel;
  signal?.throwIfAborted();
  const tcp = connect({ hostname: host, port: 443 }, { secureTransport: 'off' });
  const events = new EventEmitter();
  events.on('error', () => {});
  let closed = false, paused = false, resume, timer, tls, rejectHandshake, writes = Promise.resolve();
  const writer = tcp.writable.getWriter();
  const reader = tcp.readable.getReader();
  function destroy() {
    if (closed) return;
    closed = true;
    signal?.removeEventListener('abort', destroy);
    rejectHandshake?.(Error('TP-Link connection closed during verification.')); rejectHandshake = null;
    clearTimeout(timer);
    resume?.();
    reader.cancel().catch(() => {});
    tcp.close().catch(() => {});
    events.emit('close');
  }
  Object.defineProperty(events, 'destroyed', { get: () => closed });
  Object.assign(events, {
    destroy,
    pause() { paused = true; },
    resume() { paused = false; resume?.(); resume = null; },
    write(bytes) {
      if (closed) return false;
      writes = writes.then(() => tls.write(bytes)).catch(() => {
        events.emit('error', Error('TP-Link connection interrupted.')); destroy();
      });
      return true;
    },
  });
  signal?.addEventListener('abort', destroy, { once: true });
  const connected = new Promise((resolve, reject) => {
    rejectHandshake = reject;
    const fail = () => { reject(Error('Could not establish a verified TP-Link connection.')); destroy(); };
    timer = setTimeout(fail, 15000);
    tls = makeTLSClient({
      host, verifyServerCertificate: true, rootCAs: roots, logger: quiet,
      namedCurves: ['SECP256R1', 'SECP384R1'],
      cipherSuites: ['TLS_AES_128_GCM_SHA256', 'TLS_AES_256_GCM_SHA384',
        'TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256', 'TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256',
        'TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384', 'TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384'],
      // No unauthenticated AIA URL fetches. TP-Link supplies its intermediates.
      fetchCertificateBytes: async () => { throw Error('Missing certificate intermediate.'); },
      async write({ header, content }) { await writer.write(header); await writer.write(content); },
      onHandshake() { clearTimeout(timer); rejectHandshake = null; resolve(events); },
      onApplicationData(data) { if (!closed) events.emit('data', Buffer.from(data)); },
      onTlsEnd(error) { if (error) fail(); else { events.emit('end'); destroy(); } },
    });
  });
  void (async () => {
    try {
      await tcp.opened;
      if (!closed) await tls.startHandshake();
      while (!closed) {
        if (paused) await new Promise(r => { resume = r; });
        if (closed) break;
        const { done, value } = await reader.read();
        if (done) { events.emit('end'); destroy(); break; }
        await tls.handleReceivedBytes(value);
      }
    } catch { events.emit('error', Error('TP-Link connection interrupted.')); destroy(); }
  })();
  return connected;
}

export function parseResponse(bytes, ended, maxBytes) {
  const end = bytes.indexOf('\r\n\r\n');
  if (end < 0) { if (bytes.length > 32768) throw Error('Invalid response.'); return null; }
  const lines = bytes.subarray(0, end).toString('latin1').split('\r\n');
  const status = Number(lines.shift().split(' ')[1]);
  const headers = new Map(lines.map(line => { const i = line.indexOf(':'); return [line.slice(0, i).toLowerCase(), line.slice(i + 1).trim()]; }));
  const body = bytes.subarray(end + 4);
  let payload;
  if (/chunked/i.test(headers.get('transfer-encoding') || '')) {
    const pieces = []; let at = 0, size = 0;
    while (true) {
      const eol = body.indexOf('\r\n', at);
      if (eol < 0) return null;
      const raw = body.subarray(at, eol).toString().split(';')[0];
      if (!/^[a-f\d]{1,8}$/i.test(raw)) throw Error('Invalid response.');
      const n = parseInt(raw, 16);
      if (!n) { payload = Buffer.concat(pieces); break; }
      if ((size += n) > maxBytes) throw Error('Response too large.');
      if (body.length < eol + 2 + n + 2) return null;
      pieces.push(body.subarray(eol + 2, eol + 2 + n)); at = eol + 2 + n + 2;
    }
  } else {
    const n = headers.has('content-length') ? Number(headers.get('content-length')) : null;
    if (n !== null && (!Number.isInteger(n) || n < 0 || n > maxBytes)) throw Error('Invalid response.');
    if (n === null ? !ended : body.length < n) return null;
    payload = body.subarray(0, n ?? body.length);
  }
  if (payload.length > maxBytes) throw Error('Response too large.');
  let json = null;
  try { json = JSON.parse(payload.toString()); } catch {}
  return { status, json };
}

export async function cloudRequest({ host = cloudModule.HOST, path, headers, body, maxBytes = 65536, signal }, connector = browserSocket) {
  if (!cloudModule.allowedHost('https://' + host) || !path.startsWith('/') || /[\r\n]/.test(path)) throw Error('Invalid request.');
  const socket = await connector(host, undefined, signal);
  if (signal?.aborted || socket.destroyed) {
    socket.destroy();
    throw Error('TP-Link request canceled.');
  }
  return new Promise((resolve, reject) => {
    let data = Buffer.alloc(0), done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      signal?.removeEventListener('abort', cancel);
      clearTimeout(timer);
      socket.destroy();
      result ? resolve(result) : reject(Error('TP-Link request failed.'));
    };
    const cancel = () => finish(null);
    signal?.addEventListener('abort', cancel, { once: true });
    const timer = setTimeout(() => finish(null), 15000);
    const read = (ended = false) => {
      try { const value = parseResponse(data, ended, maxBytes); if (value) finish(value); else if (ended) finish(null); }
      catch { finish(null); }
    };
    socket.on('data', part => { data = Buffer.concat([data, part]); if (data.length > maxBytes * 2 + 32768) finish(null); else read(); });
    socket.on('error', () => finish(null));
    socket.on('end', () => read(true));
    socket.on('close', () => { if (!done) read(true); });
    const lines = [`POST ${path} HTTP/1.1`, `Host: ${host}`, 'Connection: close', 'Accept-Encoding: identity',
      `Content-Length: ${Buffer.byteLength(body)}`];
    for (const [key, value] of Object.entries(headers)) {
      if (/[\r\n]/.test(key + value)) return finish(null);
      lines.push(`${key}: ${value}`);
    }
    socket.write(Buffer.from(lines.join('\r\n') + '\r\n\r\n' + body));
  });
}
