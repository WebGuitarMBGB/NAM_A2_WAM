import test from 'node:test';
import assert from 'node:assert/strict';
import {OggOpusWriter, oggCrc, oggPage, opusPacketSamples, opusSamples, readOpusHead} from '../../examples/wam/projects/OggOpus.js';

// The 19-byte OpusHead WebCodecs gives: version 1, stereo, pre-skip 312, 48 kHz input.
function opusHead({preSkip = 312, channels = 2, rate = 48000} = {}) {
  const head = new Uint8Array(19), view = new DataView(head.buffer);
  head.set(new TextEncoder().encode('OpusHead')); head[8] = 1; head[9] = channels;
  view.setUint16(10, preSkip, true); view.setUint32(12, rate, true);
  return head;
}
const SILENCE = Uint8Array.of(0xf8, 0xff, 0xfe); // a 20 ms CELT fullband packet
const join = (pages) => { const out = new Uint8Array(pages.reduce((n, page) => n + page.length, 0)); let o = 0; for (const page of pages) { out.set(page, o); o += page.length; } return out; };

// Reads back the pages of a file: header fields, lacing and CRC.
function readPages(bytes) {
  const pages = [];
  for (let offset = 0; offset < bytes.length;) {
    const view = new DataView(bytes.buffer, bytes.byteOffset + offset);
    assert.equal(String.fromCharCode(...bytes.subarray(offset, offset + 4)), 'OggS');
    const count = bytes[offset + 26], lacing = [...bytes.subarray(offset + 27, offset + 27 + count)];
    const size = 27 + count + lacing.reduce((a, b) => a + b, 0);
    const page = bytes.slice(offset, offset + size), crc = new DataView(page.buffer).getUint32(22, true);
    page.fill(0, 22, 26);
    pages.push({flags: bytes[offset + 5], granule: Number(view.getBigInt64(6, true)), serial: view.getUint32(14, true), sequence: view.getUint32(18, true),
      lacing, crcOk: crc === oggCrc(page), body: bytes.subarray(offset + 27 + count, offset + size)});
    offset += size;
  }
  return pages;
}

test('the Ogg CRC is the non-reflected CRC-32 with polynomial 0x04c11db7 and no final xor', () => {
  assert.equal(oggCrc(new TextEncoder().encode('123456789')), 0x89a1897f);
  assert.equal(oggCrc(new Uint8Array(0)), 0);
});

test('an Opus packet says how many 48 kHz samples it holds', () => {
  assert.equal(opusPacketSamples(SILENCE), 960, 'CELT 20 ms');
  assert.equal(opusPacketSamples(Uint8Array.of(0x78)), 960, 'hybrid 20 ms');
  assert.equal(opusPacketSamples(Uint8Array.of(0x09)), 1920, 'SILK 20 ms, code 1: two frames');
  assert.equal(opusPacketSamples(Uint8Array.of(0x80)), 120, 'CELT 2.5 ms');
  assert.throws(() => opusPacketSamples(Uint8Array.of(0x0b)), /Invalid/u, 'code 3 without its frame count');
  assert.equal(opusPacketSamples(Uint8Array.of(0xfb, 0x03)), 960 * 3, 'code 3: frame count in the second byte');
  assert.throws(() => opusPacketSamples(new Uint8Array(0)), /Empty/u);
});

test('lacing splits a packet into 255-byte segments ended by a shorter one', () => {
  const page = oggPage({packets: [new Uint8Array(255), new Uint8Array(300)], granule: 7, serial: 9, sequence: 3});
  const [read] = readPages(page);
  assert.deepEqual(read.lacing, [255, 0, 255, 45]);
  assert.equal(read.crcOk, true);
  assert.deepEqual([read.granule, read.serial, read.sequence], [7, 9, 3]);
});

test('an Ogg Opus stream: OpusHead and OpusTags pages, audio pages with 48 kHz granules, an exact last page', () => {
  const writer = new OggOpusWriter({description: opusHead().buffer, serial: 42});
  const pages = [...writer.header()];
  for (let i = 0; i < 120; i++) pages.push(...writer.push(SILENCE));
  const source = 120 * 960 - 500; // the encoder padded the end
  pages.push(...writer.end(source));
  const read = readPages(join(pages));
  assert.ok(read.every((page) => page.crcOk && page.serial === 42));
  assert.deepEqual(read.map((page) => page.sequence), read.map((_, i) => i));
  assert.equal(read[0].flags, 2, 'first page: beginning of stream');
  assert.equal(String.fromCharCode(...read[0].body.subarray(0, 8)), 'OpusHead');
  assert.equal(String.fromCharCode(...read[1].body.subarray(0, 8)), 'OpusTags');
  assert.deepEqual([read[0].granule, read[1].granule], [0, 0]);
  const audio = read.slice(2);
  assert.deepEqual(audio.map((page) => page.lacing.length), [50, 50, 20], 'about a second per page');
  assert.deepEqual(audio.map((page) => page.granule), [50 * 960, 100 * 960, 312 + source]);
  assert.equal(audio.at(-1).flags, 4, 'last page: end of stream');
});

test('the end trims only padding the last page holds, and never lengthens the audio', () => {
  const write = (packets, samples) => { const writer = new OggOpusWriter({description: opusHead()}); writer.header(); for (let i = 0; i < packets; i++) writer.push(SILENCE); return writer.end(samples); };
  assert.throws(() => write(10, 10 * 960), /shorter than its source/u, 'the pre-skip must be encoded too');
  assert.throws(() => write(51, 49 * 960 - 312), /exceeds the last page/u);
  assert.doesNotThrow(() => write(51, 50 * 960 - 312));
  const writer = new OggOpusWriter({description: opusHead()});
  writer.push(SILENCE); writer.end(500);
  assert.throws(() => writer.push(SILENCE), /already ended/u);
});

test('the OpusHead must come from the encoder', () => {
  assert.equal(readOpusHead(new DataView(opusHead({preSkip: 120}).buffer)).preSkip, 120);
  assert.throws(() => new OggOpusWriter({description: new Uint8Array(19)}), /OpusHead/u);
  assert.equal(opusSamples(44100, 44100), 48000);
  assert.equal(opusSamples(1, 44100), 1);
});
