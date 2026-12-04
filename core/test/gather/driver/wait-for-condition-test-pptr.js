/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/* global window */

import http from 'node:http';

import puppeteer from 'puppeteer-core';
import {getChromePath} from 'chrome-launcher';

import {Driver} from '../../../gather/driver.js';
import {gotoURL, UIStrings as navigationUIStrings} from '../../../gather/driver/navigation.js';

/**
 * Intercepts `checkTimeSinceLastLongTaskInPage` evaluations on `driver.defaultSession`.
 * @param {Driver} driver
 * @param {() => void} [onFirstCheck]
 */
function captureCpuIdleChecks(driver, onFirstCheck) {
  /** @type {Array<{value: number, contextId: number|undefined}>} */
  const checks = [];
  const origSendCommand = driver.defaultSession.sendCommand.bind(driver.defaultSession);
  driver.defaultSession.sendCommand =
    /** @type {typeof driver.defaultSession.sendCommand} */ (
      async (method, ...params) => {
        const evalParams = method === 'Runtime.evaluate'
          ? /** @type {any} */ (params[0])
          : undefined;
        const isCpuCheck = Boolean(
          evalParams && String(evalParams.expression || '').includes(
            'function checkTimeSinceLastLongTaskInPage'
          )
        );
        const result = await origSendCommand(method, ...params);
        if (isCpuCheck) {
          checks.push({
            value: /** @type {any} */ (result)?.result?.value,
            contextId: evalParams.contextId,
          });
          if (checks.length === 1) onFirstCheck?.();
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
  /** @type {string} */
  let baseUrl;
  /** @type {import('puppeteer-core').Browser} */
  let browser;
  /** @type {import('puppeteer-core').Page} */
  let page;
  /** @type {Driver} */
  let driver;

  before(async () => {
    server = http.createServer((req, res) => {
      if (req.url === '/quiet') {
        res.writeHead(200, {'Content-Type': 'text/html'});
        res.end('<!doctype html><html><body><h1>Quiet Page</h1></body></html>');
        return;
      }

      if (req.url === '/longtask') {
        res.writeHead(200, {'Content-Type': 'text/html'});
        res.end(`<!doctype html><html><body><h1>Long Task Page</h1><script>
          window.addEventListener('load', () => {
            setTimeout(() => {
              const start = performance.now();
              while (performance.now() - start < 120) {}
            }, 1200);
          });
        </script></body></html>`);
        return;
      }

      if (req.url === '/redirect-start') {
        res.writeHead(200, {'Content-Type': 'text/html'});
        res.end('<!doctype html><html><body><h1>Redirect Start</h1></body></html>');
        return;
      }

      res.writeHead(404);
      res.end('Not found');
    });

    await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
    const address = /** @type {import('node:net').AddressInfo} */ (server.address());
    baseUrl = `http://127.0.0.1:${address.port}`;

    browser = await puppeteer.launch({
      executablePath: getChromePath(),
      headless: true,
      ignoreDefaultArgs: ['--enable-automation'],
    });
  });

  beforeEach(async () => {
    page = await browser.newPage();
    driver = new Driver(page);
    await driver.connect();
  });

  afterEach(async () => {
    await driver.disconnect();
    await page.close();
  });

  after(async () => {
    await browser.close();
    await new Promise(resolve => server.close(() => resolve(undefined)));
  });

  it('resolves in one quiet window using responseStart baseline', async () => {
    const checks = captureCpuIdleChecks(driver);

    const start = performance.now();
    await gotoURL(driver, `${baseUrl}/quiet`, {
      waitUntil: ['fcp', 'load'],
      pauseAfterFcpMs: 2000,
      pauseAfterLoadMs: 2000,
      networkQuietThresholdMs: 2000,
      cpuQuietThresholdMs: 2000,
    });
    const elapsed = performance.now() - start;

    // First CPU idle check sees buffered quiet time since responseStart (~2000ms) instead of ~0.
    expect(checks.length).toBeGreaterThanOrEqual(1);
    expect(checks[0].value).toBeGreaterThanOrEqual(1500);
    expect(elapsed).toBeGreaterThanOrEqual(2000);
  });

  it('observes a buffered long task occurring during the initial quiet window', async () => {
    const checks = captureCpuIdleChecks(driver);

    const start = performance.now();
    await gotoURL(driver, `${baseUrl}/longtask`, {
      waitUntil: ['fcp', 'load'],
      pauseAfterFcpMs: 2000,
      pauseAfterLoadMs: 2000,
      networkQuietThresholdMs: 2000,
      cpuQuietThresholdMs: 2000,
    });
    const elapsed = performance.now() - start;

    // Long task runs at ~1200-1320ms, so at t=2000ms the first check sees ~680ms of quiet
    // (not ~0ms as without buffering, and not ~2000ms as if the buffered long task were missed),
    // extending completion to ~3.4s.
    expect(checks.length).toBeGreaterThanOrEqual(2);
    expect(checks[0].value).toBeGreaterThan(200);
    expect(checks[0].value).toBeLessThan(1200);
    expect(elapsed).toBeGreaterThanOrEqual(3200);
  });

  it('recovers from a client-side redirect during CPU quiet wait', async () => {
    const checks = captureCpuIdleChecks(driver, () => {
      // Redirect during waitForCPUIdle's sleep timer so the new isolated world starts
      // with window.____lastLongTask === undefined.
      setTimeout(() => {
        void page.evaluate(() => {
          window.location.href = '/quiet';
        }).catch(() => {});
      }, 100);
    });

    const result = await gotoURL(driver, `${baseUrl}/redirect-start`, {
      waitUntil: ['fcp', 'load'],
      pauseAfterFcpMs: 300,
      pauseAfterLoadMs: 300,
      networkQuietThresholdMs: 300,
      cpuQuietThresholdMs: 1500,
      maxWaitForLoad: 12000,
    });

    expect(result.mainDocumentUrl).toBe(`${baseUrl}/quiet`);
    expect(
      result.warnings.some(w => w.formattedDefault === navigationUIStrings.warningTimeout)
    ).toBe(false);
    const uniqueContexts = new Set(checks.map(c => c.contextId));
    expect(uniqueContexts.size).toBeGreaterThanOrEqual(2);
  });
});
