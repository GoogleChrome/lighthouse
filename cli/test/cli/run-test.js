/**
 * @license
 * Copyright 2017 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'assert/strict';
import path from 'path';
import fs from 'fs';

import * as td from 'testdouble';
import * as jestMock from 'jest-mock';

import * as run from '../../run.js';
import {checkDevShmUsage, parseChromeFlags} from '../../run.js';
import {getFlags} from '../../cli-flags.js';
import log from '../../../core/lib/lighthouse-logger.js';
import {LH_ROOT} from '../../../shared/root.js';
import {fnAny, readJson} from '../../../core/test/test-utils.js';

/** @type {LH.Config} */
const testConfig = {
  'extends': 'lighthouse:default',
  'settings': {
    'throttlingMethod': 'devtools',
  },
};

describe('CLI run', function() {
  describe('runLighthouse runs Lighthouse as a node module', () => {
    /** @type {LH.RunnerResult} */
    let passedResults;
    const filename = path.join(process.cwd(), 'run.ts.results.json');
    /** @type {LH.Result} */
    let fileResults;

    before(async () => {
      const url = 'http://localhost:10200/dobetterweb/dbw_tester.html';

      const samplev2ArtifactsPath = LH_ROOT + '/core/test/results/artifacts/';

      const flags = getFlags([
        '--output=json',
        `--extra-headers '{"Cookie":"monster=blue"}'`,
        `--output-path=${filename}`,
        '--plugins=lighthouse-plugin-simple',
        // Use sample artifacts to avoid gathering during a unit test.
        `--audit-mode=${samplev2ArtifactsPath}`,
        url,
      ].join(' '));

      const rawResult = await run.runLighthouse(url, flags, testConfig);

      if (!rawResult || Array.isArray(rawResult)) {
        return assert.fail('no results');
      }
      passedResults = rawResult;

      assert.ok(fs.existsSync(filename));
      fileResults = JSON.parse(fs.readFileSync(filename, 'utf-8'));
    });

    after(() => {
      fs.unlinkSync(filename);
    });

    it('returns results that match the saved results', () => {
      const {lhr} = passedResults;
      assert.equal(fileResults.audits['viewport-insight'].score, 1);

      // passed results match saved results
      assert.strictEqual(fileResults.fetchTime, lhr.fetchTime);
      assert.strictEqual(fileResults.requestedUrl, lhr.requestedUrl);
      assert.strictEqual(fileResults.finalDisplayedUrl, lhr.finalDisplayedUrl);
      assert.strictEqual(
        fileResults.audits['viewport-insight'].score, lhr.audits['viewport-insight'].score);
      assert.strictEqual(
          Object.keys(fileResults.audits).length,
          Object.keys(lhr.audits).length);
      assert.deepStrictEqual(fileResults.timing, lhr.timing);
    });

    it('includes timing information', () => {
      assert.ok(passedResults.lhr.timing.total !== 0);
    });

    it('correctly sets the channel', () => {
      assert.equal(passedResults.lhr.configSettings.channel, 'cli');
    });

    it('merged the plugin into the config', () => {
      // Audits have been pruned because of onlyAudits, but groups get merged in.
      const groupNames = Object.keys(passedResults.lhr.categoryGroups || {});
      assert.ok(groupNames.includes('lighthouse-plugin-simple-new-group'));
    });

    it('includes plugin version in credits', () => {
      assert.equal(passedResults.lhr.environment.credits?.['lighthouse-plugin-simple'], '1.0.0');
    });
  });
}).timeout(60_000);

describe('flag coercing', () => {
  it('should force to array', () => {
    assert.deepStrictEqual(
      getFlags('https://www.example.com --only-audits foo').onlyAudits, ['foo']);
  });

  it('should allow csv', () => {
    assert.deepStrictEqual(
      getFlags('https://www.example.com --output html,json').output, ['html', 'json']);
  });
});

describe('saveResults', () => {
  it('will quit early if we\'re in gather mode', async () => {
    const result = await run.saveResults(
      /** @type {LH.RunnerResult} */ ({}),
      /** @type {LH.CliFlags} */ ({gatherMode: true}));
    assert.equal(result, undefined);
  });

  it('writes reports into outputPath when outputPath is a directory', async () => {
    const outDir = path.join(LH_ROOT, '.tmp', 'cli-run-dir-test');
    fs.mkdirSync(outDir, {recursive: true});
    try {
      /** @type {LH.Result} */
      const lhr = readJson('../../../core/test/results/sample_v2.json', import.meta);
      /** @type {LH.RunnerResult} */
      const mockRunnerResult = {
        lhr,
        // @ts-expect-error - empty artifacts for test
        artifacts: {},
        report: ['{"mock": true}'],
      };
      const flags = getFlags(`https://example.com/ --output=json --output-path=${outDir}`);

      await run.saveResults(mockRunnerResult, flags);
      const files = fs.readdirSync(outDir);
      assert.equal(files.length, 1);
      assert.ok(files[0].startsWith('localhost-dobetterweb-dbw_tester.html_'));
      assert.ok(files[0].endsWith('.report.json'));
    } finally {
      fs.rmSync(outDir, {recursive: true, force: true});
    }
  });

  it('writes reports into outputPath when outputPath is a symlinked directory', async () => {
    const baseDir = path.join(LH_ROOT, '.tmp', 'cli-run-symlink-dir-test');
    const targetDir = path.join(baseDir, 'target-dir');
    const symlinkDir = path.join(baseDir, 'symlink-dir');
    fs.mkdirSync(targetDir, {recursive: true});
    fs.symlinkSync(targetDir, symlinkDir, 'dir');
    try {
      /** @type {LH.Result} */
      const lhr = readJson('../../../core/test/results/sample_v2.json', import.meta);
      /** @type {LH.RunnerResult} */
      const mockRunnerResult = {
        lhr,
        // @ts-expect-error - empty artifacts for test
        artifacts: {},
        report: ['{"mock": true}'],
      };
      const flags = getFlags(`https://example.com/ --output=json --output-path=${symlinkDir}`);

      await run.saveResults(mockRunnerResult, flags);
      const files = fs.readdirSync(targetDir);
      assert.equal(files.length, 1);
      assert.ok(files[0].startsWith('localhost-dobetterweb-dbw_tester.html_'));
      assert.ok(files[0].endsWith('.report.json'));
    } finally {
      fs.rmSync(baseDir, {recursive: true, force: true});
    }
  });

  describe('with a file outputPath and multiple output types', () => {
    const outDir = path.join(LH_ROOT, '.tmp', 'cli-run-output-path-test');

    beforeEach(() => {
      fs.mkdirSync(outDir, {recursive: true});
    });

    afterEach(() => {
      fs.rmSync(outDir, {recursive: true, force: true});
    });

    /**
     * @param {string} filename
     */
    async function saveJsonAndHtml(filename) {
      /** @type {LH.RunnerResult} */
      const mockRunnerResult = {
        lhr: readJson('../../../core/test/results/sample_v2.json', import.meta),
        // @ts-expect-error - empty artifacts for test
        artifacts: {},
        report: ['{"mock": true}', '<!doctype html>'],
      };
      const outputPath = path.join(outDir, filename);
      const flags = getFlags(
        `https://example.com/ --output=json --output=html --output-path=${outputPath}`);
      await run.saveResults(mockRunnerResult, flags);
    }

    it('replaces a report extension', async () => {
      await saveJsonAndHtml('myfile.json');
      assert.deepStrictEqual(fs.readdirSync(outDir).sort(), [
        'myfile.report.html',
        'myfile.report.json',
      ]);
    });

    it('keeps the part after the last dot if it is not a report extension', async () => {
      await saveJsonAndHtml('example.com');
      await saveJsonAndHtml('example.org');
      await saveJsonAndHtml('site-v1.10');
      assert.deepStrictEqual(fs.readdirSync(outDir).sort(), [
        'example.com.report.html',
        'example.com.report.json',
        'example.org.report.html',
        'example.org.report.json',
        'site-v1.10.report.html',
        'site-v1.10.report.json',
      ]);
    });
  });
});

describe('batch runLighthouse', () => {
  const mockLaunch = fnAny();
  const mockLighthouse = fnAny();
  const mockPrinterWrite = fnAny();
  const mockOpen = fnAny();
  /** @type {typeof import('../../run.js')} */
  let mockedRun;
  /** @type { ReturnType<typeof jestMock.spyOn> } */
  let exitSpy;

  before(async () => {
    await td.replaceEsm('chrome-launcher', {
      launch: mockLaunch,
    });
    await td.replaceEsm('../../../core/index.js', undefined, mockLighthouse);
    await td.replaceEsm('../../printer.js', {
      write: mockPrinterWrite,
      OutputMode: {json: 'json', html: 'html', csv: 'csv'},
    });
    await td.replaceEsm('../../open-file.js', {openFile: mockOpen});
    await td.replaceEsm('../../../core/lib/lighthouse-logger.js', undefined, log);
    // @ts-expect-error - query string busts ESM cache so td.replaceEsm takes effect
    mockedRun = await import('../../run.js?batch');
  });

  after(() => {
    td.reset();
  });

  beforeEach(() => {
    mockLaunch.mockReset();
    mockLighthouse.mockReset();
    mockPrinterWrite.mockReset();
    mockOpen.mockReset();
    mockPrinterWrite.mockResolvedValue(undefined);
    // @ts-expect-error - process.exit returns never
    exitSpy = jestMock.spyOn(process, 'exit').mockImplementation(() => undefined);
  });

  afterEach(() => {
    exitSpy.mockRestore();
  });

  it('reuses a single Chrome instance across multiple URLs', async () => {
    const mockKill = fnAny();
    mockLaunch.mockResolvedValue({port: 9999, kill: mockKill});
    mockLighthouse.mockImplementation(async (/** @type {string} */ url) => ({
      lhr: {
        finalDisplayedUrl: url,
        fetchTime: '2026-10-21T20:00:00.000Z',
        audits: {},
      },
      artifacts: {},
      report: ['{}'],
    }));

    const urls = ['https://example.com/1', 'https://example.com/2'];
    const flags = getFlags(urls.join(' '));
    const results = await mockedRun.runLighthouse(urls, flags, undefined);

    expect(Array.isArray(results)).toBe(true);
    expect(mockLaunch).toHaveBeenCalledTimes(1);
    expect(mockLighthouse).toHaveBeenCalledTimes(2);
    expect(mockKill).toHaveBeenCalledTimes(1);
    expect(exitSpy).not.toHaveBeenCalled();
  });

  it('continues after an error and exits non-zero at the end by default', async () => {
    const consoleErrorSpy = jestMock.spyOn(console, 'error').mockImplementation(() => {});
    const mockKill1 = fnAny();
    const mockKill2 = fnAny();
    mockLaunch
      .mockResolvedValueOnce({port: 9991, kill: mockKill1})
      .mockResolvedValueOnce({port: 9992, kill: mockKill2});
    mockLighthouse
      .mockRejectedValueOnce(new Error('Navigation failed'))
      .mockResolvedValueOnce({
        lhr: {
          finalDisplayedUrl: 'https://example.com/2',
          fetchTime: '2026-10-21T20:00:00.000Z',
          audits: {},
        },
        artifacts: {},
        report: ['{}'],
      });

    const urls = ['https://example.com/1', 'https://example.com/2'];
    const flags = getFlags(urls.join(' '));
    await mockedRun.runLighthouse(urls, flags, undefined);

    expect(mockLighthouse).toHaveBeenCalledTimes(2);
    expect(mockLaunch).toHaveBeenCalledTimes(2);
    expect(mockKill1).toHaveBeenCalledTimes(1);
    expect(mockKill2).toHaveBeenCalledTimes(1);
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(consoleErrorSpy).toHaveBeenCalledWith('Runtime error encountered:', 'Navigation failed');
  });

  it('stops immediately on error when --fail-fast is set', async () => {
    const consoleErrorSpy = jestMock.spyOn(console, 'error').mockImplementation(() => {});
    const mockKill = fnAny();
    mockLaunch.mockResolvedValue({port: 9999, kill: mockKill});
    mockLighthouse.mockRejectedValueOnce(new Error('Navigation failed'));

    const urls = ['https://example.com/1', 'https://example.com/2'];
    const flags = getFlags(`${urls.join(' ')} --fail-fast`);
    await mockedRun.runLighthouse(urls, flags, undefined);

    expect(mockLighthouse).toHaveBeenCalledTimes(1);
    expect(mockKill).toHaveBeenCalledTimes(1);
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(consoleErrorSpy).toHaveBeenCalledWith('Runtime error encountered:', 'Navigation failed');
  });

  it('defers opening HTML reports with --view until all batch runs complete', async () => {
    /** @type {Array<string>} */
    const callOrder = [];
    const mockKill = fnAny().mockImplementation(() => callOrder.push('kill'));
    mockLaunch.mockResolvedValue({port: 9999, kill: mockKill});
    mockLighthouse.mockImplementation(async (/** @type {string} */ url) => {
      callOrder.push(`run:${url}`);
      return {
        lhr: {
          finalDisplayedUrl: url,
          fetchTime: '2026-10-21T20:00:00.000Z',
          audits: {},
        },
        artifacts: {},
        report: ['<html></html>'],
      };
    });
    mockOpen.mockImplementation(() => callOrder.push('open'));

    const urls = ['https://example.com/1', 'https://example.com/2'];
    const flags = getFlags(`${urls.join(' ')} --view`);
    await mockedRun.runLighthouse(urls, flags, undefined);

    expect(mockOpen).toHaveBeenCalledTimes(2);
    expect(callOrder).toEqual([
      'run:https://example.com/1',
      'run:https://example.com/2',
      'kill',
      'open',
      'open',
    ]);
  });

  describe('/dev/shm warning', () => {
    /** @type {PropertyDescriptor|undefined} */
    let originalPlatformDescriptor;
    /** @type {ReturnType<typeof jestMock.spyOn>} */
    let statfsSpy;
    /** @type {ReturnType<typeof jestMock.spyOn>} */
    let logWarnSpy;

    beforeEach(() => {
      originalPlatformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform');
      Object.defineProperty(process, 'platform', {value: 'linux', configurable: true});
      statfsSpy = jestMock.spyOn(fs, 'statfsSync');
      statfsSpy.mockReturnValue({bsize: 4096, blocks: 16384});
      logWarnSpy = jestMock.spyOn(log, 'warn');
      mockLighthouse.mockResolvedValue({
        lhr: {
          finalDisplayedUrl: 'https://example.com',
          fetchTime: '2026-10-21T20:00:00.000Z',
          audits: {},
        },
        artifacts: {},
        report: ['{}'],
      });
    });

    afterEach(() => {
      if (originalPlatformDescriptor) {
        Object.defineProperty(process, 'platform', originalPlatformDescriptor);
      }
      statfsSpy.mockRestore();
      logWarnSpy.mockRestore();
    });

    it('warns when chrome-launcher spawns a new Chrome instance', async () => {
      mockLaunch.mockResolvedValue({pid: 12345, port: 9222, kill: fnAny()});
      const flags = getFlags('https://example.com --port=9222');

      await mockedRun.runLighthouse('https://example.com', flags, undefined);

      expect(logWarnSpy).toHaveBeenCalledWith(
        'CLI',
        expect.stringContaining('Detected small /dev/shm (64MB)')
      );
    });

    it('does not warn when attaching to an existing Chrome via --port', async () => {
      mockLaunch.mockResolvedValue({pid: undefined, port: 9222, kill: fnAny()});
      const flags = getFlags('https://example.com --port=9222');

      await mockedRun.runLighthouse('https://example.com', flags, undefined);

      expect(statfsSpy).not.toHaveBeenCalled();
      expect(logWarnSpy).not.toHaveBeenCalled();
    });
  });
});

describe('Parsing --chrome-flags', () => {
  it('returns boolean flags that are true as a bare flag', () => {
    assert.deepStrictEqual(parseChromeFlags('--debug'), ['--debug']);
  });

  it('returns boolean flags that are false with value', () => {
    assert.deepStrictEqual(parseChromeFlags('--debug=false'), ['--debug=false']);
  });

  it('keeps --no-flags untouched, #3003', () => {
    assert.deepStrictEqual(parseChromeFlags('--no-sandbox'), ['--no-sandbox']);
  });

  it('handles numeric values', () => {
    assert.deepStrictEqual(parseChromeFlags('--log-level=0'), ['--log-level=0']);
  });

  it('handles flag values with spaces in them (#2817)', () => {
    assert.deepStrictEqual(
      parseChromeFlags('--user-agent="iPhone UA Test"'),
      ['--user-agent=iPhone UA Test']
    );

    assert.deepStrictEqual(
      parseChromeFlags('--host-resolver-rules="MAP www.example.org:443 127.0.0.1:8443"'),
      ['--host-resolver-rules=MAP www.example.org:443 127.0.0.1:8443']
    );
  });

  it('returns all flags as provided', () => {
    assert.deepStrictEqual(
      parseChromeFlags('--spaces="1 2 3 4" --debug=false --verbose --more-spaces="9 9 9"'),
      ['--spaces=1 2 3 4', '--debug=false', '--verbose', '--more-spaces=9 9 9']
    );
  });

  it('handles muliple --chrome-flags', () => {
    assert.deepStrictEqual(
      parseChromeFlags(['--no-sandbox', '--log-level=0']),
      ['--no-sandbox', '--log-level=0']
    );
  });

  it('removes wrapping single quotes', () => {
    assert.deepStrictEqual(
      parseChromeFlags('\'--no-sandbox --log-level=0\''),
      ['--no-sandbox', '--log-level=0']
    );
  });

  it('removes wrapping double quotes', () => {
    assert.deepStrictEqual(
      parseChromeFlags('"--no-sandbox --log-level=0"'),
      ['--no-sandbox', '--log-level=0']
    );
  });

  it('removes wrapping single quotes from arrays', () => {
    assert.deepStrictEqual(
      parseChromeFlags(['\'--no-sandbox --log-level=0\'', '--headless']),
      ['--no-sandbox', '--log-level=0', '--headless']
    );
  });

  it('removes wrapping double quotes from arrays', () => {
    assert.deepStrictEqual(
      parseChromeFlags(['"--no-sandbox --log-level=0"', '--headless']),
      ['--no-sandbox', '--log-level=0', '--headless']
    );
  });
});

describe('checkDevShmUsage', () => {
  /** @type {ReturnType<typeof jestMock.spyOn>} */
  let statfsSpy;
  /** @type {ReturnType<typeof jestMock.spyOn>} */
  let logWarnSpy;

  beforeEach(() => {
    statfsSpy = jestMock.spyOn(fs, 'statfsSync');
    logWarnSpy = jestMock.spyOn(log, 'warn');
  });

  afterEach(() => {
    statfsSpy.mockRestore();
    logWarnSpy.mockRestore();
  });

  it('warns on Linux when /dev/shm is <= 64MB and --disable-dev-shm-usage is missing', () => {
    statfsSpy.mockReturnValue({bsize: 4096, blocks: 16384}); // 64MB

    checkDevShmUsage(['--headless'], 'linux');

    expect(statfsSpy).toHaveBeenCalledWith('/dev/shm');
    expect(logWarnSpy).toHaveBeenCalledTimes(1);
    expect(logWarnSpy).toHaveBeenCalledWith(
      'CLI',
      expect.stringContaining('Detected small /dev/shm (64MB)')
    );
  });

  it('does not warn when /dev/shm is larger than 64MB', () => {
    statfsSpy.mockReturnValue({bsize: 4096, blocks: 524288}); // 2GB

    checkDevShmUsage(['--headless'], 'linux');

    expect(logWarnSpy).not.toHaveBeenCalled();
  });

  it('does not warn when --disable-dev-shm-usage is passed', () => {
    checkDevShmUsage(['--headless', '--disable-dev-shm-usage'], 'linux');

    expect(statfsSpy).not.toHaveBeenCalled();
    expect(logWarnSpy).not.toHaveBeenCalled();
  });

  it('does not warn on non-Linux platforms', () => {
    checkDevShmUsage(['--headless'], 'darwin');
    checkDevShmUsage(['--headless'], 'win32');

    expect(statfsSpy).not.toHaveBeenCalled();
    expect(logWarnSpy).not.toHaveBeenCalled();
  });

  it('ignores errors when /dev/shm cannot be inspected', () => {
    statfsSpy.mockImplementation(() => {
      throw new Error('ENOENT');
    });

    checkDevShmUsage(['--headless'], 'linux');

    expect(logWarnSpy).not.toHaveBeenCalled();
  });
});
