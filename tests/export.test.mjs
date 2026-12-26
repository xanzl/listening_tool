import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildTimelineCsv,
  buildZip,
  crc32,
  encodeMonoWav,
  safeBaseName,
  sliceSamples,
} from '../src/export.js';
import { formatTime } from '../src/format.js';
import { computePeaks } from '../src/waveform.js';

test('formatTime formats clocks with optional tenths and hours', () => {
  assert.equal(formatTime(0), '00:00');
  assert.equal(formatTime(3.42), '00:03');
  assert.equal(formatTime(3.46, 1), '00:03.5');
  assert.equal(formatTime(59.96, 1), '01:00.0');
  assert.equal(formatTime(3723.42, 1), '1:02:03.4');
  assert.equal(formatTime(-10, 2), '00:00.00');
  assert.equal(formatTime(Number.NaN, 1), '00:00.0');
});

test('sliceSamples returns the exact requested range', () => {
  const samples = new Float32Array(100).map((_, index) => index);
  const slice = sliceSamples(samples, 10, 2.3, 4.8);
  assert.equal(slice.length, 25);
  assert.equal(slice[0], 23);
  assert.equal(slice[24], 47);
  assert.equal(sliceSamples(samples, 10, 5, 2).length, 0);
});

test('encodeMonoWav writes a valid mono 16-bit PCM header and samples', () => {
  const samples = new Float32Array([-1, -0.5, 0, 0.5, 1]);
  const bytes = encodeMonoWav(samples, 16000);
  const view = new DataView(bytes.buffer);

  assert.equal(String.fromCharCode(...bytes.subarray(0, 4)), 'RIFF');
  assert.equal(String.fromCharCode(...bytes.subarray(8, 12)), 'WAVE');
  assert.equal(String.fromCharCode(...bytes.subarray(12, 16)), 'fmt ');
  assert.equal(String.fromCharCode(...bytes.subarray(36, 40)), 'data');
  assert.equal(bytes.length, 44 + samples.length * 2);
  assert.equal(view.getUint32(4, true), bytes.length - 8);
  assert.equal(view.getUint16(20, true), 1);
  assert.equal(view.getUint16(22, true), 1);
  assert.equal(view.getUint32(24, true), 16000);
  assert.equal(view.getUint32(28, true), 32000);
  assert.equal(view.getUint16(32, true), 2);
  assert.equal(view.getUint16(34, true), 16);
  assert.equal(view.getUint32(40, true), samples.length * 2);

  const decoded = [];
  for (let offset = 44; offset < bytes.length; offset += 2) {
    decoded.push(view.getInt16(offset, true));
  }
  assert.deepEqual(decoded, [-32768, -16384, 0, 16384, 32767]);
});

test('crc32 matches the standard check value', () => {
  const bytes = new TextEncoder().encode('123456789');
  assert.equal(crc32(bytes), 0xcbf43926);
});

test('buildZip creates readable stored entries with a central directory', async () => {
  const first = new TextEncoder().encode('hello');
  const second = new TextEncoder().encode('world');
  const blob = buildZip(
    [
      { name: 'first.txt', data: first },
      { name: 'nested/second.txt', data: second },
      { name: 'text.txt', data: 'third' },
    ],
    new Date(2026, 0, 2, 3, 4, 6),
  );
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const view = new DataView(bytes.buffer);

  assert.equal(bytes[0], 0x50);
  assert.equal(bytes[1], 0x4b);
  assert.equal(view.getUint32(bytes.length - 22, true), 0x06054b50);

  const decoder = new TextDecoder();
  let offset = 0;
  const seen = [];
  while (offset + 34 < bytes.length && view.getUint32(offset, true) === 0x04034b50) {
    const method = view.getUint16(offset + 8, true);
    const crc = view.getUint32(offset + 14, true);
    const size = view.getUint32(offset + 18, true);
    const nameLength = view.getUint16(offset + 26, true);
    const extraLength = view.getUint16(offset + 28, true);
    const nameStart = offset + 30;
    const name = decoder.decode(bytes.subarray(nameStart, nameStart + nameLength));
    const dataStart = nameStart + nameLength + extraLength;
    const data = bytes.subarray(dataStart, dataStart + size);

    assert.equal(method, 0);
    assert.equal(crc, crc32(data));
    assert.ok([first.length, second.length, 3].includes(size));
    seen.push([name, decoder.decode(data)]);
    offset = dataStart + size;
  }

  assert.deepEqual(seen, [
    ['first.txt', 'hello'],
    ['nested/second.txt', 'world'],
    ['text.txt', 'third'],
  ]);
  assert.equal(view.getUint32(offset, true), 0x02014b50);
  assert.equal(view.getUint16(bytes.length - 14, true), 3);
  assert.equal(view.getUint16(bytes.length - 12, true), 3);
});

test('timeline CSV includes BOM, header, and all segments', () => {
  const csv = buildTimelineCsv([
    { start: 0.92, end: 3.08, duration: 2.16 },
    { start: 3.92, end: 6.58, duration: 2.66 },
  ]);
  assert.equal(csv.charCodeAt(0), 0xfeff);
  assert.match(csv, /segment,start_seconds,end_seconds,start_time,end_time,duration_seconds/);
  assert.match(csv, /\r\n1,0\.92,3\.08,00:00\.9,00:03\.1,2\.16\r\n/);
  assert.match(csv, /\r\n2,3\.92,6\.58,00:03\.9,00:06\.6,2\.66\r\n/);
});

test('download filename stems are safe but keep Unicode', () => {
  assert.equal(safeBaseName('Unit 1: Listening?.mp3'), 'Unit 1 Listening');
  assert.equal(safeBaseName('听力材料 01.wav'), '听力材料 01');
  assert.equal(safeBaseName('a/b\\c.mp3'), 'a b c');
  assert.equal(safeBaseName('???'), 'audio');
  assert.equal(safeBaseName(''), 'audio');
});

test('computePeaks produces the requested envelope and max amplitude', () => {
  const samples = new Float32Array([0.1, -0.5, 0.25, 0.75, -0.25, 0]);
  const peaks = computePeaks(samples, 3);
  assert.equal(peaks.count, 3);
  assert.equal(peaks.min.length, 3);
  assert.equal(peaks.max.length, 3);
  assert.ok(peaks.max[1] >= 0.25);
  assert.ok(peaks.min[0] <= -0.5);
  assert.ok(peaks.maxAbs >= 0.75);
  assert.equal(computePeaks(new Float32Array(0)).count, 0);
});
