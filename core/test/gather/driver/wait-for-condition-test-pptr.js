/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import http from 'node:http';

import puppeteer from 'puppeteer-core';
import {getChromePath} from 'chrome-launcher';

import {Driver} from '../../../gather/driver.js';
import {gotoURL} from '../../../gather/driver/navigation.js';

/**
 * Records the result of each `checkTimeSinceLastLongTaskInPage` evaluation.
 * @param {Driver} driver
 * @return {number[]}
 */
function captureCpuIdleChecks(driver) {
  /** @type {number[]} */
  const checks = [];
  const session = driver.defaultSession;
  const origSendCommand = session.sendCommand.bind(session);
  session.sendCommand = /** @type {typeof session.sendCommand} */ (
    async (method, ...params) => {
      const result = await origSendCommand(method, ...params);
      const expression = /** @type {any} */ (params[0])?.expression;
      if (method === 'Runtime.evaluate' &&
          String(expression).includes('function checkTimeSinceLastLongTaskInPage')) {
        checks.push(/** @type {any} */ (result).result.value);
      }
      return result;
    }
  );
  return checks;
}

describe('waitForFullyLoaded (real Chrome)', function() {
  // eslint-disable-next-line no-invalid-this
  this.timeout(60_000);

  /** @type {http.Server} */
  let server;
  /** @type {import('puppeteer-core').Browser} */
  let browser;
  /** @type {import('puppeteer-core').Page} */
  let page;
  /** @type {Driver} */
  let driver;

  before(async () => {
    server = http.createServer((req, res) => {
      res.writeHead(200, {'Content-Type': 'text/html'});
      res.end(`<!doctype html><h1>Long Task Page</h1><script>
        window.addEventListener('load', () => {
          setTimeout(() => {
            const start = performance.now();
            while (performance.now() - start < 120) {}
          }, 1200);
        });
      </script>`);
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));

    browser = await puppeteer.launch({
      executablePath: getChromePath(),
      ignoreDefaultArgs: ['--enable-automation'],
    });
    page = await browser.newPage();
    driver = new Driver(page);
    await driver.connect();
  });

  after(async () => {
    await driver.disconnect();
    await browser.close();
    await new Promise(resolve => server.close(() => resolve(undefined)));
  });

  it('accounts for a buffered long task that ended before the first CPU idle check', async () => {
    const checks = captureCpuIdleChecks(driver);
    const {port} = /** @type {import('node:net').AddressInfo} */ (server.address());

    await gotoURL(driver, `http://127.0.0.1:${port}/`, {
      waitUntil: ['fcp', 'load'],
      pauseAfterFcpMs: 2000,
      pauseAfterLoadMs: 2000,
      networkQuietThresholdMs: 2000,
      cpuQuietThresholdMs: 2000,
    });

    // The long task ends ~1.3s after load and the first check runs ~2s after load, so the first
    // check should see roughly 700ms of quiet. If the observer only saw tasks after registration,
    // it would be ~0ms; if it missed the buffered task entirely, it would be >2000ms (back to
    // responseStart).
    expect(checks.length).toBeGreaterThanOrEqual(2);
    expect(checks[0]).toBeGreaterThan(200);
    expect(checks[0]).toBeLessThan(1800);
  });
});
