/**
 * Silence-based audio segmentation.
 *
 * This module is deliberately free of browser APIs so the detection logic can
 * be unit-tested in Node and reused in other tools.
 */

export const DEFAULT_CONFIG = Object.freeze({
  /** Length of each analysis frame. */
  frameMs: 20,
  /** Frames are downmixed and resampled to at most this rate for analysis. */
  analysisSampleRate: 16000,
  /** A quiet stretch at least this long can become a segment boundary. */
  minSilenceMs: 1000,
  /** Active stretches shorter than this are treated as noise and dropped. */
  minSegmentMs: 4000,
  /** Extra room kept before and after each detected speech run. */
  paddingMs: 80,
  /** 1 = fewer cuts (default), 3 = balanced, 5 = more cuts. */
  splitStrength: 1,
});

export const SPLIT_STRENGTH_LABELS = Object.freeze([
  '少切',
  '偏少',
  '标准',
  '偏多',
  '多切',
]);

export const SPLIT_STRENGTH_OFFSETS_DB = Object.freeze([-8, -4, 0, 4, 8]);

const DB_FLOOR = -100;

function clampNumber(value, min, max, fallback) {
  const numeric = Number(value);
  const safe = Number.isFinite(numeric) ? numeric : fallback;
  return Math.min(max, Math.max(min, safe));
}

export function normalizeConfig(input = {}) {
  const merged = { ...DEFAULT_CONFIG, ...input };
  return {
    frameMs: clampNumber(merged.frameMs, 5, 200, DEFAULT_CONFIG.frameMs),
    analysisSampleRate: Math.round(
      clampNumber(
        merged.analysisSampleRate,
        4000,
        48000,
        DEFAULT_CONFIG.analysisSampleRate,
      ),
    ),
    minSilenceMs: clampNumber(merged.minSilenceMs, 0, 600000, DEFAULT_CONFIG.minSilenceMs),
    minSegmentMs: clampNumber(merged.minSegmentMs, 0, 3600000, DEFAULT_CONFIG.minSegmentMs),
    paddingMs: clampNumber(merged.paddingMs, 0, 5000, DEFAULT_CONFIG.paddingMs),
    splitStrength: Math.round(
      clampNumber(merged.splitStrength, 1, 5, DEFAULT_CONFIG.splitStrength),
    ),
  };
}

/**
 * Average any number of equal-length channels into one mono channel.
 * Accepts an AudioBuffer's channel arrays, or any iterable of Float32Arrays.
 */
export function mixDown(channelData) {
  const channels = Array.from(channelData ?? []);
  if (channels.length === 0) return new Float32Array(0);
  if (channels.length === 1) return channels[0];

  const length = channels[0].length;
  const mono = new Float32Array(length);
  const scale = 1 / channels.length;

  for (const channel of channels) {
    for (let i = 0; i < length; i += 1) {
      mono[i] += (channel[i] ?? 0) * scale;
    }
  }

  return mono;
}

/**
 * Resample by averaging source samples inside each target sample interval.
 * Only used to make silence detection faster; audible audio is untouched.
 */
export function downsampleTo(samples, sourceRate, targetRate) {
  if (!samples?.length) return new Float32Array(0);
  if (!(sourceRate > 0) || !(targetRate > 0) || targetRate >= sourceRate) {
    return samples;
  }

  const ratio = sourceRate / targetRate;
  const outputLength = Math.max(1, Math.round(samples.length / ratio));
  const output = new Float32Array(outputLength);

  for (let i = 0; i < outputLength; i += 1) {
    const start = i * ratio;
    const end = Math.min(samples.length, start + ratio);
    const first = Math.floor(start);
    const last = Math.ceil(end);
    let sum = 0;
    let weightSum = 0;

    for (let j = first; j < last; j += 1) {
      const weight = Math.min(j + 1, end) - Math.max(j, start);
      if (weight > 0) {
        sum += samples[j] * weight;
        weightSum += weight;
      }
    }

    output[i] = weightSum > 0 ? sum / weightSum : 0;
  }

  return output;
}

/**
 * Compute RMS loudness for consecutive, non-overlapping frames.
 * Returns dBFS values (clamped at -100 dB) and the exact frame duration.
 */
export function computeFrameDb(samples, sampleRate, frameMs = DEFAULT_CONFIG.frameMs) {
  if (!(sampleRate > 0)) throw new Error('sampleRate must be greater than zero');
  if (!samples?.length) {
    return { db: new Float32Array(0), frameSamples: 0, frameSec: 0, frameCount: 0 };
  }

  const safeFrameMs = clampNumber(frameMs, 5, 200, DEFAULT_CONFIG.frameMs);
  const frameSamples = Math.max(1, Math.round((safeFrameMs / 1000) * sampleRate));
  const frameCount = Math.ceil(samples.length / frameSamples);
  const db = new Float32Array(frameCount);
  const frameSec = frameSamples / sampleRate;

  for (let frame = 0; frame < frameCount; frame += 1) {
    const start = frame * frameSamples;
    const end = Math.min(samples.length, start + frameSamples);
    let energy = 0;

    for (let i = start; i < end; i += 1) {
      const sample = samples[i];
      energy += sample * sample;
    }

    const rms = Math.sqrt(energy / Math.max(1, end - start));
    if (rms <= 1e-5) {
      db[frame] = DB_FLOOR;
    } else {
      db[frame] = Math.max(DB_FLOOR, 20 * Math.log10(Math.min(rms, 1)));
    }
  }

  return { db, frameSamples, frameSec, frameCount };
}

/**
 * Downmix the audio, resample it for analysis, and precompute frame dB values.
 * Re-segmenting after a button/slider change only has to rerun detectSegments().
 */
export function prepareAnalysis(samples, sampleRate, config = {}) {
  if (!(sampleRate > 0)) throw new Error('sampleRate must be greater than zero');
  const options = normalizeConfig(config);
  const analysisRate = Math.min(sampleRate, options.analysisSampleRate);
  const analysisSamples =
    analysisRate < sampleRate ? downsampleTo(samples, sampleRate, analysisRate) : samples;
  const frames = computeFrameDb(analysisSamples, analysisRate, options.frameMs);
  const duration = samples.length / sampleRate;

  return {
    db: frames.db,
    frameSec: frames.frameSec,
    frameCount: frames.frameCount,
    duration,
    analysisSampleRate: analysisRate,
  };
}

function quantile(sortedValues, q) {
  if (sortedValues.length === 0) return DB_FLOOR;
  const position = (sortedValues.length - 1) * q;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  if (lower === upper) return sortedValues[lower];
  const weight = position - lower;
  return sortedValues[lower] * (1 - weight) + sortedValues[upper] * weight;
}

/**
 * Pick a threshold halfway-ish between the background floor and loud frames.
 * A hard lower bound keeps near-digital silence from making detection erratic.
 */
export function computeAutoThresholdDb(db) {
  if (!db || db.length === 0) return -75;

  const sorted = Float32Array.from(db).sort();
  const noiseFloor = quantile(sorted, 0.1);
  const activeLevel = quantile(sorted, 0.9);
  const dynamicRange = Math.max(0, activeLevel - noiseFloor);
  const margin = Math.min(18, Math.max(6, dynamicRange * 0.3));
  return Math.max(noiseFloor + margin, -75);
}

function frameTime(frame, frameSec) {
  return frame * frameSec;
}

/**
 * Detect active speech runs, merge short internal pauses, drop tiny blips, and
 * return padded, non-overlapping segments.
 *
 * @param {{db: Float32Array, duration: number, frameSec: number}} analysis
 * @param {Partial<typeof DEFAULT_CONFIG>} config
 */
export function detectSegments(analysis, config = {}) {
  const options = normalizeConfig(config);
  const duration = Math.max(0, Number(analysis?.duration) || 0);
  const db = analysis?.db ?? new Float32Array(0);
  const frameSec = Number(analysis?.frameSec) || options.frameMs / 1000;
  const baseThresholdDb = computeAutoThresholdDb(db);
  const thresholdDb =
    baseThresholdDb +
    SPLIT_STRENGTH_OFFSETS_DB[Math.min(5, Math.max(1, options.splitStrength)) - 1];

  const makeResult = (segments, fallback) => ({
    segments: segments.map((segment, index) => ({
      index,
      start: segment.start,
      end: segment.end,
      duration: segment.end - segment.start,
    })),
    fallback,
    thresholdDb,
    baseThresholdDb,
    options,
  });

  if (duration <= 0) return makeResult([], true);

  // 1. Raw runs of frames louder than the threshold.
  const runs = [];
  let openRun = -1;
  for (let i = 0; i < db.length; i += 1) {
    if (db[i] >= thresholdDb) {
      if (openRun < 0) openRun = i;
    } else if (openRun >= 0) {
      runs.push({ startFrame: openRun, endFrame: i });
      openRun = -1;
    }
  }
  if (openRun >= 0) runs.push({ startFrame: openRun, endFrame: db.length });

  if (runs.length === 0) {
    return makeResult([{ start: 0, end: duration }], true);
  }

  // 2. Merge across internal pauses shorter than minSilence.
  const minSilenceSec = options.minSilenceMs / 1000;
  const merged = [];
  for (const run of runs) {
    const previous = merged[merged.length - 1];
    if (previous) {
      const gapSec = (run.startFrame - previous.endFrame) * frameSec;
      if (gapSec < minSilenceSec - 1e-9) {
        previous.endFrame = run.endFrame;
        continue;
      }
    }
    merged.push({ ...run });
  }

  // 3. Drop active runs shorter than minSegment.
  const minSegmentSec = options.minSegmentMs / 1000;
  const paddingSec = options.paddingMs / 1000;
  const padded = [];

  for (const run of merged) {
    const runStart = Math.max(0, frameTime(run.startFrame, frameSec));
    const runEnd = Math.min(duration, frameTime(run.endFrame, frameSec));
    if (runEnd - runStart < minSegmentSec - 1e-9) continue;

    padded.push({
      start: Math.max(0, runStart - paddingSec),
      end: Math.min(duration, runEnd + paddingSec),
    });
  }

  if (padded.length === 0) {
    return makeResult([{ start: 0, end: duration }], true);
  }

  // 4. Padding must never make adjacent segments overlap.
  for (let i = 1; i < padded.length; i += 1) {
    if (padded[i].start < padded[i - 1].end) {
      padded[i - 1].end = padded[i].start;
    }
  }

  const segments = padded
    .filter((segment) => segment.end > segment.start)
    .map((segment) => ({
      start: Math.max(0, Math.min(duration, segment.start)),
      end: Math.max(0, Math.min(duration, segment.end)),
    }));

  if (segments.length === 0) {
    return makeResult([{ start: 0, end: duration }], true);
  }

  return makeResult(segments, false);
}
