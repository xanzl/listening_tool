/**
 * Frame-accurate MP3 playback slicing.
 *
 * Browsers locate MP3 positions with the Xing/Info table of contents, which
 * only stores 100 eight-bit byte fractions. On long VBR files that can put a
 * seek several seconds away from the requested time. To keep playback aligned
 * with the decoded waveform, we cut a fresh stream starting on the exact frame
 * we need and give it a matching Xing/Info header. The original audio frames
 * and stereo channels are kept intact.
 */

const MPEG1_BITRATES = Object.freeze([
  0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0,
]);
const MPEG2_BITRATES = Object.freeze([
  0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0,
]);
const SAMPLE_RATES = Object.freeze({
  3: [44100, 48000, 32000, 0],
  2: [22050, 24000, 16000, 0],
  0: [11025, 12000, 8000, 0],
});

function readFrameHeader(bytes, offset) {
  if (offset < 0 || offset + 4 > bytes.length) return null;
  const b0 = bytes[offset];
  const b1 = bytes[offset + 1];
  const b2 = bytes[offset + 2];
  const b3 = bytes[offset + 3];
  if (b0 !== 0xff || (b1 & 0xe0) !== 0xe0) return null;

  const version = (b1 >> 3) & 0x3;
  const layer = (b1 >> 1) & 0x3;
  // Layer III is what .mp3 files normally use.
  if (layer !== 1) return null;

  const bitrateIndex = (b2 >> 4) & 0xf;
  const sampleRateIndex = (b2 >> 2) & 0x3;
  const padding = (b2 >> 1) & 0x1;
  const channelMode = (b3 >> 6) & 0x3;

  const sampleRate = SAMPLE_RATES[version]?.[sampleRateIndex] ?? 0;
  const bitrate =
    (version === 3 ? MPEG1_BITRATES : MPEG2_BITRATES)[bitrateIndex] * 1000;
  if (!sampleRate || !bitrate) return null;

  const samplesPerFrame = version === 3 ? 1152 : 576;
  const frameLength =
    Math.floor(((version === 3 ? 144 : 72) * bitrate) / sampleRate) + padding;
  if (frameLength < 4) return null;

  return {
    version,
    bitrate,
    sampleRate,
    samplesPerFrame,
    frameLength,
    channelMode,
  };
}

function writeUint32BE(bytes, offset, value) {
  bytes[offset] = (value >>> 24) & 0xff;
  bytes[offset + 1] = (value >>> 16) & 0xff;
  bytes[offset + 2] = (value >>> 8) & 0xff;
  bytes[offset + 3] = value & 0xff;
}

function skipId3v2(bytes) {
  let offset = 0;
  while (
    offset + 10 <= bytes.length &&
    bytes[offset] === 0x49 &&
    bytes[offset + 1] === 0x44 &&
    bytes[offset + 2] === 0x33
  ) {
    const flags = bytes[offset + 5];
    const size =
      ((bytes[offset + 6] & 0x7f) << 21) |
      ((bytes[offset + 7] & 0x7f) << 14) |
      ((bytes[offset + 8] & 0x7f) << 7) |
      (bytes[offset + 9] & 0x7f);
    const footer = flags & 0x10 ? 10 : 0;
    offset += 10 + size + footer;
  }
  return offset;
}

function findFirstFrameOffset(bytes, start) {
  // Usually the first MP3 frame follows the ID3 tag directly. Scan a small
  // window anyway to tolerate zero padding left by some tag writers.
  const limit = Math.min(bytes.length - 4, start + 4096);
  for (let offset = start; offset <= limit; offset += 1) {
    const header = readFrameHeader(bytes, offset);
    if (!header) continue;
    const next = offset + header.frameLength;
    if (next + 4 <= bytes.length) {
      const nextHeader = readFrameHeader(bytes, next);
      if (!nextHeader) continue;
    }
    return offset;
  }
  return -1;
}

function findXingTag(frameBytes) {
  for (let offset = 4; offset + 16 <= frameBytes.length; offset += 1) {
    const b0 = frameBytes[offset];
    const b1 = frameBytes[offset + 1];
    const b2 = frameBytes[offset + 2];
    const b3 = frameBytes[offset + 3];
    const isXing = b0 === 0x58 && b1 === 0x69 && b2 === 0x6e && b3 === 0x67;
    const isInfo = b0 === 0x49 && b1 === 0x6e && b2 === 0x66 && b3 === 0x6f;
    if (isXing || isInfo) return offset;
  }
  return -1;
}

function looksLikeTrailingTag(bytes, offset) {
  const remaining = bytes.length - offset;
  if (remaining <= 0) return true;
  if (remaining >= 128 && bytes[offset] === 0x54 && bytes[offset + 1] === 0x41 && bytes[offset + 2] === 0x47) {
    return true;
  }
  if (remaining >= 32) {
    const sig = 'APETAGEX';
    let matches = true;
    for (let i = 0; i < sig.length; i += 1) {
      if (bytes[offset + i] !== sig.charCodeAt(i)) {
        matches = false;
        break;
      }
    }
    if (matches) return true;
  }
  if (
    remaining >= 10 &&
    bytes[offset] === 0x49 &&
    bytes[offset + 1] === 0x44 &&
    bytes[offset + 2] === 0x33
  ) {
    return true;
  }
  return false;
}

/**
 * Parse an MP3 with a Xing/Info metadata frame into a small playback plan.
 * Returns null for unsupported or malformed files so playback falls back to
 * the original source.
 */
export function parseMp3PlaybackPlan(arrayBuffer) {
  if (!arrayBuffer) return null;
  let bytes;
  if (arrayBuffer instanceof Uint8Array) {
    bytes = arrayBuffer;
  } else if (ArrayBuffer.isView(arrayBuffer)) {
    bytes = new Uint8Array(
      arrayBuffer.buffer,
      arrayBuffer.byteOffset,
      arrayBuffer.byteLength,
    );
  } else {
    bytes = new Uint8Array(arrayBuffer);
  }
  if (bytes.length < 16) return null;

  const firstOffset = findFirstFrameOffset(bytes, skipId3v2(bytes));
  if (firstOffset < 0) return null;
  const infoHeader = readFrameHeader(bytes, firstOffset);
  if (!infoHeader || firstOffset + infoHeader.frameLength > bytes.length) {
    return null;
  }

  const infoFrame = bytes.slice(
    firstOffset,
    firstOffset + infoHeader.frameLength,
  );
  const xingOffset = findXingTag(infoFrame);
  if (xingOffset < 0 || xingOffset + 16 > infoFrame.length) return null;

  let offset = firstOffset + infoHeader.frameLength;
  const frameOffsets = [];
  let frameSec = infoHeader.samplesPerFrame / infoHeader.sampleRate;

  while (offset < bytes.length) {
    const header = readFrameHeader(bytes, offset);
    if (!header) {
      if (looksLikeTrailingTag(bytes, offset)) break;
      return null;
    }
    if (offset + header.frameLength > bytes.length) return null;
    const currentFrameSec = header.samplesPerFrame / header.sampleRate;
    if (Math.abs(currentFrameSec - frameSec) > 1e-6) {
      // Slice headers only describe one constant frame duration.
      return null;
    }
    if (offset > 0xffffffff) return null;
    frameOffsets.push(offset);
    offset += header.frameLength;
    frameSec = currentFrameSec;
  }

  if (frameOffsets.length < 2) return null;

  return {
    v: 1,
    infoFrame,
    xingOffset,
    frameOffsets: Uint32Array.from(frameOffsets),
    frameSec,
  };
}

export function isValidPlaybackPlan(plan) {
  return Boolean(
    plan &&
      plan.v === 1 &&
      plan.infoFrame instanceof Uint8Array &&
      plan.infoFrame.length >= 16 &&
      Number.isInteger(plan.xingOffset) &&
      plan.xingOffset >= 0 &&
      plan.xingOffset + 16 <= plan.infoFrame.length &&
      plan.frameOffsets instanceof Uint32Array &&
      plan.frameOffsets.length >= 1 &&
      Number.isFinite(plan.frameSec) &&
      plan.frameSec > 0,
  );
}

export function findMp3SliceStart(plan, timeSec) {
  const frames = plan.frameOffsets.length;
  const requested = Number.isFinite(Number(timeSec)) ? Number(timeSec) : 0;
  // Round up so the logical playback time never starts before the requested
  // time. A segment clicked at its detected start therefore stays inside that
  // segment while paused, and the skipped gap is at most one MP3 frame.
  const index = Math.min(
    frames - 1,
    Math.max(0, Math.ceil(requested / plan.frameSec - 1e-9)),
  );
  return { frameIndex: index, startTime: index * plan.frameSec };
}

/**
 * Copy the Xing/Info frame and rewrite it for a stream that starts at the
 * chosen audio frame and continues to the end of the file.
 */
export function buildMp3SliceHeader(plan, frameIndex, totalFileSize) {
  const info = new Uint8Array(plan.infoFrame);
  const xingOffset = plan.xingOffset;
  const safeIndex = Math.min(
    plan.frameOffsets.length - 1,
    Math.max(0, Math.floor(frameIndex)),
  );
  // Keep the frame count and byte count fields, drop the coarse TOC.
  writeUint32BE(info, xingOffset + 4, 0x3);
  const remainingFrames = plan.frameOffsets.length - safeIndex;
  const audioOffset = plan.frameOffsets[safeIndex];
  const remainingBytes = info.length + Math.max(0, totalFileSize - audioOffset);
  writeUint32BE(info, xingOffset + 8, remainingFrames);
  writeUint32BE(info, xingOffset + 12, remainingBytes);
  return info;
}

/**
 * Build a Blob containing a fresh Xing/Info frame followed by the original
 * MP3 frames from the requested time to the end of the file.
 */
export function createMp3SliceBlob(file, plan, timeSec) {
  const { frameIndex, startTime } = findMp3SliceStart(plan, timeSec);
  const header = buildMp3SliceHeader(plan, frameIndex, file.size);
  const audioOffset = plan.frameOffsets[frameIndex];
  const blob = new Blob([header, file.slice(audioOffset)], {
    type: 'audio/mpeg',
  });
  return { blob, frameIndex, startTime };
}
