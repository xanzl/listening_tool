/**
 * Format seconds as an audio-style clock.
 *
 * Examples:
 *   formatTime(3.42)        -> "00:03"
 *   formatTime(3.42, 1)     -> "00:03.4"
 *   formatTime(3723.42, 1)  -> "1:02:03.4"
 */
export function formatTime(seconds, precision = 0) {
  const safeSeconds = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  const places = Math.max(0, Math.min(3, Math.trunc(precision)));
  const scale = 10 ** places;
  const totalUnits = Math.round(safeSeconds * scale);
  const wholeSeconds = Math.floor(totalUnits / scale);
  const fraction = totalUnits - wholeSeconds * scale;

  const hours = Math.floor(wholeSeconds / 3600);
  const minutes = Math.floor((wholeSeconds % 3600) / 60);
  const secs = wholeSeconds % 60;

  const base =
    hours > 0
      ? `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
      : `${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;

  if (places === 0) return base;
  return `${base}.${String(fraction).padStart(places, '0')}`;
}
