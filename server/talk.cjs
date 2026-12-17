'use strict';
// A spoken message for a Tapo speaker: 16-bit PCM becomes G.711 A-law,
// then one MPEG-TS program the camera already accepts on its talk session.

const FRAME = 160;
const PID = 0x0100;
const PMT = 0x1000;

function mpegCrc(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte << 24;
    for (let bit = 0; bit < 8; bit++) crc = (crc & 0x80000000) !== 0 ? ((crc << 1) ^ 0x04c11db7) >>> 0 : (crc << 1) >>> 0;
  }
  return crc >>> 0;
}

function alawSample(sample) {
  const ends = [0x1f, 0x3f, 0x7f, 0xff, 0x1ff, 0x3ff, 0x7ff, 0xfff];
  let value = sample >> 3;
  const mask = value >= 0 ? 0xd5 : 0x55;
  if (value < 0) value = -value - 1;
  let segment = ends.findIndex((end) => value <= end);
  if (segment < 0) return 0x7f ^ mask;
  const mantissa = (value >> (segment < 2 ? 1 : segment)) & 0x0f;
  return ((segment << 4) | mantissa) ^ mask;
}

function encodeAlaw(pcm) {
  if (!Buffer.isBuffer(pcm) || pcm.length < 2 || pcm.length % 2) throw Error('Record a message of up to 12 seconds.');
  if (pcm.length > 8000 * 2 * 12) throw Error('A message can be up to 12 seconds.');
  const out = Buffer.alloc(pcm.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = alawSample(pcm.readInt16LE(i * 2));
  return out;
}

function psi(pid, table) {
  const section = Buffer.concat([table, Buffer.alloc(4)]);
  const crc = mpegCrc(section.subarray(0, section.length - 4));
  section.writeUInt32BE(crc, section.length - 4);
  const packet = Buffer.alloc(188, 0xff);
  packet[0] = 0x47;
  packet[1] = 0x40 | ((pid >> 8) & 0x1f);
  packet[2] = pid & 0xff;
  packet[3] = 0x10;
  packet[4] = 0;
  section.copy(packet, 5);
  return packet;
}

function section(tableId, body) {
  const length = body.length + 4;
  return Buffer.concat([Buffer.from([tableId, 0xb0 | ((length >> 8) & 0x0f), length & 0xff]), body]);
}

function programTable() {
  return psi(
    0,
    section(
      0x00,
      Buffer.from([
        0x00, 0x01, 0xc1, 0x00, 0x00, 0x00, 0x01, 0xe0 | ((PMT >> 8) & 0x1f), PMT & 0xff,
      ])
    )
  );
}

function mapTable() {
  return psi(
    PMT,
    section(
      0x02,
      Buffer.from([
        0x00,
        0x01,
        0xc1,
        0x00,
        0x00,
        0xe0 | ((PID >> 8) & 0x1f),
        PID & 0xff,
        0xf0,
        0x00,
        0x90,
        0xe0 | ((PID >> 8) & 0x1f),
        PID & 0xff,
        0xf0,
        0x00,
      ])
    )
  );
}

function writePts(target, offset, pts) {
  const value = pts & 0x1ffffffff;
  target[offset] = 0x21 | ((value >> 29) & 0x0e);
  target[offset + 1] = (value >> 22) & 0xff;
  target[offset + 2] = ((value >> 14) & 0xfe) | 1;
  target[offset + 3] = (value >> 7) & 0xff;
  target[offset + 4] = ((value << 1) & 0xfe) | 1;
}

function createTalkMux() {
  let continuity = 0;
  let pts = 0;
  function packet(payload) {
    const out = Buffer.alloc(188, 0xff);
    out[0] = 0x47;
    out[1] = 0x40 | ((PID >> 8) & 0x1f);
    out[2] = PID & 0xff;
    const room = 184;
    const adapt = room - payload.length;
    if (adapt < 0) throw Error('Talk frame is too large.');
    if (adapt === 0) {
      out[3] = 0x10 | (continuity & 0x0f);
      payload.copy(out, 4);
    } else {
      out[3] = 0x30 | (continuity & 0x0f);
      out[4] = adapt - 1;
      if (adapt > 1) out[5] = 0;
      payload.copy(out, 4 + adapt);
    }
    continuity = (continuity + 1) & 0x0f;
    return out;
  }
  return {
    header() {
      return Buffer.concat([programTable(), mapTable()]);
    },
    frame(alaw) {
      const audio = Buffer.alloc(FRAME, 0xd5);
      Buffer.from(alaw).copy(audio);
      const pes = Buffer.alloc(14 + FRAME);
      pes.set([0x00, 0x00, 0x01, 0xc0, 0x00, 168, 0x80, 0x80, 0x05], 0);
      writePts(pes, 9, pts);
      audio.copy(pes, 14);
      pts = (pts + 1800) & 0x1ffffffff;
      return packet(pes);
    },
  };
}

module.exports = { encodeAlaw, createTalkMux, FRAME };
