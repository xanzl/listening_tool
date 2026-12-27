import test from 'node:test';
import assert from 'node:assert/strict';

import {
  GENERIC_GROUP_CONFIG,
  buildGenericGroups,
  findRepeatedGroups,
} from '../src/repeats.js';

const SAMPLE_RATE = 8000;

function makeNoise(seconds, seed, gain = 1) {
  const length = Math.round(seconds * SAMPLE_RATE);
  const samples = new Float32Array(length);
  let state = seed >>> 0;

  for (let i = 0; i < length; i += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const noise = ((state >>> 8) / 0xffffff) * 2 - 1;
    const position = i / SAMPLE_RATE;
    const envelope = 0.22 + 0.78 * Math.abs(Math.sin(position * 4.7 + seed * 0.17));
    samples[i] = noise * envelope * 0.25 * gain;
  }
  return samples;
}

function place(buffer, samples, startSeconds, gain = 1) {
  const start = Math.round(startSeconds * SAMPLE_RATE);
  for (let i = 0; i < samples.length; i += 1) {
    buffer[start + i] = (buffer[start + i] ?? 0) + samples[i] * gain;
  }
}

function segment(start, end, index) {
  return { index, start, end, duration: end - start };
}

test('groups adjacent identical audio, including a gain change and a small shift', () => {
  const buffer = new Float32Array(25 * SAMPLE_RATE);
  const a = makeNoise(5, 11);
  const b = makeNoise(5.4, 22);
  const c = makeNoise(5.3, 33);

  place(buffer, a, 0.5);
  // The second copy's content starts 20 ms after its detected segment start.
  place(buffer, a, 6.52, 0.65);
  place(buffer, b, 12.5);
  place(buffer, c, 18.6);

  const segments = [
    segment(0.5, 5.5, 0),
    segment(6.5, 11.5, 1),
    segment(12.5, 17.9, 2),
    segment(18.6, 23.9, 3),
  ];
  const groups = findRepeatedGroups(segments, buffer, SAMPLE_RATE);

  assert.deepEqual(groups, [[0, 1], [2], [3]]);
});

test('groups a run of three adjacent copies', () => {
  const buffer = new Float32Array(18 * SAMPLE_RATE);
  const a = makeNoise(5, 7);
  place(buffer, a, 0.5);
  place(buffer, a, 6.5, 0.8);
  place(buffer, a, 12.5, 0.55);

  const segments = [
    segment(0.5, 5.5, 0),
    segment(6.5, 11.5, 1),
    segment(12.5, 17.5, 2),
  ];
  assert.deepEqual(findRepeatedGroups(segments, buffer, SAMPLE_RATE), [[0, 1, 2]]);
});

test('different speech-like segments and non-adjacent copies are not grouped', () => {
  const buffer = new Float32Array(20 * SAMPLE_RATE);
  const a = makeNoise(5, 44);
  const b = makeNoise(5, 55);
  place(buffer, a, 0.5);
  place(buffer, b, 6.5);
  place(buffer, a, 12.5);

  const segments = [
    segment(0.5, 5.5, 0),
    segment(6.5, 11.5, 1),
    segment(12.5, 17.5, 2),
  ];
  assert.deepEqual(findRepeatedGroups(segments, buffer, SAMPLE_RATE), [[0], [1], [2]]);
});

test('a large duration difference prevents grouping even with shared audio', () => {
  const buffer = new Float32Array(12 * SAMPLE_RATE);
  const a = makeNoise(5, 9);
  place(buffer, a, 0.5);
  place(buffer, a, 6.5);

  const segments = [
    segment(0.5, 5.5, 0),
    segment(6.5, 10.5, 1),
  ];
  assert.deepEqual(findRepeatedGroups(segments, buffer, SAMPLE_RATE), [[0], [1]]);
});

test('empty inputs and missing audio degrade safely', () => {
  assert.deepEqual(findRepeatedGroups([], new Float32Array(1), SAMPLE_RATE), []);
  const segments = [segment(0, 5, 0), segment(6, 11, 1)];
  assert.deepEqual(findRepeatedGroups(segments, null, SAMPLE_RATE), [[0], [1]]);
});

function durationSegment(duration, index) {
  return { index, start: index * 10, end: index * 10 + duration, duration };
}

test('generic grouping pairs from the first segment', () => {
  const segments = [5, 5, 6, 6.5, 7, 8, 9].map(durationSegment);
  assert.deepEqual(buildGenericGroups(segments), [
    [0, 1],
    [2, 3],
    [4, 5],
    [6],
  ]);
});

test('generic grouping defaults to a 4 second duration tolerance', () => {
  assert.equal(GENERIC_GROUP_CONFIG.maxDurationDifferenceSeconds, 4);
  const segments = [1, 1, 10, 14].map(durationSegment);
  assert.deepEqual(buildGenericGroups(segments), [[0, 1], [2, 3]]);
});

test('generic grouping leaves pairs with duration differences over 4 seconds separate', () => {
  const segments = [5, 5, 6, 10.5, 7, 7].map(durationSegment);
  assert.deepEqual(buildGenericGroups(segments), [
    [0, 1],
    [2],
    [3],
    [4, 5],
  ]);
});

test('generic grouping respects a custom duration tolerance', () => {
  const segments = [1, 1, 10, 14].map(durationSegment);
  assert.deepEqual(
    buildGenericGroups(segments, { maxDurationDifferenceSeconds: 3 }),
    [[0, 1], [2], [3]],
  );
  assert.deepEqual(
    buildGenericGroups(segments, { maxDurationDifferenceSeconds: 4 }),
    [[0, 1], [2, 3]],
  );
  assert.deepEqual(
    buildGenericGroups(segments, { maxDurationDifferenceSeconds: 1 }),
    [[0, 1], [2], [3]],
  );
});

test('generic grouping treats a 4 second difference as mergeable and handles short lists', () => {
  const segments = [1, 1, 10, 14].map(durationSegment);
  assert.deepEqual(buildGenericGroups(segments), [[0, 1], [2, 3]]);
  assert.deepEqual(buildGenericGroups([durationSegment(5, 0)]), [[0]]);
  assert.deepEqual(
    buildGenericGroups([durationSegment(5, 0), durationSegment(5, 1)]),
    [[0, 1]],
  );
  assert.deepEqual(buildGenericGroups([]), []);
});

test('generic grouping keeps later pairs aligned after an unmatched segment', () => {
  const segments = [5, 5, 20, 8, 8, 10, 10].map(durationSegment);
  assert.deepEqual(buildGenericGroups(segments), [
    [0, 1],
    [2],
    [3, 4],
    [5, 6],
  ]);
});

test('generic grouping prefers the closest adjacent pair when durations overlap', () => {
  const segments = [5, 5, 7, 8, 8, 12, 12].map(durationSegment);
  assert.deepEqual(buildGenericGroups(segments), [
    [0, 1],
    [2],
    [3, 4],
    [5, 6],
  ]);
});
