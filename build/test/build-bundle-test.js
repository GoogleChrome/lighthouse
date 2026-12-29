/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import path from 'path';
import fs from 'fs';

import puppeteer from 'puppeteer-core';
import {getChromePath} from 'chrome-launcher';

import {LH_ROOT} from '../../shared/root.js';
import {buildBundle} from '../build-bundle.js';

const TEST_HTML = `
<!DOCTYPE html>
<html lang="en">
<head><title>Bundle Test</title></head>
<body>
  <h1>Bundle Test Page</h1>
</body>
</html>
`;

describe('Main Bundle build', function() {
  // eslint-disable-next-line no-invalid-this
  this.timeout(60_000);
  const bundlePath = `${LH_ROOT}/dist/lighthouse-test-bundle.js`;
  const minifiedBundlePath = `${LH_ROOT}/dist/lighthouse-test-bundle.min.js`;
  const entryPath = path.join(LH_ROOT, 'clients/devtools/devtools-entry.js');

  before(async () => {
    await buildBundle(entryPath, bundlePath, {minify: false});
    await buildBundle(entryPath, minifiedBundlePath, {minify: true});
  });

  after(() => {
    if (fs.existsSync(bundlePath)) fs.unlinkSync(bundlePath);
    if (fs.existsSync(bundlePath + '.map')) fs.unlinkSync(bundlePath + '.map');
    if (fs.existsSync(bundlePath + '.LEGAL.txt')) fs.unlinkSync(bundlePath + '.LEGAL.txt');
    if (fs.existsSync(minifiedBundlePath)) fs.unlinkSync(minifiedBundlePath);
    if (fs.existsSync(minifiedBundlePath + '.map')) fs.unlinkSync(minifiedBundlePath + '.map');
    if (fs.existsSync(minifiedBundlePath + '.LEGAL.txt')) {
      fs.unlinkSync(minifiedBundlePath + '.LEGAL.txt');
    }
  });

  it('bundle exists', () => {
    expect(fs.existsSync(bundlePath)).toBe(true);
    expect(fs.existsSync(minifiedBundlePath)).toBe(true);
  });

  it('unminified bundle uses project-relative paths for replace-modules comments', () => {
    const code = fs.readFileSync(bundlePath, 'utf-8');
    expect(code).toContain('// replace-modules:report/generator/report-assets.js');
    expect(code).toContain('// replace-modules:shared/localization/locales.js');
    expect(code).not.toContain(LH_ROOT);
  });

  it('bundle size is reasonable', () => {
    const code = fs.readFileSync(minifiedBundlePath, 'utf-8');
    expect(code.length).toBeLessThan(3_000_000); // 3 MB
  });

  it('bundles contain only printable ASCII / 1-byte characters (no control bytes)', () => {
    for (const file of [bundlePath, minifiedBundlePath]) {
      const code = fs.readFileSync(file, 'utf-8');
      let nonAscii = 0;
      let controlChars = 0;
      for (let i = 0; i < code.length; i++) {
        const ch = code.charCodeAt(i);
        if (ch > 0x7f) nonAscii++;
        if ((ch < 0x20 && ch !== 0x09 && ch !== 0x0a && ch !== 0x0d) || ch === 0x7f) {
          controlChars++;
        }
      }
      expect(nonAscii).toBe(0);
      expect(controlChars).toBe(0);
    }
  });

  describe('licensing', () => {
    const licensePath = path.join(LH_ROOT, 'dist/LICENSE');

    it('includes bundled dependencies and excludes shimmed modules', () => {
      const legalTxt = fs.readFileSync(bundlePath + '.LEGAL.txt', 'utf-8');
      const licenseTxt = fs.readFileSync(licensePath, 'utf-8');

      const expectedDeps = [
        'ard-spec',
        'axe-core',
        'js-library-detector',
        '@paulirish/trace_engine',
      ];
      for (const dep of expectedDeps) {
        expect(legalTxt).toContain(`- ${dep}@`);
        expect(licenseTxt).toContain(`${dep} (v`);
      }

      for (const shimmed of ['puppeteer-core', 'source-map']) {
        expect(legalTxt).not.toContain(`- ${shimmed}`);
        expect(licenseTxt).not.toContain(`\n${shimmed} (`);
      }
    });
  });

  it('bundle can run in a browser', async () => {
    const browser = await puppeteer.launch({
      executablePath: getChromePath(),
    });
    const page = await browser.newPage();
    await page.setContent(TEST_HTML);
    await page.waitForNetworkIdle();

    // devtools-entry.js expects `global` to be defined.
    await page.evaluate(() => {
      globalThis.global = globalThis;
    });

    // Inject the bundle
    await page.addScriptTag({path: bundlePath});

    // Verify Lighthouse is available on the window
    // devtools-entry.js sets self.snapshot (and others) in worker/non-worker environments.
    const isLighthouseAvailable = await page.evaluate(() => {
      // @ts-expect-error
      return typeof globalThis.snapshot === 'function';
    });

    await browser.close();
    expect(isLighthouseAvailable).toBe(true);
  });
});
