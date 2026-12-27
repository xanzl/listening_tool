import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildMp3SliceHeader,
  createMp3SliceBlob,
  findMp3SliceStart,
  isValidPlaybackPlan,
  parseMp3PlaybackPlan,
} from '../src/mp3-playback.js';

const MPEG1_BITRATE_INDEX = Object.freeze({
  32: 1,
  40: 2,
  48: 3,
  56: 4,
  64: 5,
  80: 6,
  96: 7,
  112: 8,
  128: 9,
  160: 10,
  192: 11,
  224: 12,
  256: 13,
  320: 14,
});

function frameHeader(bitrateKbps, { sampleRateIndex = 0, padding = 0, channelMode = 0 } = {}) {
  const bitrateIndex = MPEG1_BITRATE_INDEX[bitrateKbps];
  assert.ok(bitrateIndex, `unsupported test bitrate ${bitrateKbps}`);
  return [
    0xff,
    0xfb,
    ((bitrateIndex << 4) | (sampleRateIndex << 2) | (padding << 1)) & 0xff,
    (channelMode << 6) & 0xff,
  ];
}

function frameLengthFor(bitrateKbps, padding = 0) {
  return Math.floor((144 * bitrateKbps * 1000) / 44100) + padding;
}

function writeUint32BE(bytes, offset, value) {
  bytes[offset] = (value >>> 24) & 0xff;
  bytes[offset + 1] = (value >>> 16) & 0xff;
  bytes[offset + 2] = (value >>> 8) & 0xff;
  bytes[offset + 3] = value & 0xff;
}

function readUint32BE(bytes, offset) {
  return (
    ((bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0
  );
}

function makeMp3Fixture({
  audioBitrates = [128, 64, 128, 96, 160, 128, 64, 128],
  flags = 0x0f,
  id3Size = 20,
  trailingTag = true,
  xingMagic = 'Xing',
  xingOffset = 36,
  corruptFrameIndex = -1,
} = {}) {
  const id3Length = id3Size > 0 ? 10 + id3Size : 0;
  const id3 = new Uint8Array(id3Length);
  if (id3Size > 0) {
    id3.set([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, id3Size]);
  }

  const infoLength = frameLengthFor(64);
  const infoFrame = new Uint8Array(infoLength);
  infoFrame.set(frameHeader(64), 0);
  for (let i = 4; i < infoLength; i += 1) infoFrame[i] = (i * 13) & 0xff;
  const magic = new TextEncoder().encode(xingMagic);
  infoFrame.set(magic, xingOffset);
  writeUint32BE(infoFrame, xingOffset + 4, flags);
  writeUint32BE(infoFrame, xingOffset + 8, audioBitrates.length);
  writeUint32BE(infoFrame, xingOffset + 12, 123456);
  for (let i = 0; i < 100; i += 1) {
    infoFrame[xingOffset + 16 + i] = i * 2;
  }
  const lame = new TextEncoder().encode('LAME3.101');
  infoFrame.set(lame, Math.min(infoLength - lame.length, xingOffset + 120));

  const frames = [];
  const offsets = [];
  let cursor = id3Length + infoLength;
  audioBitrates.forEach((bitrate, index) => {
    const length = frameLengthFor(bitrate, index % 2);
    const frame = new Uint8Array(length);
    if (index !== corruptFrameIndex) {
      frame.set(frameHeader(bitrate, { padding: index % 2 }), 0);
      for (let i = 4; i < length; i += 1) {
        frame[i] = ((index + 1) * 29 + i * 7) & 0x7f;
      }
    }
    offsets.push(cursor);
    frames.push(frame);
    cursor += length;
  });

  const trailing = trailingTag ? new Uint8Array(128) : new Uint8Array(0);
  if (trailingTag) {
    trailing.set([0x54, 0x41, 0x47]);
  }

  const bytes = new Uint8Array(cursor + trailing.length);
  bytes.set(id3, 0);
  bytes.set(infoFrame, id3Length);
  let position = id3Length + infoLength;
  for (const frame of frames) {
    bytes.set(frame, position);
    position += frame.length;
  }
  bytes.set(trailing, position);

  return {
    bytes,
    infoFrame,
    infoLength,
    id3Length,
    offsets,
    xingOffset,
    frameSec: 1152 / 44100,
  };
}

test('parses Xing/Info MP3 frame offsets and skips ID3 and trailing tags', () => {
  const fixture = makeMp3Fixture();
  const plan = parseMp3PlaybackPlan(fixture.bytes.buffer);

  assert.ok(plan);
  assert.equal(plan.v, 1);
  assert.equal(plan.xingOffset, fixture.xingOffset);
  assert.deepEqual(Array.from(plan.infoFrame), Array.from(fixture.infoFrame));
  assert.deepEqual(Array.from(plan.frameOffsets), fixture.offsets);
  assert.ok(Math.abs(plan.frameSec - fixture.frameSec) < 1e-12);
  assert.equal(isValidPlaybackPlan(plan), true);
  assert.equal(isValidPlaybackPlan(null), false);
  assert.equal(isValidPlaybackPlan({ ...plan, v: 2 }), false);
  assert.equal(isValidPlaybackPlan({ ...plan, frameOffsets: [] }), false);
});

test('accepts Info headers with any flag combination and typed-array views', () => {
  for (const magic of ['Xing', 'Info']) {
    for (const flags of [0, 1, 2, 3, 0x0f]) {
      const fixture = makeMp3Fixture({ flags, xingMagic: magic });
      const view = new Uint8Array(fixture.bytes.length + 5);
      view.set(fixture.bytes, 5);
      const plan = parseMp3PlaybackPlan(view.subarray(5));
      assert.ok(plan, `${magic} flags=${flags} should parse`);
      assert.equal(plan.frameOffsets.length, 8);
    }
  }
});

test('rejects files without a usable Xing/Info frame or with broken frame chains', () => {
  assert.equal(parseMp3PlaybackPlan(new ArrayBuffer(0)), null);
  assert.equal(parseMp3PlaybackPlan(makeMp3Fixture({ xingMagic: 'Ying' }).bytes.buffer), null);
  assert.equal(parseMp3PlaybackPlan(makeMp3Fixture({ corruptFrameIndex: 3 }).bytes.buffer), null);
  assert.equal(
    parseMp3PlaybackPlan(makeMp3Fixture({ audioBitrates: [128] }).bytes.buffer),
    null,
  );

  const fixture = makeMp3Fixture();
  const truncated = fixture.bytes.slice(0, fixture.offsets.at(-1) + 50);
  assert.equal(parseMp3PlaybackPlan(truncated), null);
});

test('findMp3SliceStart rounds up to a frame boundary and stays in bounds', () => {
  const { frameSec, bytes } = makeMp3Fixture();
  const plan = parseMp3PlaybackPlan(bytes.buffer);
  const frames = plan.frameOffsets.length;

  assert.deepEqual(findMp3SliceStart(plan, 0), { frameIndex: 0, startTime: 0 });
  assert.equal(findMp3SliceStart(plan, -5).frameIndex, 0);

  const exact = findMp3SliceStart(plan, frameSec * 3);
  assert.equal(exact.frameIndex, 3);
  assert.ok(Math.abs(exact.startTime - frameSec * 3) < 1e-9);

  const inside = findMp3SliceStart(plan, frameSec * 3 + 0.001);
  assert.equal(inside.frameIndex, 4);
  assert.ok(Math.abs(inside.startTime - frameSec * 4) < 1e-9);

  const beforeBoundary = findMp3SliceStart(plan, frameSec * 3 - 0.001);
  assert.equal(beforeBoundary.frameIndex, 3);

  const clamped = findMp3SliceStart(plan, 99999);
  assert.equal(clamped.frameIndex, frames - 1);
  assert.ok(Math.abs(clamped.startTime - frameSec * (frames - 1)) < 1e-9);
});

test('buildMp3SliceHeader rewrites counts and drops the coarse TOC without mutating the plan', () => {
  const fixture = makeMp3Fixture();
  const plan = parseMp3PlaybackPlan(fixture.bytes.buffer);
  const originalInfo = Uint8Array.from(plan.infoFrame);
  const frameIndex = 3;
  const header = buildMp3SliceHeader(plan, frameIndex, fixture.bytes.length);

  assert.deepEqual(Array.from(plan.infoFrame), Array.from(originalInfo));
  assert.equal(header.length, fixture.infoLength);
  assert.equal(readUint32BE(header, plan.xingOffset + 4), 0x03);
  assert.equal(readUint32BE(header, plan.xingOffset + 8), plan.frameOffsets.length - frameIndex);
  assert.equal(
    readUint32BE(header, plan.xingOffset + 12),
    fixture.infoLength + (fixture.bytes.length - plan.frameOffsets[frameIndex]),
  );
  const markerOffset = header.findIndex(
    (byte, index) =>
      index > plan.xingOffset + 100 &&
      String.fromCharCode(...header.subarray(index, index + 4)) === 'LAME',
  );
  assert.ok(markerOffset > 0);
  assert.equal(
    String.fromCharCode(...header.subarray(markerOffset, markerOffset + 9)),
    'LAME3.101',
  );
});

test('createMp3SliceBlob keeps the original audio frames and yields a parseable slice', async () => {
  const fixture = makeMp3Fixture();
  const plan = parseMp3PlaybackPlan(fixture.bytes.buffer);
  const file = new Blob([fixture.bytes], { type: 'audio/mpeg' });
  const targetTime = fixture.frameSec * 2 + 0.001;
  const slice = createMp3SliceBlob(file, plan, targetTime);

  assert.equal(slice.frameIndex, 3);
  assert.ok(Math.abs(slice.startTime - fixture.frameSec * 3) < 1e-9);
  assert.equal(slice.blob.type, 'audio/mpeg');
  assert.equal(
    slice.blob.size,
    fixture.infoLength + (file.size - plan.frameOffsets[3]),
  );

  const bytes = new Uint8Array(await slice.blob.arrayBuffer());
  const expectedHeader = buildMp3SliceHeader(plan, 3, file.size);
  assert.deepEqual(bytes.subarray(0, fixture.infoLength), expectedHeader);
  assert.deepEqual(bytes.subarray(fixture.infoLength), fixture.bytes.subarray(plan.frameOffsets[3]));

  const reparsed = parseMp3PlaybackPlan(bytes.buffer);
  assert.ok(reparsed);
  assert.equal(reparsed.frameOffsets.length, plan.frameOffsets.length - 3);
  assert.equal(reparsed.frameOffsets[0], fixture.infoLength);
});
