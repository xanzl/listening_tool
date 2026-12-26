import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_CONFIG,
  computeAutoThresholdDb,
  computeFrameDb,
  detectSegments,
  downsampleTo,
  mixDown,
  normalizeConfig,
  prepareAnalysis,
} from '../src/segmenter.js';

const FRAME_SEC = 0.02;

function closeTo(actual, expected, tolerance = 0.001) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `expected ${actual} to be within ${tolerance} of ${expected}`,
  );
}

function makeToneAudio(duration, sections, sampleRate = 16000) {
  const samples = new Float32Array(Math.round(duration * sampleRate));
  for (const section of sections) {
    const start = Math.round(section.start * sampleRate);
    const end = Math.round(section.end * sampleRate);
    const frequency = section.frequency ?? 220;
    const amplitude = section.amplitude ?? 0.25;
    for (let i = start; i < end; i += 1) {
      samples[i] = Math.sin((2 * Math.PI * frequency * i) / sampleRate) * amplitude;
    }
  }
  return samples;
}

function makeFrameAnalysis(duration, runs, backgroundDb = -60) {
  const count = Math.round(duration / FRAME_SEC);
  const db = new Float32Array(count).fill(backgroundDb);
  for (const [start, end, value] of runs) {
    const from = Math.round(start / FRAME_SEC);
    const to = Math.round(end / FRAME_SEC);
    db.fill(value, from, to);
  }
  return { db, frameSec: FRAME_SEC, duration };
}

test('format helpers are covered by separate tests; constants stay stable', () => {
  assert.equal(DEFAULT_CONFIG.minSilenceMs, 1000);
  assert.equal(DEFAULT_CONFIG.minSegmentMs, 4000);
  assert.equal(DEFAULT_CONFIG.splitStrength, 1);
  assert.equal(normalizeConfig({ splitStrength: 99 }).splitStrength, 5);
  assert.equal(normalizeConfig({ minSilenceMs: -5 }).minSilenceMs, 0);
});

test('mixDown averages stereo channels and downsampleTo preserves duration', () => {
  const mono = mixDown([
    new Float32Array([1, 0, -1]),
    new Float32Array([0, 1, -1]),
  ]);
  assert.deepEqual(Array.from(mono), [0.5, 0.5, -1]);

  const source = makeToneAudio(1, [{ start: 0, end: 1 }], 48000);
  const downsampled = downsampleTo(source, 48000, 16000);
  assert.equal(downsampled.length, 16000);
  assert.ok(Math.abs(downsampled.length / 16000 - source.length / 48000) < 0.001);
});

test('computeFrameDb measures silence and tone loudness', () => {
  const samples = new Float32Array(16000);
  samples.fill(0.25, 8000, 16000);
  const frames = computeFrameDb(samples, 16000, 20);
  assert.equal(frames.frameCount, 50);
  assert.equal(frames.frameSec, FRAME_SEC);
  closeTo(frames.db[0], -100);
  closeTo(frames.db[49], -12, 0.1);
});

test('detects three clear sections separated by long pauses', () => {
  const audio = makeToneAudio(21.5, [
    { start: 1, end: 6, frequency: 220 },
    { start: 7, end: 12.5, frequency: 330 },
    { start: 14, end: 19, frequency: 440 },
  ]);
  const analysis = prepareAnalysis(audio, 16000);
  const result = detectSegments(analysis);

  assert.equal(result.fallback, false);
  assert.equal(result.segments.length, 3);
  closeTo(result.segments[0].start, 0.92);
  closeTo(result.segments[0].end, 6.08);
  closeTo(result.segments[1].start, 6.92);
  closeTo(result.segments[1].end, 12.58);
  closeTo(result.segments[2].start, 13.92);
  closeTo(result.segments[2].end, 19.08);
});

test('active runs shorter than the default 4 seconds are dropped', () => {
  const audio = makeToneAudio(14, [
    { start: 1, end: 3 },
    { start: 4, end: 6 },
    { start: 7, end: 12 },
  ]);
  const result = detectSegments(prepareAnalysis(audio, 16000));

  assert.equal(result.fallback, false);
  assert.equal(result.segments.length, 1);
  closeTo(result.segments[0].start, 6.92);
  closeTo(result.segments[0].end, 12.08);
});

test('minSilenceMs controls how short pauses are merged', () => {
  const audio = makeToneAudio(21.5, [
    { start: 1, end: 6 },
    { start: 7, end: 12.5 },
    { start: 14, end: 19 },
  ]);
  const analysis = prepareAnalysis(audio, 16000);

  const shortPauses = detectSegments(analysis, { minSilenceMs: 600 });
  const longPauses = detectSegments(analysis, { minSilenceMs: 1600 });

  assert.equal(shortPauses.segments.length, 3);
  assert.equal(longPauses.segments.length, 1);
  assert.equal(longPauses.fallback, false);
  closeTo(longPauses.segments[0].start, 0.92);
  closeTo(longPauses.segments[0].end, 19.08);
});

test('short active blips shorter than minSegmentMs are discarded', () => {
  const audio = makeToneAudio(8, [
    { start: 1, end: 3 },
    { start: 3.8, end: 4.2 },
    { start: 5, end: 7 },
  ]);
  const result = detectSegments(prepareAnalysis(audio, 16000), {
    minSilenceMs: 300,
    minSegmentMs: 1000,
  });

  assert.equal(result.segments.length, 2);
  closeTo(result.segments[0].start, 0.92);
  closeTo(result.segments[0].end, 3.08);
  closeTo(result.segments[1].start, 4.92);
  closeTo(result.segments[1].end, 7.08);
});

test('splitStrength changes the silence threshold and can add cuts', () => {
  const analysis = makeFrameAnalysis(14, [
    [1, 6, -15],
    [6, 7, -40],
    [7, 12, -15],
  ]);

  const gentle = detectSegments(analysis, { splitStrength: 1 });
  const standard = detectSegments(analysis, { splitStrength: 3 });
  const aggressive = detectSegments(analysis, { splitStrength: 5 });

  closeTo(gentle.baseThresholdDb, -46.5);
  closeTo(gentle.thresholdDb, gentle.baseThresholdDb - 8);
  closeTo(aggressive.thresholdDb, aggressive.baseThresholdDb + 8);

  assert.equal(gentle.segments.length, 1);
  assert.equal(standard.segments.length, 1);
  assert.equal(aggressive.segments.length, 2);
  closeTo(aggressive.segments[0].start, 0.92);
  closeTo(aggressive.segments[0].end, 6.08);
  closeTo(aggressive.segments[1].start, 6.92);
  closeTo(aggressive.segments[1].end, 12.08);
});

test('padding is clamped and adjacent segments never overlap', () => {
  const audio = makeToneAudio(4, [
    { start: 1, end: 2 },
    { start: 2.1, end: 3.1 },
  ]);
  const result = detectSegments(prepareAnalysis(audio, 16000), {
    minSilenceMs: 50,
    minSegmentMs: 1000,
    paddingMs: 80,
  });

  assert.equal(result.segments.length, 2);
  assert.ok(result.segments[0].end <= result.segments[1].start + 1e-9);
  closeTo(result.segments[0].start, 0.92);
  closeTo(result.segments[1].end, 3.18);
});

test('silence-only audio falls back and pause-free audio stays one whole-file segment', () => {
  const silence = new Float32Array(16000 * 4);
  const silenceResult = detectSegments(prepareAnalysis(silence, 16000));
  assert.equal(silenceResult.fallback, true);
  assert.equal(silenceResult.segments.length, 1);
  closeTo(silenceResult.segments[0].start, 0);
  closeTo(silenceResult.segments[0].end, 4);

  const continuous = makeToneAudio(4, [{ start: 0, end: 4 }]);
  const continuousResult = detectSegments(prepareAnalysis(continuous, 16000));
  assert.equal(continuousResult.segments.length, 1);
  closeTo(continuousResult.segments[0].start, 0);
  closeTo(continuousResult.segments[0].end, 4);
});

test('auto threshold stays below the loud level and above digital silence', () => {
  const frames = makeFrameAnalysis(5, [[1, 3, -15]], -85);
  assert.ok(computeAutoThresholdDb(frames.db) < -15);
  assert.ok(computeAutoThresholdDb(frames.db) > -85);

  const empty = detectSegments({ db: new Float32Array(0), frameSec: FRAME_SEC, duration: 0 });
  assert.deepEqual(empty.segments, []);
});
