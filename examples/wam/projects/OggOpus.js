// Ogg Opus files (RFC 3533 pages, RFC 7845 mapping) from the raw packets of a
// WebCodecs AudioEncoder: the encoder gives packets and an OpusHead, not a file.
//
// Granule positions count 48 kHz samples whatever the input rate, pre-skip
// included. end(samples) gives the last page the exact length, so decoders
// drop the encoder's priming at the start (pre-skip) and its padding at the
// end: a decoded stem starts on the same sample as its source.

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let crc = i << 24;
    for (let bit = 0; bit < 8; bit++) crc = crc & 0x80000000 ? (crc << 1) ^ 0x04c11db7 : crc << 1;
    table[i] = crc >>> 0;
  }
  return table;
})();

// Ogg's CRC-32: polynomial 0x04c11db7, initial 0, not reflected, no final xor.
export function oggCrc(bytes) {
  let crc = 0;
  for (let i = 0; i < bytes.length; i++) crc = ((crc << 8) ^ CRC_TABLE[((crc >>> 24) ^ bytes[i]) & 0xff]) >>> 0;
  return crc;
}

const FLAG = {continued: 1, first: 2, last: 4};
const MAX_SEGMENTS = 255;
const PAGE_PACKETS = 50; // about a second of 20 ms packets per page

// One page: header, lacing values, then the packets' bytes.
export function oggPage({packets, granule, serial, sequence, flags = 0}) {
  const lacing = packets.flatMap((packet) => [...Array(Math.floor(packet.length / 255)).fill(255), packet.length % 255]);
  if (lacing.length > MAX_SEGMENTS) throw Error('Ogg page has too many segments.');
  const size = packets.reduce((total, packet) => total + packet.length, 0);
  const page = new Uint8Array(27 + lacing.length + size), view = new DataView(page.buffer);
  page.set([0x4f, 0x67, 0x67, 0x53]); // OggS
  page[5] = flags;
  view.setBigInt64(6, BigInt(granule), true);
  view.setUint32(14, serial, true);
  view.setUint32(18, sequence, true);
  page[26] = lacing.length;
  page.set(lacing, 27);
  let offset = 27 + lacing.length;
  for (const packet of packets) { page.set(packet, offset); offset += packet.length; }
  view.setUint32(22, oggCrc(page), true);
  return page;
}

// Samples (at 48 kHz) in one Opus packet, from its TOC byte (RFC 6716 §3.1).
export function opusPacketSamples(packet) {
  if (!packet?.length) throw Error('Empty Opus packet.');
  const config = packet[0] >> 3;
  const frame = config < 12 ? [480, 960, 1920, 2880][config & 3]
    : config < 16 ? [480, 960][config & 1]
      : [120, 240, 480, 960][config & 3];
  const code = packet[0] & 3;
  const frames = code === 0 ? 1 : code < 3 ? 2 : (packet[1] ?? 0) & 0x3f;
  if (!frames) throw Error('Invalid Opus packet.');
  return frame * frames;
}

// The OpusHead the encoder described (WebCodecs decoderConfig.description), checked.
export function readOpusHead(description) {
  const head = description instanceof Uint8Array ? description : new Uint8Array(description instanceof ArrayBuffer ? description : description.buffer.slice(description.byteOffset, description.byteOffset + description.byteLength));
  const magic = String.fromCharCode(...head.subarray(0, 8));
  if (head.length < 19 || magic !== 'OpusHead' || head[8] !== 1) throw Error('Missing or invalid OpusHead.');
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  return {head, channels: head[9], preSkip: view.getUint16(10, true), inputRate: view.getUint32(12, true)};
}

function opusTags(vendor) {
  const text = new TextEncoder().encode(vendor);
  const tags = new Uint8Array(8 + 4 + text.length + 4), view = new DataView(tags.buffer);
  tags.set(new TextEncoder().encode('OpusTags'));
  view.setUint32(8, text.length, true);
  tags.set(text, 12);
  view.setUint32(12 + text.length, 0, true); // no user comments
  return tags;
}

// Streams one Ogg Opus file: header() first, push(packet) for each encoded
// packet in order, end(samples) last; each returns the finished pages (Uint8Array[]).
export class OggOpusWriter {
  constructor({description, serial = Math.floor(Math.random() * 2 ** 32), vendor = 'Fretwork WebCodecs'}) {
    Object.assign(this, readOpusHead(description), {serial, vendor});
    this.sequence = 0;
    this.granule = 0; // 48 kHz samples of the packets written so far, pre-skip included
    this.pending = [];
    this.segments = 0;
    this.ended = false;
  }

  header() {
    return [this.page([this.head], 0, FLAG.first), this.page([opusTags(this.vendor)], 0)];
  }

  push(packet) {
    if (this.ended) throw Error('Ogg Opus stream already ended.');
    const bytes = packet instanceof Uint8Array ? packet : new Uint8Array(packet);
    const segments = Math.floor(bytes.length / 255) + 1;
    if (segments > MAX_SEGMENTS) throw Error('Opus packet too large for one Ogg page.');
    // A full page is written before the next packet, so end() always has packets for the last page.
    const pages = this.pending.length >= PAGE_PACKETS || this.segments + segments > MAX_SEGMENTS ? [this.flush()] : [];
    this.pending.push(bytes);
    this.segments += segments;
    this.granule += opusPacketSamples(bytes);
    return pages;
  }

  // samples: the source length at 48 kHz. The last page's granule is
  // preSkip + samples, which trims the encoder's end padding.
  end(samples) {
    if (this.ended) throw Error('Ogg Opus stream already ended.');
    if (!Number.isSafeInteger(samples) || samples < 1) throw Error('Invalid Ogg Opus length.');
    const granule = this.preSkip + samples;
    if (granule > this.granule) throw Error('Encoded Opus audio is shorter than its source.');
    if (!this.pending.length) throw Error('Ogg Opus stream ended without a packet.');
    // The last page's granule may not fall below the previous page's.
    const last = this.pending.reduce((total, packet) => total + opusPacketSamples(packet), 0);
    if (this.granule - granule > last) throw Error('Opus end padding exceeds the last page.');
    this.ended = true;
    const page = this.page(this.pending, granule, FLAG.last);
    this.pending = []; this.segments = 0;
    return [page];
  }

  flush() {
    const page = this.page(this.pending, this.granule);
    this.pending = []; this.segments = 0;
    return page;
  }

  page(packets, granule, flags = 0) {
    return oggPage({packets, granule, serial: this.serial, sequence: this.sequence++, flags});
  }
}

// 48 kHz samples of a source of `frames` at `sampleRate` (the granule unit).
export const opusSamples = (frames, sampleRate) => Math.round(frames * 48000 / sampleRate);
