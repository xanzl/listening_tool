/**
 * Build a compact min/max envelope for drawing a waveform on a canvas.
 * Large files are sampled so drawing preparation stays fast.
 */
export function computePeaks(samples, bucketCount = 6000) {
  const count = Math.max(1, Math.floor(bucketCount));
  const min = new Float32Array(count);
  const max = new Float32Array(count);
  let maxAbs = 0;

  if (!samples?.length) {
    return {
      min: new Float32Array(0),
      max: new Float32Array(0),
      count: 0,
      maxAbs,
    };
  }

  const samplesPerBucket = samples.length / count;
  const maxSamplesToInspect = 320;

  for (let bucket = 0; bucket < count; bucket += 1) {
    const start = Math.floor(bucket * samplesPerBucket);
    const end = Math.max(start + 1, Math.floor((bucket + 1) * samplesPerBucket));
    const stride = Math.max(1, Math.ceil((end - start) / maxSamplesToInspect));
    let low = 1;
    let high = -1;

    for (let i = start; i < end; i += stride) {
      const value = samples[i] ?? 0;
      if (value < low) low = value;
      if (value > high) high = value;
    }

    if (low > high) {
      low = 0;
      high = 0;
    }

    min[bucket] = low;
    max[bucket] = high;
    const localMax = Math.max(Math.abs(low), Math.abs(high));
    if (localMax > maxAbs) maxAbs = localMax;
  }

  return { min, max, count, maxAbs };
}
