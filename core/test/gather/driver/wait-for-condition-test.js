/**
 * @license
 * Copyright 2020 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import {EventEmitter} from 'events';

import log from '../../../lib/lighthouse-logger.js';
import * as wait from '../../../gather/driver/wait-for-condition.js';
import {LighthouseError} from '../../../lib/lh-error.js';
import {
  makePromiseInspectable,
  flushAllTimersAndMicrotasks,
  createDecomposedPromise,
  fnAny,
  timers,
} from '../../test-utils.js';
import {createMockSession} from '../mock-driver.js';

function createMockWaitForFn() {
  const {promise, resolve, reject} = createDecomposedPromise();

  const mockCancelFn = fnAny();
  const mockFn = fnAny().mockReturnValue({promise, cancel: mockCancelFn});

  return Object.assign(mockFn, {
    mockResolve: resolve,
    /** @param {Error=} err */
    mockReject(err) {
      reject(err || new Error('Rejected'));
    },
    getMockCancelFn() {
      return mockCancelFn;
    },
  });
}

function createMockMultipleInvocationWaitForFn() {
  /** @type {Array<{arguments: Array<*>, mockResolve(): void, mockReject(): void}>} */
  const calls = [];
  const mockCancelFn = fnAny();
  const mockFn = fnAny().mockImplementation((...args) => {
    const {promise, resolve, reject} = createDecomposedPromise();
    calls.push({
      arguments: args,
      mockResolve: () => resolve(),
      mockReject: () => reject(new Error('Rejected')),
    });
    return {promise, cancel: mockCancelFn};
  });

  return Object.assign(mockFn, {waitForCalls: calls});
}

describe('waitForFullyLoaded()', () => {
  before(() => timers.useFakeTimers());
  after(() => timers.dispose());

  let session;
  let networkMonitor;
  /** @type {import('../../../gather/driver/wait-for-condition.js').WaitOptions} */
  let options;

  beforeEach(() => {
    session = {
      sendCommand: fnAny().mockResolvedValue(),
      sendCommandAndIgnore: fnAny().mockResolvedValue(),
      setNextProtocolTimeout: fnAny(),
      onCrashPromise: fnAny().mockReturnValue(new Promise(() => {})),
    };
    networkMonitor = {getInflightRequests: fnAny().mockReturnValue([])};

    const overrides = {
      waitForFcp: createMockWaitForFn(),
      waitForLoadEvent: createMockWaitForFn(),
      waitForNetworkIdle: createMockWaitForFn(),
      waitForCPUIdle: createMockWaitForFn(),
    };

    options = {
      pauseAfterFcpMs: 0,
      pauseAfterLoadMs: 0,
      networkQuietThresholdMs: 5000,
      cpuQuietThresholdMs: 5000,
      maxWaitForLoadedMs: 60000,
      _waitForTestOverrides: overrides,
    };
  });

  ['Fcp', 'LoadEvent', 'NetworkIdle', 'CPUIdle'].forEach(name => {
    it(`should wait for ${name}`, async () => {
      // @ts-expect-error - dynamic property access, tests will definitely fail if the property were to change
      const waitForResult = options._waitForTestOverrides[`waitFor${name}`];
      const otherWaitForResults = [
        options._waitForTestOverrides.waitForFcp,
        options._waitForTestOverrides.waitForLoadEvent,
        options._waitForTestOverrides.waitForNetworkIdle,
        options._waitForTestOverrides.waitForCPUIdle,
      ].filter(l => l !== waitForResult);

      const loadPromise = makePromiseInspectable(wait.waitForFullyLoaded(
        session,
        networkMonitor,
        {...options, maxWaitForFcpMs: 60000}
      ));

      // shouldn't finish all on its own
      await flushAllTimersAndMicrotasks();
      expect(loadPromise).not.toBeDone(`Did not wait for anything (${name})`);

      // shouldn't resolve after all the other listeners
      otherWaitForResults.forEach(result => result.mockResolve());
      await flushAllTimersAndMicrotasks();
      expect(loadPromise).not.toBeDone(`Did not wait for ${name}`);

      waitForResult.mockResolve();
      await flushAllTimersAndMicrotasks();
      expect(loadPromise).toBeDone(`Did not resolve on ${name}`);
      expect(await loadPromise).toMatchObject({timedOut: false});
    });
  });

  it('should wait for CPU Idle *after* network idle', async () => {
    options._waitForTestOverrides.waitForLoadEvent = createMockWaitForFn();
    options._waitForTestOverrides.waitForNetworkIdle = createMockWaitForFn();
    options._waitForTestOverrides.waitForCPUIdle = createMockWaitForFn();

    const loadPromise = makePromiseInspectable(wait.waitForFullyLoaded(
      session,
      networkMonitor,
      options
    ));

    // shouldn't finish all on its own
    await flushAllTimersAndMicrotasks();
    expect(loadPromise).not.toBeDone(`Did not wait for anything`);
    expect(options._waitForTestOverrides.waitForLoadEvent).toHaveBeenCalled();
    expect(options._waitForTestOverrides.waitForNetworkIdle).toHaveBeenCalled();
    expect(options._waitForTestOverrides.waitForCPUIdle).not.toHaveBeenCalled();

    // should have been called now
    options._waitForTestOverrides.waitForLoadEvent.mockResolve();
    options._waitForTestOverrides.waitForNetworkIdle.mockResolve();
    await flushAllTimersAndMicrotasks();
    expect(options._waitForTestOverrides.waitForCPUIdle).toHaveBeenCalled();
    expect(loadPromise).not.toBeDone(`Did not wait for CPU idle`);

    options._waitForTestOverrides.waitForCPUIdle.mockResolve();
    await flushAllTimersAndMicrotasks();
    expect(loadPromise).toBeDone(`Did not resolve on CPU idle`);
    expect(await loadPromise).toMatchObject({timedOut: false});
  });

  it('should wait for multiple types of network idle', async () => {
    const mockWaitForNetworkIdle = createMockMultipleInvocationWaitForFn();
    options._waitForTestOverrides.waitForNetworkIdle = mockWaitForNetworkIdle;
    options._waitForTestOverrides.waitForLoadEvent = createMockWaitForFn();
    options._waitForTestOverrides.waitForCPUIdle = createMockWaitForFn();

    const loadPromise = makePromiseInspectable(wait.waitForFullyLoaded(
      session,
      networkMonitor,
      options
    ));

    // shouldn't finish all on its own
    await flushAllTimersAndMicrotasks();
    expect(loadPromise).not.toBeDone(`Did not wait for anything`);
    expect(options._waitForTestOverrides.waitForLoadEvent).toHaveBeenCalled();
    expect(options._waitForTestOverrides.waitForNetworkIdle).toHaveBeenCalledTimes(2);
    expect(options._waitForTestOverrides.waitForCPUIdle).not.toHaveBeenCalled();

    // should have been called now
    options._waitForTestOverrides.waitForLoadEvent.mockResolve();
    options._waitForTestOverrides.waitForCPUIdle.mockResolve();
    expect(mockWaitForNetworkIdle.waitForCalls).toHaveLength(2);
    mockWaitForNetworkIdle.waitForCalls[0].mockResolve();
    await flushAllTimersAndMicrotasks();
    expect(loadPromise).not.toBeDone(`Did not wait for second network idle`);

    mockWaitForNetworkIdle.waitForCalls[1].mockResolve();
    await flushAllTimersAndMicrotasks();
    expect(loadPromise).toBeDone(`Did not resolve on both network idles`);
    expect(await loadPromise).toMatchObject({timedOut: false});
  });

  it('should timeout and warn when not resolved fast enough', async () => {
    options._waitForTestOverrides.waitForLoadEvent = createMockWaitForFn();
    options._waitForTestOverrides.waitForNetworkIdle = createMockWaitForFn();
    options._waitForTestOverrides.waitForCPUIdle = createMockWaitForFn();
    networkMonitor.getInflightRequests.mockReturnValue([{url: 'https://example.com'}]);

    /** @type {Array<unknown>} */
    const warnings = [];
    /** @param {unknown} evt */
    const saveWarning = evt => warnings.push(evt);
    log.events.on('warning', saveWarning);

    const loadPromise = makePromiseInspectable(wait.waitForFullyLoaded(
      session,
      networkMonitor,
      {...options, maxWaitForLoadedMs: 60000}
    ));

    // Resolve load and network to make sure we install CPU
    options._waitForTestOverrides.waitForLoadEvent.mockResolve();
    options._waitForTestOverrides.waitForNetworkIdle.mockResolve();
    await flushAllTimersAndMicrotasks();
    expect(loadPromise).not.toBeDone(`Did not wait for CPU idle`);

    timers.advanceTimersByTime(60001);
    await flushAllTimersAndMicrotasks();
    expect(loadPromise).toBeDone(`Did not wait for timeout`);
    // Check that we cancelled all our listeners
    expect(options._waitForTestOverrides.waitForLoadEvent.getMockCancelFn()).toHaveBeenCalled();
    expect(options._waitForTestOverrides.waitForNetworkIdle.getMockCancelFn()).toHaveBeenCalled();
    expect(options._waitForTestOverrides.waitForCPUIdle.getMockCancelFn()).toHaveBeenCalled();
    // Check for warn logs
    log.events.off('warning', saveWarning);
    expect(warnings).toEqual([
      [
        'waitFor',
        'Timed out waiting for page load. Checking if page is hung...',
      ],
      [
        'waitFor',
        'Remaining inflight requests URLs',
        [
          'https://example.com',
        ],
      ],
    ]);

    expect(await loadPromise).toMatchObject({timedOut: true});
  });

  it('should throw PAGE_HUNG and kill JS when timed out and page is hung', async () => {
    options._waitForTestOverrides.waitForLoadEvent = createMockWaitForFn();
    options._waitForTestOverrides.waitForNetworkIdle = createMockWaitForFn();
    options._waitForTestOverrides.waitForCPUIdle = createMockWaitForFn();
    session.sendCommand.mockRejectedValue(
      new LighthouseError(LighthouseError.errors.PROTOCOL_TIMEOUT, {
        protocolMethod: 'Runtime.evaluate',
      })
    );

    const loadPromise = makePromiseInspectable(wait.waitForFullyLoaded(
      session,
      networkMonitor,
      {...options, maxWaitForLoadedMs: 60000}
    ));

    options._waitForTestOverrides.waitForLoadEvent.mockResolve();
    options._waitForTestOverrides.waitForNetworkIdle.mockResolve();
    await flushAllTimersAndMicrotasks();

    timers.advanceTimersByTime(60001);
    await flushAllTimersAndMicrotasks();
    expect(loadPromise).toBeDone();
    await expect(loadPromise).rejects.toMatchObject({code: 'PAGE_HUNG'});
    expect(session.sendCommandAndIgnore).toHaveBeenCalledWith(
      'Emulation.setScriptExecutionDisabled',
      {value: true}
    );
    expect(session.sendCommandAndIgnore).toHaveBeenCalledWith('Runtime.terminateExecution');
  });

  it('should cleanup listeners even when waits reject', async () => {
    options._waitForTestOverrides.waitForLoadEvent = createMockWaitForFn();

    const loadPromise = makePromiseInspectable(wait.waitForFullyLoaded(
      session,
      networkMonitor,
      options
    ));

    options._waitForTestOverrides.waitForLoadEvent.mockReject();
    await flushAllTimersAndMicrotasks();
    expect(loadPromise).toBeDone('Did not reject load promise when load rejected');
    await expect(loadPromise).rejects.toBeTruthy();
    // Make sure we still cleaned up our listeners
    expect(options._waitForTestOverrides.waitForLoadEvent.getMockCancelFn()).toHaveBeenCalled();
  });

  it('should stop waiting and cancel listeners when aborted', async () => {
    const controller = new AbortController();

    const loadPromise = makePromiseInspectable(wait.waitForFullyLoaded(
      session,
      networkMonitor,
      {...options, maxWaitForFcpMs: 60000},
      controller.signal
    ));

    await flushAllTimersAndMicrotasks();
    expect(loadPromise).not.toBeDone();

    controller.abort();
    await flushAllTimersAndMicrotasks();

    expect(loadPromise).toBeDone();
    expect(await loadPromise).toEqual({timedOut: false});
    expect(options._waitForTestOverrides.waitForFcp.getMockCancelFn()).toHaveBeenCalled();
    expect(options._waitForTestOverrides.waitForLoadEvent.getMockCancelFn()).toHaveBeenCalled();
    expect(options._waitForTestOverrides.waitForNetworkIdle.getMockCancelFn())
      .toHaveBeenCalledTimes(2);
  });

  it('should remove the abort listener when loading completes', async () => {
    const signal = /** @type {AbortSignal} */ ({
      addEventListener: fnAny(),
      removeEventListener: fnAny(),
      throwIfAborted: fnAny(),
    });

    const loadPromise = wait.waitForFullyLoaded(
      session,
      networkMonitor,
      options,
      signal
    );

    options._waitForTestOverrides.waitForLoadEvent.mockResolve();
    options._waitForTestOverrides.waitForNetworkIdle.mockResolve();
    await flushAllTimersAndMicrotasks();

    options._waitForTestOverrides.waitForCPUIdle.mockResolve();
    await loadPromise;

    const onAbort = signal.addEventListener.mock.calls[0][1];
    expect(signal.removeEventListener).toHaveBeenCalledWith('abort', onAbort);
  });

  it('should not start waitForCPUIdle if aborted in the same turn as Promise.all', async () => {
    const controller = new AbortController();
    const loadPromise = makePromiseInspectable(wait.waitForFullyLoaded(
      session,
      networkMonitor,
      options,
      controller.signal
    ));

    // Abort right before initial waits resolve so abortPromise wins Promise.race while
    // Promise.all's .then() is queued in the microtask queue.
    controller.abort();
    options._waitForTestOverrides.waitForLoadEvent.mockResolve();
    options._waitForTestOverrides.waitForNetworkIdle.mockResolve();
    await flushAllTimersAndMicrotasks();

    expect(loadPromise).toBeDone();
    expect(await loadPromise).toMatchObject({timedOut: false});
    expect(options._waitForTestOverrides.waitForCPUIdle).not.toHaveBeenCalled();
  });
});

describe('waitForFcp()', () => {
  before(() => timers.useFakeTimers());
  after(() => timers.dispose());

  let session;

  beforeEach(() => {
    session = createMockSession();
  });


  it('should not resolve until FCP fires', async () => {
    const waitPromise = makePromiseInspectable(wait.waitForFcp(session, 0, 60 * 1000).promise);
    const listener = session.on.findListener('Page.lifecycleEvent');

    await flushAllTimersAndMicrotasks();
    expect(waitPromise).not.toBeDone('Resolved without FCP');

    listener({name: 'domContentLoaded'});
    await flushAllTimersAndMicrotasks();
    expect(waitPromise).not.toBeDone('Resolved on wrong event');

    listener({name: 'firstContentfulPaint'});
    await flushAllTimersAndMicrotasks();
    expect(waitPromise).toBeDone('Did not resolve with FCP');
    await waitPromise;
  });

  it('should wait for pauseAfterFcpMs after FCP', async () => {
    const waitPromise = makePromiseInspectable(wait.waitForFcp(session, 5000, 60 * 1000).promise);
    const listener = session.on.findListener('Page.lifecycleEvent');

    await flushAllTimersAndMicrotasks();
    expect(waitPromise).not.toBeDone('Resolved without FCP');

    listener({name: 'firstContentfulPaint'});
    await flushAllTimersAndMicrotasks();
    expect(waitPromise).not.toBeDone('Did not wait for pauseAfterFcpMs');

    timers.advanceTimersByTime(5001);
    await flushAllTimersAndMicrotasks();
    expect(waitPromise).toBeDone('Did not resolve after pauseAfterFcpMs');

    await waitPromise;
  });

  it('should timeout', async () => {
    const waitPromise = makePromiseInspectable(wait.waitForFcp(session, 0, 5000).promise);

    await flushAllTimersAndMicrotasks();
    expect(waitPromise).not.toBeDone('Resolved before timeout');

    timers.advanceTimersByTime(5001);
    await flushAllTimersAndMicrotasks();
    expect(waitPromise).toBeDone('Did not resolve after timeout');
    await expect(waitPromise).rejects.toMatchObject({code: 'NO_FCP'});
  });

  it('should be cancellable', async () => {
    const {promise: rawPromise, cancel} = wait.waitForFcp(session, 0, 5000);
    const waitPromise = makePromiseInspectable(rawPromise);

    await flushAllTimersAndMicrotasks();
    expect(waitPromise).not.toBeDone('Resolved before timeout');

    cancel();
    await flushAllTimersAndMicrotasks();
    expect(waitPromise).toBeDone('Did not cancel promise');
    expect(session.off).toHaveBeenCalled();
    await expect(waitPromise).rejects.toMatchObject({message: 'Wait for FCP canceled'});
  });
});

describe('waitForCPUIdle()', () => {
  before(() => timers.useFakeTimers());
  after(() => timers.dispose());

  let session;

  beforeEach(() => {
    session = createMockSession();
    session.sendCommand
      .mockResponse('Page.enable')
      .mockResponse('Runtime.enable')
      .mockResponse('Page.getFrameTree', {frameTree: {frame: {id: 'frame-1'}}})
      .mockResponse('Page.createIsolatedWorld', {executionContextId: 1});
  });

  it('should resolve when the CPU is idle', async () => {
    session.sendCommand
      .mockResponse('Runtime.evaluate', {result: {value: 2000}});

    const waitPromise = makePromiseInspectable(wait.waitForCPUIdle(session, 1000).promise);
    await flushAllTimersAndMicrotasks();
    expect(waitPromise).toBeDone('Did not resolve on CPU idle');
    await waitPromise;
  });

  it('should reject if a later idle check fails', async () => {
    session.sendCommand
      .mockResponse('Runtime.evaluate', {result: {value: 100}})
      .mockResponse('Runtime.evaluate', () => {
        throw new Error('Session closed');
      });

    const waitPromise = makePromiseInspectable(wait.waitForCPUIdle(session, 1000).promise);
    await flushAllTimersAndMicrotasks();
    expect(waitPromise).toBeDone('Did not reject when the idle check failed');
    await expect(waitPromise).rejects.toThrow('Session closed');
    expect(session.sendCommand.findAllInvocations('Runtime.evaluate')).toHaveLength(2);
  });

  it('should dispose ExecutionContext listeners on resolve and cancel', async () => {
    session.sendCommand
      .mockResponse('Runtime.evaluate', {result: {value: 2000}});

    await wait.waitForCPUIdle(session, 1000).promise;
    expect(session.off).toHaveBeenCalledWith('Page.frameNavigated', expect.any(Function));
    expect(session.off).toHaveBeenCalledWith(
      'Runtime.executionContextDestroyed',
      expect.any(Function)
    );

    const cancelSession = createMockSession();
    cancelSession.sendCommand
      .mockResponse('Page.enable')
      .mockResponse('Runtime.enable')
      .mockResponse('Page.getFrameTree', {frameTree: {frame: {id: 'frame-1'}}})
      .mockResponse('Page.createIsolatedWorld', {executionContextId: 1})
      .mockResponse('Runtime.evaluate', {result: {value: 100}});

    const {promise, cancel} = wait.waitForCPUIdle(cancelSession, 1000);
    const waitPromise = makePromiseInspectable(promise);
    await flushAllTimersAndMicrotasks(50);
    cancel();
    await expect(waitPromise).rejects.toThrow('Wait for CPU idle canceled');
    expect(cancelSession.off).toHaveBeenCalledWith('Page.frameNavigated', expect.any(Function));
  });

  it('should recreate isolated world after navigation clears context', async () => {
    session.sendCommand
      .mockResponse('Runtime.evaluate', {result: {value: 100}})
      // New isolated world created after main-frame navigation.
      .mockResponse('Page.enable')
      .mockResponse('Runtime.enable')
      .mockResponse('Page.getFrameTree', {frameTree: {frame: {id: 'frame-1'}}})
      .mockResponse('Page.createIsolatedWorld', {executionContextId: 2})
      .mockResponse('Runtime.evaluate', {result: {value: 1200}});

    const waitPromise = makePromiseInspectable(wait.waitForCPUIdle(session, 1000).promise);
    await flushAllTimersAndMicrotasks(50);
    expect(waitPromise).not.toBeDone();

    const frameNavListener = session.on.findListener('Page.frameNavigated');
    // Navigation clears context so next check runs in a fresh isolated world.
    frameNavListener({frame: {id: 'frame-1'}});

    timers.advanceTimersByTime(950);
    await flushAllTimersAndMicrotasks();
    expect(waitPromise).toBeDone('Did not resolve after recreating context');
    await waitPromise;

    const evalCalls = session.sendCommand.findAllInvocations('Runtime.evaluate');
    expect(evalCalls).toHaveLength(2);
    expect(evalCalls[0].contextId).toBe(1);
    expect(evalCalls[1].contextId).toBe(2);
  });
});

describe('checkTimeSinceLastLongTaskInPage()', () => {
  before(() => timers.useFakeTimers());
  after(() => timers.dispose());

  let origWindow;
  let origPerformance;
  let now;
  let navEntries;
  let observerCallback;
  let observerCount;
  let observedOpts;
  let bufferedEntries;

  beforeEach(() => {
    origWindow = globalThis.window;
    origPerformance = globalThis.performance;
    now = 5000;
    navEntries = [{responseStart: 200}];
    observerCallback = undefined;
    observerCount = 0;
    observedOpts = undefined;
    bufferedEntries = [];

    class FakePerformanceObserver {
      constructor(callback) {
        observerCallback = callback;
        observerCount++;
      }
      observe(opts) {
        observedOpts = opts;
      }
      takeRecords() {
        return bufferedEntries;
      }
    }

    globalThis.window = /** @type {*} */ ({PerformanceObserver: FakePerformanceObserver});
    globalThis.performance = /** @type {*} */ ({
      now: () => now,
      getEntriesByType: type => (type === 'navigation' ? navEntries : []),
    });
  });

  afterEach(() => {
    globalThis.window = origWindow;
    globalThis.performance = origPerformance;
  });

  it('baselines from navigation.responseStart so slow TTFB does not count as idle', async () => {
    now = 5500;
    navEntries = [{responseStart: 4000}];

    const checkPromise = wait.checkTimeSinceLastLongTaskInPage();
    await flushAllTimersAndMicrotasks();

    expect(await checkPromise).toBe(1500);
    expect(observedOpts).toEqual({type: 'longtask', buffered: true});
    expect(observerCount).toBe(1);
  });

  it('accounts for buffered longtask entries and reuses observer on later checks', async () => {
    now = 3500;
    navEntries = [{responseStart: 100}];
    bufferedEntries = [{entryType: 'longtask', startTime: 2000, duration: 200}];

    const firstCheck = wait.checkTimeSinceLastLongTaskInPage();
    await flushAllTimersAndMicrotasks();
    expect(await firstCheck).toBe(1300);

    now = 4500;
    const secondCheck = wait.checkTimeSinceLastLongTaskInPage();
    await flushAllTimersAndMicrotasks();
    expect(await secondCheck).toBe(2300);
    expect(observerCount).toBe(1);
  });

  it('requires a full quiet window from registration if the longtask buffer is full', async () => {
    now = 3500;
    navEntries = [{responseStart: 100}];
    bufferedEntries = Array.from({length: 200}, (_, i) => ({startTime: 200 + i, duration: 50}));

    const checkPromise = wait.checkTimeSinceLastLongTaskInPage();
    await flushAllTimersAndMicrotasks();

    expect(await checkPromise).toBe(0);
  });

  it('returns 0 if a longtask arrives during the 150ms double-check window', async () => {
    now = 5000;
    navEntries = [{responseStart: 100}];

    const checkPromise = wait.checkTimeSinceLastLongTaskInPage();
    observerCallback({getEntries: () => [{startTime: 4950, duration: 40}]});

    await flushAllTimersAndMicrotasks();
    expect(await checkPromise).toBe(0);
  });
});

describe('waitForFullyLoaded() continuous critical network idle', () => {
  before(() => timers.useFakeTimers());
  after(() => timers.dispose());

  async function flushMicrotasks() {
    for (let i = 0; i < 25; i++) {
      await Promise.resolve();
    }
  }

  /** @param {boolean} initialCriticalIdle */
  function createFakeNetworkMonitor(initialCriticalIdle = true) {
    const emitter = new EventEmitter();
    let criticalIdle = initialCriticalIdle;
    return Object.assign(emitter, {
      getInflightRequests: fnAny().mockReturnValue([]),
      is2Idle: () => true,
      isCriticalIdle: () => criticalIdle,
      setCriticalIdle(/** @type {boolean} */ value) {
        criticalIdle = value;
        emitter.emit(value ? 'network-critical-idle' : 'network-critical-busy');
      },
    });
  }

  /**
   * @param {ReturnType<typeof createMockSession>} session
   * @param {ReturnType<typeof createFakeNetworkMonitor>} networkMonitor
   * @param {Partial<import('../../../gather/driver/wait-for-condition.js').WaitOptions>} [extra]
   * @param {AbortSignal} [signal]
   */
  function startWait(session, networkMonitor, extra = {}, signal = undefined) {
    const waitForLoadEvent = createMockWaitForFn();
    const waitForNetworkIdle = createMockWaitForFn();
    const waitForCPUIdle = createMockWaitForFn();
    const loadPromise = makePromiseInspectable(wait.waitForFullyLoaded(
      session.asSession(),
      /** @type {any} */ (networkMonitor),
      {
        pauseAfterFcpMs: 0,
        pauseAfterLoadMs: 0,
        networkQuietThresholdMs: 5250,
        criticalNetworkQuietThresholdMs: 1000,
        cpuQuietThresholdMs: 5250,
        maxWaitForLoadedMs: 45000,
        maxWaitForFcpMs: undefined,
        _waitForTestOverrides: {
          waitForFcp: createMockWaitForFn(),
          waitForLoadEvent,
          waitForNetworkIdle,
          waitForCPUIdle,
        },
        ...extra,
      },
      signal
    ));
    return {loadPromise, waitForLoadEvent, waitForNetworkIdle, waitForCPUIdle};
  }

  it('resolves immediately when critical idle already exceeded 1000ms', async () => {
    const session = createMockSession();
    const networkMonitor = createFakeNetworkMonitor(true);
    const {loadPromise, waitForLoadEvent, waitForNetworkIdle, waitForCPUIdle} =
      startWait(session, networkMonitor);

    timers.advanceTimersByTime(5250);
    waitForLoadEvent.mockResolve();
    waitForNetworkIdle.mockResolve();
    await flushMicrotasks();

    expect(waitForCPUIdle).toHaveBeenCalledTimes(1);
    waitForCPUIdle.mockResolve();
    await flushMicrotasks();
    expect(loadPromise).toBeDone();
    expect(await loadPromise).toMatchObject({timedOut: false});
  });

  it('waits for delayed critical request after 1000ms (no early latch)', async () => {
    const session = createMockSession();
    const networkMonitor = createFakeNetworkMonitor(true);
    const {loadPromise, waitForLoadEvent, waitForNetworkIdle, waitForCPUIdle} =
      startWait(session, networkMonitor);

    timers.advanceTimersByTime(1500);
    networkMonitor.setCriticalIdle(false);

    timers.advanceTimersByTime(3750);
    waitForLoadEvent.mockResolve();
    waitForNetworkIdle.mockResolve();
    await flushMicrotasks();
    expect(waitForCPUIdle).not.toHaveBeenCalled();

    networkMonitor.setCriticalIdle(true);
    timers.advanceTimersByTime(900);
    await flushMicrotasks();
    expect(waitForCPUIdle).not.toHaveBeenCalled();

    timers.advanceTimersByTime(150);
    await flushMicrotasks();
    expect(waitForCPUIdle).toHaveBeenCalledTimes(1);

    waitForCPUIdle.mockResolve();
    await flushMicrotasks();
    expect(loadPromise).toBeDone();
  });

  it('settles 1000ms after a periodic critical beacon instead of waiting 5250ms', async () => {
    const session = createMockSession();
    const networkMonitor = createFakeNetworkMonitor(true);
    const {loadPromise, waitForLoadEvent, waitForNetworkIdle, waitForCPUIdle} =
      startWait(session, networkMonitor);

    timers.advanceTimersByTime(4800);
    networkMonitor.setCriticalIdle(false);
    timers.advanceTimersByTime(200);
    networkMonitor.setCriticalIdle(true);
    timers.advanceTimersByTime(250);
    waitForLoadEvent.mockResolve();
    waitForNetworkIdle.mockResolve();
    await flushMicrotasks();
    expect(waitForCPUIdle).not.toHaveBeenCalled();

    // Repeated idle emissions from non-critical requests do not reset the countdown.
    networkMonitor.setCriticalIdle(true);
    timers.advanceTimersByTime(700);
    await flushMicrotasks();
    expect(waitForCPUIdle).not.toHaveBeenCalled();

    timers.advanceTimersByTime(100);
    await flushMicrotasks();
    expect(waitForCPUIdle).toHaveBeenCalledTimes(1);

    waitForCPUIdle.mockResolve();
    await flushMicrotasks();
    expect(loadPromise).toBeDone();
  });

  it('resets to full threshold if critical traffic resumes during quiet window', async () => {
    const session = createMockSession();
    const networkMonitor = createFakeNetworkMonitor(true);
    const {loadPromise, waitForLoadEvent, waitForNetworkIdle, waitForCPUIdle} =
      startWait(session, networkMonitor);

    timers.advanceTimersByTime(4800);
    networkMonitor.setCriticalIdle(false);
    timers.advanceTimersByTime(200);
    networkMonitor.setCriticalIdle(true);
    timers.advanceTimersByTime(400);
    waitForLoadEvent.mockResolve();
    waitForNetworkIdle.mockResolve();
    await flushMicrotasks();
    expect(waitForCPUIdle).not.toHaveBeenCalled();

    // 600ms remaining; another critical request arrives after 300ms.
    timers.advanceTimersByTime(300);
    networkMonitor.setCriticalIdle(false);
    timers.advanceTimersByTime(200);
    networkMonitor.setCriticalIdle(true);

    // Must wait the full 1000ms again, not the old 600ms remaining.
    timers.advanceTimersByTime(950);
    await flushMicrotasks();
    expect(waitForCPUIdle).not.toHaveBeenCalled();

    timers.advanceTimersByTime(100);
    await flushMicrotasks();
    expect(waitForCPUIdle).toHaveBeenCalledTimes(1);

    waitForCPUIdle.mockResolve();
    await flushMicrotasks();
    expect(loadPromise).toBeDone();
  });

  it('cleans up listeners and skips waitForCPUIdle on abort/timeout', async () => {
    const session = createMockSession();
    const networkMonitor = createFakeNetworkMonitor(false);
    const controller = new AbortController();
    const {loadPromise, waitForLoadEvent, waitForNetworkIdle, waitForCPUIdle} =
      startWait(session, networkMonitor, {}, controller.signal);

    waitForLoadEvent.mockResolve();
    waitForNetworkIdle.mockResolve();
    await flushMicrotasks();

    // Abort while awaiting continuousCriticalWaiter.waitForQuiet().
    controller.abort();
    await flushMicrotasks();
    expect(loadPromise).toBeDone();
    expect(await loadPromise).toMatchObject({timedOut: false});
    expect(waitForCPUIdle).not.toHaveBeenCalled();
    expect(networkMonitor.listenerCount('network-critical-idle')).toBe(0);
    expect(networkMonitor.listenerCount('network-critical-busy')).toBe(0);
  });

  it('passes criticalNetworkQuietThresholdMs when >= networkQuietThresholdMs', async () => {
    const session = createMockSession();
    const networkMonitor = createFakeNetworkMonitor(true);
    const waitForLoadEvent = createMockWaitForFn();
    const waitForNetworkIdle = createMockMultipleInvocationWaitForFn();
    const waitForCPUIdle = createMockWaitForFn();

    const loadPromise = makePromiseInspectable(wait.waitForFullyLoaded(
      session.asSession(),
      /** @type {any} */ (networkMonitor),
      {
        pauseAfterFcpMs: 0,
        pauseAfterLoadMs: 0,
        networkQuietThresholdMs: 1000,
        criticalNetworkQuietThresholdMs: 2500,
        cpuQuietThresholdMs: 0,
        maxWaitForLoadedMs: 10000,
        maxWaitForFcpMs: undefined,
        _waitForTestOverrides: {
          waitForFcp: createMockWaitForFn(),
          waitForLoadEvent,
          waitForNetworkIdle,
          waitForCPUIdle,
        },
      }
    ));

    expect(waitForNetworkIdle.waitForCalls).toHaveLength(2);
    expect(waitForNetworkIdle.waitForCalls[0].arguments[2].networkQuietThresholdMs).toBe(1000);
    expect(waitForNetworkIdle.waitForCalls[1].arguments[2].networkQuietThresholdMs).toBe(2500);

    waitForLoadEvent.mockResolve();
    waitForNetworkIdle.waitForCalls[0].mockResolve();
    waitForNetworkIdle.waitForCalls[1].mockResolve();
    waitForCPUIdle.mockResolve();
    await flushMicrotasks();
    expect(loadPromise).toBeDone();
  });
});

describe('throwIfPageHung()', () => {
  let session;

  beforeEach(() => {
    session = createMockSession();
  });

  it('resolves without killing JS when Runtime.evaluate ping succeeds', async () => {
    session.sendCommand.mockResponse('Runtime.evaluate', {
      result: {type: 'string', value: 'ping'},
    });

    await wait.throwIfPageHung(session.asSession());
    expect(session.setNextProtocolTimeout).toHaveBeenCalledWith(1000);
    expect(session.sendCommand.findInvocation('Runtime.evaluate')).toEqual({
      expression: '"ping"',
      returnByValue: true,
    });
    expect(session.sendCommand).not.toHaveBeenCalledWith(
      'Emulation.setScriptExecutionDisabled',
      expect.anything()
    );
    expect(session.sendCommand).not.toHaveBeenCalledWith('Runtime.terminateExecution');
  });

  it('kills JS and throws PAGE_HUNG with cause when Runtime.evaluate ping times out', async () => {
    const cause = new Error('original timeout');
    session.sendCommand.mockResponse('Runtime.evaluate', () =>
      Promise.reject(new LighthouseError(LighthouseError.errors.PROTOCOL_TIMEOUT, {
        protocolMethod: 'Runtime.evaluate',
      }))
    );
    session.sendCommand.mockResponse('Emulation.setScriptExecutionDisabled');
    session.sendCommand.mockResponse('Runtime.terminateExecution');

    await expect(wait.throwIfPageHung(session.asSession(), {cause})).rejects.toMatchObject({
      code: 'PAGE_HUNG',
      cause,
    });
    expect(session.sendCommand.findInvocation('Emulation.setScriptExecutionDisabled')).toEqual({
      value: true,
    });
    expect(session.sendCommand).toHaveBeenCalledWith('Runtime.terminateExecution');
  });

  it('rethrows TARGET_CRASHED when Runtime.evaluate rejects with TARGET_CRASHED', async () => {
    const crashError = new LighthouseError(LighthouseError.errors.TARGET_CRASHED);
    session.sendCommand.mockResponse('Runtime.evaluate', () => Promise.reject(crashError));

    await expect(wait.throwIfPageHung(session.asSession())).rejects.toBe(crashError);
  });

  it('rethrows TARGET_CRASHED when onCrashPromise rejected after PROTOCOL_TIMEOUT', async () => {
    const crashError = new LighthouseError(LighthouseError.errors.TARGET_CRASHED);
    session.onCrashPromise.mockReturnValue(Promise.reject(crashError));
    session.sendCommand.mockResponse('Runtime.evaluate', () =>
      Promise.reject(new LighthouseError(LighthouseError.errors.PROTOCOL_TIMEOUT, {
        protocolMethod: 'Runtime.evaluate',
      }))
    );

    await expect(wait.throwIfPageHung(session.asSession())).rejects.toBe(crashError);
  });
});
