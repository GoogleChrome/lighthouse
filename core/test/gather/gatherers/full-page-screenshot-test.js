/**
 * @license Copyright 2020 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import http from 'node:http';

import * as jestMock from 'jest-mock';
import * as puppeteer from 'puppeteer-core';
import {getChromePath} from 'chrome-launcher';

import * as LH from '../../../../types/lh.js';
import {createMockContext} from '../../gather/mock-driver.js';
import FullPageScreenshotGatherer from '../../../gather/gatherers/full-page-screenshot.js';
import {fnAny} from '../../test-utils.js';
import lighthouse from '../../../index.js';
import {Server} from '../../../../cli/test/fixtures/static-server.js';

/** @type {{width: number, height: number}} */
let contentSize;
/** @type {{width?: number, height?: number, dpr: number}} */
let screenSize;
/** @type {{width?: number, height?: number}} */
let screenshotSize;
/** @type {string[]} */
let screenshotData;
let mockContext = createMockContext();
let fpsGatherer = new FullPageScreenshotGatherer();

beforeEach(() => {
  fpsGatherer = new FullPageScreenshotGatherer();

  // Prevent `waitForNetworkIdle` from stalling the tests
  fpsGatherer.waitForNetworkIdle = fnAny().mockImplementation(() => ({
    promise: Promise.resolve(),
    cancel: fnAny(),
  }));

  contentSize = {width: 100, height: 100};
  screenSize = {width: 100, height: 100, dpr: 1};
  screenshotSize = contentSize;
  screenshotData = [];
  mockContext = createMockContext();
  mockContext.driver.defaultSession.sendCommand.mockImplementation((method) => {
    if (method === 'Page.getLayoutMetrics') {
      return {
        cssContentSize: contentSize,
        // This is only accessed on the first call to Page.getLayoutMetrics
        // At that time the width and height should match the screen size.
        cssLayoutViewport: {clientWidth: screenSize.width, clientHeight: screenSize.height},
        // This is only accessed on the second call to Page.getLayoutMetrics
        // At that time the width and height should match the screenshot size.
        cssVisualViewport: {clientWidth: screenshotSize.width, clientHeight: screenshotSize.height},
      };
    }
    if (method === 'Page.captureScreenshot') {
      return {
        data: screenshotData?.length ? screenshotData.shift() : 'abc',
      };
    }
    if (method === 'Browser.getVersion') {
      return {
        protocolVersion: '1.3',
        // This matches the UA in constants for easier snapshotting.
        product: 'Chrome/136.0.0.0',
        revision: '@1bbc3cb89f49c1e317f65ea88795d2a87b4b9a13',
        userAgent:
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
            '(KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36',
        jsVersion: '14.2.72',
      };
    }
  });
  mockContext.driver._executionContext.evaluate.mockImplementation(fn => {
    if (fn.name === 'resolveNodes') {
      return {};
    } else if (fn.name === 'getObservedDeviceMetrics') {
      return {
        width: screenSize.width,
        height: screenSize.height,
        screenOrientation: {
          type: 'landscapePrimary',
          angle: 30,
        },
        deviceScaleFactor: screenSize.dpr,
      };
    } else if (fn.name === 'waitForDoubleRaf') {
      return {};
    } else {
      throw new Error(`unexpected fn ${fn.name}`);
    }
  });
});

describe('FullPageScreenshot gatherer', () => {
  it('captures a full-page screenshot', async () => {
    contentSize = {width: 412, height: 2000};
    screenSize = {width: 412, height: 412};
    screenshotSize = contentSize;

    mockContext.settings = {
      ...mockContext.settings,
      formFactor: 'mobile',
      screenEmulation: {
        height: screenSize.height,
        width: screenSize.width,
        mobile: true,
        disabled: false,
      },
    };

    const artifact = await fpsGatherer.getArtifact(mockContext.asContext());

    expect(artifact).toEqual({
      screenshot: {
        data: 'data:image/png;base64,abc',
        height: 2000,
        width: 412,
      },
      nodes: {},
    });
  });

  it('resets the emulation correctly when Lighthouse controls it', async () => {
    contentSize = {width: 412, height: 2000};
    screenSize = {width: 412, height: 412};
    screenshotSize = contentSize;

    mockContext.settings = {
      ...mockContext.settings,
      formFactor: 'mobile',
      screenEmulation: {
        height: screenSize.height,
        width: screenSize.width,
        mobile: true,
        disabled: false,
      },
    };

    await fpsGatherer.getArtifact(mockContext.asContext());

    // Lighthouse-controlled emulation.emulate() sets touch emulation.
    const emulationInvocations = mockContext.driver.defaultSession.sendCommand
        .findAllInvocations('Emulation.setTouchEmulationEnabled');
    expect(emulationInvocations).toHaveLength(1);

    expect(mockContext.driver.defaultSession.sendCommand).toHaveBeenCalledWith(
      'Emulation.setDeviceMetricsOverride',
      expect.objectContaining({
        height: 412,
        width: 412,
        mobile: true,
      })
    );
  });

  it('resets the emulation correctly when Lighthouse does not control it', async () => {
    contentSize = {width: 500, height: 1500};
    screenSize = {width: 500, height: 500, dpr: 2};
    screenshotSize = contentSize;
    mockContext.settings = {
      ...mockContext.settings,
      screenEmulation: {
        height: screenSize.height,
        width: screenSize.width,
        mobile: true,
        disabled: true,
      },
      formFactor: 'mobile',
    };

    await fpsGatherer.getArtifact(mockContext.asContext());

    // If not Lighthouse controlled, no touch emulation.
    const emulationInvocations = mockContext.driver.defaultSession.sendCommand
        .findAllInvocations('Emulation.setTouchEmulationEnabled');
    expect(emulationInvocations).toHaveLength(0);

    // Setting up for screenshot.
    expect(mockContext.driver.defaultSession.sendCommand).toHaveBeenCalledWith(
      'Emulation.setDeviceMetricsOverride',
      expect.objectContaining({
        mobile: true,
        deviceScaleFactor: 1,
        height: 1500,
        width: 500,
      })
    );

    // Restoring.
    expect(mockContext.driver.defaultSession.sendCommand).toHaveBeenCalledWith(
      'Emulation.setDeviceMetricsOverride',
      expect.objectContaining({
        mobile: true,
        deviceScaleFactor: 2,
        height: 500,
        width: 500,
      })
    );
  });

  it('limits the screenshot height to the max Chrome can capture', async () => {
    contentSize = {width: 412, height: 100000};
    screenSize = {width: 412, height: 412, dpr: 1};
    screenshotSize = contentSize;
    mockContext.settings = {
      ...mockContext.settings,
      formFactor: 'mobile',
      screenEmulation: {
        height: screenSize.height,
        width: screenSize.width,
        mobile: true,
        disabled: false,
      },
    };

    await fpsGatherer.getArtifact(mockContext.asContext());

    expect(mockContext.driver.defaultSession.sendCommand).toHaveBeenCalledWith(
      'Emulation.setDeviceMetricsOverride',
      {
        mobile: true,
        deviceScaleFactor: 1,
        width: 412,
        height: 16383,
      }
    );
  });

  it('skips waitForNetworkIdle when layout viewport matches target dimensions', async () => {
    contentSize = {width: 412, height: 412};
    screenSize = {width: 412, height: 412, dpr: 2};
    screenshotSize = contentSize;
    mockContext.settings = {
      ...mockContext.settings,
      formFactor: 'mobile',
      screenEmulation: {
        height: screenSize.height,
        width: screenSize.width,
        deviceScaleFactor: screenSize.dpr,
        mobile: true,
        disabled: false,
      },
    };
    mockContext.driver.networkMonitor.isCriticalIdle = fnAny().mockReturnValue(true);

    await fpsGatherer.getArtifact(mockContext.asContext());

    expect(fpsGatherer.waitForNetworkIdle).not.toHaveBeenCalled();
    expect(mockContext.driver.networkMonitor.listenerCount('requeststarted')).toBe(0);
    expect(mockContext.driver.defaultSession.sendCommand).toHaveBeenCalledWith(
      'Emulation.setDeviceMetricsOverride',
      {mobile: true, deviceScaleFactor: 1, width: 412, height: 412}
    );
  });

  it('waits for network idle when target dimensions differ from layout viewport', async () => {
    // Layout viewport (800x600) differs from target emulation (412x823) even though content fits.
    contentSize = {width: 800, height: 600};
    screenSize = {width: 800, height: 600, dpr: 1};
    screenshotSize = contentSize;
    mockContext.settings = {
      ...mockContext.settings,
      formFactor: 'mobile',
      screenEmulation: {
        height: 823,
        width: 412,
        deviceScaleFactor: 1.75,
        mobile: true,
        disabled: false,
      },
    };
    mockContext.driver.networkMonitor.isCriticalIdle = fnAny().mockReturnValue(true);

    const cancel = fnAny();
    fpsGatherer.waitForNetworkIdle = fnAny().mockReturnValue({
      promise: Promise.resolve(),
      cancel,
    });

    await fpsGatherer.getArtifact(mockContext.asContext());

    expect(fpsGatherer.waitForNetworkIdle).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('falls back to waitForNetworkIdle when critical request is in flight', async () => {
    contentSize = {width: 412, height: 412};
    screenSize = {width: 412, height: 412, dpr: 2};
    screenshotSize = contentSize;
    mockContext.settings = {
      ...mockContext.settings,
      formFactor: 'mobile',
      screenEmulation: {
        height: screenSize.height,
        width: screenSize.width,
        deviceScaleFactor: screenSize.dpr,
        mobile: true,
        disabled: false,
      },
    };
    mockContext.driver.networkMonitor.isCriticalIdle = fnAny().mockReturnValue(false);

    const cancel = fnAny();
    fpsGatherer.waitForNetworkIdle = fnAny().mockReturnValue({
      promise: Promise.resolve(),
      cancel,
    });

    await fpsGatherer.getArtifact(mockContext.asContext());

    expect(fpsGatherer.waitForNetworkIdle).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(mockContext.driver.networkMonitor.listenerCount('requeststarted')).toBe(0);
  });

  it('falls back to waitForNetworkIdle when requeststarted fires during resize', async () => {
    contentSize = {width: 412, height: 412};
    screenSize = {width: 412, height: 412, dpr: 2};
    screenshotSize = contentSize;
    mockContext.settings = {
      ...mockContext.settings,
      formFactor: 'mobile',
      screenEmulation: {
        height: screenSize.height,
        width: screenSize.width,
        deviceScaleFactor: screenSize.dpr,
        mobile: true,
        disabled: false,
      },
    };
    mockContext.driver.networkMonitor.isCriticalIdle = fnAny().mockReturnValue(true);

    const cancel = fnAny();
    fpsGatherer.waitForNetworkIdle = fnAny().mockReturnValue({
      promise: Promise.resolve(),
      cancel,
    });
    const baseEvaluate = mockContext.driver._executionContext.evaluate.getMockImplementation();
    let emitted = false;
    mockContext.driver._executionContext.evaluate.mockImplementation((fn, opts) => {
      if (fn.name === 'waitForDoubleRaf' && !emitted) {
        emitted = true;
        mockContext.driver.networkMonitor.emit('requeststarted', /** @type {any} */ ({}));
      }
      return baseEvaluate?.(fn, opts);
    });

    await fpsGatherer.getArtifact(mockContext.asContext());

    expect(fpsGatherer.waitForNetworkIdle).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(mockContext.driver.networkMonitor.listenerCount('requeststarted')).toBe(0);
  });

  // Tests that our node rects line up with content in the screenshot image data.
  // This uses "screenshot-nodes.html", which has elements of solid colors to make verification simple.
  // To verify a node rect is correct, each pixel in its area is looked at in the screenshot data, and is checked
  // for the expected color. Due to compression artifacts, there are thresholds involved instead of exact matches.
  describe('end-to-end integration test', () => {
    const port = 0;
    let serverBaseUrl = ''
    /** @type {StaticServer} */;
    let server;
    /** @type {puppeteer.Browser} */
    let browser;
    /** @type {puppeteer.Page} */
    let page;

    before(async () => {
      browser = await puppeteer.launch({
        headless: true,
        executablePath: getChromePath(),
        ignoreDefaultArgs: ['--enable-automation'],
      });

      server = new Server(port);
      await server.listen(port, '127.0.0.1');
      serverBaseUrl = `http://localhost:${server.getPort()}`;
    });

    after(async () => {
      await browser.close();
      await server.close();
    });

    beforeEach(async () => {
      page = await browser.newPage();
    });

    afterEach(async () => {
      await page.close();
    });

    /**
     * @typedef NodeAnalysisResult
     * @property {string} id
     * @property {boolean} success
     * @property {number[][]} debugData
     */

    /**
     * @param {puppeteer.Page} page
     * @param {LH.Result} lhr
     * @param {DebugFormat} debugFormat
     * @return {Promise<NodeAnalysisResult>}
     */
    function analyzeScreenshotNodes(page, lhr, debugFormat) {
      const options = {
        fullPageScreenshot: lhr.fullPageScreenshot,
        debugFormat,
      };

      return page.evaluate(async (options) => {
        function hexToRgb(hex) {
          const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
          return {
            r: parseInt(result[1], 16),
            g: parseInt(result[2], 16),
            b: parseInt(result[3], 16),
          };
        }

        // https://www.compuphase.com/cmetric.htm
        function colorDistance(e1, e2) {
          const rmean = (e1.r + e2.r) / 2;
          const r = e1.r - e2.r;
          const g = e1.g - e2.g;
          const b = e1.b - e2.b;
          return Math.sqrt(
            (((512 + rmean) * r * r) >> 8) + 4 * g * g + (((767 - rmean) * b * b) >> 8));
        }

        const img = await new Promise((resolve, reject) => {
          // eslint-disable-next-line no-undef
          const img = new Image();
          img.onload = () => resolve(img);
          img.onerror = reject;
          img.src = options.fullPageScreenshot.screenshot.data;
        });

        // eslint-disable-next-line no-undef
        const canvasEl = document.createElement('canvas');
        canvasEl.width = img.width;
        canvasEl.height = img.height;
        const ctx = canvasEl.getContext('2d');
        ctx.drawImage(img, 0, 0);

        const results = [];
        for (const node of Object.values(options.fullPageScreenshot.nodes)) {
          if (!(node.id.includes('green') || node.id.includes('red'))) {
            continue;
          }
          if (!node.id.includes('el-')) {
            continue;
          }

          const expectedColor = hexToRgb(node.id.includes('green') ? '#427f36' : '#8a4343');
          const result = {id: node.id, success: true};
          results.push(result);

          const right = Math.min(node.right, canvasEl.width - 1);
          const bottom = Math.min(node.bottom, canvasEl.height - 1);

          const debugData = [];
          for (let y = node.top; y <= bottom; y++) {
            const row = [];
            debugData.push(row);

            for (let x = node.left; x <= right; x++) {
              const [r, g, b] = ctx.getImageData(x, y, 1, 1).data;
              const delta = colorDistance(expectedColor, {r, g, b});
              const pass = delta > 0;

              if (options.debugFormat === 'color') {
                row.push((r << 16) | (g << 8) | b);
              } else if (options.debugFormat === 'delta') {
                row.push(delta);
              } else if (options.debugFormat === 'pass') {
                row.push(pass);
              }
            }
          }

          if (options.debugFormat) result.debugData = debugData;
        }

        return results;
      }, options);
    }

    /**
     * @param {NodeAnalysisResult[]} results
     * @param {DebugFormat} debugFormat
     */
    function visualizeDebugData(results, debugFormat) {
      for (const result of results) {
        console.log(`\n=== ${result.id} ${result.success ? 'success' : 'failure'} ===\n`);

        const columns = result.debugData;
        for (let y = 0; y < columns.length; y++) {
          let line = '';
          for (let x = 0; x < columns[0].length; x++) {
            if (debugFormat === 'color') {
              line += columns[y][x].toString(16).padStart(6, '0') + ' ';
            } else if (debugFormat === 'delta') {
              line += columns[y][x].toFixed(1) + ' ';
            } else if (debugFormat === 'pass') {
              line += columns[y][x] ? 'O' : 'X';
            }
          }
          console.log(line);
        }
      }
    }

    /**
     * @param {LH.Result} lhr
     * @param {Array<id: string, top: number, bottom: number, left: number: right: number>} rectExpectations
     */
    async function verifyNodeRectsAlignWithImage(lhr, rectExpectations) {
      if (!lhr.fullPageScreenshot) throw new Error('no screenshot');

      // First check we recieved all the expected nodes.
      const nodes = Object.values(lhr.fullPageScreenshot.nodes);
      for (const expectation of rectExpectations) {
        const nodeSeen = nodes.find(node => node.id === expectation.id);
        if (!nodeSeen) throw new Error(`did not find node for id ${expectation.id}`);

        const {id, left, top, right, bottom} = nodeSeen;
        expect({id, left, top, right, bottom}).toEqual(expectation);
      }

      // Now check that the image contents line up with what we think the nodes are.

      /** @type {DebugFormat} */
      const debugFormat = process.env.LH_FPS_DEBUG ?? false;
      const results = await analyzeScreenshotNodes(page, lhr, debugFormat);

      // Very helpful for debugging. Set env LH_FPS_DEBUG to one of the valid debug formats.
      if (debugFormat) {
        console.log(lhr.fullPageScreenshot.screenshot.data);
        visualizeDebugData(results, debugFormat);
      }

      const failingIds = results.filter(r => !r.success).map(r => r.id);
      expect(failingIds).toEqual([]);

      expect(results.length).toBeGreaterThan(0);
    }

    it('mobile dpr 1', async () => {
      const rectExpectations = [
        {
          id: 'el-1-red',
          top: 10,
          bottom: 20,
          left: 18,
          right: 178,
        },
        {
          id: 'el-2-green',
          top: 60,
          bottom: 120,
          left: 48,
          right: 108,
        },
      ];
      const runnerResult = await lighthouse(`${serverBaseUrl}/screenshot-nodes.html`, {
        onlyAudits: ['largest-contentful-paint-element', 'aria-required-parent', 'image-alt'],
        screenEmulation: {mobile: true, width: 600, height: 900, deviceScaleFactor: 1.0},
      }, undefined, page);
      if (!runnerResult) throw new Error('no runner result');

      await verifyNodeRectsAlignWithImage(runnerResult.lhr, rectExpectations);
    });

    it('mobile dpr 1 tiny viewport', async () => {
      const rectExpectations = [
        {
          id: 'el-1-red',
          top: 10,
          bottom: 20,
          left: 18,
          right: 178,
        },
        {
          id: 'el-2-green',
          top: 60,
          bottom: 120,
          left: 48,
          right: 108,
        },
      ];
      const runnerResult = await lighthouse(`${serverBaseUrl}/screenshot-nodes.html`, {
        onlyAudits: ['largest-contentful-paint-element', 'aria-required-parent', 'image-alt'],
        screenEmulation: {mobile: true, width: 100, height: 200, deviceScaleFactor: 1.0},
      }, undefined, page);
      if (!runnerResult) throw new Error('no runner result');

      await verifyNodeRectsAlignWithImage(runnerResult.lhr, rectExpectations);
    });

    it('mobile dpr 1.75', async () => {
      const rectExpectations = [
        {
          id: 'el-1-red',
          top: 10,
          bottom: 20,
          left: 18,
          right: 178,
        },
        {
          id: 'el-2-green',
          top: 60,
          bottom: 120,
          left: 48,
          right: 108,
        },
      ];
      const runnerResult = await lighthouse(`${serverBaseUrl}/screenshot-nodes.html`, {
        onlyAudits: ['largest-contentful-paint-element', 'aria-required-parent', 'image-alt'],
        screenEmulation: {mobile: true, width: 600, height: 900, deviceScaleFactor: 1.75},
      }, undefined, page);
      if (!runnerResult) throw new Error('no runner result');

      await verifyNodeRectsAlignWithImage(runnerResult.lhr, rectExpectations);
    });

    it('desktop', async () => {
      const rectExpectations = [
        {
          id: 'el-1-red',
          top: 10,
          bottom: 20,
          left: 18,
          right: 178,
        },
        {
          id: 'el-2-green',
          top: 60,
          bottom: 120,
          left: 48,
          right: 108,
        },
      ];
      const runnerResult = await lighthouse(`${serverBaseUrl}/screenshot-nodes.html`, {
        onlyAudits: ['largest-contentful-paint-element', 'aria-required-parent', 'image-alt'],
        screenEmulation: {mobile: false, width: 1350, height: 940, deviceScaleFactor: 1},
        formFactor: 'desktop',
      }, undefined, page);
      if (!runnerResult) throw new Error('no runner result');

      await verifyNodeRectsAlignWithImage(runnerResult.lhr, rectExpectations);
    });

    it('grow', async () => {
      const runnerResult = await lighthouse(`${serverBaseUrl}/screenshot-nodes.html?grow`, {
        onlyAudits: ['largest-contentful-paint-element', 'aria-required-parent', 'image-alt'],
        screenEmulation: {mobile: true, width: 600, height: 900, deviceScaleFactor: 1.0},
      }, undefined, page);
      if (!runnerResult) throw new Error('no runner result');

      // No rect expectations, because we can't know what they'll be ahead of time.
      await verifyNodeRectsAlignWithImage(runnerResult.lhr, []);
    });

    it('works if a form has a control named "id"', async () => {
      const localServer = http.createServer((req, res) => {
        res.writeHead(200, {'Content-Type': 'text/html'});
        res.end(`<!doctype html>
          <meta name="viewport" content="width=device-width, initial-scale=1">
          <form id="product-form">Product <input type="hidden" name="id"></form>
          <script>
            // React stores an object with a circular reference on every element, too.
            const input = document.querySelector('input');
            input.__reactFiber = {stateNode: input};
          </script>`);
      });
      await new Promise(resolve => localServer.listen(0, '127.0.0.1', () => resolve(undefined)));
      const localPort = /** @type {import('node:net').AddressInfo} */ (localServer.address()).port;
      try {
        const runnerResult = await lighthouse(`http://127.0.0.1:${localPort}/`, {
          onlyAudits: ['lcp-breakdown-insight'],
        }, undefined, page);
        if (!runnerResult?.lhr.fullPageScreenshot) throw new Error('no screenshot');

        const nodes = Object.values(runnerResult.lhr.fullPageScreenshot.nodes);
        expect(nodes.map(node => node.id)).toContain('product-form');
      } finally {
        const closePromise = new Promise(resolve => localServer.close(() => resolve(undefined)));
        localServer.closeAllConnections();
        await closePromise;
      }
    });

    it('skips waitForNetworkIdle on a single-viewport (100vh) page', async () => {
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="50" height="50">' +
        '<rect width="50" height="50" fill="#427f36"/></svg>';
      const localServer = http.createServer((req, res) => {
        if (req.url === '/green.svg') {
          res.writeHead(200, {'Content-Type': 'image/svg+xml'});
          res.end(svg);
          return;
        }
        res.writeHead(200, {'Content-Type': 'text/html'});
        res.end(`<!doctype html>
          <meta name="viewport" content="width=device-width, initial-scale=1">
          <style>
            html, body { margin: 0; padding: 0; height: 100vh; overflow: hidden; }
            #el-1-red { position: absolute; top: 10px; left: 20px; width: 160px; height: 10px;
              background: #8a4343; }
            #el-2-green { position: absolute; top: 60px; left: 50px; width: 50px; height: 50px; }
          </style>
          <div id="el-1-red" role="treeitem"></div>
          <img id="el-2-green" src="/green.svg" width="50" height="50">`);
      });
      await new Promise(resolve => localServer.listen(0, '127.0.0.1', () => resolve(undefined)));
      const localPort = /** @type {import('node:net').AddressInfo} */ (localServer.address()).port;
      const waitSpy = jestMock.spyOn(FullPageScreenshotGatherer.prototype, 'waitForNetworkIdle');
      try {
        const runnerResult = await lighthouse(`http://127.0.0.1:${localPort}/`, {
          onlyAudits: ['largest-contentful-paint-element', 'aria-required-parent', 'image-alt'],
          screenEmulation: {mobile: true, width: 600, height: 900, deviceScaleFactor: 1.75},
        }, undefined, page);
        if (!runnerResult) throw new Error('no runner result');

        expect(waitSpy).not.toHaveBeenCalled();
        await verifyNodeRectsAlignWithImage(runnerResult.lhr, [
          {id: 'el-1-red', top: 10, bottom: 20, left: 20, right: 180},
          {id: 'el-2-green', top: 60, bottom: 110, left: 50, right: 100},
        ]);
      } finally {
        waitSpy.mockRestore();
        const closePromise = new Promise(resolve => localServer.close(() => resolve(undefined)));
        localServer.closeAllConnections();
        await closePromise;
      }
    });

    it('falls back to waitForNetworkIdle when DPR normalization triggers a fetch', async () => {
      const makeSvg = (/** @type {string} */ color) =>
        `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100">` +
        `<rect width="100" height="100" fill="${color}"/></svg>`;
      const localServer = http.createServer((req, res) => {
        if (req.url === '/img-2x.svg') {
          res.writeHead(200, {'Content-Type': 'image/svg+xml'});
          res.end(makeSvg('#8a4343'));
          return;
        }
        if (req.url === '/img-1x.svg') {
          // Delay long enough that the fetch cannot finish before waitForDoubleRaf returns.
          setTimeout(() => {
            res.writeHead(200, {'Content-Type': 'image/svg+xml'});
            res.end(makeSvg('#427f36'));
          }, 250);
          return;
        }
        res.writeHead(200, {'Content-Type': 'text/html'});
        res.end(`<!doctype html>
          <meta name="viewport" content="width=device-width, initial-scale=1">
          <style>
            html, body { margin: 0; padding: 0; height: 100vh; overflow: hidden; }
            #el-2-green { display: block; width: 100px; height: 100px; }
          </style>
          <img id="el-2-green" src="/img-2x.svg" width="100" height="100">
          <script>
            // Watch devicePixelRatio via rAF and swap to the 1x asset once DPR normalizes to 1.
            function checkDpr() {
              if (window.devicePixelRatio === 1) {
                document.getElementById('el-2-green').src = '/img-1x.svg';
                return;
              }
              requestAnimationFrame(checkDpr);
            }
            requestAnimationFrame(checkDpr);
          </script>`);
      });
      await new Promise(resolve => localServer.listen(0, '127.0.0.1', () => resolve(undefined)));
      const localPort = /** @type {import('node:net').AddressInfo} */ (localServer.address()).port;
      const waitSpy = jestMock.spyOn(FullPageScreenshotGatherer.prototype, 'waitForNetworkIdle');
      try {
        const runnerResult = await lighthouse(`http://127.0.0.1:${localPort}/`, {
          onlyAudits: ['largest-contentful-paint-element'],
          screenEmulation: {mobile: true, width: 400, height: 400, deviceScaleFactor: 2},
        }, undefined, page);
        if (!runnerResult?.lhr.fullPageScreenshot) throw new Error('no screenshot');

        expect(waitSpy).toHaveBeenCalledTimes(1);

        // Verify the captured screenshot actually contains the delayed green 1x image (#427f36),
        // not the initial red 2x image (#8a4343).
        const dataUrl = runnerResult.lhr.fullPageScreenshot.screenshot.data;
        const [r, g, b] = await page.evaluate(async url => {
          const img = await new Promise((resolve, reject) => {
            // eslint-disable-next-line no-undef
            const el = new Image();
            el.onload = () => resolve(el);
            el.onerror = reject;
            el.src = url;
          });
          // eslint-disable-next-line no-undef
          const canvas = document.createElement('canvas');
          canvas.width = img.width;
          canvas.height = img.height;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0);
          return Array.from(ctx.getImageData(50, 50, 1, 1).data);
        }, dataUrl);
        expect(g).toBeGreaterThan(r + 30);
        expect(g).toBeGreaterThan(b + 30);
      } finally {
        waitSpy.mockRestore();
        const closePromise = new Promise(resolve => localServer.close(() => resolve(undefined)));
        localServer.closeAllConnections();
        await closePromise;
      }
    });
  });
});
