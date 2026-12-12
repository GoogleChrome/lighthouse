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
      if (req.url?.startsWith('/beacon')) {
        res.writeHead(200, {'Content-Type': 'text/plain; charset=utf-8'});
        res.end('ok');
        return;
      }
      if (req.url === '/periodic-beacons') {
        res.writeHead(200, {'Content-Type': 'text/html'});
        res.end(`<!doctype html>
          <h1>Periodic Beacons Page</h1>
          <script>
            window.__beaconCount = 0;
            setInterval(() => {
              fetch('/beacon?n=' + (++window.__beaconCount));
            }, 2500);
          </script>`);
        return;
      }
      if (req.url === '/delayed-lcp') {
        res.writeHead(200, {'Content-Type': 'text/html'});
        res.end(`<!doctype html>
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
          </script>`);
        return;
      }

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

  it('waits for chained fetch -> img (delayed LCP) and settles ~1s after image', async () => {
    const {port} = /** @type {import('node:net').AddressInfo} */ (server.address());

    const start = performance.now();
    await gotoURL(driver, `http://127.0.0.1:${port}/delayed-lcp`, {
      waitUntil: ['fcp', 'load'],
      throttlingMethod: 'provided',
      pauseAfterFcpMs: 2000,
      pauseAfterLoadMs: 2000,
      networkQuietThresholdMs: 5250,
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

    // 3s fetch + 3s unsized image = ~6s (past 5.25s networkQuietThresholdMs), plus 1s bounded
    // critical quiet + ~150ms CPU check = ~7.2s (vs ~11.4s without the 1s critical cap).
    expect(elapsed).toBeGreaterThanOrEqual(7000);
    expect(finishTime - imageLoadedTime).toBeLessThan(4000);
    expect(elapsed).toBeLessThan(15000);
  });

  it('settles promptly with periodic High-priority beacons in observed mode', async () => {
    const {port} = /** @type {import('node:net').AddressInfo} */ (server.address());

    const start = performance.now();
    const {warnings} = await gotoURL(driver, `http://127.0.0.1:${port}/periodic-beacons`, {
      waitUntil: ['fcp', 'load'],
      throttlingMethod: 'provided',
      pauseAfterFcpMs: 5250,
      pauseAfterLoadMs: 5250,
      networkQuietThresholdMs: 5250,
      cpuQuietThresholdMs: 5250,
      maxWaitForLoad: 15000,
    });
    const elapsed = performance.now() - start;

    const beaconCount = await page.evaluate(
      () => Number(/** @type {any} */ (globalThis).__beaconCount)
    );
    // Beacons fire every 2.5s, which would reset a 5.25s critical-idle timer until maxWaitForLoad.
    // With the 1s bounded critical quiet threshold, navigation settles shortly after 5.25s.
    expect(beaconCount).toBeGreaterThanOrEqual(2);
    expect(warnings).toEqual([]);
    expect(elapsed).toBeLessThan(12000);
  });
});
