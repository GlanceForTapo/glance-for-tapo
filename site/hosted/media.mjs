import h264 from 'mux.js/lib/codecs/h264.js';
import mp4 from 'mux.js/lib/mp4/mp4-generator.js';
import frames from 'mux.js/lib/mp4/frame-utils.js';

const join = (a, b) => { const c = new Uint8Array(a.length + b.length); c.set(a); c.set(b, a.length); return c; };
function pts(b, i) { return (b[i] & 14) * 536870912 + b[i + 1] * 4194304 + (b[i + 2] & 254) * 16384 + b[i + 3] * 128 + (b[i + 4] >>> 1); }

// The camera uses private G.711 PES tracks that general HLS demuxers ignore.
// Bound both packet and PES buffers; never trust lengths from a camera.
export function demux(onVideo, onAudio = () => {}) {
  let rest = new Uint8Array(), tracks = new Map(), time = new Map();
  const assemble = t => { const out=new Uint8Array(t.size);let n=0;for(const b of t.chunks){out.set(b,n);n+=b.length;}return out; };
  function normalize(value, id) { const last=time.get(id);if(last!==undefined)while(Math.abs(value-last)>4294967296)value+=value<last?8589934592:-8589934592;time.set(id,value);return value; }
  function emit(packet) {
    if (packet.length < 9 || packet[0] || packet[1] || packet[2] !== 1) return;
    const start = 9 + packet[8], declared = (packet[4] << 8) | packet[5];
    const end = declared ? Math.min(packet.length, 6 + declared) : packet.length;
    if (start >= end) return;
    const id = packet[3], data = packet.subarray(start, end), flags = packet[7] >>> 6;
    const timestamp = flags >= 2 && packet.length >= 14 ? normalize(pts(packet,9),id) : 0;
    if (id >= 0xe0 && id <= 0xef) onVideo({ data, pts: timestamp, dts: flags === 3 && start >= 19 ? normalize(pts(packet,14),id+256) : timestamp });
    else if (id === 0xbd || (id >= 0xc0 && id <= 0xdf)) onAudio(data, timestamp);
  }
  return {
    push(chunk) {
      rest = join(rest, chunk);
      let at = 0;
      while (rest.length - at >= 188) {
        if (rest[at] !== 0x47) { at++; continue; }
        const p = rest.subarray(at, at + 188); at += 188;
        if (p[1] & 0x80 || !(p[3] & 0x10)) continue;
        const pid = ((p[1] & 31) << 8) | p[2], began = !!(p[1] & 64);
        const offset = 4 + (p[3] & 32 ? p[4] + 1 : 0);
        if (offset >= 188) continue;
        const body = p.subarray(offset), previous = tracks.get(pid);
        if (began) {
          if (previous) emit(assemble(previous));
          if (body[0] === 0 && body[1] === 0 && body[2] === 1 && (body[3] === 0xbd || body[3] >= 0xc0 && body[3] <= 0xef))
            tracks.set(pid, { chunks: [body.slice()], size:body.length, length: (body[4]<<8)|body[5], cc: p[3] & 15 });
          else tracks.delete(pid);
        } else if (previous) {
          const cc = p[3] & 15;
          if (cc === previous.cc) continue;
          if (cc !== (previous.cc + 1) % 16 || previous.size + body.length > 4_000_000) { tracks.delete(pid); continue; }
          previous.chunks.push(body.slice()); previous.size += body.length; previous.cc = cc;
        }
        const current = tracks.get(pid);
        if (current?.size >= 6) {
          const length = current.length;
          if (length && current.size >= length + 6) { emit(assemble(current)); tracks.delete(pid); }
        }
      }
      rest = rest.slice(at);
    },
    finish() { for (const t of tracks.values()) emit(assemble(t)); tracks.clear(); },
  };
}

export function transmux(onSegment, onAudio) {
  // Each Tapo video PES is one access unit, even without an AUD. Parse it
  // separately so the last NAL keeps this frame's timestamps and slices.
  const nals = new h264.H264Stream();
  const track = { id: 1, type: 'video' };
  let frame, pending, baseTime, codec, init;
  let sequence = 0, duration = 6000, batch = [], batchBytes = 0;
  nals.on('data', nal => {
    if (!nal.data.length) return;
    if (nal.nalUnitTypeCode === 7) Object.assign(track, nal.config, { sps: [nal.data] });
    if (nal.nalUnitTypeCode === 8) track.pps = [nal.data];
    if (nal.nalUnitTypeCode === 5) frame.keyFrame = true;
    if (nal.nalUnitTypeCode === 1 || frame.keyFrame) frame.picture = true;
    frame.byteLength += nal.data.length;
    frame.push(nal);
  });

  function flush() {
    if (!batch.length) return;
    // mux.js's full-segment stream tries to prepend a cached GOP to
    // dependent frames. Use its sample builder directly for continuous,
    // non-overlapping fragments, preserving the original PTS/DTS order.
    const gops = frames.groupFramesIntoGops(batch);
    track.baseMediaDecodeTime = batch[0].dts - baseTime;
    track.samples = frames.generateSampleTable(gops);
    const data = join(mp4.moof(sequence++, [track]), mp4.mdat(frames.concatenateNalData(gops)));
    batch = [];
    batchBytes = 0;
    onSegment({ codec, init, data });
  }

  function append(nextDts) {
    if (!pending) return;
    if (nextDts !== undefined) {
      duration = nextDts - pending.dts;
      if (duration <= 0 || duration > 90000 * 10) throw Error('Camera timestamps interrupted.');
    }
    pending.duration = duration;
    batchBytes += pending.byteLength;
    batch.push(pending);
    pending = null;
    // Send the IDR as soon as its duration is known. Then group at most
    // 150 ms of frames to limit SourceBuffer work across a large grid.
    if (!sequence || nextDts - batch[0].dts >= 13500 || batchBytes >= 512000 || batch.length >= 12) flush();
  }

  const parser = demux(packet => {
    frame = Object.assign([], { pts: packet.pts, dts: packet.dts, byteLength: 0 });
    nals.push({ ...packet, type: 'video', trackId: 1 });
    nals.flush();
    if (!frame.picture) return;
    if (baseTime === undefined) {
      // Ignore undecodable frames when joining mid-stream, retaining any
      // SPS/PPS sent separately. Start audio on the same timeline.
      if (!frame.keyFrame || !track.sps || !track.pps) return;
      baseTime = frame.dts;
      codec = 'avc1.' + [track.profileIdc, track.profileCompatibility, track.levelIdc]
        .map(n => n.toString(16).padStart(2, '0')).join('');
      init = mp4.initSegment([track]);
    }
    append(frame.dts);
    pending = frame;
  }, (data, time) => {
    if (baseTime !== undefined && time >= baseTime) onAudio?.(data, (time - baseTime) / 90000);
  });
  return { push: parser.push, flush, finish() { parser.finish(); append(); flush(); } };
}

export function pcmG711(bytes, mulaw = false) {
  const out = new Float32Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) {
    let b = bytes[i], value;
    if (mulaw) { b = (~b) & 255; value = (((b & 15) << 3) + 132) << ((b & 112) >> 4); value = b & 128 ? 132 - value : value - 132; }
    else { b ^= 85; const segment = (b & 112) >> 4; value = (b & 15) << 4; value += segment ? 264 : 8; if (segment > 1) value <<= segment - 1; if (!(b & 128)) value = -value; }
    out[i] = value / 32768;
  }
  return out;
}
