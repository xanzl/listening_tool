import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { detectSegments, prepareAnalysis } from '../src/segmenter.js';
import { findRepeatedGroups } from '../src/repeats.js';

function parsePcm16Wav(buffer) {
  assert.equal(buffer.toString('ascii', 0, 4), 'RIFF');
  assert.equal(buffer.toString('ascii', 8, 12), 'WAVE');

  let offset = 12;
  let format = null;
  let channels = 0;
  let sampleRate = 0;
  let bits = 0;
  let dataOffset = -1;
  let dataSize = 0;

  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    if (id === 'fmt ') {
      format = buffer.readUInt16LE(offset + 8);
      channels = buffer.readUInt16LE(offset + 10);
      sampleRate = buffer.readUInt32LE(offset + 12);
      bits = buffer.readUInt16LE(offset + 22);
    }
    if (id === 'data') {
      dataOffset = offset + 8;
      dataSize = size;
      break;
    }
    offset += 8 + size + (size % 2);
  }

  assert.ok(dataOffset >= 0, 'demo WAV should have a data chunk');
  assert.equal(format, 1);
  assert.equal(channels, 1);
  assert.equal(bits, 16);

  const frames = Math.floor(dataSize / (channels * (bits / 8)));
  const samples = new Float32Array(frames);
  for (let i = 0; i < frames; i += 1) {
    samples[i] = buffer.readInt16LE(dataOffset + i * 2) / 32768;
  }
  return { samples, sampleRate };
}

test('bundled demo audio decodes into three repeated listening groups', async () => {
  const demoPath = fileURLToPath(new URL('../demo/demo.wav', import.meta.url));
  const buffer = await readFile(demoPath);
  const { samples, sampleRate } = parsePcm16Wav(buffer);
  const result = detectSegments(prepareAnalysis(samples, sampleRate));
  const groups = findRepeatedGroups(result.segments, samples, sampleRate);

  assert.equal(result.fallback, false);
  assert.equal(result.segments.length, 6);
  assert.deepEqual(groups, [[0, 1], [2, 3], [4, 5]]);
  assert.ok(result.segments.every((segment) => segment.duration > 4));
  assert.ok(result.segments.every((segment, index, all) => index === 0 || segment.start >= all[index - 1].end));
});
