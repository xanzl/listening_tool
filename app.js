import {
  DEFAULT_CONFIG,
  SPLIT_STRENGTH_LABELS,
  detectSegments,
  mixDown,
  prepareAnalysis,
} from './src/segmenter.js';
import {
  buildTimelineCsv,
  buildZip,
  encodeMonoWav,
  safeBaseName,
  sliceSamples,
} from './src/export.js';
import { formatTime } from './src/format.js';
import {
  createMp3SliceBlob,
  isValidPlaybackPlan,
  parseMp3PlaybackPlan,
} from './src/mp3-playback.js';
import {
  GENERIC_GROUP_CONFIG,
  buildGenericGroups,
  findRepeatedGroups,
} from './src/repeats.js';
import { computePeaks } from './src/waveform.js';

const $ = (selector, root = document) => root.querySelector(selector);

const els = {
  hero: $('#hero'),
  workspace: $('#workspace'),
  fileInput: $('#file-input'),
  dropzone: $('#dropzone'),
  replaceBtn: $('#replace-btn'),
  demoBtn: $('#demo-btn'),
  busy: $('#busy'),
  busyText: $('#busy-text'),
  toast: $('#toast'),
  fileName: $('#file-name'),
  fileDuration: $('#file-duration'),
  fileSegments: $('#file-segments'),
  playerStatus: $('#player-status'),
  seekBar: $('#seek-bar'),
  waveform: $('#waveform'),
  waveformDetails: $('#waveform-details'),
  playBtn: $('#play-btn'),
  prevBtn: $('#prev-btn'),
  nextBtn: $('#next-btn'),
  currentTime: $('#current-time'),
  totalTime: $('#total-time'),
  guessToggle: $('#guess-toggle'),
  guessLabel: $('#guess-label'),
  guessValue: $('#guess-value'),
  guessPopover: $('#guess-popover'),
  guessOptions: $('#guess-options'),
  guessPopoverClose: $('#guess-popover-close'),
  speedSelect: $('#speed-select'),
  minSilence: $('#min-silence'),
  minSilenceValue: $('#min-silence-value'),
  minSegment: $('#min-segment'),
  minSegmentValue: $('#min-segment-value'),
  splitStrength: $('#split-strength'),
  splitStrengthValue: $('#split-strength-value'),
  maxDurationDifference: $('#max-duration-difference'),
  maxDurationDifferenceValue: $('#max-duration-difference-value'),
  thresholdNote: $('#threshold-note'),
  resetBtn: $('#reset-btn'),
  tuningSummary: $('#tuning-summary'),
  genericPairingBtn: $('#generic-pairing-btn'),
  genericPairingState: $('#generic-pairing-state'),
  waveformPairingBtn: $('#waveform-pairing-btn'),
  waveformPairingState: $('#waveform-pairing-state'),
  genericPairingHint: $('#generic-pairing-hint'),
  jumpPauseToggle: $('#jump-pause-enabled'),
  playbackSummary: $('#playback-summary'),
  segmentList: $('#segment-list'),
  segmentCount: $('#segment-count'),
  segmentsNotice: $('#segments-notice'),
  exportZipBtn: $('#export-zip-btn'),
  exportCsvBtn: $('#export-csv-btn'),
  audio: $('#audio'),
};

const WAVE_COLORS = {
  base: 'rgba(246, 240, 227, 0.52)',
  active: '#ff8a5c',
  activeBand: 'rgba(237, 92, 44, 0.16)',
  segmentBand: 'rgba(246, 240, 227, 0.035)',
  boundary: 'rgba(246, 240, 227, 0.2)',
  grid: 'rgba(246, 240, 227, 0.09)',
  label: 'rgba(246, 240, 227, 0.48)',
  playhead: '#f8f2e6',
};

const LOOP_GAP_MS = 1000;
const JUMP_PAUSE_MS = 1000;
const SESSION_STORAGE_KEY = 'tingduan.session.v1';
const SESSION_DB_NAME = 'tingduan-session';
const SESSION_DB_VERSION = 1;
const SESSION_AUDIO_STORE = 'audio';

const state = {
  file: null,
  sourceUrl: '',
  playbackPlan: null,
  playbackOffset: 0,
  pendingSeekTime: null,
  seekSerial: 0,
  fileName: '',
  duration: 0,
  sampleRate: 0,
  mono: null,
  peaks: null,
  analysis: null,
  segments: [],
  groups: [],
  groupOf: [],
  copyOf: [],
  mergedOrdinals: [],
  activeIndex: -1,
  thresholdDb: null,
  fallback: false,
  pairingMode: 'generic',
  seeking: false,
  jumpPauseEnabled: true,
  jumpPending: false,
  jumpTimer: 0,
  jumpSerial: 0,
  sessionId: '',
  sessionReady: false,
  restoringSession: false,
  sessionSaveTimer: 0,
  selectedGroupIndex: -1,
  loop: {
    active: false,
    groupIndex: -1,
    start: 0,
    end: 0,
    waiting: false,
    timer: 0,
  },
  guessPopoverRaf: 0,
  params: {
    minSilenceMs: DEFAULT_CONFIG.minSilenceMs,
    minSegmentMs: DEFAULT_CONFIG.minSegmentMs,
    splitStrength: DEFAULT_CONFIG.splitStrength,
    maxDurationDifferenceMs: defaultMaxDurationDifferenceMs(),
  },
  busy: false,
  exporting: false,
  segTimer: 0,
  resizeRaf: 0,
  rafId: 0,
  toastTimer: 0,
  dragDepth: 0,
  canvas: { width: 0, height: 0, dpr: 1 },
  context: null,
};

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function yieldToBrowser() {
  return new Promise((resolve) => {
    window.setTimeout(resolve, 25);
  });
}

function createIcon(name) {
  const namespace = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(namespace, 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(namespace, 'use');
  use.setAttribute('href', `#icon-${name}`);
  svg.append(use);
  return svg;
}

function withMinusSign(value, digits = 1) {
  return value.toFixed(digits).replace('-', '−');
}

function hasRepeatedGroups() {
  return state.groups.some((group) => group.length > 1);
}

function buildGroupMaps(segments) {
  const groups =
    state.pairingMode === 'generic'
      ? buildGenericGroups(segments, {
          maxDurationDifferenceSeconds: state.params.maxDurationDifferenceMs / 1000,
        })
      : findRepeatedGroups(segments, state.mono, state.sampleRate);
  const groupOf = new Array(segments.length).fill(-1);
  const copyOf = new Array(segments.length).fill(-1);

  groups.forEach((group, groupIndex) => {
    group.forEach((segmentIndex, copyIndex) => {
      groupOf[segmentIndex] = groupIndex;
      copyOf[segmentIndex] = copyIndex;
    });
  });

  const mergedOrdinals = new Array(groups.length).fill(0);
  let mergedOrdinal = 0;
  groups.forEach((group, groupIndex) => {
    if (group.length > 1) {
      mergedOrdinal += 1;
      mergedOrdinals[groupIndex] = mergedOrdinal;
    }
  });

  return { groups, groupOf, copyOf, mergedOrdinals };
}

function getGroupBounds(groupIndex) {
  const group = state.groups[groupIndex];
  if (!group?.length) return null;
  return {
    start: state.segments[group[0]].start,
    end: state.segments[group[group.length - 1]].end,
    firstIndex: group[0],
  };
}

function updateGroupUnitLabels() {
  const unit = hasRepeatedGroups() ? '组' : '段';
  els.prevBtn.setAttribute('aria-label', `上一${unit}`);
  els.prevBtn.title = `上一${unit}`;
  els.nextBtn.setAttribute('aria-label', `下一${unit}`);
  els.nextBtn.title = `下一${unit}`;
}

function getCurrentMergedGroupIndex() {
  if (state.loop.active) return state.loop.groupIndex;
  const activeGroup = state.activeIndex >= 0 ? state.groupOf[state.activeIndex] : -1;
  if (activeGroup >= 0) {
    return state.mergedOrdinals[activeGroup] ? activeGroup : -1;
  }

  const time = getPlaybackTime();
  let latest = -1;
  for (let groupIndex = 0; groupIndex < state.groups.length; groupIndex += 1) {
    if (!state.mergedOrdinals[groupIndex]) continue;
    const start = state.segments[state.groups[groupIndex][0]].start;
    if (time >= start - 0.02) latest = groupIndex;
    else break;
  }
  return latest;
}

function getCurrentMergedOrdinal() {
  const groupIndex = getCurrentMergedGroupIndex();
  return groupIndex >= 0 ? state.mergedOrdinals[groupIndex] : null;
}

function syncCurrentSelection() {
  const next = getCurrentMergedGroupIndex();
  if (next === state.selectedGroupIndex) return;
  state.selectedGroupIndex = next;
  updateGuessOptionStates();
  scheduleSessionSave();
}

function updateGuessDisplay() {
  const ordinal = getCurrentMergedOrdinal();
  const value = ordinal ? `第 ${ordinal} 段` : '—';
  if (els.guessValue.textContent !== value) els.guessValue.textContent = value;

  const label = state.loop.active ? '循环中' : '当前段号';
  if (els.guessLabel.textContent !== label) els.guessLabel.textContent = label;
  els.guessToggle.classList.toggle('is-looping', state.loop.active);

  const title = state.loop.active
    ? '循环播放中，每轮间隔 1 秒；点击选择音频段'
    : '点击选择音频段；点击已选中的段开始循环（每轮间隔 1 秒）';
  if (els.guessToggle.title !== title) els.guessToggle.title = title;
}

function getMergedGroupEntries() {
  const entries = [];
  state.groups.forEach((group, groupIndex) => {
    const ordinal = state.mergedOrdinals[groupIndex];
    if (!ordinal || group.length < 2) return;
    entries.push({
      groupIndex,
      ordinal,
      copies: group.length,
      start: state.segments[group[0]].start,
      end: state.segments[group[group.length - 1]].end,
    });
  });
  return entries;
}

function updateGuessOptionStates() {
  const options = els.guessOptions.querySelectorAll('.guess-option');
  options.forEach((option) => {
    const groupIndex = Number(option.dataset.groupIndex);
    const selected = groupIndex === state.selectedGroupIndex;
    const looping = state.loop.active && state.loop.groupIndex === groupIndex;
    option.classList.toggle('is-selected', selected);
    option.classList.toggle('is-looping', looping);
    if (selected) option.setAttribute('aria-current', 'true');
    else option.removeAttribute('aria-current');

    const stateLabel = option.querySelector('.guess-option-state');
    if (!stateLabel) return;
    const stateText = looping
      ? state.loop.waiting
        ? '间隔 1 秒'
        : '循环中'
      : selected
        ? '点击循环'
        : '';
    stateLabel.textContent = stateText;
    stateLabel.hidden = stateText === '';
  });

  if (!els.guessPopover.hidden) positionGuessPopover();
}

function renderGuessOptions() {
  const entries = getMergedGroupEntries();
  if (!entries.length) {
    const empty = document.createElement('p');
    empty.className = 'guess-options-empty';
    empty.textContent = '目前还没有合并的音频段。合并完成后，这里会列出可播放和循环的音频段。';
    els.guessOptions.replaceChildren(empty);
    return;
  }

  const fragment = document.createDocumentFragment();
  entries.forEach((entry) => {
    const option = document.createElement('button');
    option.type = 'button';
    option.className = 'guess-option';
    option.dataset.groupIndex = String(entry.groupIndex);

    const main = document.createElement('span');
    main.className = 'guess-option-main';
    const title = document.createElement('span');
    title.className = 'guess-option-title';
    title.textContent = `第 ${entry.ordinal} 段`;
    const meta = document.createElement('span');
    meta.className = 'guess-option-meta';
    meta.textContent = `${formatTime(entry.start, 1)} – ${formatTime(entry.end, 1)} · 重复 ${entry.copies} 遍`;
    main.append(title, meta);

    const stateLabel = document.createElement('span');
    stateLabel.className = 'guess-option-state';
    stateLabel.hidden = true;

    option.append(main, stateLabel);
    fragment.append(option);
  });
  els.guessOptions.replaceChildren(fragment);
  updateGuessOptionStates();
}

function positionGuessPopover() {
  if (els.guessPopover.hidden) return;
  const trigger = els.guessToggle.getBoundingClientRect();
  const panel = els.guessPopover.getBoundingClientRect();
  const margin = 12;
  const gap = 8;
  const maxLeft = Math.max(margin, window.innerWidth - panel.width - margin);
  const left = clamp(trigger.right - panel.width, margin, maxLeft);
  let top = trigger.bottom + gap;
  if (top + panel.height > window.innerHeight - margin) {
    const above = trigger.top - panel.height - gap;
    top =
      above >= margin
        ? above
        : Math.max(margin, window.innerHeight - panel.height - margin);
  }
  els.guessPopover.style.left = `${Math.round(left)}px`;
  els.guessPopover.style.top = `${Math.round(top)}px`;
}

function scheduleGuessPopoverPosition() {
  if (els.guessPopover.hidden || state.guessPopoverRaf) return;
  state.guessPopoverRaf = window.requestAnimationFrame(() => {
    state.guessPopoverRaf = 0;
    positionGuessPopover();
  });
}

function openGuessPopover() {
  if (!state.analysis) return;
  renderGuessOptions();
  els.guessPopover.hidden = false;
  els.guessPopover.scrollTop = 0;
  els.guessToggle.setAttribute('aria-expanded', 'true');
  positionGuessPopover();
  window.requestAnimationFrame(positionGuessPopover);

  const focusTarget =
    els.guessOptions.querySelector('.guess-option.is-selected') ??
    els.guessOptions.querySelector('.guess-option') ??
    els.guessPopoverClose;
  focusTarget?.focus({ preventScroll: true });
}

function closeGuessPopover({ restoreFocus = false } = {}) {
  if (els.guessPopover.hidden) return;
  els.guessPopover.hidden = true;
  els.guessToggle.setAttribute('aria-expanded', 'false');
  if (restoreFocus) els.guessToggle.focus({ preventScroll: true });
}

function toggleGuessPopover() {
  if (els.guessPopover.hidden) openGuessPopover();
  else closeGuessPopover({ restoreFocus: true });
}

function updateLoopUi() {
  updateGuessDisplay();
  updatePlayerStatus();
  updateGuessOptionStates();
}

function cancelJumpPlayback({ update = true } = {}) {
  if (state.jumpTimer) {
    window.clearTimeout(state.jumpTimer);
    state.jumpTimer = 0;
  }
  state.jumpSerial += 1;
  const wasPending = state.jumpPending;
  state.jumpPending = false;
  if (update && wasPending) updatePlayerStatus();
}

function scheduleJumpPlayback() {
  if (state.jumpTimer) window.clearTimeout(state.jumpTimer);
  state.jumpTimer = 0;
  state.jumpSerial += 1;
  const serial = state.jumpSerial;

  if (!state.jumpPauseEnabled) {
    state.jumpPending = false;
    els.audio.play().catch(handlePlayError);
    updatePlayerStatus();
    return;
  }

  state.jumpPending = true;
  els.audio.pause();
  updatePlayerStatus();
  state.jumpTimer = window.setTimeout(() => {
    if (serial !== state.jumpSerial || !state.jumpPending) return;
    state.jumpTimer = 0;
    state.jumpPending = false;
    els.audio.play().catch(handlePlayError);
    refreshPlayback();
  }, JUMP_PAUSE_MS);
}

function stopLoop({ update = true } = {}) {
  const wasActive = state.loop.active;
  if (state.loop.timer) window.clearTimeout(state.loop.timer);
  state.loop = {
    active: false,
    groupIndex: -1,
    start: 0,
    end: 0,
    waiting: false,
    timer: 0,
  };
  if (update && wasActive) updateLoopUi();
}

function resetLoopState() {
  if (state.loop.timer) window.clearTimeout(state.loop.timer);
  state.loop = {
    active: false,
    groupIndex: -1,
    start: 0,
    end: 0,
    waiting: false,
    timer: 0,
  };
  state.selectedGroupIndex = -1;
  closeGuessPopover({ restoreFocus: false });
}

function getPlaybackTime() {
  const local = Number.isFinite(els.audio.currentTime) ? els.audio.currentTime : 0;
  const offset = Number.isFinite(state.playbackOffset) ? state.playbackOffset : 0;
  const total = Math.max(0, offset + local);
  if (state.duration > 0) return clamp(total, 0, state.duration);
  return total;
}

function updateSeekPreview(time) {
  els.currentTime.textContent = formatTime(time, 1);
  els.seekBar.setAttribute(
    'aria-valuetext',
    `${formatTime(time, 1)} / ${formatTime(state.duration, 0)}`,
  );
}

/**
 * Move logical playback to a time in the decoded timeline.
 *
 * MP3 files with a coarse Xing/Info TOC make the browser's own seeking land
 * seconds away from the requested position. For those files we swap in a
 * lightweight Blob starting on the exact target frame; `playbackOffset` maps
 * the element's local time back to the logical audio timeline.
 */
function seekPlaybackTo(timeSec, { resume = false } = {}) {
  const numeric = Number(timeSec);
  const duration =
    Number.isFinite(state.duration) && state.duration > 0 ? state.duration : 0;
  const target = clamp(Number.isFinite(numeric) ? numeric : 0, 0, duration);
  const plan = state.playbackPlan;
  const file = state.file;

  if (!isValidPlaybackPlan(plan) || !file) {
    try {
      state.playbackOffset = 0;
      els.audio.currentTime = target;
    } catch {
      showToast('音频还没有准备好，请稍后再试。', true);
      return Promise.resolve(false);
    }
    return Promise.resolve(true);
  }

  const serial = ++state.seekSerial;
  const wasPlaying = !els.audio.paused && !els.audio.ended;
  const previousUrl = state.sourceUrl;
  const previousOffset = state.playbackOffset;
  const previousLocalTime = Number.isFinite(els.audio.currentTime)
    ? els.audio.currentTime
    : 0;

  let slice;
  try {
    slice = createMp3SliceBlob(file, plan, target);
  } catch {
    showToast('音频还没有准备好，请稍后再试。', true);
    return Promise.resolve(false);
  }

  const nextUrl = URL.createObjectURL(slice.blob);
  state.playbackOffset = slice.startTime;
  state.sourceUrl = nextUrl;
  try {
    els.audio.pause();
  } catch {
    // Ignore pause failures; assigning a new source resets playback anyway.
  }
  els.audio.src = nextUrl;
  els.audio.load();
  els.audio.playbackRate = Number(els.speedSelect.value) || 1;

  return waitForMetadata(els.audio)
    .then(async () => {
      if (serial !== state.seekSerial || state.sourceUrl !== nextUrl) return false;
      if (previousUrl && previousUrl !== nextUrl) {
        URL.revokeObjectURL(previousUrl);
      }
      if (resume && wasPlaying) {
        try {
          await els.audio.play();
        } catch (error) {
          handlePlayError(error);
        }
      }
      return true;
    })
    .catch((error) => {
      if (serial !== state.seekSerial) return false;
      URL.revokeObjectURL(nextUrl);
      if (state.sourceUrl === nextUrl) {
        state.sourceUrl = previousUrl;
        state.playbackOffset = previousOffset;
        if (previousUrl) {
          els.audio.src = previousUrl;
          els.audio.load();
          const restore = () => {
            try {
              els.audio.currentTime = previousLocalTime;
            } catch {
              // Keep the previous source even if the old position is refused.
            }
          };
          if (els.audio.readyState >= 1) restore();
          else els.audio.addEventListener('loadedmetadata', restore, { once: true });
        } else {
          els.audio.removeAttribute('src');
          els.audio.load();
        }
      }
      handlePlayError(error);
      return false;
    });
}

function restartLoopNow() {
  const loop = state.loop;
  if (!loop.active) return;
  if (loop.timer) {
    window.clearTimeout(loop.timer);
    loop.timer = 0;
  }
  loop.waiting = false;
  const seekPromise = seekPlaybackTo(loop.start, { resume: false });
  refreshPlayback();
  updateLoopUi();
  void seekPromise.then((ok) => {
    if (!ok || state.loop !== loop || !loop.active) return;
    els.audio.play().catch(handlePlayError);
    refreshPlayback();
    updateLoopUi();
  });
}

function beginLoopGap() {
  const loop = state.loop;
  if (!loop.active || loop.waiting) return;
  loop.waiting = true;
  try {
    els.audio.pause();
  } catch {
    // Ignore pause failures; the timeline below still schedules the next cycle.
  }
  void seekPlaybackTo(loop.end, { resume: false });

  loop.timer = window.setTimeout(() => {
    if (state.loop !== loop || !loop.active || !loop.waiting) return;
    loop.timer = 0;
    loop.waiting = false;
    const seekPromise = seekPlaybackTo(loop.start, { resume: false });
    refreshPlayback();
    updateLoopUi();
    void seekPromise.then((ok) => {
      if (!ok || state.loop !== loop || !loop.active || loop.waiting) return;
      els.audio.play().catch(handlePlayError);
      refreshPlayback();
      updateLoopUi();
    });
  }, LOOP_GAP_MS);

  updateLoopUi();
}

function checkLoopBoundary() {
  const loop = state.loop;
  if (!loop.active || loop.waiting) return;
  const time = getPlaybackTime();
  if (time < loop.end - 0.004) return;
  if (els.audio.paused && !els.audio.ended) return;
  beginLoopGap();
}

function playGroupOnce(groupIndex) {
  const bounds = getGroupBounds(groupIndex);
  if (!bounds) return;
  cancelJumpPlayback({ update: false });
  state.selectedGroupIndex = groupIndex;
  const seekPromise = seekPlaybackTo(bounds.start, { resume: false });
  refreshPlayback();
  scheduleJumpPlayback();
  updateLoopUi();
  void seekPromise.then((ok) => {
    if (!ok) cancelJumpPlayback();
  });
}

function startLoop(groupIndex) {
  const group = state.groups[groupIndex];
  const bounds = getGroupBounds(groupIndex);
  if (!bounds || !group || group.length < 2) return;
  cancelJumpPlayback({ update: false });
  if (state.loop.timer) window.clearTimeout(state.loop.timer);
  state.selectedGroupIndex = groupIndex;
  const loop = {
    active: true,
    groupIndex,
    start: bounds.start,
    end: bounds.end,
    waiting: false,
    timer: 0,
  };
  state.loop = loop;
  const seekPromise = seekPlaybackTo(bounds.start, { resume: false });
  refreshPlayback();
  updateLoopUi();
  void seekPromise.then((ok) => {
    if (!ok) {
      if (state.loop === loop) stopLoop();
      return;
    }
    if (state.loop !== loop || !loop.active) return;
    els.audio.play().catch(handlePlayError);
    refreshPlayback();
    updateLoopUi();
  });
}

function handleGuessOptionClick(groupIndex) {
  const group = state.groups[groupIndex];
  if (!Number.isInteger(groupIndex) || !group || group.length < 2) return;

  if (state.selectedGroupIndex === groupIndex) {
    if (state.loop.active) stopLoop();
    else startLoop(groupIndex);
    return;
  }

  if (state.loop.active) stopLoop({ update: false });
  state.selectedGroupIndex = groupIndex;
  playGroupOnce(groupIndex);
}

function syncPairingModeButton() {
  const genericActive = state.pairingMode === 'generic';
  const waveformActive = !genericActive;
  els.genericPairingBtn.setAttribute('aria-pressed', String(genericActive));
  els.genericPairingState.textContent = genericActive ? '已启用' : '未启用';
  els.genericPairingBtn.title = genericActive
    ? '关闭通用切分配置，改用波形相似合并'
    : '启用通用切分配置';
  els.waveformPairingBtn.setAttribute('aria-pressed', String(waveformActive));
  els.waveformPairingState.textContent = waveformActive ? '已启用' : '未启用';
  els.waveformPairingBtn.title = waveformActive
    ? '关闭波形相似合并，恢复通用切分配置'
    : '按波形相似度合并相邻重复段，差异过大时不合并';
}

function updateGenericPairingHint() {
  els.genericPairingHint.textContent =
    '如果遇到切分错误，尝试关闭并调整切分设置；关闭后按波形相似度合并，差异过大时保持分开。';
}

function syncJumpPauseUi() {
  const enabled = state.jumpPauseEnabled;
  els.jumpPauseToggle.checked = enabled;
  els.playbackSummary.textContent = enabled
    ? '跳转后停顿 1 秒'
    : '跳转后不停顿';
}

/* -------------------------------------------------------------------------- */
/* Status, busy overlay, and toast                                             */
/* -------------------------------------------------------------------------- */

function setBusy(open, message = '') {
  state.busy = open;
  document.body.classList.toggle('is-busy', open);
  if (open) {
    els.busyText.textContent = message || '正在处理音频…';
    els.busy.hidden = false;
  } else {
    els.busy.hidden = true;
  }
}

function setBusyText(message) {
  if (state.busy) els.busyText.textContent = message;
}

function showToast(message, isError = false) {
  window.clearTimeout(state.toastTimer);
  els.toast.textContent = message;
  els.toast.classList.toggle('is-error', isError);
  els.toast.setAttribute('role', isError ? 'alert' : 'status');
  els.toast.hidden = false;
  state.toastTimer = window.setTimeout(
    () => {
      els.toast.hidden = true;
    },
    isError ? 5200 : 3200,
  );
}

/* -------------------------------------------------------------------------- */
/* Tuning controls                                                             */
/* -------------------------------------------------------------------------- */

function updateRangeFill(input) {
  const min = Number(input.min);
  const max = Number(input.max);
  const value = Number(input.value);
  const percentage = max > min ? ((value - min) / (max - min)) * 100 : 0;
  input.style.setProperty('--fill', `${percentage}%`);
}

function defaultMaxDurationDifferenceMs() {
  return Math.round(GENERIC_GROUP_CONFIG.maxDurationDifferenceSeconds * 1000);
}

function updateTuningReadout() {
  const minSilenceSeconds = state.params.minSilenceMs / 1000;
  const minSegmentSeconds = state.params.minSegmentMs / 1000;
  const maxDurationDifferenceSeconds = state.params.maxDurationDifferenceMs / 1000;
  const strengthLabel =
    SPLIT_STRENGTH_LABELS[clamp(state.params.splitStrength, 1, 5) - 1] ?? '标准';
  const modeSuffix = state.pairingMode === 'generic' ? ' · 通用切分' : ' · 波形相似';

  els.tuningSummary.textContent = `最短停顿 ${minSilenceSeconds.toFixed(2)} 秒 · 最短片段 ${minSegmentSeconds.toFixed(1)} 秒 · 时长宽限 ${maxDurationDifferenceSeconds.toFixed(1)} 秒 · ${strengthLabel}${modeSuffix}`;

  els.minSilenceValue.textContent = `${minSilenceSeconds.toFixed(2)} 秒`;
  els.minSilence.setAttribute('aria-valuetext', `${minSilenceSeconds.toFixed(2)} 秒`);
  els.minSegmentValue.textContent = `${minSegmentSeconds.toFixed(1)} 秒`;
  els.minSegment.setAttribute('aria-valuetext', `${minSegmentSeconds.toFixed(1)} 秒`);
  els.splitStrengthValue.textContent = strengthLabel;
  els.splitStrength.setAttribute('aria-valuetext', strengthLabel);
  els.maxDurationDifferenceValue.textContent =
    `${maxDurationDifferenceSeconds.toFixed(1)} 秒`;
  els.maxDurationDifference.setAttribute(
    'aria-valuetext',
    `${maxDurationDifferenceSeconds.toFixed(1)} 秒`,
  );

  for (const input of [
    els.minSilence,
    els.minSegment,
    els.splitStrength,
    els.maxDurationDifference,
  ]) {
    updateRangeFill(input);
  }
}

function syncSlidersFromParams() {
  els.minSilence.value = String(state.params.minSilenceMs / 1000);
  els.minSegment.value = String(state.params.minSegmentMs / 1000);
  els.splitStrength.value = String(state.params.splitStrength);
  els.maxDurationDifference.value = String(state.params.maxDurationDifferenceMs / 1000);
  updateTuningReadout();
}

function readParamsFromSliders() {
  state.params.minSilenceMs = Math.round(Number(els.minSilence.value) * 1000);
  state.params.minSegmentMs = Math.round(Number(els.minSegment.value) * 1000);
  state.params.splitStrength = Math.round(Number(els.splitStrength.value));
  state.params.maxDurationDifferenceMs = Math.round(
    Number(els.maxDurationDifference.value) * 1000,
  );
  updateTuningReadout();
}

function scheduleSegmentation() {
  if (!state.analysis) return;
  window.clearTimeout(state.segTimer);
  state.segTimer = window.setTimeout(() => {
    state.segTimer = 0;
    applySegmentation();
  }, 90);
}

function resetParams() {
  window.clearTimeout(state.segTimer);
  state.segTimer = 0;
  state.pairingMode = 'generic';
  state.params.minSilenceMs = DEFAULT_CONFIG.minSilenceMs;
  state.params.minSegmentMs = DEFAULT_CONFIG.minSegmentMs;
  state.params.splitStrength = DEFAULT_CONFIG.splitStrength;
  state.params.maxDurationDifferenceMs = defaultMaxDurationDifferenceMs();
  syncPairingModeButton();
  syncSlidersFromParams();
  if (state.analysis) {
    applySegmentation();
    showToast('已恢复默认切分设置');
  }
}

function togglePairingMode() {
  if (!state.analysis) return;
  state.pairingMode = state.pairingMode === 'generic' ? 'auto' : 'generic';
  syncPairingModeButton();
  updateTuningReadout();
  applySegmentation();
  showToast(
    state.pairingMode === 'generic'
      ? '已启用通用切分配置'
      : '已启用波形相似合并（差异过大不合并）',
  );
}

function toggleWaveformPairingMode() {
  if (!state.analysis) return;
  state.pairingMode = state.pairingMode === 'auto' ? 'generic' : 'auto';
  syncPairingModeButton();
  updateTuningReadout();
  applySegmentation();
  showToast(
    state.pairingMode === 'auto'
      ? '已启用波形相似合并（差异过大不合并）'
      : '已启用通用切分配置',
  );
}

/* -------------------------------------------------------------------------- */
/* Segments                                                                    */
/* -------------------------------------------------------------------------- */

function findSegmentAt(segments, time) {
  for (let i = 0; i < segments.length; i += 1) {
    const segment = segments[i];
    if (time < segment.start) return -1;
    if (time < segment.end) return i;
  }
  return -1;
}

function updateMetaTexts() {
  const segmentCount = state.segments.length;
  const groupCount = state.groups.length;
  const repeatedGroups = state.groups.filter((group) => group.length > 1).length;
  const threshold = state.thresholdDb == null ? '--' : withMinusSign(state.thresholdDb);

  els.segmentCount.textContent = String(groupCount);
  els.segmentCount.setAttribute('aria-label', `共 ${groupCount} 组，${segmentCount} 段`);
  els.fileSegments.textContent = state.fallback
    ? '整段保留'
    : repeatedGroups > 0
      ? `${groupCount} 组 · ${segmentCount} 段`
      : `${segmentCount} 段`;
  els.thresholdNote.textContent = `静音门限：${threshold} dB`;
  els.exportZipBtn.disabled = segmentCount === 0;
  els.exportCsvBtn.disabled = segmentCount === 0;

  let notice = '';
  if (state.fallback) {
    notice =
      '没有检测到符合当前条件的片段，已把整段音频保留为 1 段。可以调小「最短片段」或「最短停顿」，再调整「切分力度」。';
  } else if (segmentCount === 1) {
    notice =
      '只切出 1 段。可能整段音频没有明显停顿，或当前设置偏保守；可以先调小「最短停顿」或「最短片段」。';
  }
  els.segmentsNotice.textContent = notice;
  els.segmentsNotice.hidden = !notice;
  updateGroupUnitLabels();
}

function createSegmentGo() {
  const go = document.createElement('span');
  go.className = 'segment-go';
  go.setAttribute('aria-hidden', 'true');
  go.append(createIcon('play'));
  return go;
}

function createTimeLine(segment, className) {
  const timeLine = document.createElement('span');
  timeLine.className = className;
  timeLine.append(document.createTextNode(formatTime(segment.start, 1)));
  const arrow = document.createElement('span');
  arrow.className = 'segment-arrow';
  arrow.setAttribute('aria-hidden', 'true');
  arrow.textContent = '→';
  timeLine.append(arrow, document.createTextNode(formatTime(segment.end, 1)));
  return timeLine;
}

function createSingleSegment(segment, groupIndex, unit, rawIndex) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'segment-item';
  button.dataset.segmentIndex = String(rawIndex);
  button.setAttribute(
    'aria-label',
    `第 ${groupIndex + 1} ${unit}：从 ${formatTime(segment.start, 1)} 到 ${formatTime(segment.end, 1)}，时长 ${formatTime(segment.duration, 1)}`,
  );
  if (rawIndex === state.activeIndex) {
    button.classList.add('is-active');
    button.setAttribute('aria-current', 'true');
  }

  const number = document.createElement('span');
  number.className = 'segment-index';
  number.setAttribute('aria-hidden', 'true');
  number.textContent = String(groupIndex + 1).padStart(2, '0');

  const text = document.createElement('span');
  text.className = 'segment-text';
  text.append(createTimeLine(segment, 'segment-time'));

  const subline = document.createElement('span');
  subline.className = 'segment-sub';
  subline.textContent = `时长 ${formatTime(segment.duration, 1)}`;
  text.append(subline);

  button.append(number, text, createSegmentGo());
  return button;
}

function createCopyButton(segment, groupIndex, copyIndex, rawIndex) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'segment-copy';
  button.dataset.segmentIndex = String(rawIndex);
  button.setAttribute(
    'aria-label',
    `第 ${groupIndex + 1} 组，第 ${copyIndex + 1} 遍：从 ${formatTime(segment.start, 1)} 到 ${formatTime(segment.end, 1)}，时长 ${formatTime(segment.duration, 1)}`,
  );
  if (rawIndex === state.activeIndex) {
    button.classList.add('is-active');
    button.setAttribute('aria-current', 'true');
  }

  const top = document.createElement('span');
  top.className = 'segment-copy-top';
  const label = document.createElement('span');
  label.className = 'segment-copy-label';
  label.textContent = `第 ${copyIndex + 1} 遍`;
  top.append(label, createSegmentGo());

  button.append(top, createTimeLine(segment, 'segment-copy-time'));
  return button;
}

function renderSegments() {
  const fragment = document.createDocumentFragment();

  if (state.groups.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'segment-empty';
    empty.textContent = '还没有可显示的段落。';
    fragment.append(empty);
    els.segmentList.replaceChildren(fragment);
    return;
  }

  const unit = hasRepeatedGroups() ? '组' : '段';

  state.groups.forEach((group, groupIndex) => {
    if (group.length === 1) {
      const rawIndex = group[0];
      fragment.append(
        createSingleSegment(state.segments[rawIndex], groupIndex, unit, rawIndex),
      );
      return;
    }

    const wrapper = document.createElement('div');
    wrapper.className = 'segment-group';
    wrapper.dataset.groupIndex = String(groupIndex);
    wrapper.setAttribute('role', 'group');
    wrapper.setAttribute('aria-label', `第 ${groupIndex + 1} 组，重复 ${group.length} 遍`);
    if (group.includes(state.activeIndex)) wrapper.classList.add('has-active');

    const header = document.createElement('div');
    header.className = 'segment-group-head';
    const number = document.createElement('span');
    number.className = 'segment-index';
    number.setAttribute('aria-hidden', 'true');
    number.textContent = String(groupIndex + 1).padStart(2, '0');

    const badge = document.createElement('span');
    badge.className = 'repeat-badge';
    badge.append(
      createIcon('repeat'),
      document.createTextNode(`重复 ${group.length} 遍`),
    );
    header.append(number, badge);

    const copies = document.createElement('div');
    copies.className = 'segment-copies';
    group.forEach((rawIndex, copyIndex) => {
      copies.append(
        createCopyButton(state.segments[rawIndex], groupIndex, copyIndex, rawIndex),
      );
    });

    wrapper.append(header, copies);
    fragment.append(wrapper);
  });

  els.segmentList.replaceChildren(fragment);
}

function scrollActiveSegmentIntoList() {
  if (state.activeIndex < 0) return;
  const item = els.segmentList.querySelector(
    `[data-segment-index="${state.activeIndex}"]`,
  );
  if (!item) return;
  const itemRect = item.getBoundingClientRect();
  const listRect = els.segmentList.getBoundingClientRect();
  if (listRect.height === 0) return;
  if (itemRect.top < listRect.top) {
    els.segmentList.scrollTop -= listRect.top - itemRect.top + 8;
  } else if (itemRect.bottom > listRect.bottom) {
    els.segmentList.scrollTop += itemRect.bottom - listRect.bottom + 8;
  }
}

function updateSegmentHighlight() {
  const items = els.segmentList.querySelectorAll('[data-segment-index]');
  items.forEach((item) => {
    const active = Number(item.dataset.segmentIndex) === state.activeIndex;
    item.classList.toggle('is-active', active);
    if (active) item.setAttribute('aria-current', 'true');
    else item.removeAttribute('aria-current');
  });
  els.segmentList.querySelectorAll('.segment-group').forEach((group) => {
    group.classList.toggle('has-active', Boolean(group.querySelector('.is-active')));
  });
  scrollActiveSegmentIntoList();
}

function getNavTargets() {
  const groupCount = state.groups.length;
  if (groupCount === 0) return { prev: -1, next: -1 };

  const time = getPlaybackTime();
  let currentGroup = state.activeIndex >= 0 ? state.groupOf[state.activeIndex] : -1;

  if (currentGroup < 0 || currentGroup >= groupCount) {
    currentGroup = -1;
    for (let groupIndex = 0; groupIndex < groupCount; groupIndex += 1) {
      const bounds = getGroupBounds(groupIndex);
      if (bounds && time >= bounds.start && time < bounds.end) {
        currentGroup = groupIndex;
        break;
      }
    }
  }

  if (currentGroup >= 0) {
    return {
      prev: currentGroup > 0 ? state.groups[currentGroup - 1][0] : -1,
      next: currentGroup < groupCount - 1 ? state.groups[currentGroup + 1][0] : -1,
    };
  }

  let prevGroup = -1;
  let nextGroup = -1;
  for (let groupIndex = 0; groupIndex < groupCount; groupIndex += 1) {
    const bounds = getGroupBounds(groupIndex);
    if (!bounds) continue;
    if (bounds.start > time + 0.02) {
      nextGroup = groupIndex;
      break;
    }
    if (bounds.end <= time + 0.02) prevGroup = groupIndex;
  }

  return {
    prev: prevGroup >= 0 ? state.groups[prevGroup][0] : -1,
    next: nextGroup >= 0 ? state.groups[nextGroup][0] : -1,
  };
}

function updateNavigation() {
  const targets = getNavTargets();
  els.prevBtn.disabled = targets.prev < 0;
  els.nextBtn.disabled = targets.next < 0;
}

function updatePlayerStatus() {
  let text = '准备播放';
  if (state.jumpPending) {
    text = '1 秒后播放';
  } else if (state.loop.active && state.loop.waiting) {
    text = '循环间隔 1 秒';
  } else if (state.groups.length === 0) {
    text = '暂无段落';
  } else if (state.activeIndex >= 0) {
    const unit = hasRepeatedGroups() ? '组' : '段';
    const groupIndex = state.groupOf[state.activeIndex];
    const group = state.groups[groupIndex];
    text = `第 ${groupIndex + 1} / ${state.groups.length} ${unit}`;
    if (group && group.length > 1) {
      text += ` · 第 ${state.copyOf[state.activeIndex] + 1} 遍`;
    }
  } else {
    const time = getPlaybackTime();
    if (time >= state.duration - 0.03 && state.duration > 0) text = '播放完毕';
    else if (time > 0) text = '段间停顿';
  }
  els.playerStatus.textContent = text;
}

function applySegmentation() {
  if (!state.analysis) return;
  resetLoopState();
  cancelJumpPlayback({ update: false });
  const result = detectSegments(state.analysis, {
    minSilenceMs: state.params.minSilenceMs,
    minSegmentMs: state.params.minSegmentMs,
    splitStrength: state.params.splitStrength,
  });

  const grouped = buildGroupMaps(result.segments);
  state.segments = result.segments;
  state.groups = grouped.groups;
  state.groupOf = grouped.groupOf;
  state.copyOf = grouped.copyOf;
  state.mergedOrdinals = grouped.mergedOrdinals;
  state.fallback = result.fallback;
  state.thresholdDb = result.thresholdDb;
  state.activeIndex = findSegmentAt(state.segments, getPlaybackTime());
  syncCurrentSelection();

  updateMetaTexts();
  renderSegments();
  scrollActiveSegmentIntoList();
  updateNavigation();
  updatePlayerStatus();
  updateGuessDisplay();
  resizeWaveformCanvas();
  drawWaveform();
  scheduleSessionSave();
}

/* -------------------------------------------------------------------------- */
/* Playback                                                                    */
/* -------------------------------------------------------------------------- */

function syncPlayButton() {
  const playing = !els.audio.paused && !els.audio.ended;
  els.playBtn.classList.toggle('is-playing', playing);
  els.playBtn.setAttribute('aria-label', playing ? '暂停' : '播放');
  els.playBtn.title = playing ? '暂停' : '播放';
}

function updateTotalTime() {
  els.totalTime.textContent = formatTime(state.duration, 0);
  const maximum = Math.max(0, state.duration);
  if (els.seekBar.max !== String(maximum)) els.seekBar.max = String(maximum);
  if (!state.seeking) {
    const time = clamp(getPlaybackTime(), 0, maximum);
    els.seekBar.value = String(time);
    updateRangeFill(els.seekBar);
    els.seekBar.setAttribute(
      'aria-valuetext',
      `${formatTime(time, 1)} / ${formatTime(maximum, 0)}`,
    );
  }
}

function refreshPlayback() {
  const time = getPlaybackTime();
  els.currentTime.textContent = formatTime(time, 1);
  updateTotalTime();

  const active = findSegmentAt(state.segments, time);
  if (active !== state.activeIndex) {
    state.activeIndex = active;
    updateSegmentHighlight();
  }
  syncCurrentSelection();

  updateNavigation();
  updatePlayerStatus();
  updateGuessDisplay();
  checkLoopBoundary();
  drawWaveform();
  scheduleSessionSave();
}

function handlePlayError(error) {
  if (error?.name === 'AbortError') return;
  showToast('播放没有成功，再点一次播放试试。', true);
}

async function togglePlayback() {
  if (!state.sourceUrl || state.busy) return;

  if (els.audio.paused) {
    if (state.jumpPending) {
      cancelJumpPlayback({ update: false });
    } else if (state.loop.active && state.loop.waiting) {
      restartLoopNow();
      return;
    }
    if (
      els.audio.ended ||
      (state.duration > 0 && getPlaybackTime() >= state.duration - 0.02)
    ) {
      const ok = await seekPlaybackTo(0, { resume: false });
      if (!ok) return;
    }
    try {
      await els.audio.play();
    } catch (error) {
      handlePlayError(error);
    }
  } else {
    els.audio.pause();
  }
}

function selectSegment(index, shouldPlay = true) {
  const segment = state.segments[index];
  if (!segment || state.busy) return;
  if (state.loop.active) stopLoop();

  const target = clamp(segment.start, 0, Math.max(0, state.duration - 0.01));
  cancelJumpPlayback({ update: false });
  const seekPromise = seekPlaybackTo(target, { resume: false });
  refreshPlayback();

  if (shouldPlay) {
    scheduleJumpPlayback();
  } else {
    cancelJumpPlayback();
  }
  void seekPromise.then((ok) => {
    if (!ok) cancelJumpPlayback();
  });
}

function navigateSegment(direction) {
  const targets = getNavTargets();
  const target = direction < 0 ? targets.prev : targets.next;
  if (target >= 0) selectSegment(target, true);
}

function startTicker() {
  if (state.rafId) return;
  const tick = () => {
    if (els.audio.paused) {
      state.rafId = 0;
      return;
    }
    refreshPlayback();
    state.rafId = window.requestAnimationFrame(tick);
  };
  state.rafId = window.requestAnimationFrame(tick);
}

function finishSeeking() {
  if (!state.seeking) return;
  state.seeking = false;
  const pending = state.pendingSeekTime;
  state.pendingSeekTime = null;
  if (pending != null && state.sourceUrl) {
    void seekPlaybackTo(pending, { resume: true });
  }
  refreshPlayback();
}

/* -------------------------------------------------------------------------- */
/* Waveform canvas                                                             */
/* -------------------------------------------------------------------------- */

function scheduleCanvasResize() {
  if (state.resizeRaf) return;
  state.resizeRaf = window.requestAnimationFrame(() => {
    state.resizeRaf = 0;
    resizeWaveformCanvas();
    drawWaveform();
  });
}

function resizeWaveformCanvas() {
  const canvas = els.waveform;
  const rect = canvas.getBoundingClientRect();
  const width = Math.max(0, Math.round(rect.width));
  const height = Math.max(0, Math.round(rect.height));
  if (width < 2 || height < 2) return;

  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const backingWidth = Math.round(width * dpr);
  const backingHeight = Math.round(height * dpr);
  if (canvas.width !== backingWidth || canvas.height !== backingHeight) {
    canvas.width = backingWidth;
    canvas.height = backingHeight;
  }

  const context = canvas.getContext('2d');
  if (!context) return;
  context.setTransform(dpr, 0, 0, dpr, 0, 0);
  state.context = context;
  state.canvas = { width, height, dpr };
}

function drawWaveRange(context, fromX, toX, color) {
  const peaks = state.peaks;
  const { width, height } = state.canvas;
  if (!peaks?.count) return;

  const top = 16;
  const bottom = height - 34;
  const middle = (top + bottom) / 2;
  const halfHeight = (bottom - top) / 2;
  const gain = Math.min(0.95 / Math.max(peaks.maxAbs, 0.02), 10);
  const columns = Math.max(1, Math.round(width));
  const firstColumn = Math.max(0, Math.floor(fromX));
  const lastColumn = Math.min(columns, Math.ceil(toX));

  context.fillStyle = color;
  for (let x = firstColumn; x < lastColumn; x += 1) {
    const bucketStart = Math.floor((x / columns) * peaks.count);
    const bucketEnd = Math.max(
      bucketStart + 1,
      Math.floor(((x + 1) / columns) * peaks.count),
    );
    let low = 0;
    let high = 0;
    let found = false;

    for (let bucket = bucketStart; bucket < bucketEnd && bucket < peaks.count; bucket += 1) {
      if (!found) {
        low = peaks.min[bucket];
        high = peaks.max[bucket];
        found = true;
      } else {
        if (peaks.min[bucket] < low) low = peaks.min[bucket];
        if (peaks.max[bucket] > high) high = peaks.max[bucket];
      }
    }
    if (!found) continue;

    const topY = middle - clamp(high * gain, -1, 1) * halfHeight;
    const bottomY = middle - clamp(low * gain, -1, 1) * halfHeight;
    context.fillRect(x, topY, 1, Math.max(1, bottomY - topY));
  }
}

function pickTimeStep(duration, width) {
  const targetLabels = Math.max(3, Math.floor(width / 96));
  const rawStep = duration / targetLabels;
  const steps = [0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200];
  return steps.find((step) => step >= rawStep) ?? 7200;
}

function drawTimeAxis(context, width, height) {
  const duration = state.duration;
  if (!(duration > 0)) return;

  context.font = '10px "SFMono-Regular", Consolas, "Liberation Mono", monospace';
  context.fillStyle = WAVE_COLORS.label;
  context.textBaseline = 'alphabetic';

  context.textAlign = 'left';
  context.fillText(formatTime(0, 0), 2, height - 9);
  context.textAlign = 'right';
  context.fillText(formatTime(duration, 0), width - 2, height - 9);

  if (width < 170) return;
  const step = pickTimeStep(duration, width);
  const maxTicks = Math.floor(duration / step);
  context.textAlign = 'center';

  for (let i = 1; i <= maxTicks; i += 1) {
    const time = i * step;
    if (time > duration - 0.25 * step) break;
    const x = (time / duration) * width;
    if (x < 52 || x > width - 52) continue;
    context.fillRect(Math.round(x), height - 31, 1, 5);
    context.fillText(formatTime(time, 0), x, height - 9);
  }
}

function drawWaveform() {
  if (!els.waveformDetails.open) return;
  const context = state.context;
  const { width, height } = state.canvas;
  if (!context || width < 2 || height < 2 || !state.analysis) return;

  context.clearRect(0, 0, width, height);

  const duration = Math.max(state.duration, 0.001);
  const timeToX = (time) => clamp(time / duration, 0, 1) * width;
  const active =
    state.activeIndex >= 0 && state.activeIndex < state.segments.length
      ? state.segments[state.activeIndex]
      : null;

  for (const segment of state.segments) {
    const x1 = timeToX(segment.start);
    const x2 = timeToX(segment.end);
    context.fillStyle =
      segment === active ? WAVE_COLORS.activeBand : WAVE_COLORS.segmentBand;
    context.fillRect(x1, 0, Math.max(1, x2 - x1), height);
  }

  const top = 16;
  const bottom = height - 34;
  const middle = (top + bottom) / 2;
  context.fillStyle = WAVE_COLORS.grid;
  context.fillRect(0, middle, width, 1);

  drawWaveRange(context, 0, width, WAVE_COLORS.base);

  if (active) {
    const x1 = timeToX(active.start);
    const x2 = timeToX(active.end);
    context.save();
    context.beginPath();
    context.rect(x1, 0, Math.max(1, x2 - x1), height);
    context.clip();
    drawWaveRange(context, x1, x2, WAVE_COLORS.active);
    context.restore();
  }

  context.fillStyle = WAVE_COLORS.boundary;
  for (const segment of state.segments) {
    context.fillRect(Math.round(timeToX(segment.start)), 6, 1, 10);
  }

  drawTimeAxis(context, width, height);

  const playheadTime = clamp(getPlaybackTime(), 0, duration);
  const playheadX = timeToX(playheadTime);
  context.fillStyle = WAVE_COLORS.playhead;
  context.fillRect(playheadX - 1, 4, 2, height - 38);
  context.beginPath();
  context.arc(playheadX, 8, 4.5, 0, Math.PI * 2);
  context.fillStyle = WAVE_COLORS.active;
  context.fill();
  context.lineWidth = 2;
  context.strokeStyle = WAVE_COLORS.playhead;
  context.stroke();
}

/* -------------------------------------------------------------------------- */
/* File loading                                                                */
/* -------------------------------------------------------------------------- */

let sessionDbPromise = null;

function readSessionRecord() {
  try {
    const raw = window.sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const record = JSON.parse(raw);
    if (!record || record.v !== 1 || typeof record.id !== 'string' || !record.id) {
      return null;
    }
    return record;
  } catch {
    return null;
  }
}

function writeSessionRecord(record) {
  try {
    window.sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(record));
    return true;
  } catch {
    return false;
  }
}

function clearSessionRecord() {
  try {
    window.sessionStorage.removeItem(SESSION_STORAGE_KEY);
  } catch {
    // Session persistence is optional.
  }
}

function ensureSessionId() {
  if (state.sessionId) return state.sessionId;
  const existing = readSessionRecord();
  if (existing?.id) {
    state.sessionId = existing.id;
    return state.sessionId;
  }
  state.sessionId =
    window.crypto?.randomUUID?.() ??
    `session-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return state.sessionId;
}

function buildSessionRecord() {
  return {
    v: 1,
    id: state.sessionId,
    fileName: state.fileName,
    fileType: state.file?.type || '',
    lastModified: state.file?.lastModified || 0,
    params: { ...state.params },
    pairingMode: state.pairingMode,
    speed: Number(els.speedSelect.value) || 1,
    jumpPauseEnabled: state.jumpPauseEnabled,
    currentTime: getPlaybackTime(),
    selectedGroupIndex: state.selectedGroupIndex,
    savedAt: Date.now(),
  };
}

function persistSessionMetadata() {
  if (
    !state.sessionReady ||
    state.restoringSession ||
    !state.sessionId ||
    !state.file
  ) {
    return;
  }
  if (state.sessionSaveTimer) {
    window.clearTimeout(state.sessionSaveTimer);
    state.sessionSaveTimer = 0;
  }
  writeSessionRecord(buildSessionRecord());
}

function scheduleSessionSave() {
  if (
    !state.sessionReady ||
    state.restoringSession ||
    state.sessionSaveTimer ||
    !state.sessionId ||
    !state.file
  ) {
    return;
  }
  state.sessionSaveTimer = window.setTimeout(() => {
    state.sessionSaveTimer = 0;
    persistSessionMetadata();
  }, 800);
}

function openSessionDb() {
  if (!('indexedDB' in window)) {
    return Promise.reject(new Error('indexedDB unavailable'));
  }
  if (sessionDbPromise) return sessionDbPromise;

  sessionDbPromise = new Promise((resolve, reject) => {
    const request = window.indexedDB.open(SESSION_DB_NAME, SESSION_DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(SESSION_AUDIO_STORE)) {
        db.createObjectStore(SESSION_AUDIO_STORE);
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        sessionDbPromise = null;
      };
      resolve(db);
    };
    request.onerror = () => {
      sessionDbPromise = null;
      reject(request.error);
    };
    request.onblocked = () => {
      sessionDbPromise = null;
      reject(new Error('indexedDB blocked'));
    };
  });
  return sessionDbPromise;
}

function buildAnalysisCache(file) {
  return {
    v: 1,
    fileName: file.name || '',
    fileSize: file.size || 0,
    lastModified: file.lastModified || 0,
    duration: state.duration,
    sampleRate: state.sampleRate,
    mono: state.mono,
    analysis: { ...state.analysis },
    peaks: { ...state.peaks },
    playbackPlan: isValidPlaybackPlan(state.playbackPlan) ? state.playbackPlan : null,
  };
}

function isLikelyMp3File(file) {
  const type = String(file?.type || '').toLowerCase();
  const name = String(file?.name || '').toLowerCase();
  return type.includes('mpeg') || type.includes('mp3') || name.endsWith('.mp3');
}

function isValidAnalysisCache(cache, file) {
  if (!cache || cache.v !== 1) return false;
  if (cache.fileSize !== file.size) return false;
  if (cache.fileName && file.name && cache.fileName !== file.name) return false;
  if (
    Number.isFinite(cache.lastModified) &&
    Number.isFinite(file.lastModified) &&
    cache.lastModified !== file.lastModified
  ) {
    return false;
  }
  if (!(cache.mono instanceof Float32Array) || cache.mono.length === 0) return false;
  if (!(Number(cache.duration) > 0) || !(Number(cache.sampleRate) > 0)) return false;
  const analysis = cache.analysis;
  if (!analysis || !(analysis.db instanceof Float32Array) || analysis.db.length === 0) {
    return false;
  }
  if (!(Number(analysis.frameSec) > 0) || !(Number(analysis.duration) > 0)) return false;
  const peaks = cache.peaks;
  if (
    !peaks ||
    !(peaks.min instanceof Float32Array) ||
    !(peaks.max instanceof Float32Array) ||
    peaks.min.length === 0 ||
    peaks.max.length === 0
  ) {
    return false;
  }
  return true;
}

async function saveSessionPackage(id, file) {
  const db = await openSessionDb();
  await new Promise((resolve, reject) => {
    const transaction = db.transaction(SESSION_AUDIO_STORE, 'readwrite');
    transaction
      .objectStore(SESSION_AUDIO_STORE)
      .put({ file, cache: buildAnalysisCache(file) }, id);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () =>
      reject(transaction.error || new Error('session audio write aborted'));
  });
}

async function loadSessionPackage(id) {
  const db = await openSessionDb();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(SESSION_AUDIO_STORE, 'readonly');
    const request = transaction.objectStore(SESSION_AUDIO_STORE).get(id);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error);
  });
}

function applySessionSettings(record) {
  const params = record.params || {};
  const minSilenceMs = Number(params.minSilenceMs);
  const minSegmentMs = Number(params.minSegmentMs);
  const splitStrength = Number(params.splitStrength);
  const maxDurationDifferenceMs = Number(params.maxDurationDifferenceMs);

  state.params.minSilenceMs = Number.isFinite(minSilenceMs)
    ? Math.round(clamp(minSilenceMs, 250, 4000))
    : DEFAULT_CONFIG.minSilenceMs;
  state.params.minSegmentMs = Number.isFinite(minSegmentMs)
    ? Math.round(clamp(minSegmentMs, 500, 10000))
    : DEFAULT_CONFIG.minSegmentMs;
  state.params.splitStrength = Number.isFinite(splitStrength)
    ? Math.round(clamp(splitStrength, 1, 5))
    : DEFAULT_CONFIG.splitStrength;
  state.params.maxDurationDifferenceMs = Number.isFinite(maxDurationDifferenceMs)
    ? Math.round(clamp(maxDurationDifferenceMs, 1000, 10000))
    : defaultMaxDurationDifferenceMs();
  state.pairingMode =
    record.pairingMode === 'auto' || record.pairingMode === 'waveform' ? 'auto' : 'generic';
  state.jumpPauseEnabled =
    typeof record.jumpPauseEnabled === 'boolean' ? record.jumpPauseEnabled : true;

  const speeds = Array.from(els.speedSelect.options).map((option) => option.value);
  const speed = String(record.speed ?? '');
  els.speedSelect.value = speeds.includes(speed) ? speed : '1';
  els.audio.playbackRate = Number(els.speedSelect.value) || 1;

  syncPairingModeButton();
  syncSlidersFromParams();
  syncJumpPauseUi();
}

async function restoreSession() {
  const record = readSessionRecord();
  if (!record) return;

  state.sessionId = record.id;
  setBusy(true, '正在恢复上次的音频…');

  let stored = null;
  try {
    stored = await loadSessionPackage(record.id);
  } catch (error) {
    console.warn('Unable to read the saved session audio', error);
  }
  let storedFile = null;
  let cached = null;
  if (stored instanceof Blob) {
    storedFile = stored;
  } else if (stored && stored.file instanceof Blob) {
    storedFile = stored.file;
    cached = stored.cache || null;
  }
  if (!storedFile) {
    clearSessionRecord();
    state.sessionId = '';
    state.sessionReady = false;
    setBusy(false);
    return;
  }

  const file =
    storedFile instanceof File
      ? storedFile
      : new File([storedFile], record.fileName || '上次的音频', {
          type: record.fileType || storedFile.type || '',
          lastModified: Number(record.lastModified) || Date.now(),
        });
  if (cached && !isValidAnalysisCache(cached, file)) cached = null;

  applySessionSettings(record);
  state.restoringSession = true;
  let loaded = false;
  try {
    loaded = await handleFile(file, { restore: true, cache: cached });
  } finally {
    state.restoringSession = false;
  }

  if (!loaded) {
    setBusy(false);
    clearSessionRecord();
    state.sessionId = '';
    state.sessionReady = false;
    return;
  }

  const savedTime = Number(record.currentTime);
  if (Number.isFinite(savedTime) && state.duration > 0) {
    await seekPlaybackTo(
      clamp(savedTime, 0, Math.max(0, state.duration - 0.01)),
      { resume: false },
    );
  }

  const savedGroup = Number(record.selectedGroupIndex);
  if (Number.isInteger(savedGroup) && state.groups[savedGroup]?.length > 1) {
    state.selectedGroupIndex = savedGroup;
  }

  state.sessionReady = true;
  refreshPlayback();
  updateLoopUi();
  persistSessionMetadata();
}

function decodeAudioBuffer(context, arrayBuffer) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      callback(value);
    };

    try {
      const maybePromise = context.decodeAudioData(
        arrayBuffer,
        (buffer) => finish(resolve, buffer),
        (error) => finish(reject, error),
      );
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.then(
          (buffer) => finish(resolve, buffer),
          (error) => finish(reject, error),
        );
      }
    } catch (error) {
      finish(reject, error);
    }
  });
}

function waitForMetadata(audioElement, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    if (audioElement.readyState >= 1) {
      resolve();
      return;
    }

    let timer = 0;
    const cleanup = () => {
      audioElement.removeEventListener('loadedmetadata', onLoaded);
      audioElement.removeEventListener('error', onError);
      window.clearTimeout(timer);
    };
    const onLoaded = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new Error('audio-element-error'));
    };

    audioElement.addEventListener('loadedmetadata', onLoaded);
    audioElement.addEventListener('error', onError);
    timer = window.setTimeout(() => {
      cleanup();
      reject(new Error('audio-element-timeout'));
    }, timeoutMs);
  });
}

function errorMessageForLoad(error) {
  if (error?.message === 'audio-element-error' || error?.message === 'audio-element-timeout') {
    return '浏览器无法播放这个音频，请换一个文件（推荐 MP3 或 WAV）。';
  }
  if (error?.name === 'EncodingError' || error?.name === 'NotSupportedError') {
    return '无法解码这个音频文件，请换成 MP3、WAV、M4A 或 OGG。';
  }
  return error?.message || '音频载入失败，请换一个文件再试。';
}

async function handleFile(file, options = {}) {
  const restoring = Boolean(options.restore);
  if (!file || (state.busy && !restoring)) return false;
  const cached =
    options.cache && isValidAnalysisCache(options.cache, file) ? options.cache : null;
  const previousSessionReady = state.sessionReady;
  state.sessionReady = false;
  if (state.sessionSaveTimer) {
    window.clearTimeout(state.sessionSaveTimer);
    state.sessionSaveTimer = 0;
  }
  resetLoopState();
  cancelJumpPlayback({ update: false });
  state.seekSerial += 1;
  state.pendingSeekTime = null;
  updateLoopUi();

  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!cached && !AudioContextClass) {
    state.sessionReady = previousSessionReady;
    showToast('当前浏览器不支持音频处理，请换用新版 Chrome、Edge 或 Firefox。', true);
    return false;
  }

  window.clearTimeout(state.segTimer);
  state.segTimer = 0;
  setBusy(true, restoring ? '正在恢复上次的音频…' : '正在读取音频…');

  let pendingUrl = '';
  let context = null;

  try {
    if (file.size === 0) throw new Error('这个文件是空的，换一个音频试试。');

    let mono;
    let analysis;
    let peaks;
    let newDuration;
    let newSampleRate;
    let playbackPlan = null;

    if (cached) {
      mono = cached.mono;
      analysis = { ...cached.analysis };
      peaks = { ...cached.peaks };
      newDuration = cached.duration;
      newSampleRate = cached.sampleRate;
      playbackPlan = isValidPlaybackPlan(cached.playbackPlan)
        ? cached.playbackPlan
        : null;
      if (!playbackPlan && isLikelyMp3File(file)) {
        try {
          playbackPlan = parseMp3PlaybackPlan(await file.arrayBuffer());
        } catch (error) {
          console.warn('Unable to inspect cached MP3 playback layout', error);
        }
      }
      setBusyText(restoring ? '正在恢复上次的音频…' : '正在准备播放…');
    } else {
      // Create the context in the same turn as the click/file-picker gesture.
      context = new AudioContextClass();
      const arrayBuffer = await file.arrayBuffer();
      try {
        playbackPlan = parseMp3PlaybackPlan(arrayBuffer);
      } catch (error) {
        console.warn('Unable to inspect MP3 playback layout', error);
      }
      setBusyText('正在解码音频…');
      await yieldToBrowser();

      let audioBuffer;
      try {
        audioBuffer = await decodeAudioBuffer(context, arrayBuffer);
      } catch {
        throw new Error('无法解码这个音频文件，请换成 MP3、WAV、M4A 或 OGG。');
      }
      if (!audioBuffer || audioBuffer.length === 0) {
        throw new Error('音频里没有可播放的内容。');
      }

      setBusyText('正在分析停顿…');
      await yieldToBrowser();

      const channels = [];
      for (let channel = 0; channel < audioBuffer.numberOfChannels; channel += 1) {
        channels.push(audioBuffer.getChannelData(channel));
      }
      mono = mixDown(channels);
      analysis = prepareAnalysis(mono, audioBuffer.sampleRate, {
        frameMs: DEFAULT_CONFIG.frameMs,
        analysisSampleRate: DEFAULT_CONFIG.analysisSampleRate,
      });
      peaks = computePeaks(mono, 6000);
      newDuration = audioBuffer.duration;
      newSampleRate = audioBuffer.sampleRate;
    }

    setBusyText('正在准备播放…');
    await yieldToBrowser();

    if (isValidPlaybackPlan(playbackPlan)) {
      const initialSlice = createMp3SliceBlob(file, playbackPlan, 0);
      pendingUrl = URL.createObjectURL(initialSlice.blob);
    } else {
      playbackPlan = null;
      pendingUrl = URL.createObjectURL(file);
    }
    const previousUrl = state.sourceUrl;
    const previousLocalTime = Number.isFinite(els.audio.currentTime)
      ? els.audio.currentTime
      : 0;
    const previousWasPaused = els.audio.paused;

    els.audio.pause();
    els.audio.src = pendingUrl;
    els.audio.load();
    try {
      await waitForMetadata(els.audio);
    } catch {
      if (previousUrl) {
        els.audio.src = previousUrl;
        els.audio.load();
        const restore = () => {
          try {
            els.audio.currentTime = previousLocalTime;
          } catch {
            // The previous position is a convenience, not essential.
          }
        };
        if (els.audio.readyState >= 1) restore();
        else els.audio.addEventListener('loadedmetadata', restore, { once: true });
        if (!previousWasPaused) els.audio.play().catch(() => {});
      } else {
        els.audio.removeAttribute('src');
        els.audio.load();
      }
      URL.revokeObjectURL(pendingUrl);
      pendingUrl = '';
      throw new Error('audio-element-error');
    }

    if (previousUrl) URL.revokeObjectURL(previousUrl);
    state.sourceUrl = pendingUrl;
    pendingUrl = '';
    state.file = file;
    state.playbackPlan = playbackPlan;
    state.playbackOffset = 0;
    state.pendingSeekTime = null;
    state.fileName = file.name || '未命名音频';
    state.duration = newDuration;
    state.sampleRate = newSampleRate;
    state.mono = mono;
    state.peaks = peaks;
    state.analysis = analysis;
    state.segments = [];
    state.groups = [];
    state.groupOf = [];
    state.copyOf = [];
    state.mergedOrdinals = [];
    state.activeIndex = -1;
    state.fallback = false;
    state.thresholdDb = null;
    state.seeking = false;
    state.toastTimer && window.clearTimeout(state.toastTimer);

    els.audio.playbackRate = Number(els.speedSelect.value) || 1;
    els.fileName.textContent = state.fileName;
    els.fileName.title = state.fileName;
    els.fileDuration.textContent = formatTime(state.duration, 0);
    els.hero.hidden = true;
    els.workspace.hidden = false;
    document.title = `${state.fileName} · 听段`;
    if (!restoring) window.scrollTo({ top: 0, behavior: 'auto' });

    syncPlayButton();
    applySegmentation();
    refreshPlayback();

    const shouldSaveSession = !restoring || !cached;
    if (shouldSaveSession) {
      setBusyText('正在保存刷新状态…');
      try {
        const id = ensureSessionId();
        await saveSessionPackage(id, file);
        state.sessionReady = true;
        if (!restoring) persistSessionMetadata();
      } catch (error) {
        console.warn('Unable to save the audio for refresh recovery', error);
      }
    }

    const segmentCount = state.segments.length;
    setBusy(false);
    if (!restoring) {
      if (state.fallback) {
        showToast('没有检测到符合条件的片段，整段音频保留为 1 段');
      } else if (state.groups.some((group) => group.length > 1)) {
        showToast(`已切成 ${segmentCount} 段，合并为 ${state.groups.length} 组`);
      } else {
        showToast(`已自动切成 ${segmentCount} 段`);
      }
    }

    window.requestAnimationFrame(() => {
      if (!restoring) els.workspace.focus({ preventScroll: true });
      resizeWaveformCanvas();
      drawWaveform();
    });
    return true;
  } catch (error) {
    if (pendingUrl) URL.revokeObjectURL(pendingUrl);
    state.sessionReady = previousSessionReady;
    setBusy(false);
    console.error(error);
    showToast(
      restoring
        ? '上次的音频无法恢复，请重新选择。'
        : errorMessageForLoad(error),
      true,
    );
    return false;
  } finally {
    if (context) await context.close().catch(() => {});
  }
}

/* -------------------------------------------------------------------------- */
/* Download / export                                                           */
/* -------------------------------------------------------------------------- */

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10000);
}

async function exportZip() {
  if (state.exporting || state.busy || !state.mono || state.segments.length === 0) return;
  state.exporting = true;
  setBusy(true, '正在打包分段音频…');
  await yieldToBrowser();

  try {
    const entries = [];
    const totalSamples = state.segments.reduce(
      (sum, segment) =>
        sum + Math.max(0, Math.ceil((segment.end - segment.start) * state.sampleRate)),
      0,
    );
    const totalBytes = totalSamples * 2;
    if (totalBytes > 650 * 1024 * 1024) {
      throw new Error(
        '分段文件超过 650 MB，浏览器无法一次打包。请缩短音频，或先导出时间轴 CSV。',
      );
    }

    for (let i = 0; i < state.segments.length; i += 1) {
      const segment = state.segments[i];
      const samples = sliceSamples(
        state.mono,
        state.sampleRate,
        segment.start,
        segment.end,
      );
      entries.push({
        name: `segment-${String(i + 1).padStart(2, '0')}.wav`,
        data: encodeMonoWav(samples, state.sampleRate),
      });

      if (i % 3 === 0 || i === state.segments.length - 1) {
        setBusyText(`正在打包分段音频… ${i + 1}/${state.segments.length}`);
        await yieldToBrowser();
      }
    }

    entries.push({ name: 'segments.csv', data: buildTimelineCsv(state.segments) });
    const zipBlob = buildZip(entries);
    downloadBlob(zipBlob, `${safeBaseName(state.fileName)}-segments.zip`);
    setBusy(false);
    showToast(`已打包 ${state.segments.length} 个分段`);
  } catch (error) {
    console.error(error);
    setBusy(false);
    showToast(error?.message || '导出失败，请重试。', true);
  } finally {
    state.exporting = false;
  }
}

function exportCsv() {
  if (state.busy || state.segments.length === 0) return;
  const csv = buildTimelineCsv(state.segments);
  downloadBlob(
    new Blob([csv], { type: 'text/csv;charset=utf-8' }),
    `${safeBaseName(state.fileName)}-segments.csv`,
  );
  showToast('已导出时间轴 CSV');
}

/* -------------------------------------------------------------------------- */
/* Demo and drag/drop                                                           */
/* -------------------------------------------------------------------------- */

async function loadDemo() {
  if (state.busy || state.exporting) return;
  setBusy(true, '正在载入示例音频…');
  let file = null;

  try {
    const response = await fetch('./demo/demo.wav', { cache: 'no-store' });
    if (!response.ok) throw new Error('demo-unavailable');
    const blob = await response.blob();
    file = new File([blob], '示例音频.wav', { type: blob.type || 'audio/wav' });
  } catch {
    setBusy(false);
    showToast('示例音频暂时无法载入，直接上传一个音频试试吧。', true);
    return;
  }

  setBusy(false);
  if (file) await handleFile(file);
}

function hasDraggedFiles(event) {
  return Boolean(event.dataTransfer && Array.from(event.dataTransfer.types || []).includes('Files'));
}

function clearDragState() {
  state.dragDepth = 0;
  document.body.classList.remove('is-dragging');
}

function handleDragEnter(event) {
  if (!hasDraggedFiles(event)) return;
  if (state.busy) return;
  event.preventDefault();
  state.dragDepth += 1;
  document.body.classList.add('is-dragging');
}

function handleDragOver(event) {
  if (!hasDraggedFiles(event)) return;
  event.preventDefault();
  if (event.dataTransfer) {
    event.dataTransfer.dropEffect = state.busy ? 'none' : 'copy';
  }
}

function handleDragLeave(event) {
  if (!hasDraggedFiles(event)) return;
  if (state.dragDepth > 0) state.dragDepth -= 1;
  if (state.dragDepth === 0) document.body.classList.remove('is-dragging');
}

function handleDrop(event) {
  if (!hasDraggedFiles(event)) return;
  event.preventDefault();
  clearDragState();
  if (state.busy) return;
  const file = event.dataTransfer?.files?.[0];
  if (file) void handleFile(file);
}

/* -------------------------------------------------------------------------- */
/* Wire everything up                                                          */
/* -------------------------------------------------------------------------- */

syncPairingModeButton();
updateGenericPairingHint();
syncSlidersFromParams();
syncJumpPauseUi();

els.fileInput.addEventListener('change', () => {
  const file = els.fileInput.files?.[0];
  els.fileInput.value = '';
  if (file) void handleFile(file);
});

els.replaceBtn.addEventListener('click', () => {
  if (!state.busy) els.fileInput.click();
});

els.demoBtn?.addEventListener('click', () => {
  void loadDemo();
});

els.minSilence.addEventListener('input', () => {
  readParamsFromSliders();
  scheduleSegmentation();
});

els.minSegment.addEventListener('input', () => {
  readParamsFromSliders();
  scheduleSegmentation();
});

els.splitStrength.addEventListener('input', () => {
  readParamsFromSliders();
  scheduleSegmentation();
});

els.maxDurationDifference.addEventListener('input', () => {
  readParamsFromSliders();
  scheduleSegmentation();
});

els.resetBtn.addEventListener('click', resetParams);
els.genericPairingBtn.addEventListener('click', togglePairingMode);
els.waveformPairingBtn.addEventListener('click', toggleWaveformPairingMode);
els.jumpPauseToggle.addEventListener('change', () => {
  state.jumpPauseEnabled = els.jumpPauseToggle.checked;
  syncJumpPauseUi();
  if (!state.jumpPauseEnabled && state.jumpPending) {
    cancelJumpPlayback({ update: false });
    els.audio.play().catch(handlePlayError);
  }
  updatePlayerStatus();
  scheduleSessionSave();
});
els.guessToggle.addEventListener('click', toggleGuessPopover);
els.guessPopoverClose.addEventListener('click', () => closeGuessPopover({ restoreFocus: true }));
els.guessOptions.addEventListener('click', (event) => {
  const target =
    event.target instanceof Element
      ? event.target.closest('.guess-option')
      : null;
  if (!target) return;
  const groupIndex = Number(target.dataset.groupIndex);
  if (Number.isInteger(groupIndex)) handleGuessOptionClick(groupIndex);
});

document.addEventListener('pointerdown', (event) => {
  if (els.guessPopover.hidden) return;
  const target = event.target;
  if (
    target instanceof Element &&
    (target.closest('#guess-popover') || els.guessToggle.contains(target))
  ) {
    return;
  }
  closeGuessPopover();
});

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || els.guessPopover.hidden) return;
  event.preventDefault();
  closeGuessPopover({ restoreFocus: true });
});

els.segmentList.addEventListener('click', (event) => {
  const target =
    event.target instanceof Element ? event.target.closest('[data-segment-index]') : null;
  if (!target) return;
  const index = Number(target.dataset.segmentIndex);
  if (Number.isInteger(index)) selectSegment(index, true);
});

els.playBtn.addEventListener('click', () => {
  void togglePlayback();
});

els.prevBtn.addEventListener('click', () => navigateSegment(-1));
els.nextBtn.addEventListener('click', () => navigateSegment(1));

els.waveform.addEventListener('click', (event) => {
  if (!state.analysis || state.busy) return;
  const rect = els.waveform.getBoundingClientRect();
  if (rect.width <= 0) return;
  if (state.loop.active) stopLoop();
  cancelJumpPlayback();
  const ratio = clamp((event.clientX - rect.left) / rect.width, 0, 1);
  void seekPlaybackTo(ratio * state.duration, { resume: true });
  refreshPlayback();
});

els.waveformDetails.addEventListener('toggle', () => {
  if (els.waveformDetails.open) scheduleCanvasResize();
});

els.seekBar.addEventListener('pointerdown', () => {
  state.seeking = true;
  state.pendingSeekTime = null;
});

els.seekBar.addEventListener('input', () => {
  if (!state.sourceUrl) return;
  const value = Number(els.seekBar.value);
  if (!Number.isFinite(value)) return;
  if (state.loop.active) stopLoop();
  cancelJumpPlayback();
  if (state.playbackPlan && state.file && state.seeking) {
    state.pendingSeekTime = value;
    updateRangeFill(els.seekBar);
    updateSeekPreview(value);
    return;
  }
  state.pendingSeekTime = null;
  updateRangeFill(els.seekBar);
  void seekPlaybackTo(value, { resume: true });
  refreshPlayback();
});

els.seekBar.addEventListener('blur', finishSeeking);
window.addEventListener('pointerup', finishSeeking);
window.addEventListener('pointercancel', finishSeeking);

els.speedSelect.addEventListener('change', () => {
  els.audio.playbackRate = Number(els.speedSelect.value) || 1;
  scheduleSessionSave();
});

els.exportZipBtn.addEventListener('click', () => {
  void exportZip();
});

els.exportCsvBtn.addEventListener('click', exportCsv);

els.audio.addEventListener('play', () => {
  syncPlayButton();
  refreshPlayback();
  startTicker();
});

els.audio.addEventListener('pause', () => {
  syncPlayButton();
  refreshPlayback();
});

els.audio.addEventListener('ended', () => {
  syncPlayButton();
  refreshPlayback();
});

els.audio.addEventListener('timeupdate', refreshPlayback);
els.audio.addEventListener('seeked', refreshPlayback);
els.audio.addEventListener('loadedmetadata', refreshPlayback);
els.audio.addEventListener('emptied', () => {
  syncPlayButton();
});

window.addEventListener('dragenter', handleDragEnter);
window.addEventListener('dragover', handleDragOver);
window.addEventListener('dragleave', handleDragLeave);
window.addEventListener('drop', handleDrop);
window.addEventListener('blur', clearDragState);
window.addEventListener('resize', scheduleCanvasResize);
window.addEventListener('resize', scheduleGuessPopoverPosition);
window.addEventListener('scroll', scheduleGuessPopoverPosition, { passive: true });
window.addEventListener('pagehide', persistSessionMetadata);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') persistSessionMetadata();
});

if ('ResizeObserver' in window) {
  const resizeObserver = new ResizeObserver(scheduleCanvasResize);
  resizeObserver.observe(els.waveform);
}

void restoreSession();
