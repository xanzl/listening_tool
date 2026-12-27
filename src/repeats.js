import { downsampleTo } from './segmenter.js';

/**
 * Options for finding adjacent segments that contain the same recording.
 *
 * Audio is compared on a short, downsampled window. Copies pulled from the
 * same listening file are normally identical (or very close after lossy
 * encoding), so a normalized waveform correlation is both simple and strong.
 */
export const REPEAT_CONFIG = Object.freeze({
  comparisonSampleRate: 4000,
  maxCompareSeconds: 8,
  maxLagMs: 80,
  minSimilarity: 0.9,
  durationToleranceSeconds: 0.2,
  durationToleranceRatio: 0.015,
  minOverlapSeconds: 1,
  coarseLagStep: 8,
  quickCheckSeconds: 1.5,
  quickCheckSimilarity: 0.55,
});

export const GENERIC_GROUP_CONFIG = Object.freeze({
  maxDurationDifferenceSeconds: 4,
});

function prepareSegment(segment, samples, sampleRate, config) {
  const start = Math.max(0, Math.floor(segment.start * sampleRate));
  const end = Math.min(samples.length, Math.ceil(segment.end * sampleRate));
  const slice = samples.subarray(start, Math.max(start, end));
  const rate = Math.min(sampleRate, config.comparisonSampleRate);
  let data = rate < sampleRate ? downsampleTo(slice, sampleRate, rate) : slice.slice();
  const maxSamples = Math.max(1, Math.round(config.maxCompareSeconds * rate));
  if (data.length > maxSamples) data = data.subarray(0, maxSamples);

  return {
    data,
    rate,
    duration: Math.max(0, segment.end - segment.start),
  };
}

function correlationAtLag(a, b, lag, minOverlap) {
  let startA = 0;
  let startB = 0;

  if (lag > 0) startB = lag;
  else if (lag < 0) startA = -lag;

  const overlap = Math.min(a.length - startA, b.length - startB);
  if (overlap <= 0 || overlap < minOverlap) return -1;

  let sumA = 0;
  let sumB = 0;
  let sumAA = 0;
  let sumBB = 0;
  let sumAB = 0;

  for (let i = 0; i < overlap; i += 1) {
    const x = a[startA + i];
    const y = b[startB + i];
    sumA += x;
    sumB += y;
    sumAA += x * x;
    sumBB += y * y;
    sumAB += x * y;
  }

  const numerator = overlap * sumAB - sumA * sumB;
  const varianceA = overlap * sumAA - sumA * sumA;
  const varianceB = overlap * sumBB - sumB * sumB;
  if (varianceA <= 1e-12 || varianceB <= 1e-12) return 0;
  return numerator / Math.sqrt(varianceA * varianceB);
}

function bestCorrelation(a, b, rate, config) {
  const shortest = Math.min(a.length, b.length);
  if (shortest < 1) return -1;
  const minOverlap = Math.min(
    Math.max(1, Math.round(config.minOverlapSeconds * rate)),
    Math.max(1, Math.floor(shortest * 0.6)),
  );
  const maxLag = Math.min(
    Math.round((config.maxLagMs / 1000) * rate),
    Math.max(0, shortest - minOverlap),
  );
  const coarseStep = Math.max(1, Math.round(config.coarseLagStep));

  let bestScore = -1;
  let bestLag = 0;

  for (let lag = -maxLag; lag <= maxLag; lag += coarseStep) {
    const score = correlationAtLag(a, b, lag, minOverlap);
    if (score > bestScore) {
      bestScore = score;
      bestLag = lag;
    }
  }

  for (let lag = bestLag - coarseStep; lag <= bestLag + coarseStep; lag += 1) {
    if (lag < -maxLag || lag > maxLag) continue;
    const score = correlationAtLag(a, b, lag, minOverlap);
    if (score > bestScore) {
      bestScore = score;
      bestLag = lag;
    }
  }

  return bestScore;
}

function areRepeats(a, b, config) {
  const tolerance = Math.max(
    config.durationToleranceSeconds,
    Math.max(a.duration, b.duration) * config.durationToleranceRatio,
  );
  if (Math.abs(a.duration - b.duration) > tolerance) return false;
  if (a.rate !== b.rate) return false;

  const shortest = Math.min(a.data.length, b.data.length);
  if (shortest < 1) return false;

  // Most adjacent segments are not duplicates. A short prefix match is cheap
  // and rejects them early; real repeats still go through the full comparison.
  const quickLength = Math.floor(config.quickCheckSeconds * a.rate);
  if (quickLength > 0 && shortest > quickLength * 1.25) {
    const quickScore = bestCorrelation(
      a.data.subarray(0, quickLength),
      b.data.subarray(0, quickLength),
      a.rate,
      config,
    );
    if (quickScore < config.quickCheckSimilarity) return false;
  }

  return bestCorrelation(a.data, b.data, a.rate, config) >= config.minSimilarity;
}

/**
 * Group adjacent segments that are the same recording played again.
 * Non-repeated segments become one-item groups, so the result is always a
 * partition of the input indexes. For example:
 *
 *   [A, A, B, C, C] -> [[0, 1], [2], [3, 4]]
 *
 * The caller supplies the mono decoded samples. Segments are compared in
 * place and no audio is cut or discarded.
 */
export function findRepeatedGroups(segments, samples, sampleRate, options = {}) {
  if (!Array.isArray(segments) || segments.length === 0) return [];
  if (!samples?.length || !(sampleRate > 0)) {
    return segments.map((_, index) => [index]);
  }

  const config = { ...REPEAT_CONFIG, ...options };
  const prepared = segments.map((segment) =>
    prepareSegment(segment, samples, sampleRate, config),
  );
  const groups = [];

  let start = 0;
  while (start < segments.length) {
    let end = start;
    while (end + 1 < segments.length && areRepeats(prepared[end], prepared[end + 1], config)) {
      end += 1;
    }

    const group = [];
    for (let index = start; index <= end; index += 1) group.push(index);
    groups.push(group);
    start = end + 1;
  }

  return groups;
}

function segmentDuration(segment) {
  const duration = Number(segment?.duration);
  if (Number.isFinite(duration)) return duration;
  const start = Number(segment?.start);
  const end = Number(segment?.end);
  return Number.isFinite(start) && Number.isFinite(end) ? Math.max(0, end - start) : 0;
}

/**
 * A position-based alternative to waveform duplicate detection, for audio
 * known to repeat each item. Every adjacent pair is eligible when the
 * segment durations differ by at most the configured tolerance.
 *
 * Pairing is chosen across the whole run rather than from fixed
 * slots: it prefers the largest number of valid pairs, then the smallest
 * total duration difference. This keeps one extra or unmatched segment from
 * shifting every later pair.
 */
export function buildGenericGroups(segments, options = {}) {
  if (!Array.isArray(segments) || segments.length === 0) return [];

  const differenceSetting = Number(
    options.maxDurationDifferenceSeconds ??
      GENERIC_GROUP_CONFIG.maxDurationDifferenceSeconds,
  );
  const maxDifference = Number.isFinite(differenceSetting)
    ? Math.max(0, differenceSetting)
    : GENERIC_GROUP_CONFIG.maxDurationDifferenceSeconds;

  const groups = [];

  const length = segments.length;
  const bestPairCount = new Array(length + 2).fill(0);
  const bestPairCost = new Array(length + 2).fill(0);
  const pairStartsHere = new Array(length).fill(false);

  for (let index = length - 1; index >= 0; index -= 1) {
    let pairCount = bestPairCount[index + 1];
    let pairCost = bestPairCost[index + 1];
    let pairHere = false;

    if (index + 1 < length) {
      const difference = Math.abs(
        segmentDuration(segments[index]) - segmentDuration(segments[index + 1]),
      );
      if (difference <= maxDifference + 1e-9) {
        const nextPairCount = 1 + bestPairCount[index + 2];
        const nextPairCost = difference + bestPairCost[index + 2];
        if (
          nextPairCount > pairCount ||
          (nextPairCount === pairCount && nextPairCost <= pairCost)
        ) {
          pairCount = nextPairCount;
          pairCost = nextPairCost;
          pairHere = true;
        }
      }
    }

    bestPairCount[index] = pairCount;
    bestPairCost[index] = pairCost;
    pairStartsHere[index] = pairHere;
  }

  for (let index = 0; index < length; ) {
    if (pairStartsHere[index]) {
      groups.push([index, index + 1]);
      index += 2;
    } else {
      groups.push([index]);
      index += 1;
    }
  }

  return groups;
}
