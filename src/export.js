import { formatTime } from './format.js';

const textEncoder = new TextEncoder();

/**
 * Return a view of the requested time range. No audio data is copied.
 */
export function sliceSamples(samples, sampleRate, startSec, endSec) {
  if (!samples?.length || !(sampleRate > 0)) return new Float32Array(0);
  const start = Math.max(0, Math.floor((Number(startSec) || 0) * sampleRate));
  const end = Math.min(samples.length, Math.ceil((Number(endSec) || 0) * sampleRate));
  if (!(end > start)) return new Float32Array(0);
  return samples.subarray(start, end);
}

function writeAscii(bytes, offset, text) {
  for (let i = 0; i < text.length; i += 1) {
    bytes[offset + i] = text.charCodeAt(i);
  }
}

/**
 * Encode mono float PCM as a 16-bit PCM WAV file.
 */
export function encodeMonoWav(samples, sampleRate) {
  if (!(sampleRate > 0)) throw new Error('sampleRate must be greater than zero');
  const dataSize = samples.length * 2;
  const totalSize = 44 + dataSize;
  if (totalSize > 0xffffffff) throw new Error('Audio is too large for a WAV file');
  if (sampleRate > 0xffffffff / 2) throw new Error('sampleRate is not supported');

  const buffer = new ArrayBuffer(totalSize);
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);

  writeAscii(bytes, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(bytes, 8, 'WAVE');
  writeAscii(bytes, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, Math.round(sampleRate), true);
  view.setUint32(28, Math.round(sampleRate) * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(bytes, 36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i += 1) {
    const raw = samples[i];
    const clamped = Math.max(-1, Math.min(1, Number.isFinite(raw) ? raw : 0));
    view.setInt16(offset, Math.round(clamped < 0 ? clamped * 32768 : clamped * 32767), true);
    offset += 2;
  }

  return bytes;
}

let crcTable;

function getCrcTable() {
  if (crcTable) return crcTable;
  crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let value = n;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    crcTable[n] = value >>> 0;
  }
  return crcTable;
}

/**
 * Standard CRC-32 used by ZIP files.
 */
export function crc32(bytes) {
  const table = getCrcTable();
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = table[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function toUint8Array(data) {
  if (data instanceof Uint8Array) return data;
  if (typeof data === 'string') return textEncoder.encode(data);
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  throw new TypeError('ZIP entries must contain a string or binary data');
}

function dosDateTime(date) {
  const year = Math.max(1980, date.getFullYear());
  const time =
    ((date.getHours() & 0x1f) << 11) |
    ((date.getMinutes() & 0x3f) << 5) |
    (Math.floor(date.getSeconds() / 2) & 0x1f);
  const day =
    (((year - 1980) & 0x7f) << 9) |
    (((date.getMonth() + 1) & 0x0f) << 5) |
    (date.getDate() & 0x1f);
  return { time, date: day };
}

/**
 * Build a ZIP archive using the "store" method (no compression).
 * Stored WAV files are already close to incompressible, so this keeps the
 * implementation dependency-free and fast.
 *
 * @param {{name: string, data: string | Uint8Array | ArrayBuffer | ArrayBufferView}[]} entries
 * @param {Date} [lastModified]
 * @returns {Blob}
 */
export function buildZip(entries, lastModified = new Date()) {
  if (!Array.isArray(entries)) throw new TypeError('entries must be an array');
  if (entries.length > 0xffff) throw new Error('Too many files for this ZIP builder');

  const { time, date } = dosDateTime(lastModified);
  const localChunks = [];
  const centralChunks = [];
  let localOffset = 0;
  let centralSize = 0;

  for (const entry of entries) {
    const rawName = String(entry?.name ?? '');
    if (!rawName) throw new Error('ZIP entry name is required');
    if (rawName.startsWith('/') || rawName.includes('..')) {
      throw new Error('ZIP entry names must stay inside the archive');
    }

    const nameBytes = textEncoder.encode(rawName);
    const data = toUint8Array(entry.data);
    if (data.length > 0xffffffff) throw new Error('ZIP entry is too large');
    if (nameBytes.length > 0xffff) throw new Error('ZIP entry name is too long');

    const checksum = crc32(data);

    const local = new Uint8Array(30 + nameBytes.length);
    const localView = new DataView(local.buffer);
    localView.setUint32(0, 0x04034b50, true);
    localView.setUint16(4, 20, true);
    localView.setUint16(6, 0x0800, true);
    localView.setUint16(8, 0, true);
    localView.setUint16(10, time, true);
    localView.setUint16(12, date, true);
    localView.setUint32(14, checksum, true);
    localView.setUint32(18, data.length, true);
    localView.setUint32(22, data.length, true);
    localView.setUint16(26, nameBytes.length, true);
    localView.setUint16(28, 0, true);
    local.set(nameBytes, 30);

    const central = new Uint8Array(46 + nameBytes.length);
    const centralView = new DataView(central.buffer);
    centralView.setUint32(0, 0x02014b50, true);
    centralView.setUint16(4, 20, true);
    centralView.setUint16(6, 20, true);
    centralView.setUint16(8, 0x0800, true);
    centralView.setUint16(10, 0, true);
    centralView.setUint16(12, time, true);
    centralView.setUint16(14, date, true);
    centralView.setUint32(16, checksum, true);
    centralView.setUint32(20, data.length, true);
    centralView.setUint32(24, data.length, true);
    centralView.setUint16(28, nameBytes.length, true);
    centralView.setUint16(30, 0, true);
    centralView.setUint16(32, 0, true);
    centralView.setUint16(34, 0, true);
    centralView.setUint16(36, 0, true);
    centralView.setUint32(38, 0, true);
    centralView.setUint32(42, localOffset, true);
    central.set(nameBytes, 46);

    localChunks.push(local, data);
    centralChunks.push(central);
    localOffset += local.length + data.length;
    centralSize += central.length;
  }

  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);
  endView.setUint32(0, 0x06054b50, true);
  endView.setUint16(4, 0, true);
  endView.setUint16(6, 0, true);
  endView.setUint16(8, entries.length, true);
  endView.setUint16(10, entries.length, true);
  endView.setUint32(12, centralSize, true);
  endView.setUint32(16, localOffset, true);
  endView.setUint16(20, 0, true);

  return new Blob([...localChunks, ...centralChunks, end], { type: 'application/zip' });
}

/**
 * A conservative filename stem for downloads. Chinese and other Unicode
 * characters are preserved; characters that are unsafe in filenames are removed.
 */
export function safeBaseName(name) {
  const stem = String(name ?? '')
    .replace(/\.[^./\\]+$/, '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.-]+|[\s.-]+$/g, '')
    .slice(0, 80);
  return stem || 'audio';
}

/**
 * Build a UTF-8 CSV with a BOM so it opens cleanly in spreadsheet software.
 */
export function buildTimelineCsv(segments) {
  const lines = [
    'segment,start_seconds,end_seconds,start_time,end_time,duration_seconds',
  ];

  segments.forEach((segment, index) => {
    lines.push(
      [
        index + 1,
        segment.start.toFixed(2),
        segment.end.toFixed(2),
        formatTime(segment.start, 1),
        formatTime(segment.end, 1),
        segment.duration.toFixed(2),
      ].join(','),
    );
  });

  return `\ufeff${lines.join('\r\n')}\r\n`;
}
