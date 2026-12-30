/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import {timers} from '../../core/test/test-env/fake-timers.js';
import {Logger} from '../../report/renderer/logger.js';
import * as testHelpers from './test-helpers.js';

describe('Viewer error messages', () => {
  beforeEach(() => {
    testHelpers.setupJsDomGlobals();
    timers.useFakeTimers();
  });

  afterEach(() => {
    timers.useRealTimers();
    testHelpers.cleanupJsDomGlobals();
  });

  it('keeps an error visible until dismissed, even after a loading message', () => {
    const el = document.querySelector('#lh-log');
    const logger = new Logger(el);
    logger.log('Loading');
    logger.error('Failed to load report');
    expect(() => timers.advanceTimersByTime(0)).toThrow('Failed to load report');

    timers.advanceTimersByTime(10_000);
    expect(el.classList.contains('lh-show')).toBe(true);
    expect(el.textContent).toBe('Failed to load report');
    el.querySelector('button').click();
    expect(el.classList.contains('lh-show')).toBe(false);
    expect(el.querySelector('button')).toBeNull();
  });

  it('still hides a warning that replaces an error', () => {
    const el = document.querySelector('#lh-log');
    const logger = new Logger(el);
    logger.error('Bad JSON');
    expect(() => timers.advanceTimersByTime(0)).toThrow('Bad JSON');
    logger.warn('Earlier version');
    expect(el.querySelector('button')).toBeNull();
    timers.advanceTimersByTime(10_000);
    expect(el.classList.contains('lh-show')).toBe(false);
  });

  it('still hides errors in reports without a dismiss button', () => {
    const el = document.createElement('div');
    document.body.append(el);
    const logger = new Logger(el);
    logger.error('Error');
    expect(() => timers.advanceTimersByTime(0)).toThrow('Error');
    timers.advanceTimersByTime(10_000);
    expect(el.classList.contains('lh-show')).toBe(false);
  });
});
