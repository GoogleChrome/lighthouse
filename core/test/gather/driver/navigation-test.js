/**
 * @license
 * Copyright 2021 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import * as jestMock from 'jest-mock';

import log from '../../../lib/lighthouse-logger.js';
import {createMockDriver} from '../mock-driver.js';
import {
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

// Fake timers are used below, so hold on to the real thing.
const realSetImmediate = setImmediate;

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

  describe('when triggering the navigation fails', () => {
    /** @type {Array<unknown>} */
    let unhandledRejections = [];
    /** @param {unknown} reason */
    const onUnhandledRejection = reason => unhandledRejections.push(reason);

    beforeEach(() => {
      unhandledRejections = [];
      process.on('unhandledRejection', onUnhandledRejection);

      // Replace the default mock so that `Page.navigate` rejects.
      mockDriver = createMockDriver();
      driver = mockDriver.asDriver();
      mockDriver.defaultSession.sendCommand.mockImplementation(async command => {
        if (command === 'Page.navigate') {
          throw new Error('Protocol error (Page.navigate): Cannot navigate to invalid URL');
        }
      });
    });

    afterEach(() => {
      process.off('unhandledRejection', onUnhandledRejection);
    });

    /** Gives Node a chance to report promises that were rejected without a handler. */
    const flushUnhandledRejections = () => new Promise(resolve => realSetImmediate(resolve));

    it('rejects without waiting for the page to load', async () => {
      await driver.networkMonitor.enable();

      const url = 'https://www.example.com/%00';
      const loadPromise = makePromiseInspectable(gotoURL(driver, url, {waitUntil: ['navigated']}));
      await flushAllTimersAndMicrotasks();

      // No `Page.frameNavigated` event is ever going to be fired for a navigation that didn't start.
      expect(loadPromise).toBeDone('Did not reject when Page.navigate failed');
      await expect(loadPromise).rejects.toThrow('Cannot navigate to invalid URL');

      await flushUnhandledRejections();
      expect(unhandledRejections).toEqual([]);
    });

    it('rejects when a callback requestor fails', async () => {
      await driver.networkMonitor.enable();

      const requestor = () => Promise.reject(new Error('Requestor failed'));
      const loadPromise = makePromiseInspectable(
        gotoURL(driver, requestor, {waitUntil: ['navigated']})
      );
      await flushAllTimersAndMicrotasks();

      expect(loadPromise).toBeDone('Did not reject when the requestor failed');
      await expect(loadPromise).rejects.toThrow('Requestor failed');

      await flushUnhandledRejections();
      expect(unhandledRejections).toEqual([]);
    });

    /**
     * Everything a pending wait condition holds on to: timers, and listeners on the session and
     * the network monitor.
     */
    const getPendingWork = () => {
      const {on, once, off} = mockDriver.defaultSession;
      const added = new Set([...on.mock.calls, ...once.mock.calls].map(call => call[1]));
      for (const call of off.mock.calls) added.delete(call[1]);
      // The network monitor's strict emitter type only exposes per-event methods.
      const networkMonitor = /** @type {import('events').EventEmitter} */ (
        /** @type {unknown} */ (driver.networkMonitor));
      const networkMonitorListeners = networkMonitor.eventNames()
        .map(event => networkMonitor.listenerCount(event))
        .reduce((sum, count) => sum + count, 0);
      return {
        timers: timers.getTimerCount(),
        sessionListeners: added.size,
        networkMonitorListeners,
      };
    };

    /** How many times a listener was added to the session, removed since or not. */
    const getSessionListenerCalls = () => {
      const {on, once} = mockDriver.defaultSession;
      return on.mock.calls.length + once.mock.calls.length;
    };

    /** @type {Array<import('../../../gather/driver/navigation.js').NavigationOptions['waitUntil']>} */
    const loadWaitUntils = [['load'], ['load', 'fcp'], ['navigated', 'load', 'fcp']];

    for (const waitUntil of loadWaitUntils) {
      it(`rejects and stops waiting for [${waitUntil}]`, async () => {
        await driver.networkMonitor.enable();
        await flushAllTimersAndMicrotasks(10);
        const pendingWorkBefore = getPendingWork();
        const sessionListenerCallsBefore = getSessionListenerCalls();
        expect(pendingWorkBefore.timers).toEqual(0);

        const url = 'https://www.example.com/%00';
        const loadPromise = makePromiseInspectable(gotoURL(driver, url, {
          waitUntil,
          throttlingMethod: 'devtools',
          networkQuietThresholdMs: 5250,
        }));
        await flushAllTimersAndMicrotasks(10);

        expect(loadPromise).toBeDone('Did not reject when Page.navigate failed');
        await expect(loadPromise).rejects.toThrow('Cannot navigate to invalid URL');

        // The wait conditions were started...
        expect(getSessionListenerCalls()).toBeGreaterThan(sessionListenerCallsBefore);
        // ...and nothing is left of them.
        expect(getPendingWork()).toEqual(pendingWorkBefore);

        // Nothing wakes up later to check on (or kill) a page that belongs to a later step.
        await flushAllTimersAndMicrotasks(60_000);
        expect(mockDriver.defaultSession.sendCommand.findAllInvocations('Runtime.evaluate'))
          .toHaveLength(0);

        await flushUnhandledRejections();
        expect(unhandledRejections).toEqual([]);
      });
    }

    it('does not leave an unhandled rejection with verbose logging', async () => {
      const isVerboseMock = jestMock.spyOn(log, 'isVerbose').mockReturnValue(true);
      try {
        await driver.networkMonitor.enable();

        const url = 'https://www.example.com/%00';
        const loadPromise = gotoURL(driver, url, {waitUntil: ['load', 'fcp']});
        await expect(loadPromise).rejects.toThrow('Cannot navigate to invalid URL');

        await flushUnhandledRejections();
        expect(unhandledRejections).toEqual([]);
      } finally {
        isVerboseMock.mockRestore();
      }
    });

    it('stops waiting for load when a callback requestor fails', async () => {
      await driver.networkMonitor.enable();
      await flushAllTimersAndMicrotasks(10);
      const pendingWorkBefore = getPendingWork();

      const requestor = () => Promise.reject(new Error('Requestor failed'));
      const loadPromise = makePromiseInspectable(gotoURL(driver, requestor, {waitUntil: ['load']}));
      await flushAllTimersAndMicrotasks(10);

      expect(loadPromise).toBeDone('Did not reject when the requestor failed');
      await expect(loadPromise).rejects.toThrow('Requestor failed');
      expect(getPendingWork()).toEqual(pendingWorkBefore);
    });

    it('does not leave an unhandled rejection when the signal is aborted first', async () => {
      await driver.networkMonitor.enable();

      const url = 'https://www.example.com/%00';
      const controller = new AbortController();
      controller.abort();

      const loadPromise =
        gotoURL(driver, url, {waitUntil: ['navigated'], signal: controller.signal});
      await expect(loadPromise).rejects.toThrow('This operation was aborted');

      await flushUnhandledRejections();
      expect(unhandledRejections).toEqual([]);
    });

    it('leaves no load wait behind when the signal is aborted first', async () => {
      await driver.networkMonitor.enable();
      await flushAllTimersAndMicrotasks(10);
      const pendingWorkBefore = getPendingWork();

      const url = 'https://www.example.com/%00';
      const controller = new AbortController();
      controller.abort();

      const loadPromise = makePromiseInspectable(
        gotoURL(driver, url, {waitUntil: ['load'], signal: controller.signal})
      );
      await flushAllTimersAndMicrotasks(10);

      expect(loadPromise).toBeDone('Did not reject when the signal was already aborted');
      await expect(loadPromise).rejects.toThrow('This operation was aborted');
      expect(getPendingWork()).toEqual(pendingWorkBefore);

      await flushAllTimersAndMicrotasks(60_000);
      expect(mockDriver.defaultSession.sendCommand.findAllInvocations('Runtime.evaluate'))
        .toHaveLength(0);

      await flushUnhandledRejections();
      expect(unhandledRejections).toEqual([]);
    });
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

  it('throws when asked to wait for FCP without waiting for load', async () => {
    mockDriver.defaultSession.on = mockDriver.defaultSession.once;
    await driver.networkMonitor.enable();

    const url = 'https://www.example.com';

    const loadPromise = makePromiseInspectable(gotoURL(driver, url, {waitUntil: ['fcp']}));
    await flushAllTimersAndMicrotasks();
    await expect(loadPromise).rejects.toMatchObject({
      message: 'Cannot wait for FCP without waiting for page load',
    });
    // The options are validated before anything is sent to the page.
    expect(mockDriver.defaultSession.sendCommand.findAllInvocations('Page.navigate'))
      .toHaveLength(0);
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
