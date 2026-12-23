/**
 * @license
 * Copyright 2021 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import {createMockDriver} from '../mock-driver.js';
import {
  fnAny,
  makePromiseInspectable,
  flushAllTimersAndMicrotasks,
  timers,
} from '../../test-utils.js';

// Some imports needs to be done dynamically, so that their dependencies will be mocked.
// https://github.com/GoogleChrome/lighthouse/blob/main/docs/hacking-tips.md#mocking-modules-with-testdouble
const {
  gotoURL,
  getNavigationWarnings,
  resolveWaitForFullyLoadedOptions,
} = await import('../../../gather/driver/navigation.js');

describe('.gotoURL', () => {
  before(() => timers.useFakeTimers());
  after(() => timers.dispose());

  /** @type {LH.Gatherer.Driver} */
  let driver;
  /** @type {ReturnType<typeof createMockDriver>} */
  let mockDriver;

  beforeEach(() => {
    mockDriver = createMockDriver();
    driver = mockDriver.asDriver();

    mockDriver.defaultSession.sendCommand
      .mockResponse('Page.enable') // network monitor's Page.enable
      .mockResponse('Network.enable')
      .mockResponse('Page.enable') // gotoURL's Page.enable
      .mockResponse('Page.setLifecycleEventsEnabled')
      .mockResponse('Page.navigate')
      .mockResponse('Runtime.evaluate');
  });

  it('will track redirects through gotoURL load with warning', async () => {
    mockDriver.defaultSession.on = mockDriver.defaultSession.once;
    await driver.networkMonitor.enable();

    const url = 'http://example.com';

    const loadPromise = makePromiseInspectable(gotoURL(driver, url, {waitUntil: ['navigated']}));
    await flushAllTimersAndMicrotasks();
    expect(loadPromise).not.toBeDone('Did not wait for frameNavigated');

    // Use `getListeners` instead of `mockEvent` so we can control exactly when the promise resolves
    // The first listener is from the network monitor and the second is from the load watcher.
    const mockOn = mockDriver.defaultSession.on;
    const [networkMonitorListener, loadListener] = mockOn.getListeners('Page.frameNavigated');

    /** @param {LH.Crdp.Page.Frame} frame */
    const navigate = frame => networkMonitorListener({frame});
    const baseFrame = {
      id: 'ABC',
      loaderId: '',
      securityOrigin: '',
      mimeType: 'text/html',
      domainAndRegistry: '',
      secureContextType: /** @type {const} */ ('Secure'),
      crossOriginIsolatedContextType: /** @type {const} */ ('Isolated'),
      gatedAPIFeatures: [],
    };
    navigate({...baseFrame, url: 'http://example.com'});
    navigate({...baseFrame, url: 'https://example.com'});
    navigate({...baseFrame, url: 'https://www.example.com'});
    navigate({...baseFrame, url: 'https://m.example.com'});
    navigate({...baseFrame, id: 'ad1', url: 'https://frame-a.example.com', parentId: 'ABC'});
    navigate({...baseFrame, url: 'https://m.example.com/client'});
    navigate({...baseFrame, id: 'ad2', url: 'https://frame-b.example.com', parentId: 'ABC'});
    navigate({...baseFrame, id: 'ad3', url: 'https://frame-c.example.com', parentId: 'ABC'});

    loadListener(baseFrame);
    await flushAllTimersAndMicrotasks();
    expect(loadPromise).toBeDone('Did not resolve after frameNavigated');

    const results = await loadPromise;
    expect(results.requestedUrl).toEqual('http://example.com');
    expect(results.mainDocumentUrl).toEqual('https://m.example.com/client');
    expect(results.warnings).toMatchObject([
      {
        values: {
          requested: 'http://example.com',
          final: 'https://m.example.com/client',
        },
      },
    ]);
  });

  it('backfills requestedUrl when using a callback requestor', async () => {
    mockDriver.defaultSession.on = mockDriver.defaultSession.once;
    await driver.networkMonitor.enable();

    const requestor = () => Promise.resolve();

    const loadPromise = makePromiseInspectable(
      gotoURL(driver, requestor, {waitUntil: ['navigated']})
    );
    await flushAllTimersAndMicrotasks();
    const listeners = mockDriver.defaultSession.on.getListeners('Page.frameNavigated');
    for (const listener of listeners) {
      listener({frame: {id: 'ABC', url: 'https://www.example.com'}});
    }

    const results = await loadPromise;
    expect(results.requestedUrl).toEqual('https://www.example.com');
    expect(results.mainDocumentUrl).toEqual('https://www.example.com');
  });

  it('throws if no navigations found using a callback requestor', async () => {
    mockDriver.defaultSession.on = mockDriver.defaultSession.once;
    await driver.networkMonitor.enable();

    const requestor = () => Promise.resolve();

    const loadPromise = makePromiseInspectable(
      gotoURL(driver, requestor, {waitUntil: ['navigated']})
    );
    await flushAllTimersAndMicrotasks();

    // Trigger the load listener, but not the network monitor one.
    const [_, listener] = mockDriver.defaultSession.on.getListeners('Page.frameNavigated');
    listener({frame: {id: 'ABC', url: 'https://www.example.com'}});

    await expect(loadPromise).rejects.toThrow(
      'No navigations detected when running user defined requestor.'
    );
  });

  it('does not add warnings when URLs are equal', async () => {
    mockDriver.defaultSession.on = mockDriver.defaultSession.once;
    await driver.networkMonitor.enable();

    const url = 'https://www.example.com';

    const loadPromise = makePromiseInspectable(gotoURL(driver, url, {waitUntil: ['navigated']}));
    await flushAllTimersAndMicrotasks();
    const [_, listener] = mockDriver.defaultSession.on.getListeners('Page.frameNavigated');
    listener({frame: {url: 'https://www.example.com'}});
    await flushAllTimersAndMicrotasks();
    expect(loadPromise).toBeDone('Did not resolve after frameNavigated');

    const {warnings} = await loadPromise;
    expect(warnings).toEqual([]);
  });

  it('waits for Page.frameNavigated', async () => {
    mockDriver.defaultSession.on = mockDriver.defaultSession.once;
    await driver.networkMonitor.enable();

    const url = 'https://www.example.com';

    const loadPromise = makePromiseInspectable(gotoURL(driver, url, {waitUntil: ['navigated']}));
    await flushAllTimersAndMicrotasks();
    expect(loadPromise).not.toBeDone('Did not wait for frameNavigated');

    // Use `getListeners` instead of `mockEvent` so we can control exactly when the promise resolves
    const [_, listener] = mockDriver.defaultSession.on.getListeners('Page.frameNavigated');
    listener({frame: {url: 'https://www.example.com'}});
    await flushAllTimersAndMicrotasks();
    expect(loadPromise).toBeDone('Did not resolve after frameNavigated');

    await loadPromise;
  });

  it('waits for page load', async () => {
    mockDriver.defaultSession.on = mockDriver.defaultSession.once;
    await driver.networkMonitor.enable();

    const url = 'https://www.example.com';

    const loadPromise = makePromiseInspectable(gotoURL(driver, url, {
      waitUntil: ['load', 'navigated'],
      cpuQuietThresholdMs: 0,
      networkQuietThresholdMs: 0,
    }));
    await flushAllTimersAndMicrotasks();
    expect(loadPromise).not.toBeDone('Did not wait for frameNavigated/load');

    // Use `getListeners` instead of `mockEvent` so we can control exactly when the promise resolves
    const [_, navigatedListener] = mockDriver.defaultSession.on.getListeners('Page.frameNavigated');
    navigatedListener({frame: {url: 'https://www.example.com'}});
    await flushAllTimersAndMicrotasks();
    expect(loadPromise).not.toBeDone('Did not wait for load');

    const dclListeners = mockDriver.defaultSession.on.getListeners('Page.domContentEventFired');
    const [loadListener] = mockDriver.defaultSession.on.getListeners('Page.loadEventFired');
    for (const listener of dclListeners) listener();
    loadListener();
    await flushAllTimersAndMicrotasks();
    expect(loadPromise).toBeDone('Did not resolve after load');

    await loadPromise;
  });

  it('waits for page FCP', async () => {
    mockDriver.defaultSession.on = mockDriver.defaultSession.once;
    await driver.networkMonitor.enable();

    const url = 'https://www.example.com';

    const loadPromise = makePromiseInspectable(gotoURL(driver, url, {
      waitUntil: ['load', 'navigated', 'fcp'],
      cpuQuietThresholdMs: 0,
      networkQuietThresholdMs: 0,
    }));
    await flushAllTimersAndMicrotasks();
    expect(loadPromise).not.toBeDone('Did not wait for frameNavigated/load/fcp');

    // Use `getListeners` instead of `mockEvent` so we can control exactly when the promise resolves
    const [_, navigatedListener] = mockDriver.defaultSession.on.getListeners('Page.frameNavigated');
    navigatedListener({frame: {url: 'https://www.example.com'}});
    await flushAllTimersAndMicrotasks();
    expect(loadPromise).not.toBeDone('Did not wait for load/fcp');

    const dclListeners = mockDriver.defaultSession.on.getListeners('Page.domContentEventFired');
    const [loadListener] = mockDriver.defaultSession.on.getListeners('Page.loadEventFired');
    for (const listener of dclListeners) listener();
    loadListener();
    await flushAllTimersAndMicrotasks();
    expect(loadPromise).not.toBeDone('Did not wait for fcp');

    const [fcpListener] = mockDriver.defaultSession.on.getListeners('Page.lifecycleEvent');
    fcpListener({name: 'firstContentfulPaint'});
    await flushAllTimersAndMicrotasks();
    expect(loadPromise).toBeDone('Did not resolve after fcp');

    await loadPromise;
  });

  /**
   * Mocks the page's report of the soft navigation's paint.
   * @return {{report: (reported: boolean) => void}}
   */
  function mockSoftNavigationReport() {
    const control = {report: (/** @type {boolean} */ _) => {}};
    mockDriver._executionContext.evaluate.mockImplementation(fn => {
      if (fn.name !== 'softNavigationReportedInPage') return Promise.resolve();
      return new Promise(resolve => control.report = resolve);
    });
    return control;
  }

  it('waits for a soft navigation', async () => {
    mockDriver.defaultSession.on = mockDriver.defaultSession.once;
    mockDriver.defaultSession.sendCommand
      .mockResponse('Page.getFrameTree', {frameTree: {frame: {id: 'MAIN'}}});
    await driver.networkMonitor.enable();
    const softNavigation = mockSoftNavigationReport();

    const requestor = fnAny().mockResolvedValue(undefined);
    const url = 'https://www.example.com/next';

    const loadPromise = makePromiseInspectable(gotoURL(driver, requestor, {
      waitUntil: ['softNavigation'],
      pauseAfterFcpMs: 0,
      pauseAfterLoadMs: 0,
      cpuQuietThresholdMs: 0,
      networkQuietThresholdMs: 0,
    }));
    await flushAllTimersAndMicrotasks();
    expect(loadPromise).not.toBeDone('Did not wait for the soft navigation');

    // The page observes the paint before the soft navigation is triggered.
    const evaluate = mockDriver._executionContext.evaluate;
    expect(evaluate.mock.calls[0][0].name).toEqual('observeSoftNavigationInPage');
    expect(evaluate.mock.invocationCallOrder[0])
      .toBeLessThan(requestor.mock.invocationCallOrder[0]);

    const [listener] = mockDriver.defaultSession.on.getListeners('Page.navigatedWithinDocument');
    // Navigations within child frames are not the soft navigation under test.
    listener({frameId: 'CHILD', url: 'https://www.example.com/iframe'});
    await flushAllTimersAndMicrotasks();
    expect(loadPromise).not.toBeDone('Did not wait for the main frame');

    listener({frameId: 'MAIN', url});
    await flushAllTimersAndMicrotasks();
    expect(loadPromise).not.toBeDone('Did not wait for the paint');

    softNavigation.report(true);
    await flushAllTimersAndMicrotasks();
    expect(loadPromise).toBeDone('Did not resolve after the soft navigation');

    expect(await loadPromise).toEqual({requestedUrl: url, mainDocumentUrl: url, warnings: []});
  });

  it('continues on the current URL if no soft navigation is observed before the timeout',
    async () => {
      mockDriver.defaultSession.on = mockDriver.defaultSession.once;
      mockDriver.defaultSession.sendCommand
        .mockResponse('Page.getFrameTree', {frameTree: {frame: {id: 'MAIN'}}});
      mockDriver.url.mockResolvedValue('https://www.example.com/current');
      await driver.networkMonitor.enable();
      mockSoftNavigationReport();

      const requestor = () => Promise.resolve();

      const loadPromise = makePromiseInspectable(gotoURL(driver, requestor, {
        waitUntil: ['softNavigation'],
        maxWaitForLoad: 1000,
        cpuQuietThresholdMs: 0,
        networkQuietThresholdMs: 0,
      }));
      await flushAllTimersAndMicrotasks();
      timers.advanceTimersByTime(1001);
      await flushAllTimersAndMicrotasks();

      const results = await loadPromise;
      expect(results.requestedUrl).toEqual('https://www.example.com/current');
      expect(results.mainDocumentUrl).toEqual('https://www.example.com/current');
      expect(results.warnings).toHaveLength(1);
      expect(results.warnings[0]).toBeDisplayString(/loaded too slowly/);
    });

  it('throws when asked to wait for a soft navigation and a page load', async () => {
    mockDriver.defaultSession.on = mockDriver.defaultSession.once;
    await driver.networkMonitor.enable();

    const loadPromise = gotoURL(driver, () => Promise.resolve(), {
      waitUntil: ['softNavigation', 'load'],
    });

    await expect(loadPromise).rejects.toThrow(
      'Cannot wait for a soft navigation and a page load at the same time'
    );
  });

  it('throws when asked to wait for FCP without waiting for load', async () => {
    mockDriver.defaultSession.on = mockDriver.defaultSession.once;
    await driver.networkMonitor.enable();

    const url = 'https://www.example.com';

    const loadPromise = makePromiseInspectable(gotoURL(driver, url, {waitUntil: ['fcp']}));
    await flushAllTimersAndMicrotasks();
    await expect(loadPromise).rejects.toMatchObject({
      message: 'Cannot wait for FCP without waiting for page load',
    });
  });

  it('aborts when signal is already aborted before gotoURL is called', async () => {
    mockDriver.defaultSession.on = mockDriver.defaultSession.once;
    await driver.networkMonitor.enable();

    const url = 'https://www.example.com';
    const controller = new AbortController();
    controller.abort();

    const loadPromise = makePromiseInspectable(
      gotoURL(driver, url, {waitUntil: ['navigated'], signal: controller.signal})
    );

    await expect(loadPromise).rejects.toThrow('This operation was aborted');
  });

  it('aborts when signal is aborted before wait conditions resolve', async () => {
    mockDriver.defaultSession.on = mockDriver.defaultSession.once;
    await driver.networkMonitor.enable();

    const url = 'https://www.example.com';
    const controller = new AbortController();

    const loadPromise = makePromiseInspectable(
      gotoURL(driver, url, {waitUntil: ['navigated'], signal: controller.signal})
    );
    await flushAllTimersAndMicrotasks();
    expect(loadPromise).not.toBeDone('Did not wait for frameNavigated');

    controller.abort();
    await flushAllTimersAndMicrotasks();

    await expect(loadPromise).rejects.toThrow('Navigation aborted by signal');
  });

  it('aborts when signal is aborted while waiting for navigated', async () => {
    mockDriver.defaultSession.on = mockDriver.defaultSession.once;
    await driver.networkMonitor.enable();

    const url = 'https://www.example.com';
    const controller = new AbortController();

    const loadPromise = makePromiseInspectable(
      gotoURL(driver, url, {waitUntil: ['navigated', 'load'], signal: controller.signal})
    );
    await flushAllTimersAndMicrotasks();
    expect(loadPromise).not.toBeDone('Did not wait for frameNavigated/load');

    // Simulate navigation resolving
    const [_, navigatedListener] = mockDriver.defaultSession.on.getListeners('Page.frameNavigated');
    navigatedListener({frame: {url: 'https://www.example.com'}});
    await flushAllTimersAndMicrotasks();
    expect(loadPromise).not.toBeDone('Did not wait for load');

    // Abort before load happens
    controller.abort();
    await flushAllTimersAndMicrotasks();

    await expect(loadPromise).rejects.toThrow('Navigation aborted by signal');
  });
});

describe('.getNavigationWarnings()', () => {
  const normalNavigation = {
    timedOut: false,
    requestedUrl: 'http://example.com/',
    mainDocumentUrl: 'http://example.com/',
  };

  it('finds no warnings by default', () => {
    const warnings = getNavigationWarnings(normalNavigation);
    expect(warnings).toHaveLength(0);
  });

  it('adds a timeout warning', () => {
    const warnings = getNavigationWarnings({...normalNavigation, timedOut: true});
    expect(warnings).toHaveLength(1);
  });

  it('adds a url mismatch warning', () => {
    const mainDocumentUrl = 'https://m.example.com/client';
    const warnings = getNavigationWarnings({...normalNavigation, mainDocumentUrl});
    expect(warnings).toMatchObject([
      {
        values: {
          requested: 'http://example.com/',
          final: mainDocumentUrl,
        },
      },
    ]);
  });

  it('does not add a url mismatch warning for fragment differences', () => {
    const mainDocumentUrl = 'http://example.com/#fragment';
    const warnings = getNavigationWarnings({...normalNavigation, mainDocumentUrl});
    expect(warnings).toHaveLength(0);
  });

  it('adds a url mismatch warning for failed navigations', () => {
    const mainDocumentUrl = 'chrome-error://chromewebdata/';
    const warnings = getNavigationWarnings({...normalNavigation, mainDocumentUrl});
    expect(warnings).toHaveLength(1);
  });
});

describe('.resolveWaitForFullyLoadedOptions()', () => {
  it('bounds criticalNetworkQuietThresholdMs only for default observed throttling', () => {
    expect(resolveWaitForFullyLoadedOptions({
      waitUntil: ['load'],
    }).criticalNetworkQuietThresholdMs).toBeUndefined();

    expect(resolveWaitForFullyLoadedOptions({
      waitUntil: ['load'],
      throttlingMethod: 'simulate',
      networkQuietThresholdMs: 5250,
    }).criticalNetworkQuietThresholdMs).toBeUndefined();

    // Default observed throttling (5250ms from nonSimulatedSettingsOverrides) caps critical to 1s.
    expect(resolveWaitForFullyLoadedOptions({
      waitUntil: ['load'],
      throttlingMethod: 'devtools',
      networkQuietThresholdMs: 5250,
    }).criticalNetworkQuietThresholdMs).toBe(1000);

    expect(resolveWaitForFullyLoadedOptions({
      waitUntil: ['load'],
      throttlingMethod: 'provided',
      networkQuietThresholdMs: 5250,
    }).criticalNetworkQuietThresholdMs).toBe(1000);

    // Explicit custom networkQuietThresholdMs values are honored without clamping.
    const highThreshold = resolveWaitForFullyLoadedOptions({
      waitUntil: ['load'],
      throttlingMethod: 'provided',
      networkQuietThresholdMs: 10000,
    });
    expect(highThreshold.networkQuietThresholdMs).toBe(10000);
    expect(highThreshold.criticalNetworkQuietThresholdMs).toBeUndefined();

    expect(resolveWaitForFullyLoadedOptions({
      waitUntil: ['load'],
      throttlingMethod: 'provided',
      networkQuietThresholdMs: 2000,
    }).criticalNetworkQuietThresholdMs).toBeUndefined();

    // Explicit criticalNetworkQuietThresholdMs option is passed through directly.
    expect(resolveWaitForFullyLoadedOptions({
      waitUntil: ['load'],
      throttlingMethod: 'provided',
      networkQuietThresholdMs: 10000,
      criticalNetworkQuietThresholdMs: 1500,
    }).criticalNetworkQuietThresholdMs).toBe(1500);
  });
});
