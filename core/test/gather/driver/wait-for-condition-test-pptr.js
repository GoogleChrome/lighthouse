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
    const svgImage = '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200">' +
      '<rect width="200" height="200" fill="green"/></svg>';

    server = http.createServer((req, res) => {
      if (req.url === '/slow-api') {
        setTimeout(() => {
          res.writeHead(200, {'Content-Type': 'text/plain; charset=utf-8'});
          res.end('ok');
        }, 3000);
        return;
      }
      if (req.url === '/slow-img.svg') {
        setTimeout(() => {
          res.writeHead(200, {'Content-Type': 'image/svg+xml'});
          res.end(svgImage);
        }, 3000);
        return;
      }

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

      if (req.url === '/overflow') {
        res.writeHead(200, {'Content-Type': 'text/html'});
        // Generate > 200 long tasks so Chrome's 200-entry longtask buffer overflows
        // (droppedEntriesCount > 0) before waitForCPUIdle registers.
        res.end(`<!doctype html><html><body><h1>Buffer Overflow Page</h1><script>
          let remaining = 205;
          function burn() {
            const start = performance.now();
            while (performance.now() - start < 52) {}
            if (--remaining > 0) setTimeout(burn, 0);
          }
          burn();
        </script></body></html>`);
        return;
      }

      if (req.url === '/redirect-start') {
        res.writeHead(200, {'Content-Type': 'text/html'});
        res.end('<!doctype html><html><body><h1>Redirect Start</h1></body></html>');
        return;
      }

      if (req.url === '/delayed-lcp') {
        res.writeHead(200, {'Content-Type': 'text/html'});
        res.end(`<!doctype html>
          <html><body>
            <h1>Delayed LCP page</h1>
            <script>
              window.__imageLoaded = false;
              window.__imageLoadedTime = 0;
              fetch('/slow-api').then(r => r.text()).then(() => {
                const img = document.createElement('img');
                img.onload = () => {
                  window.__imageLoaded = true;
                  window.__imageLoadedTime = Date.now();
                };
                img.src = '/slow-img.svg';
                document.body.append(img);
              });
            </script>
          </body></html>`);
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

  it('uses buffered longtask entries to resolve in one quiet window (observed)', async () => {
    /** @type {Array<number>} */
    const checkResults = [];
    const origSendCommand = driver.defaultSession.sendCommand.bind(driver.defaultSession);
    driver.defaultSession.sendCommand =
      /** @type {typeof driver.defaultSession.sendCommand} */ (
        async (method, ...params) => {
          const expr = method === 'Runtime.evaluate'
            ? String(/** @type {any} */ (params[0])?.expression || '')
            : '';
          const result = await origSendCommand(method, ...params);
          if (expr.includes('function checkTimeSinceLastLongTaskInPage')) {
            checkResults.push(/** @type {any} */ (result)?.result?.value);
          }
          return result;
        }
      );

    const start = performance.now();
    await gotoURL(driver, `${baseUrl}/quiet`, {
      waitUntil: ['fcp', 'load'],
      throttlingMethod: 'provided',
      pauseAfterFcpMs: 2000,
      pauseAfterLoadMs: 2000,
      networkQuietThresholdMs: 2000,
      cpuQuietThresholdMs: 2000,
    });
    const elapsed = performance.now() - start;

    // First CPU idle check sees buffered quiet time since responseStart (~2000ms) instead of 0.
    expect(checkResults.length).toBeGreaterThanOrEqual(1);
    expect(checkResults[0]).toBeGreaterThanOrEqual(1500);
    expect(elapsed).toBeGreaterThanOrEqual(2000);
    expect(elapsed).toBeLessThan(10000);
  });

  it('uses buffered longtask entries in simulated throttling too', async () => {
    /** @type {Array<number>} */
    const checkResults = [];
    const origSendCommand = driver.defaultSession.sendCommand.bind(driver.defaultSession);
    driver.defaultSession.sendCommand =
      /** @type {typeof driver.defaultSession.sendCommand} */ (
        async (method, ...params) => {
          const expr = method === 'Runtime.evaluate'
            ? String(/** @type {any} */ (params[0])?.expression || '')
            : '';
          const result = await origSendCommand(method, ...params);
          if (expr.includes('function checkTimeSinceLastLongTaskInPage')) {
            checkResults.push(/** @type {any} */ (result)?.result?.value);
          }
          return result;
        }
      );

    const start = performance.now();
    await gotoURL(driver, `${baseUrl}/quiet`, {
      waitUntil: ['fcp', 'load'],
      throttlingMethod: 'simulate',
      pauseAfterFcpMs: 1500,
      pauseAfterLoadMs: 1500,
      networkQuietThresholdMs: 1500,
      cpuQuietThresholdMs: 1500,
    });
    const elapsed = performance.now() - start;

    expect(checkResults.length).toBeGreaterThanOrEqual(1);
    expect(checkResults[0]).toBeGreaterThanOrEqual(1100);
    expect(elapsed).toBeGreaterThanOrEqual(1500);
    expect(elapsed).toBeLessThan(8000);
  });

  it('observes a buffered long task occurring during the initial quiet window', async () => {
    const start = performance.now();
    await gotoURL(driver, `${baseUrl}/longtask`, {
      waitUntil: ['fcp', 'load'],
      throttlingMethod: 'provided',
      pauseAfterFcpMs: 2000,
      pauseAfterLoadMs: 2000,
      networkQuietThresholdMs: 2000,
      cpuQuietThresholdMs: 2000,
    });
    const elapsed = performance.now() - start;

    // Long task runs at ~1200-1320ms, so 2000ms CPU quiet extends completion to ~3.4s-3.6s.
    expect(elapsed).toBeGreaterThanOrEqual(3200);
    expect(elapsed).toBeLessThan(15000);
  });

  it('falls back to registration time when longtask buffer overflows', async () => {
    /** @type {Array<number>} */
    const checkResults = [];
    const origSendCommand = driver.defaultSession.sendCommand.bind(driver.defaultSession);
    driver.defaultSession.sendCommand =
      /** @type {typeof driver.defaultSession.sendCommand} */ (
        async (method, ...params) => {
          const expr = method === 'Runtime.evaluate'
            ? String(/** @type {any} */ (params[0])?.expression || '')
            : '';
          const result = await origSendCommand(method, ...params);
          if (expr.includes('function checkTimeSinceLastLongTaskInPage')) {
            checkResults.push(/** @type {any} */ (result)?.result?.value);
          }
          return result;
        }
      );

    await gotoURL(driver, `${baseUrl}/overflow`, {
      waitUntil: ['fcp', 'load'],
      throttlingMethod: 'provided',
      pauseAfterFcpMs: 12000,
      pauseAfterLoadMs: 12000,
      networkQuietThresholdMs: 1000,
      cpuQuietThresholdMs: 1500,
      maxWaitForLoad: 30000,
    });

    // Overflowed buffer resets ____lastLongTask to registrationTs, so the first check reports ~0ms
    // and waits a full cpuQuietThresholdMs before resolving.
    expect(checkResults.length).toBeGreaterThanOrEqual(2);
    expect(checkResults[0]).toBeLessThan(500);
    expect(checkResults[checkResults.length - 1]).toBeGreaterThanOrEqual(1500);
  });

  it('recovers from a client-side redirect during CPU quiet wait', async () => {
    let registerCount = 0;
    let redirected = false;
    const origSendCommand = driver.defaultSession.sendCommand.bind(driver.defaultSession);
    driver.defaultSession.sendCommand =
      /** @type {typeof driver.defaultSession.sendCommand} */ (
        async (method, ...params) => {
          const expr = method === 'Runtime.evaluate'
            ? String(/** @type {any} */ (params[0])?.expression || '')
            : '';
          if (expr.includes('function registerPerformanceObserverInPage')) {
            registerCount++;
          }
          const result = await origSendCommand(method, ...params);
          if (expr.includes('function checkTimeSinceLastLongTaskInPage') && !redirected) {
            redirected = true;
            // Redirect during waitForCPUIdle's sleep timer so the new isolated world starts
            // with window.____lastLongTask === undefined.
            setTimeout(() => {
              void page.evaluate(() => {
                window.location.href = '/quiet';
              }).catch(() => {});
            }, 100);
          }
          return result;
        }
      );

    const start = performance.now();
    const result = await gotoURL(driver, `${baseUrl}/redirect-start`, {
      waitUntil: ['fcp', 'load'],
      throttlingMethod: 'simulate',
      pauseAfterFcpMs: 300,
      pauseAfterLoadMs: 300,
      networkQuietThresholdMs: 300,
      cpuQuietThresholdMs: 1500,
      maxWaitForLoad: 12000,
    });
    const elapsed = performance.now() - start;

    expect(result.mainDocumentUrl).toBe(`${baseUrl}/quiet`);
    expect(
      result.warnings.some(w => w.formattedDefault === navigationUIStrings.warningTimeout)
    ).toBe(false);
    expect(registerCount).toBeGreaterThanOrEqual(2);
    expect(elapsed).toBeLessThan(10000);
  });

  it('waits for chained fetch -> img (delayed LCP) and settles ~1s after image', async () => {
    const start = performance.now();
    await gotoURL(driver, `${baseUrl}/delayed-lcp`, {
      waitUntil: ['fcp', 'load'],
      throttlingMethod: 'provided',
      pauseAfterFcpMs: 2000,
      pauseAfterLoadMs: 2000,
      networkQuietThresholdMs: 5000,
      cpuQuietThresholdMs: 1500,
    });
    const finishTime = Date.now();
    const elapsed = performance.now() - start;

    const {imageLoaded, imageLoadedTime} = await page.evaluate(() => ({
      imageLoaded: Boolean(/** @type {any} */ (globalThis).__imageLoaded),
      imageLoadedTime: Number(/** @type {any} */ (globalThis).__imageLoadedTime),
    }));
    expect(imageLoaded).toBe(true);
    expect(imageLoadedTime).toBeGreaterThan(0);

    // 3s fetch + 3s unsized image = ~6s (past 5s networkQuietThresholdMs), plus 1s bounded
    // critical quiet + ~150ms CPU check = ~7.2s (vs ~11.2s without the 1s critical cap).
    expect(elapsed).toBeGreaterThanOrEqual(7000);
    expect(finishTime - imageLoadedTime).toBeLessThan(4000);
    expect(elapsed).toBeLessThan(15000);
  });
});
