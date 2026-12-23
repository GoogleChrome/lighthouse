/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import * as puppeteer from 'puppeteer-core';

import {waitForFunction} from '../../scripts/pptr-run-devtools.js';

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
});
