import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

import { encodeMonoWav } from '../src/export.js';
import { startServer } from '../server.mjs';

const OUTPUT_DIR = join(process.cwd(), 'test-output');

function makeTestAudioBuffer() {
  const sampleRate = 16000;
  const duration = 20;
  const samples = new Float32Array(sampleRate * duration);
  const sections = [
    [1, 6, 220],
    [7.2, 11.7, 330],
    [13.1, 18.3, 440],
  ];
  for (const [start, end, frequency] of sections) {
    for (let i = Math.round(start * sampleRate); i < Math.round(end * sampleRate); i += 1) {
      samples[i] = Math.sin((2 * Math.PI * frequency * i) / sampleRate) * 0.25;
    }
  }
  return Buffer.from(encodeMonoWav(samples, sampleRate));
}

function makeMisalignedAudioBuffer() {
  const sampleRate = 16000;
  const durations = [5, 5, 9, 5, 5];
  const gap = 1.2;
  const lead = 0.5;
  const tail = 0.7;
  const total =
    durations.reduce((sum, duration) => sum + duration, 0) +
    gap * (durations.length - 1) +
    lead +
    tail;
  const samples = new Float32Array(Math.round(total * sampleRate));
  let cursor = lead;

  durations.forEach((duration, index) => {
    const frequency = 220 * (index + 1);
    const start = Math.round(cursor * sampleRate);
    const end = Math.min(samples.length, Math.round((cursor + duration) * sampleRate));
    for (let i = start; i < end; i += 1) {
      samples[i] = Math.sin((2 * Math.PI * frequency * i) / sampleRate) * 0.25;
    }
    cursor += duration + gap;
  });

  return Buffer.from(encodeMonoWav(samples, sampleRate));
}

function makeToleranceAudioBuffer() {
  const sampleRate = 16000;
  const durations = [5, 8.5, 5, 8.5];
  const gap = 1.2;
  const lead = 0.5;
  const tail = 0.7;
  const total =
    durations.reduce((sum, duration) => sum + duration, 0) +
    gap * (durations.length - 1) +
    lead +
    tail;
  const samples = new Float32Array(Math.round(total * sampleRate));
  let cursor = lead;

  durations.forEach((duration, index) => {
    const frequency = 220 * (index + 1);
    const start = Math.round(cursor * sampleRate);
    const end = Math.min(samples.length, Math.round((cursor + duration) * sampleRate));
    for (let i = start; i < end; i += 1) {
      samples[i] = Math.sin((2 * Math.PI * frequency * i) / sampleRate) * 0.25;
    }
    cursor += duration + gap;
  });

  return Buffer.from(encodeMonoWav(samples, sampleRate));
}

async function waitForIdle(page) {
  await page.waitForFunction(() => document.querySelector('#busy')?.hidden === true);
}

async function setRangeValue(page, selector, value) {
  await page.locator(selector).evaluate((element, nextValue) => {
    element.value = String(nextValue);
    element.dispatchEvent(new Event('input', { bubbles: true }));
  }, value);
}

async function main() {
  await mkdir(OUTPUT_DIR, { recursive: true });
  const { server, url, close } = await startServer({ port: 0, quiet: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    acceptDownloads: true,
    locale: 'zh-CN',
    viewport: { width: 1440, height: 1000 },
  });
  const page = await context.newPage();

  const errors = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console: ${message.text()}`);
  });
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('response', (response) => {
    if (response.status() >= 400) errors.push(`http ${response.status()}: ${response.url()}`);
  });

  try {
    await page.goto(url, { waitUntil: 'load' });
    await page.waitForSelector('#hero:not([hidden])');
    await page.waitForTimeout(900);
    assert.equal(await page.locator('.privacy-badge').count(), 0);
    assert.equal(await page.locator('.site-footer').innerText(), '听段 · 听力音频分段器');
    assert.equal(await page.locator('#demo-btn').isVisible(), true);
    await page.screenshot({
      path: join(OUTPUT_DIR, 'hero-desktop.png'),
      fullPage: true,
    });

    await page.locator('#demo-btn').click();
    await page.waitForSelector('#workspace:not([hidden])');
    await page.waitForFunction(
      () =>
        document.querySelectorAll('.segment-group').length === 3 &&
        document.querySelectorAll('.segment-copy').length === 6,
    );
    await waitForIdle(page);
    await page.waitForTimeout(500);
    assert.equal(await page.locator('#file-name').textContent(), '示例音频.wav');
    assert.match(await page.locator('#file-duration').textContent(), /^00:43$/);
    assert.equal(await page.locator('#file-segments').textContent(), '3 组 · 6 段');
    assert.equal(await page.locator('#segment-count').textContent(), '3');
    assert.equal(await page.locator('.segment-group').count(), 3);
    assert.equal(await page.locator('.segment-copy').count(), 6);
    assert.equal(await page.locator('#segments-notice').isVisible(), false);
    assert.equal(await page.locator('#next-btn').getAttribute('aria-label'), '下一组');
    assert.equal(await page.locator('#generic-pairing-btn').isVisible(), true);
    assert.equal(
      await page.locator('#generic-pairing-btn').getAttribute('aria-pressed'),
      'true',
    );
    assert.equal(await page.locator('#generic-pairing-state').textContent(), '已启用');
    assert.equal(await page.locator('#waveform-pairing-btn').isVisible(), true);
    assert.equal(
      await page.locator('#waveform-pairing-btn').getAttribute('aria-pressed'),
      'false',
    );
    assert.equal(await page.locator('#waveform-pairing-state').textContent(), '未启用');
    assert.match(
      await page.locator('#generic-pairing-hint').textContent(),
      /如果遇到切分错误，尝试关闭并调整切分设置/,
    );
    assert.match(await page.locator('#tuning-summary').textContent(), /通用切分/);
    assert.match(await page.locator('#tuning-summary').textContent(), /时长宽限 4\.0 秒/);
    assert.equal(await page.locator('#max-duration-difference').inputValue(), '4');
    assert.equal(await page.locator('#max-duration-difference').getAttribute('min'), '1');
    assert.equal(await page.locator('#max-duration-difference').getAttribute('max'), '10');
    assert.equal(await page.locator('#max-duration-difference').getAttribute('step'), '0.1');
    assert.equal(await page.locator('#max-duration-difference-value').textContent(), '4.0 秒');
    assert.equal(await page.locator('#waveform-details').evaluate((element) => element.open), false);
    assert.equal(await page.locator('#tuning-details').evaluate((element) => element.open), false);
    assert.equal(await page.locator('#playback-details').evaluate((element) => element.open), false);
    assert.equal(await page.locator('#jump-pause-enabled').isChecked(), true);
    assert.equal(await page.locator('#playback-summary').textContent(), '跳转后停顿 1 秒');
    assert.equal(await page.locator('#seek-bar').isVisible(), true);
    assert.equal(await page.locator('#waveform').isVisible(), false);
    assert.equal(await page.locator('#guess-toggle').isVisible(), true);
    assert.equal(await page.locator('#guess-toggle').getAttribute('aria-expanded'), 'false');
    assert.equal(await page.locator('#guess-label').textContent(), '当前段号');
    assert.equal(await page.locator('#guess-value').textContent(), '—');
    assert.equal(await page.locator('#guess-popover').isVisible(), false);
    assert.equal(await page.locator('#min-silence').inputValue(), '1');
    assert.equal(await page.locator('#min-silence-value').textContent(), '1.00 秒');
    assert.equal(await page.locator('#split-strength').inputValue(), '1');
    assert.equal(await page.locator('#split-strength-value').textContent(), '少切');
    await page.screenshot({
      path: join(OUTPUT_DIR, 'workspace-desktop.png'),
      fullPage: true,
    });

    // The visible progress bar should seek without starting playback.
    await page.locator('#seek-bar').evaluate((element) => {
      element.value = '10';
      element.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.waitForTimeout(150);
    const seekState = await page.evaluate(() => ({
      currentTime: document.querySelector('#audio').currentTime,
      paused: document.querySelector('#audio').paused,
      activeIndex: document
        .querySelector('[data-segment-index].is-active')
        ?.getAttribute('data-segment-index'),
      status: document.querySelector('#player-status').textContent,
      guess: document.querySelector('#guess-value').textContent,
    }));
    assert.ok(Math.abs(seekState.currentTime - 10) < 0.1);
    assert.equal(seekState.paused, true);
    assert.equal(seekState.activeIndex, '1');
    assert.equal(seekState.status, '第 1 / 3 组 · 第 2 遍');
    assert.equal(seekState.guess, '第 1 段');

    // Clicking the second copy inside the first group should seek;
    // the default jump setting waits 1 second before playback starts.
    const jumpStartedAt = Date.now();
    await page.locator('.segment-copy').nth(1).click();
    await page.waitForFunction(
      () =>
        document.querySelector('.segment-copy.is-active')?.getAttribute('data-segment-index') ===
          '1' && document.querySelector('.segment-group.has-active'),
    );
    await page.waitForTimeout(180);
    const jumpWaiting = await page.evaluate(() => ({
      paused: document.querySelector('#audio').paused,
      status: document.querySelector('#player-status').textContent,
    }));
    assert.equal(jumpWaiting.paused, true);
    assert.equal(jumpWaiting.status, '1 秒后播放');
    await page.waitForFunction(() => document.querySelector('#audio').paused === false, null, {
      timeout: 4000,
    });
    const jumpElapsed = Date.now() - jumpStartedAt;
    assert.ok(jumpElapsed >= 900, `expected the 1s jump pause, waited ${jumpElapsed}ms`);
    await page.waitForTimeout(250);
    const playback = await page.evaluate(() => {
      const audio = document.querySelector('#audio');
      const card = document.querySelector('[data-segment-index].is-active');
      return {
        currentTime: audio.currentTime,
        paused: audio.paused,
        activeIndex: card?.getAttribute('data-segment-index'),
        status: document.querySelector('#player-status').textContent,
      };
    });
    assert.ok(playback.currentTime >= 6.7, `expected to seek past 6.7s, got ${playback.currentTime}`);
    assert.equal(playback.activeIndex, '1');
    assert.equal(playback.paused, false);
    assert.equal(playback.status, '第 1 / 3 组 · 第 2 遍');
    await page.locator('#play-btn').click();
    await page.waitForFunction(() => document.querySelector('#audio').paused === true);

    // Turn the jump pause off for the remaining interactions.
    await page.locator('#playback-details summary').click();
    await page.waitForFunction(() => document.querySelector('#playback-details').open === true);
    await page.locator('#jump-pause-enabled').uncheck();
    assert.equal(await page.locator('#jump-pause-enabled').isChecked(), false);
    assert.equal(await page.locator('#playback-summary').textContent(), '跳转后不停顿');
    await page.locator('#playback-details summary').click();
    await page.waitForFunction(() => document.querySelector('#playback-details').open === false);

    // Next/previous move between groups, starting at the first copy.
    const immediateStartedAt = Date.now();
    await page.locator('.segment-copy').nth(0).click();
    await page.waitForFunction(() => document.querySelector('#audio').paused === false);
    assert.ok(
      Date.now() - immediateStartedAt < 1000,
      'jump delay should be disabled after unchecking the playback setting',
    );
    await page.locator('#play-btn').click();
    await page.waitForFunction(() => document.querySelector('#audio').paused === true);
    await page.locator('#next-btn').click();
    await page.waitForFunction(
      () =>
        document.querySelector('[data-segment-index].is-active')?.getAttribute(
          'data-segment-index',
        ) === '2',
    );
    await page.waitForTimeout(200);
    const navPosition = await page.evaluate(() => ({
      currentTime: document.querySelector('#audio').currentTime,
      status: document.querySelector('#player-status').textContent,
      guess: document.querySelector('#guess-value').textContent,
    }));
    assert.ok(navPosition.currentTime >= 13.5, `expected group 2 at 13.5s, got ${navPosition.currentTime}`);
    assert.equal(navPosition.status, '第 2 / 3 组 · 第 1 遍');
    assert.equal(navPosition.guess, '第 2 段');
    await page.locator('#play-btn').click();
    await page.waitForFunction(() => document.querySelector('#audio').paused === true);

    // Drawers open on demand; the waveform then gets a real canvas size.
    await page.locator('#waveform-details summary').click();
    await page.waitForFunction(
      () =>
        document.querySelector('#waveform-details').open === true &&
        document.querySelector('#waveform').width > 0,
    );
    await page.locator('#tuning-details summary').click();
    await page.waitForFunction(() => document.querySelector('#tuning-details').open === true);

    // The current-segment button opens a picker. The first click on an option
    // selects and plays it; clicking the selected option again starts a loop.
    await page.locator('#guess-toggle').click();
    await page.waitForFunction(
      () =>
        document.querySelector('#guess-popover').hidden === false &&
        document.querySelector('#guess-toggle').getAttribute('aria-expanded') === 'true' &&
        document.querySelectorAll('.guess-option').length === 3,
    );
    const pickerLayout = await page.evaluate(() => {
      const trigger = document.querySelector('#guess-toggle').getBoundingClientRect();
      const panel = document.querySelector('#guess-popover').getBoundingClientRect();
      return {
        cardScrollLeft: document.querySelector('.player-card').scrollLeft,
        titleX: document.querySelector('#player-title').getBoundingClientRect().x,
        panelLeft: panel.left,
        panelRight: panel.right,
        panelTop: panel.top,
        panelBottom: panel.bottom,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        triggerRight: trigger.right,
      };
    });
    assert.equal(pickerLayout.cardScrollLeft, 0);
    assert.ok(pickerLayout.titleX > 100, `player title moved to x=${pickerLayout.titleX}`);
    assert.ok(pickerLayout.panelLeft >= 0);
    assert.ok(pickerLayout.panelRight <= pickerLayout.viewportWidth + 1);
    assert.ok(pickerLayout.panelTop >= 0);
    assert.ok(pickerLayout.panelBottom <= pickerLayout.viewportHeight + 1);
    assert.ok(Math.abs(pickerLayout.panelRight - pickerLayout.triggerRight) < 2);
    assert.equal(await page.locator('.guess-option-title').first().textContent(), '第 1 段');
    const pickerText = await page.locator('#guess-popover').innerText();
    assert.match(pickerText, /当前播放的段会自动选中/);
    assert.doesNotMatch(pickerText, /试听/);
    assert.equal(await page.locator('.guess-option-state').first().isVisible(), false);

    await page.locator('.guess-option').first().click();
    await page.waitForFunction(
      () =>
        document.querySelector('.guess-option.is-selected') !== null &&
        document.querySelector('#audio').paused === false &&
        document.querySelector('#guess-label').textContent === '当前段号',
    );
    const selectedOption = await page.evaluate(() => ({
      state: document.querySelector('.guess-option.is-selected .guess-option-state')
        ?.textContent,
      label: document.querySelector('#guess-label').textContent,
      looping: document
        .querySelector('.guess-option.is-selected')
        ?.classList.contains('is-looping'),
      currentTime: document.querySelector('#audio').currentTime,
    }));
    assert.equal(selectedOption.state, '点击循环');
    assert.equal(selectedOption.label, '当前段号');
    assert.equal(selectedOption.looping, false);
    assert.ok(selectedOption.currentTime < 3);

    await page.locator('.guess-option.is-selected').click();
    await page.waitForFunction(
      () =>
        document.querySelector('#guess-label').textContent === '循环中' &&
        document.querySelector('.guess-option.is-selected.is-looping .guess-option-state')
          ?.textContent === '循环中',
    );
    await page.evaluate(() => {
      window.__loopGap = { gapAt: 0, playAt: 0 };
      const status = document.querySelector('#player-status');
      const audio = document.querySelector('#audio');
      const observer = new MutationObserver(() => {
        if (status.textContent === '循环间隔 1 秒' && !window.__loopGap.gapAt) {
          window.__loopGap.gapAt = performance.now();
        }
      });
      observer.observe(status, { childList: true, characterData: true, subtree: true });
      audio.addEventListener('playing', () => {
        if (window.__loopGap.gapAt && !window.__loopGap.playAt) {
          window.__loopGap.playAt = performance.now();
        }
      });
      audio.currentTime = 11.5;
    });
    await page.waitForFunction(
      () =>
        document.querySelector('#player-status').textContent === '循环间隔 1 秒' &&
        document.querySelector('#audio').paused === true &&
        document.querySelector(
          '.guess-option.is-selected.is-looping .guess-option-state',
        )?.textContent === '间隔 1 秒',
    );
    await page.waitForFunction(
      () =>
        document.querySelector('#audio').paused === false &&
        document.querySelector('#audio').currentTime < 2 &&
        window.__loopGap.playAt > 0,
      null,
      { timeout: 5000 },
    );
    const gapDuration = await page.evaluate(
      () => window.__loopGap.playAt - window.__loopGap.gapAt,
    );
    assert.ok(gapDuration >= 900, `expected a 1s loop gap, waited ${gapDuration}ms`);
    assert.equal(await page.locator('#guess-label').textContent(), '循环中');

    await page.locator('.guess-option.is-selected').click();
    await page.waitForFunction(
      () =>
        document.querySelector('#guess-label').textContent === '当前段号' &&
        document.querySelector('.guess-option.is-selected .guess-option-state')
          ?.textContent === '点击循环',
    );
    await page.locator('#guess-popover-close').click();
    await page.waitForFunction(
      () =>
        document.querySelector('#guess-popover').hidden === true &&
        document.querySelector('#guess-toggle').getAttribute('aria-expanded') === 'false',
    );
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'guess-toggle');
    await page.locator('#play-btn').click();
    await page.waitForFunction(() => document.querySelector('#audio').paused === true);

    // Moving with the progress bar updates the selected picker row to the
    // segment under the new playback position.
    await page.locator('#seek-bar').evaluate((element) => {
      element.value = '23';
      element.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.waitForTimeout(150);
    assert.equal(await page.locator('#guess-value').textContent(), '第 2 段');
    await page.locator('#guess-toggle').click();
    await page.waitForFunction(
      () =>
        document.querySelector('.guess-option.is-selected .guess-option-title')
          ?.textContent === '第 2 段',
    );
    await page.locator('#guess-popover-close').click();
    await page.waitForFunction(() => document.querySelector('#guess-popover').hidden === true);

    // Replace with a tiny generated WAV via the file-input upload path.
    // Generic pairing is the default and starts at the first segment, so the
    // first two adjacent duration-compatible pieces merge even though their
    // tones are different.
    await page.locator('#file-input').setInputFiles({
      name: 'test-listening.wav',
      mimeType: 'audio/wav',
      buffer: makeTestAudioBuffer(),
    });
    await page.waitForFunction(
      () =>
        document.querySelector('#file-name')?.textContent === 'test-listening.wav' &&
        document.querySelectorAll('.segment-item').length === 1 &&
        document.querySelectorAll('.segment-group').length === 1 &&
        document.querySelectorAll('.segment-copy').length === 2 &&
        document.querySelector('#busy')?.hidden === true,
    );
    await page.waitForTimeout(250);
    assert.equal(await page.locator('#file-segments').textContent(), '2 组 · 3 段');
    assert.equal(await page.locator('#segment-count').textContent(), '2');
    assert.equal(
      await page.locator('#generic-pairing-btn').getAttribute('aria-pressed'),
      'true',
    );
    assert.match(await page.locator('#threshold-note').textContent(), /dB/);
    assert.equal(await page.locator('#min-segment').inputValue(), '4');
    assert.equal(await page.locator('#min-segment-value').textContent(), '4.0 秒');
    assert.equal(await page.locator('#min-silence').inputValue(), '1');
    assert.equal(await page.locator('#min-silence').getAttribute('max'), '4');
    assert.equal(await page.locator('#max-duration-difference').inputValue(), '4');
    assert.equal(await page.locator('#max-duration-difference-value').textContent(), '4.0 秒');

    // Closing the generic preset switches to audio-content repeat detection.
    await page.locator('#generic-pairing-btn').click();
    await page.waitForFunction(
      () =>
        document.querySelector('#generic-pairing-btn').getAttribute('aria-pressed') === 'false' &&
        document.querySelectorAll('.segment-item').length === 3 &&
        document.querySelectorAll('.segment-group').length === 0,
    );
    assert.equal(await page.locator('#generic-pairing-state').textContent(), '未启用');
    assert.equal(
      await page.locator('#waveform-pairing-btn').getAttribute('aria-pressed'),
      'true',
    );
    assert.equal(await page.locator('#waveform-pairing-state').textContent(), '已启用');
    assert.match(await page.locator('#tuning-summary').textContent(), /波形相似/);
    assert.equal(await page.locator('#file-segments').textContent(), '3 段');
    assert.equal(await page.locator('#segment-count').textContent(), '3');

    // Slider changes should re-segment immediately without reloading the file.
    await setRangeValue(page, '#min-silence', 2);
    await page.waitForFunction(
      () =>
        document.querySelectorAll('[data-segment-index]').length === 1 &&
        document.querySelectorAll('.segment-item').length === 1,
    );
    assert.equal(await page.locator('#segments-notice').isVisible(), true);
    await setRangeValue(page, '#max-duration-difference', 2);
    assert.equal(await page.locator('#max-duration-difference-value').textContent(), '2.0 秒');
    assert.match(await page.locator('#tuning-summary').textContent(), /时长宽限 2\.0 秒/);
    await page.locator('#reset-btn').click();
    await page.waitForFunction(
      () =>
        document.querySelectorAll('.segment-item').length === 1 &&
        document.querySelectorAll('.segment-group').length === 1 &&
        document.querySelectorAll('.segment-copy').length === 2 &&
        document.querySelector('#generic-pairing-btn').getAttribute('aria-pressed') === 'true',
    );
    assert.equal(await page.locator('#max-duration-difference').inputValue(), '4');
    assert.equal(await page.locator('#max-duration-difference-value').textContent(), '4.0 秒');
    assert.match(await page.locator('#tuning-summary').textContent(), /时长宽限 4\.0 秒/);
    assert.equal(await page.locator('#file-segments').textContent(), '2 组 · 3 段');
    assert.equal(await page.locator('#generic-pairing-state').textContent(), '已启用');
    assert.equal(
      await page.locator('#waveform-pairing-btn').getAttribute('aria-pressed'),
      'false',
    );

    // The dedicated waveform preset keeps dissimilar tones separate and can
    // switch back to the generic preset without reloading the audio.
    await page.locator('#waveform-pairing-btn').click();
    await page.waitForFunction(
      () =>
        document.querySelector('#waveform-pairing-btn').getAttribute('aria-pressed') === 'true' &&
        document.querySelector('#generic-pairing-btn').getAttribute('aria-pressed') === 'false' &&
        document.querySelectorAll('.segment-item').length === 3 &&
        document.querySelectorAll('.segment-group').length === 0,
    );
    assert.equal(await page.locator('#generic-pairing-state').textContent(), '未启用');
    assert.equal(await page.locator('#waveform-pairing-state').textContent(), '已启用');
    assert.equal(await page.locator('#file-segments').textContent(), '3 段');
    assert.match(await page.locator('#tuning-summary').textContent(), /波形相似/);
    await page.locator('#generic-pairing-btn').click();
    await page.waitForFunction(
      () =>
        document.querySelector('#generic-pairing-btn').getAttribute('aria-pressed') === 'true' &&
        document.querySelector('#waveform-pairing-btn').getAttribute('aria-pressed') === 'false' &&
        document.querySelectorAll('.segment-item').length === 1 &&
        document.querySelectorAll('.segment-group').length === 1,
    );
    assert.equal(await page.locator('#waveform-pairing-state').textContent(), '未启用');
    assert.equal(await page.locator('#file-segments').textContent(), '2 组 · 3 段');
    assert.match(await page.locator('#tuning-summary').textContent(), /通用切分/);

    await page.locator('#speed-select').selectOption('0.5');
    assert.equal(await page.evaluate(() => document.querySelector('#audio').playbackRate), 0.5);

    // Download the time-line CSV.
    const csvDownloadPromise = page.waitForEvent('download');
    await page.locator('#export-csv-btn').click();
    const csvDownload = await csvDownloadPromise;
    assert.match(csvDownload.suggestedFilename(), /^test-listening-segments\.csv$/);
    const csvPath = join(OUTPUT_DIR, 'test-listening-segments.csv');
    await csvDownload.saveAs(csvPath);
    const csvText = await readFile(csvPath, 'utf8');
    assert.match(csvText, /start_seconds,end_seconds/);
    assert.match(csvText, /\r\n3,/);

    // Download all segments as a ZIP and check the archive shell.
    const zipDownloadPromise = page.waitForEvent('download');
    await page.locator('#export-zip-btn').click();
    const zipDownload = await zipDownloadPromise;
    assert.match(zipDownload.suggestedFilename(), /^test-listening-segments\.zip$/);
    const zipPath = join(OUTPUT_DIR, 'test-listening-segments.zip');
    await zipDownload.saveAs(zipPath);
    await waitForIdle(page);
    const zipBytes = await readFile(zipPath);
    assert.equal(zipBytes.subarray(0, 4).toString('hex'), '504b0304');
    assert.ok(zipBytes.includes(Buffer.from('segment-01.wav')));
    assert.ok(zipBytes.includes(Buffer.from('segments.csv')));
    assert.equal(zipBytes.readUInt16LE(zipBytes.length - 12), 4);

    await page.locator('#waveform-details summary').click();
    await page.locator('#tuning-details summary').click();
    await page.waitForTimeout(200);

    // Mobile layout: no horizontal overflow, cards stack.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(500);
    const mobileOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    assert.ok(mobileOverflow <= 1, `mobile page overflows horizontally by ${mobileOverflow}px`);
    await page.screenshot({
      path: join(OUTPUT_DIR, 'workspace-mobile.png'),
      fullPage: true,
    });

    const mobilePage = await context.newPage();
    mobilePage.on('console', (message) => {
      if (message.type() === 'error') errors.push(`mobile console: ${message.text()}`);
    });
    mobilePage.on('pageerror', (error) => errors.push(`mobile pageerror: ${error.message}`));
    await mobilePage.setViewportSize({ width: 390, height: 844 });
    await mobilePage.goto(url, { waitUntil: 'load' });
    await mobilePage.waitForTimeout(900);
    assert.equal(await mobilePage.locator('#hero').isVisible(), true);
    assert.equal(await mobilePage.locator('#workspace').isVisible(), false);
    await mobilePage.screenshot({
      path: join(OUTPUT_DIR, 'hero-mobile.png'),
      fullPage: true,
    });
    const mobileHeroOverflow = await mobilePage.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    assert.ok(
      mobileHeroOverflow <= 1,
      `mobile hero overflows horizontally by ${mobileHeroOverflow}px`,
    );

    await mobilePage.locator('#demo-btn').click();
    await mobilePage.waitForFunction(
      () =>
        document.querySelector('#workspace') &&
        !document.querySelector('#workspace').hidden &&
        document.querySelectorAll('.segment-group').length === 3 &&
        document.querySelector('#busy')?.hidden === true,
    );
    await mobilePage.waitForTimeout(300);
    const groupedMobileOverflow = await mobilePage.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    assert.ok(
      groupedMobileOverflow <= 1,
      `grouped mobile workspace overflows horizontally by ${groupedMobileOverflow}px`,
    );
    await mobilePage.screenshot({
      path: join(OUTPUT_DIR, 'workspace-mobile-grouped.png'),
      fullPage: true,
    });
    await mobilePage.locator('#guess-toggle').click();
    await mobilePage.waitForFunction(
      () =>
        document.querySelector('#guess-popover').hidden === false &&
        document.querySelectorAll('.guess-option').length === 3,
    );
    const mobilePicker = await mobilePage.evaluate(() => {
      const panel = document.querySelector('#guess-popover').getBoundingClientRect();
      return {
        left: panel.left,
        right: panel.right,
        top: panel.top,
        bottom: panel.bottom,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    });
    assert.ok(mobilePicker.left >= 0);
    assert.ok(mobilePicker.right <= mobilePicker.viewportWidth + 1);
    assert.ok(mobilePicker.top >= 0);
    assert.ok(mobilePicker.bottom <= mobilePicker.viewportHeight + 1);
    assert.ok(mobilePicker.overflow <= 1);

    // Scrolling the segment popover to either edge must not chain into the
    // page underneath.
    await mobilePage.evaluate(() => {
      const options = document.querySelector('#guess-options');
      const originals = Array.from(options.children);
      for (let index = 0; index < 30; index += 1) {
        const clone = originals[index % originals.length].cloneNode(true);
        clone.dataset.groupIndex = String(index);
        options.append(clone);
      }
      window.scrollTo(0, 200);
    });
    const popoverBox = await mobilePage.locator('#guess-popover').boundingBox();
    await mobilePage.mouse.move(
      popoverBox.x + popoverBox.width / 2,
      popoverBox.y + popoverBox.height / 2,
    );
    const popoverScrollState = () =>
      mobilePage.evaluate(() => {
        const popover = document.querySelector('#guess-popover');
        return {
          pageY: window.scrollY,
          popoverTop: popover.scrollTop,
          popoverMax: popover.scrollHeight - popover.clientHeight,
        };
      });
    await mobilePage.mouse.wheel(0, 3000);
    await mobilePage.waitForTimeout(200);
    let popoverScroll = await popoverScrollState();
    assert.ok(popoverScroll.popoverMax > 0);
    assert.ok(popoverScroll.popoverTop >= popoverScroll.popoverMax - 1);
    const pageYAtBottom = popoverScroll.pageY;
    await mobilePage.mouse.wheel(0, 1000);
    await mobilePage.waitForTimeout(200);
    popoverScroll = await popoverScrollState();
    assert.ok(popoverScroll.popoverTop >= popoverScroll.popoverMax - 1);
    assert.equal(popoverScroll.pageY, pageYAtBottom);
    await mobilePage.mouse.wheel(0, -4000);
    await mobilePage.waitForTimeout(200);
    await mobilePage.mouse.wheel(0, -1000);
    await mobilePage.waitForTimeout(200);
    popoverScroll = await popoverScrollState();
    assert.ok(popoverScroll.popoverTop <= 1);
    assert.equal(popoverScroll.pageY, pageYAtBottom);
    await mobilePage.close();

    // The generic pairing duration tolerance re-pairs the current audio
    // without reloading, including fine-grained 0.1 second changes.
    await page.locator('#file-input').setInputFiles({
      name: 'tolerance-pairs.wav',
      mimeType: 'audio/wav',
      buffer: makeToleranceAudioBuffer(),
    });
    await page.waitForFunction(
      () =>
        document.querySelector('#file-name')?.textContent === 'tolerance-pairs.wav' &&
        document.querySelectorAll('.segment-group').length === 2 &&
        document.querySelectorAll('.segment-copy').length === 4 &&
        document.querySelector('#busy')?.hidden === true,
    );
    assert.equal(await page.locator('#file-segments').textContent(), '2 组 · 4 段');
    assert.equal(await page.locator('#segment-count').textContent(), '2');
    await setRangeValue(page, '#max-duration-difference', 3.2);
    await page.waitForFunction(
      () =>
        document.querySelectorAll('.segment-group').length === 0 &&
        document.querySelectorAll('.segment-item').length === 4,
    );
    assert.equal(await page.locator('#file-segments').textContent(), '4 段');
    assert.equal(await page.locator('#max-duration-difference-value').textContent(), '3.2 秒');
    assert.match(await page.locator('#tuning-summary').textContent(), /时长宽限 3\.2 秒/);
    await setRangeValue(page, '#max-duration-difference', 3.8);
    await page.waitForFunction(
      () =>
        document.querySelectorAll('.segment-group').length === 2 &&
        document.querySelectorAll('.segment-copy').length === 4,
    );
    assert.equal(await page.locator('#file-segments').textContent(), '2 组 · 4 段');
    assert.equal(await page.locator('#max-duration-difference-value').textContent(), '3.8 秒');
    assert.match(await page.locator('#tuning-summary').textContent(), /时长宽限 3\.8 秒/);

    // Regression: generic pairing now starts at the first segment, and an
    // unmatched segment must not push later duration-compatible pairs out of
    // alignment.
    await page.locator('#file-input').setInputFiles({
      name: 'misaligned-pairs.wav',
      mimeType: 'audio/wav',
      buffer: makeMisalignedAudioBuffer(),
    });
    await page.waitForFunction(
      () =>
        document.querySelector('#file-name')?.textContent === 'misaligned-pairs.wav' &&
        document.querySelectorAll('.segment-item').length === 1 &&
        document.querySelectorAll('.segment-group').length === 2 &&
        document.querySelectorAll('.segment-copy').length === 4 &&
        document.querySelector('#busy')?.hidden === true &&
        document.querySelector('#generic-pairing-btn').getAttribute('aria-pressed') === 'true',
    );
    assert.equal(await page.locator('#segment-count').textContent(), '3');
    assert.equal(await page.locator('#file-segments').textContent(), '3 组 · 5 段');
    assert.equal(await page.locator('#guess-value').textContent(), '—');
    await page.locator('.segment-copy').first().click();
    await page.waitForFunction(
      () => document.querySelector('#guess-value').textContent === '第 1 段',
    );
    assert.equal(await page.locator('#guess-value').textContent(), '第 1 段');

    // Reloading the same tab restores the audio, settings, speed, jump
    // preference and playback position.
    await page.evaluate(() => document.querySelector('#audio').pause());
    await page.waitForFunction(() => document.querySelector('#audio').paused === true);
    await page.locator('#tuning-details summary').click();
    await page.waitForFunction(() => document.querySelector('#tuning-details').open === true);
    await setRangeValue(page, '#min-silence', 1.1);
    await setRangeValue(page, '#max-duration-difference', 2.5);
    await page.waitForTimeout(250);
    await page.locator('#generic-pairing-btn').click();
    await page.waitForFunction(
      () =>
        document.querySelector('#generic-pairing-btn').getAttribute('aria-pressed') === 'false',
    );
    await page.locator('#speed-select').selectOption('0.75');
    assert.equal(await page.locator('#jump-pause-enabled').isChecked(), false);
    await page.evaluate(() => {
      const audio = document.querySelector('#audio');
      audio.pause();
      audio.currentTime = 6.2;
    });
    await page.waitForTimeout(900);

    await page.addInitScript(() => {
      window.__audioDecodeCalls = 0;
      const targets = [
        window.BaseAudioContext?.prototype,
        window.AudioContext?.prototype,
        window.webkitAudioContext?.prototype,
      ].filter(Boolean);
      for (const proto of new Set(targets)) {
        if (typeof proto.decodeAudioData !== 'function') continue;
        const original = proto.decodeAudioData;
        proto.decodeAudioData = function (...args) {
          window.__audioDecodeCalls += 1;
          return original.apply(this, args);
        };
      }
    });

    await page.reload({ waitUntil: 'load' });
    await page.waitForFunction(
      () =>
        document.querySelector('#hero')?.hidden === true &&
        document.querySelector('#workspace') &&
        document.querySelector('#workspace').hidden === false &&
        document.querySelector('#busy')?.hidden === true &&
        document.querySelector('#file-name')?.textContent === 'misaligned-pairs.wav' &&
        Math.abs(document.querySelector('#audio').currentTime - 6.2) < 0.2,
      null,
      { timeout: 15000 },
    );
    await page.waitForTimeout(200);
    const restored = await page.evaluate(() => ({
      file: document.querySelector('#file-name').textContent,
      minSilence: document.querySelector('#min-silence').value,
      minSilenceLabel: document.querySelector('#min-silence-value').textContent,
      maxDurationDifference: document.querySelector('#max-duration-difference').value,
      maxDurationDifferenceLabel: document.querySelector('#max-duration-difference-value')
        .textContent,
      speed: document.querySelector('#speed-select').value,
      playbackRate: document.querySelector('#audio').playbackRate,
      jumpPause: document.querySelector('#jump-pause-enabled').checked,
      jumpSummary: document.querySelector('#playback-summary').textContent,
      pairingPressed: document.querySelector('#generic-pairing-btn').getAttribute('aria-pressed'),
      pairingState: document.querySelector('#generic-pairing-state').textContent,
      waveformPressed: document
        .querySelector('#waveform-pairing-btn')
        .getAttribute('aria-pressed'),
      waveformState: document.querySelector('#waveform-pairing-state').textContent,
      currentTime: document.querySelector('#audio').currentTime,
      paused: document.querySelector('#audio').paused,
      playbackDetailsOpen: document.querySelector('#playback-details').open,
      decodeCalls: window.__audioDecodeCalls,
    }));
    assert.equal(restored.file, 'misaligned-pairs.wav');
    assert.equal(restored.minSilence, '1.1');
    assert.equal(restored.minSilenceLabel, '1.10 秒');
    assert.equal(restored.maxDurationDifference, '2.5');
    assert.equal(restored.maxDurationDifferenceLabel, '2.5 秒');
    assert.equal(restored.speed, '0.75');
    assert.equal(restored.playbackRate, 0.75);
    assert.equal(restored.jumpPause, false);
    assert.equal(restored.jumpSummary, '跳转后不停顿');
    assert.equal(restored.pairingPressed, 'false');
    assert.equal(restored.pairingState, '未启用');
    assert.equal(restored.waveformPressed, 'true');
    assert.equal(restored.waveformState, '已启用');
    assert.ok(
      Math.abs(restored.currentTime - 6.2) < 0.2,
      `expected restored audio at 6.2s, got ${restored.currentTime}`,
    );
    assert.equal(restored.paused, true);
    assert.equal(restored.playbackDetailsOpen, false);
    assert.equal(restored.decodeCalls, 0);

    // System dark mode is picked up through prefers-color-scheme without a
    // manual toggle.
    const darkContext = await browser.newContext({
      colorScheme: 'dark',
      locale: 'zh-CN',
      viewport: { width: 1440, height: 1000 },
    });
    const darkPage = await darkContext.newPage();
    darkPage.on('console', (message) => {
      if (message.type() === 'error') errors.push(`dark console: ${message.text()}`);
    });
    darkPage.on('pageerror', (error) => errors.push(`dark pageerror: ${error.message}`));
    await darkPage.goto(url, { waitUntil: 'load' });
    await darkPage.waitForSelector('#hero:not([hidden])');
    await darkPage.waitForTimeout(300);
    const darkHero = await darkPage.evaluate(() => {
      const root = getComputedStyle(document.documentElement);
      const body = getComputedStyle(document.body);
      return {
        matches: window.matchMedia('(prefers-color-scheme: dark)').matches,
        scheme: root.colorScheme,
        paper: root.getPropertyValue('--paper').trim(),
        ink: root.getPropertyValue('--ink').trim(),
        bodyBg: body.backgroundColor,
        bodyColor: body.color,
      };
    });
    assert.equal(darkHero.matches, true);
    assert.equal(darkHero.scheme, 'dark');
    assert.equal(darkHero.paper, '#091411');
    assert.equal(darkHero.ink, '#f4efe3');
    assert.equal(darkHero.bodyBg, 'rgb(9, 20, 17)');
    assert.equal(darkHero.bodyColor, 'rgb(244, 239, 227)');
    await darkPage.screenshot({
      path: join(OUTPUT_DIR, 'hero-dark.png'),
      fullPage: true,
    });

    await darkPage.locator('#demo-btn').click();
    await darkPage.waitForFunction(
      () =>
        document.querySelector('#busy')?.hidden === true &&
        document.querySelectorAll('.segment-group').length === 3,
    );
    await darkPage.waitForTimeout(250);
    const darkWorkspace = await darkPage.evaluate(() => {
      const css = (selector, property) =>
        getComputedStyle(document.querySelector(selector))[property];
      return {
        cardBg: css('.segments-card', 'backgroundColor'),
        cardColor: css('.segments-card', 'color'),
        groupBg: css('.segment-group', 'backgroundColor'),
        presetBg: css('.preset-btn[aria-pressed="true"]', 'backgroundColor'),
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    });
    assert.equal(darkWorkspace.cardBg, 'rgb(17, 35, 29)');
    assert.equal(darkWorkspace.cardColor, 'rgb(244, 239, 227)');
    assert.equal(darkWorkspace.groupBg, 'rgb(23, 45, 38)');
    assert.equal(darkWorkspace.presetBg, 'rgb(240, 106, 58)');
    assert.ok(darkWorkspace.overflow <= 1);
    await darkPage.screenshot({
      path: join(OUTPUT_DIR, 'workspace-dark.png'),
      fullPage: true,
    });
    await darkContext.close();

    assert.deepEqual(errors, []);
    console.log('Browser smoke test passed.');
    console.log(`Screenshots: ${OUTPUT_DIR}`);
  } finally {
    await browser.close();
    await close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
