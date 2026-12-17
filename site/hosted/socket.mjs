import {validTarget} from './target.mjs';

// Adapt the browser WebSocket to a bounded, ordered byte stream. The only
// parameter visible in its URL is the verified upstream DNS name.
export function openTunnel({hostname}) {
  if (!validTarget(hostname)) throw Error('Invalid relay destination');
  const address = new URL('/app/relay/' + hostname, location.origin);
  address.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(address);
  ws.binaryType = 'arraybuffer';
  let incoming, closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    try { incoming.close(); } catch {}
    ws.close();
  };
  const readable = new ReadableStream({
    start(controller) { incoming = controller; },
    cancel: close,
  }, new ByteLengthQueuingStrategy({highWaterMark: 4 * 1024 * 1024}));
  const opened = new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = ws.onclose = () => {
      reject(Error('Relay unavailable'));
      void close();
    };
  });
  ws.onmessage = ({data}) => {
    if (closed) return;
    if (!(data instanceof ArrayBuffer) || data.byteLength > incoming.desiredSize) return void close();
    incoming.enqueue(new Uint8Array(data));
  };
  const writable = new WritableStream({
    write(bytes) {
      if (ws.readyState !== WebSocket.OPEN || ws.bufferedAmount > 256 * 1024)
        throw Error('Relay unavailable');
      ws.send(bytes);
    },
    close, abort: close,
  });
  return {readable, writable, opened, close};
}
