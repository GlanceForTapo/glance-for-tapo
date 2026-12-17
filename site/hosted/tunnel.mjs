// No TLS keys, HTTP parser, camera credentials or cookie lookup in this relay.
import {validTarget} from './target.mjs';
export function bridge(ws, tcp) {
  const writer = tcp.writable.getWriter(), reader = tcp.readable.getReader();
  let closed = false, first = true, queued = 0, sent = 0, last = Date.now();
  const timeout = setTimeout(close, 11 * 60_000);
  const idle = setInterval(() => { if (Date.now() - last > 30_000) close(); }, 10_000);
  function close() {
    if (closed) return;
    closed = true;
    clearInterval(idle);
    clearTimeout(timeout);
    try { ws.close(1000, 'Finished'); } catch {}
    reader.cancel().catch(() => {});
    tcp.close().catch(() => {});
  }
  ws.binaryType = 'arraybuffer';
  ws.addEventListener('close', close);
  ws.addEventListener('error', close);
  ws.addEventListener('message', ({data}) => {
    if (closed) return;
    if (!(data instanceof ArrayBuffer) || !data.byteLength || data.byteLength > 65536) return close();
    const bytes = new Uint8Array(data);
    if (first && (bytes.length < 5 || bytes[0] !== 22 || bytes[1] !== 3)) return close();
    first = false;
    last = Date.now();
    queued += bytes.length;
    sent += bytes.length;
    if (queued > 256 * 1024 || sent > 2 * 1024 * 1024) return close();
    writer.write(bytes).then(() => { queued -= bytes.length; }, close);
  });
  ws.accept();
  tcp.closed?.catch(close);
  void (async () => {
    try {
      await tcp.opened;
      while (!closed) {
        const {value,done} = await reader.read();
        if (done || closed || ws.bufferedAmount > 4 * 1024 * 1024) break;
        last = Date.now();
        ws.send(value);
      }
    } catch {} finally { close(); }
  })();
  return close;
}

export async function tunnel(request) {
  const url = new URL(request.url);
  const host = url.pathname.slice('/app/relay/'.length);
  if (request.method !== 'GET' || url.search || !validTarget(host) ||
      request.headers.get('origin') !== url.origin ||
      request.headers.get('upgrade')?.toLowerCase() !== 'websocket')
    return new Response(null, {status:403});
  const {connect} = await import('cloudflare:sockets');
  const [client, server] = Object.values(new WebSocketPair());
  // TLS starts inside the browser. This socket only carries its TLS records.
  const tcp = connect({hostname: host, port: 443}, {secureTransport: 'off'});
  bridge(server, tcp);
  return new Response(null, {status:101, webSocket:client});
}
