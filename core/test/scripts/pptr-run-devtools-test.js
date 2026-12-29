/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import * as puppeteer from 'puppeteer-core';

import {findInspectedPage, isDevtoolsTarget, waitForFunction} from '../../scripts/pptr-run-devtools.js';

describe('pptr-run-devtools', () => {
  describe('waitForFunction', () => {
    it('returns the evaluated value when it succeeds', async () => {
      let calls = 0;
      const session = /** @type {any} */ ({
        send: async () => {
          calls++;
          return {result: {value: 'ok'}};
        },
      });

      const result = await waitForFunction(session, () => 'ok', undefined, 5_000);
      expect(result).toBe('ok');
      expect(calls).toBe(1);
    });

    it('retries transient errors until evaluation succeeds', async () => {
      let calls = 0;
      const session = /** @type {any} */ ({
        send: async () => {
          calls++;
          if (calls === 1) {
            throw new Error('transient error');
          }
          return {result: {value: 42}};
        },
      });

      const result = await waitForFunction(session, () => 42, undefined, 5_000);
      expect(result).toBe(42);
      expect(calls).toBe(2);
    });

    it('bails immediately on TargetCloseError without waiting for timeout', async () => {
      let calls = 0;
      const err = new Error('Protocol error (Runtime.evaluate): Session closed.');
      err.name = 'TargetCloseError';
      const session = /** @type {any} */ ({
        send: async () => {
          calls++;
          throw err;
        },
      });

      await expect(waitForFunction(session, () => true, undefined, 60_000))
        .rejects.toThrow(err);
      expect(calls).toBe(1);
    });

    it('bails immediately on ConnectionClosedError without waiting for timeout', async () => {
      let calls = 0;
      const session = /** @type {any} */ ({
        send: async () => {
          calls++;
          throw new puppeteer.ConnectionClosedError('Connection closed');
        },
      });

      await expect(waitForFunction(session, () => true, undefined, 60_000))
        .rejects.toThrow(puppeteer.ConnectionClosedError);
      expect(calls).toBe(1);
    });
  });

  describe('isDevtoolsTarget', () => {
    it('matches page and other targets with devtools schemes only', () => {
      const target = (/** @type {string} */ type, /** @type {string} */ url) =>
        /** @type {any} */ ({type: () => type, url: () => url});

      expect(isDevtoolsTarget(target('page', 'devtools://devtools/bundled/devtools_app.html'))).toBe(true);
      expect(isDevtoolsTarget(target('other', 'chrome-devtools://devtools/bundled/inspector.html'))).toBe(true);
      expect(isDevtoolsTarget(target('service_worker', 'devtools://devtools/sw.js'))).toBe(false);
      expect(isDevtoolsTarget(target('page', 'https://developer.chrome.com/docs/devtools/'))).toBe(false);
      expect(isDevtoolsTarget(target('page', 'about:blank'))).toBe(false);
    });
  });

  describe('findInspectedPage', () => {
    it('skips DevTools, non-page, and prerender targets even when listed first', async () => {
      const devtoolsTarget = /** @type {any} */ ({
        type: () => 'page',
        subtype: () => undefined,
        url: () => 'devtools://devtools/bundled/devtools_app.html',
        page: async () => ({id: 'devtools'}),
      });
      const prerenderTarget = /** @type {any} */ ({
        type: () => 'page',
        subtype: () => 'prerender',
        url: () => 'https://example.com/prerender',
        page: async () => null,
      });
      const workerTarget = /** @type {any} */ ({
        type: () => 'service_worker',
        subtype: () => undefined,
        url: () => 'https://example.com/sw.js',
        page: async () => null,
      });
      const blankPage = {id: 'inspected'};
      const blankTarget = /** @type {any} */ ({
        type: () => 'page',
        subtype: () => undefined,
        url: () => 'about:blank',
        page: async () => blankPage,
      });
      const targets = [devtoolsTarget, prerenderTarget, workerTarget, blankTarget];
      const browser = /** @type {any} */ ({
        waitForTarget: async (/** @type {(t: any) => boolean} */ predicate) => {
          const match = targets.find(predicate);
          if (!match) throw new Error('No matching target');
          return match;
        },
      });

      const page = await findInspectedPage(browser);
      expect(page).toBe(blankPage);
    });

    it('throws when the matched target has no page', async () => {
      const detachedTarget = /** @type {any} */ ({
        type: () => 'page',
        subtype: () => undefined,
        url: () => 'about:blank',
        page: async () => null,
      });
      const browser = /** @type {any} */ ({
        waitForTarget: async () => detachedTarget,
      });

      await expect(findInspectedPage(browser))
        .rejects.toThrow('Could not get page for target: about:blank');
    });
  });
});
