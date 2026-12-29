/**
 * @license
 * Copyright 2020 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/* global window */

import log from '../../lib/lighthouse-logger.js';
import {LighthouseError} from '../../lib/lh-error.js';
import {ExecutionContext} from './execution-context.js';

/** @typedef {InstanceType<typeof import('./network-monitor.js')['NetworkMonitor']>} NetworkMonitor */
/** @typedef {import('./network-monitor.js').NetworkMonitorEvent} NetworkMonitorEvent */

/**
 * @template [T=void]
 * @typedef CancellableWait
 * @prop {Promise<T>} promise
 * @prop {() => void} cancel
 */

/**
 * @typedef WaitOptions
 * @prop {number} pauseAfterFcpMs
 * @prop {number} pauseAfterLoadMs
 * @prop {number} networkQuietThresholdMs
 * @prop {number} [criticalNetworkQuietThresholdMs]
 * @prop {number} cpuQuietThresholdMs
 * @prop {number} maxWaitForLoadedMs
 * @prop {number|undefined} maxWaitForFcpMs
 * @prop {{waitForFcp: typeof waitForFcp, waitForLoadEvent: typeof waitForLoadEvent, waitForNetworkIdle: typeof waitForNetworkIdle, waitForCPUIdle: typeof waitForCPUIdle}} [_waitForTestOverrides]
 */

/**
 * Returns a promise that resolves immediately.
 * Used for placeholder conditions that we don't want to start waiting for just yet, but still want
 * to satisfy the same interface.
 * @return {CancellableWait<void>}
 */
function waitForNothing() {
  return {promise: Promise.resolve(), cancel() {}};
}

/**
 * Returns a promise that resolve when a frame has been navigated.
 * Used for detecting that our about:blank reset has been completed.
 * @param {LH.Gatherer.ProtocolSession} session
 * @return {CancellableWait<LH.Crdp.Page.FrameNavigatedEvent>}
 */
function waitForFrameNavigated(session) {
  /** @type {(() => void)} */
  let cancel = () => {
    throw new Error('waitForFrameNavigated.cancel() called before it was defined');
  };

  /** @type {Promise<LH.Crdp.Page.FrameNavigatedEvent>} */
  const promise = new Promise((resolve, reject) => {
    session.once('Page.frameNavigated', resolve);
    cancel = () => {
      session.off('Page.frameNavigated', resolve);
      reject(new Error('Wait for navigated cancelled'));
    };
  });

  return {promise, cancel};
}

/**
 * Returns a promise that resolve when a frame has a FCP.
 * @param {LH.Gatherer.ProtocolSession} session
 * @param {number} pauseAfterFcpMs
 * @param {number} maxWaitForFcpMs
 * @return {CancellableWait}
 */
function waitForFcp(session, pauseAfterFcpMs, maxWaitForFcpMs) {
  /** @type {(() => void)} */
  let cancel = () => {
    throw new Error('waitForFcp.cancel() called before it was defined');
  };

  /** @type {Promise<void>} */
  const promise = new Promise((resolve, reject) => {
    const maxWaitTimeout = setTimeout(() => {
      reject(new LighthouseError(LighthouseError.errors.NO_FCP));
    }, maxWaitForFcpMs);
    /** @type {NodeJS.Timeout|undefined} */
    let loadTimeout;

    /** @param {LH.Crdp.Page.LifecycleEventEvent} e */
    const lifecycleListener = e => {
      if (e.name === 'firstContentfulPaint') {
        loadTimeout = setTimeout(() => {
          resolve();
          cancel();
        }, pauseAfterFcpMs);
      }
    };

    session.on('Page.lifecycleEvent', lifecycleListener);

    let canceled = false;
    cancel = () => {
      if (canceled) return;
      canceled = true;
      session.off('Page.lifecycleEvent', lifecycleListener);
      maxWaitTimeout && clearTimeout(maxWaitTimeout);
      loadTimeout && clearTimeout(loadTimeout);
      reject(new Error('Wait for FCP canceled'));
    };
  });

  return {
    promise,
    cancel,
  };
}

/**
 * Creates a verbose logging listener for network idle debugging.
 * @param {NetworkMonitor} networkMonitor
 * @param {() => boolean} getHasDCLFired
 * @return {() => void}
 */
function createNetworkIdleStatusLogger(networkMonitor, getHasDCLFired) {
  return () => {
    if (!getHasDCLFired()) {
      log.verbose('waitFor', 'Waiting on DomContentLoaded');
      return;
    }

    const inflightRecords = networkMonitor.getInflightRequests();
    // If there are more than 20 inflight requests, load is still in full swing.
    // Wait until it calms down a bit to be a little less spammy.
    if (log.isVerbose() && inflightRecords.length < 20 && inflightRecords.length > 0) {
      log.verbose('waitFor', `=== Waiting on ${inflightRecords.length} requests to finish`);
      for (const record of inflightRecords) {
        log.verbose('waitFor', `Waiting on ${record.url.slice(0, 120)} to finish`);
      }
    }
  };
}

/**
 * Returns a promise that resolves when the network has been idle (after DCL) for
 * `networkQuietThresholdMs` ms and a method to cancel internal network listeners/timeout.
 * @param {LH.Gatherer.ProtocolSession} session
 * @param {NetworkMonitor} networkMonitor
 * @param {{networkQuietThresholdMs: number, busyEvent: NetworkMonitorEvent, idleEvent: NetworkMonitorEvent, isIdle(recorder: NetworkMonitor): boolean, pretendDCLAlreadyFired?: boolean}} networkQuietOptions
 * @return {CancellableWait}
 */
function waitForNetworkIdle(session, networkMonitor, networkQuietOptions) {
  let hasDCLFired = false;
  /** @type {NodeJS.Timeout|undefined} */
  let idleTimeout;
  /** @type {(() => void)} */
  let cancel = () => {
    throw new Error('waitForNetworkIdle.cancel() called before it was defined');
  };

  const {networkQuietThresholdMs, busyEvent, idleEvent, isIdle} = networkQuietOptions;

  /** @type {Promise<void>} */
  const promise = new Promise((resolve, reject) => {
    const onIdle = () => {
      networkMonitor.once(busyEvent, onBusy);
      idleTimeout = setTimeout(() => {
        cancel();
        resolve();
      }, networkQuietThresholdMs);
    };

    const onBusy = () => {
      networkMonitor.once(idleEvent, onIdle);
      idleTimeout && clearTimeout(idleTimeout);
    };

    const domContentLoadedListener = () => {
      hasDCLFired = true;
      if (isIdle(networkMonitor)) {
        onIdle();
      } else {
        onBusy();
      }
    };

    // We frequently need to debug why LH is still waiting for the page.
    // This listener is added to all network events to verbosely log what URLs we're waiting on.
    const logStatus = createNetworkIdleStatusLogger(networkMonitor, () => hasDCLFired);

    networkMonitor.on('requeststarted', logStatus);
    networkMonitor.on('requestfinished', logStatus);
    networkMonitor.on(busyEvent, logStatus);

    if (!networkQuietOptions.pretendDCLAlreadyFired) {
      session.once('Page.domContentEventFired', domContentLoadedListener);
    } else {
      domContentLoadedListener();
    }

    let canceled = false;
    cancel = () => {
      if (canceled) return;
      canceled = true;
      if (idleTimeout) clearTimeout(idleTimeout);
      if (!networkQuietOptions.pretendDCLAlreadyFired) {
        session.off('Page.domContentEventFired', domContentLoadedListener);
      }
      networkMonitor.removeListener(busyEvent, onBusy);
      networkMonitor.removeListener(idleEvent, onIdle);
      networkMonitor.removeListener('requeststarted', logStatus);
      networkMonitor.removeListener('requestfinished', logStatus);
      networkMonitor.removeListener(busyEvent, logStatus);
    };
  });

  return {
    promise,
    cancel,
  };
}

/**
 * Continuously tracks network idle state (unlike `waitForNetworkIdle`, which latches the first
 * quiet window permanently). `waitForQuiet()` resolves once the network has remained continuously
 * idle for `networkQuietThresholdMs` (immediately if already satisfied).
 *
 * Callers are expected to await DCL (e.g. via `resolveOnNetworkIdle` with a longer threshold)
 * before calling `waitForQuiet()`.
 * @param {NetworkMonitor} networkMonitor
 * @param {{networkQuietThresholdMs: number, busyEvent: NetworkMonitorEvent, idleEvent: NetworkMonitorEvent, isIdle(recorder: NetworkMonitor): boolean}} networkQuietOptions
 * @return {{waitForQuiet: () => Promise<void>, cancel: () => void}}
 */
function createContinuousNetworkIdleWaiter(networkMonitor, networkQuietOptions) {
  const {networkQuietThresholdMs, busyEvent, idleEvent, isIdle} = networkQuietOptions;

  /** @type {number|null} */
  let idleSince = isIdle(networkMonitor) ? performance.now() : null;
  /** @type {NodeJS.Timeout|undefined} */
  let idleTimeout;
  /** @type {(() => void)|null} */
  let resolveWait = null;
  /** @type {((err: Error) => void)|null} */
  let rejectWait = null;
  let canceled = false;

  /** @param {number} delayMs */
  const scheduleResolve = delayMs => {
    clearTimeout(idleTimeout);
    idleTimeout = setTimeout(() => {
      const resolve = resolveWait;
      resolveWait = null;
      rejectWait = null;
      cancel();
      resolve?.();
    }, Math.max(0, delayMs));
  };

  const onIdle = () => {
    if (canceled || idleSince !== null) return;
    idleSince = performance.now();
    if (resolveWait) scheduleResolve(networkQuietThresholdMs);
  };

  const onBusy = () => {
    if (canceled) return;
    idleSince = null;
    clearTimeout(idleTimeout);
    idleTimeout = undefined;
  };

  const logStatus = createNetworkIdleStatusLogger(networkMonitor, () => true);

  networkMonitor.on(idleEvent, onIdle);
  networkMonitor.on(busyEvent, onBusy);

  const cancel = () => {
    if (canceled) return;
    canceled = true;
    clearTimeout(idleTimeout);
    idleTimeout = undefined;
    networkMonitor.removeListener(idleEvent, onIdle);
    networkMonitor.removeListener(busyEvent, onBusy);
    networkMonitor.removeListener('requeststarted', logStatus);
    networkMonitor.removeListener('requestfinished', logStatus);
    networkMonitor.removeListener(busyEvent, logStatus);
    const reject = rejectWait;
    resolveWait = null;
    rejectWait = null;
    reject?.(new Error('Wait for network idle canceled'));
  };

  const waitForQuiet = () => {
    if (canceled) return Promise.reject(new Error('Wait for network idle canceled'));

    const remainingMs = idleSince === null ?
      networkQuietThresholdMs :
      networkQuietThresholdMs - (performance.now() - idleSince);
    if (idleSince !== null && remainingMs <= 0) {
      cancel();
      return Promise.resolve();
    }

    networkMonitor.on('requeststarted', logStatus);
    networkMonitor.on('requestfinished', logStatus);
    networkMonitor.on(busyEvent, logStatus);

    return new Promise((resolve, reject) => {
      resolveWait = () => resolve(undefined);
      rejectWait = reject;
      if (idleSince !== null) scheduleResolve(remainingMs);
    });
  };

  return {waitForQuiet, cancel};
}

/**
 * Resolves when there have been no long tasks for at least waitForCPUQuiet ms.
 * @param {LH.Gatherer.ProtocolSession} session
 * @param {number} waitForCPUQuiet
 * @return {CancellableWait}
 */
function waitForCPUIdle(session, waitForCPUQuiet) {
  if (!waitForCPUQuiet) {
    return {
      promise: Promise.resolve(),
      cancel: () => undefined,
    };
  }

  const executionContext = new ExecutionContext(session);
  /** @type {NodeJS.Timeout|undefined} */
  let lastTimeout;
  let done = false;
  /** @type {() => void} */
  let cancel = () => {};

  /** @type {Promise<void>} */
  const promise = new Promise((resolve, reject) => {
    /** @param {Error} [err] */
    const finish = err => {
      if (done) return;
      done = true;
      clearTimeout(lastTimeout);
      executionContext.dispose();
      if (err) reject(err);
      else resolve();
    };

    const checkForQuiet = async () => {
      const timeSinceLongTask = await executionContext.evaluate(
        checkTimeSinceLastLongTaskInPage, {args: [], useIsolation: true});
      if (done || !Number.isFinite(timeSinceLongTask)) return;

      log.verbose('waitFor', `CPU has been idle for ${timeSinceLongTask} ms`);
      if (timeSinceLongTask >= waitForCPUQuiet) return finish();

      const timeToWait = waitForCPUQuiet - timeSinceLongTask;
      lastTimeout = setTimeout(() => checkForQuiet().catch(finish), timeToWait);
    };

    checkForQuiet().catch(finish);
    cancel = () => finish(new Error('Wait for CPU idle canceled'));
  });

  return {
    promise,
    cancel,
  };
}

/**
 * This function is executed in the page itself.
 *
 * Used by `waitForCPUIdle` and executed in an isolated context of the page, registers a
 * `PerformanceObserver` on first run (using Chrome's buffered `longtask` entries) and returns
 * the time since the last long task.
 * @return {Promise<number>}
 */
function checkTimeSinceLastLongTaskInPage() {
  if (window.____lastLongTask === undefined) {
    // Baseline from responseStart (rather than 0) so slow TTFB before any HTML arrives
    // does not count toward CPU quiet time.
    const navEntry = /** @type {PerformanceNavigationTiming|undefined} */ (
      performance.getEntriesByType('navigation')[0]
    );
    // Avoid `??` / `?.` in page-evaluated functions so we don't trip document UseCounters.
    window.____lastLongTask = (navEntry && navEntry.responseStart) || 0;

    /** @param {PerformanceEntryList} entries */
    const onEntries = entries => {
      for (const entry of entries) {
        window.____lastLongTask =
          Math.max(window.____lastLongTask || 0, entry.startTime + entry.duration);
      }
    };
    const observer = new window.PerformanceObserver(list => onEntries(list.getEntries()));
    observer.observe({type: 'longtask', buffered: true});

    // `observe()` synchronously copies buffered entries into the observer's buffer, so drain
    // them now rather than waiting for the async observer callback.
    const bufferedEntries = observer.takeRecords();
    onEntries(bufferedEntries);

    // The longtask buffer holds at most 200 entries. If it's full, later long tasks may have
    // been dropped, so conservatively require a full quiet window from now.
    if (bufferedEntries.length >= 200) window.____lastLongTask = performance.now();
  }

  // This function attempts to return the time since the last long task occurred.
  // `PerformanceObserver`s don't always immediately fire though, so we check twice with some time in
  // between to make sure nothing has happened very recently.

  // Chrome 88 introduced heavy throttling of timers which means our `setTimeout` will be executed
  // at some point farish (several hundred ms) into the future and the time at which it executes isn't
  // a reliable indicator of long task existence, instead we check if any information has changed.
  // See https://developer.chrome.com/blog/timer-throttling-in-chrome-88/
  return new Promise(resolve => {
    const firstAttemptTs = performance.now();
    const firstAttemptLastLongTaskTs = window.____lastLongTask || 0;

    setTimeout(() => {
      // We can't be sure a long task hasn't occurred since our first attempt, but if the `____lastLongTask`
      // value is the same (i.e. the perf observer didn't have any new information), we can be pretty
      // confident that the long task info was accurate *at the time of our first attempt*.
      const secondAttemptLastLongTaskTs = window.____lastLongTask || 0;
      const timeSinceLongTask =
        firstAttemptLastLongTaskTs === secondAttemptLastLongTaskTs
          ? // The time of the last long task hasn't changed, the information from our first attempt is accurate.
            firstAttemptTs - firstAttemptLastLongTaskTs
          : // The time of the last long task *did* change, we can't really trust the information we have.
            0;
      resolve(timeSinceLongTask);
    }, 150);
  });
}

/**
 * Return a promise that resolves `pauseAfterLoadMs` after the load event
 * fires and a method to cancel internal listeners and timeout.
 * @param {LH.Gatherer.ProtocolSession} session
 * @param {number} pauseAfterLoadMs
 * @return {CancellableWait}
 */
function waitForLoadEvent(session, pauseAfterLoadMs) {
  /** @type {(() => void)} */
  let cancel = () => {
    throw new Error('waitForLoadEvent.cancel() called before it was defined');
  };

  const promise = new Promise((resolve, reject) => {
    /** @type {NodeJS.Timeout|undefined} */
    let loadTimeout;
    const loadListener = function() {
      loadTimeout = setTimeout(resolve, pauseAfterLoadMs);
    };
    session.once('Page.loadEventFired', loadListener);

    let canceled = false;
    cancel = () => {
      if (canceled) return;
      canceled = true;
      session.off('Page.loadEventFired', loadListener);
      loadTimeout && clearTimeout(loadTimeout);
    };
  });

  return {
    promise,
    cancel,
  };
}

/**
 * Returns whether the page appears to be hung.
 * @param {LH.Gatherer.ProtocolSession} session
 * @return {Promise<boolean>}
 */
async function isPageHung(session) {
  try {
    session.setNextProtocolTimeout(1000);
    await session.sendCommand('Runtime.evaluate', {
      expression: '"ping"',
      returnByValue: true,
    });

    return false;
  } catch (err) {
    // If the session has crashed, we want to rethrow that error instead of assuming it's a hang.
    // session.sendCommand normally handles this, but if PROTOCOL_TIMEOUT wins the race,
    // we might have missed the TARGET_CRASHED error.
    try {
      // Check if it's already crashed.
      await Promise.race([session.onCrashPromise(), Promise.resolve()]);
    } catch (crashErr) {
      if (crashErr.code === 'TARGET_CRASHED') throw crashErr;
    }

    if (err.code === 'TARGET_CRASHED') throw err;
    return true;
  }
}

/**
 * Checks whether the page appears to be hung; if so, disables script execution,
 * terminates active JS execution, and throws `PAGE_HUNG`.
 * Also rethrows `TARGET_CRASHED` if the session has crashed.
 * @param {LH.Gatherer.ProtocolSession} session
 * @param {unknown} [cause] The error that prompted the hang check, if any.
 */
async function throwIfPageHung(session, cause) {
  if (!(await isPageHung(session))) return;

  log.warn('PageHung', 'Page appears to be hung, killing JavaScript...');
  // We don't await these, as we want to exit with PAGE_HUNG.
  void session.sendCommandAndIgnore('Emulation.setScriptExecutionDisabled', {value: true});
  void session.sendCommandAndIgnore('Runtime.terminateExecution');
  const options = cause === undefined ? undefined : {cause};
  throw new LighthouseError(LighthouseError.errors.PAGE_HUNG, undefined, options);
}

/** @type {Required<WaitOptions>['_waitForTestOverrides']} */
const DEFAULT_WAIT_FUNCTIONS = {waitForFcp, waitForLoadEvent, waitForCPUIdle, waitForNetworkIdle};

/**
 * Returns a promise that resolves when:
 * - All of the following conditions have been met:
 *    - page has no security issues
 *    - pauseAfterLoadMs milliseconds have passed since the load event.
 *    - networkQuietThresholdMs milliseconds have passed since the last network request that exceeded
 *      2 inflight requests (network-2-quiet has been reached).
 *    - cpuQuietThresholdMs have passed since the last long task after network-2-quiet.
 * - maxWaitForLoadedMs milliseconds have passed.
 * See https://github.com/GoogleChrome/lighthouse/issues/627 for more.
 * @param {LH.Gatherer.ProtocolSession} session
 * @param {NetworkMonitor} networkMonitor
 * @param {WaitOptions} options
 * @param {AbortSignal} [signal]
 * @return {Promise<{timedOut: boolean}>}
 */
async function waitForFullyLoaded(session, networkMonitor, options, signal) {
  const {
    pauseAfterFcpMs,
    pauseAfterLoadMs,
    networkQuietThresholdMs,
    criticalNetworkQuietThresholdMs,
    cpuQuietThresholdMs,
    maxWaitForLoadedMs,
    maxWaitForFcpMs,
  } = options;
  const {waitForFcp, waitForLoadEvent, waitForNetworkIdle, waitForCPUIdle} =
    options._waitForTestOverrides || DEFAULT_WAIT_FUNCTIONS;
  /** @type {NodeJS.Timeout|undefined} */
  let maxTimeoutHandle;

  const effectiveCriticalQuietThresholdMs =
    criticalNetworkQuietThresholdMs ?? networkQuietThresholdMs;
  // When critical network quiet is shorter than network-2 quiet (observed throttling), track it
  // continuously instead of latching at DCL + criticalQuiet so delayed critical fetches are still
  // observed before proceeding to waitForCPUIdle.
  const trackCriticalContinuously =
    effectiveCriticalQuietThresholdMs < networkQuietThresholdMs;

  // Listener for FCP. Resolves pauseAfterFcpMs ms after first FCP event.
  const resolveOnFcp = maxWaitForFcpMs ?
    waitForFcp(session, pauseAfterFcpMs, maxWaitForFcpMs) :
    waitForNothing();
  // Listener for onload. Resolves pauseAfterLoadMs ms after load.
  const resolveOnLoadEvent = waitForLoadEvent(session, pauseAfterLoadMs);
  // General network listener. Resolves when the network has been 2-idle for networkQuietThresholdMs.
  const resolveOnNetworkIdle = waitForNetworkIdle(session, networkMonitor, {
    networkQuietThresholdMs,
    busyEvent: 'network-2-busy',
    idleEvent: 'network-2-idle',
    isIdle: recorder => recorder.is2Idle(),
  });
  // Critical network listener. Resolves when 0 critical requests are in flight for the critical
  // quiet threshold (tracked continuously when shorter than networkQuietThresholdMs).
  const resolveOnCriticalNetworkIdle = trackCriticalContinuously ?
    waitForNothing() :
    waitForNetworkIdle(session, networkMonitor, {
      networkQuietThresholdMs: effectiveCriticalQuietThresholdMs,
      busyEvent: 'network-critical-busy',
      idleEvent: 'network-critical-idle',
      isIdle: recorder => recorder.isCriticalIdle(),
    });
  const continuousCriticalWaiter = trackCriticalContinuously ?
    createContinuousNetworkIdleWaiter(networkMonitor, {
      networkQuietThresholdMs: effectiveCriticalQuietThresholdMs,
      busyEvent: 'network-critical-busy',
      idleEvent: 'network-critical-idle',
      isIdle: recorder => recorder.isCriticalIdle(),
    }) :
    null;
  // CPU listener. Resolves when the CPU has been idle for cpuQuietThresholdMs after network idle.
  let resolveOnCPUIdle = waitForNothing();
  let done = false;

  if (log.isVerbose()) {
    resolveOnFcp.promise.then(() => {
      log.verbose('waitFor', 'resolveOnFcp fired');
    }, () => {}); // `loadPromise` handles the rejection (no FCP, or canceled).
    resolveOnLoadEvent.promise.then(() => {
      log.verbose('waitFor', 'resolveOnLoadEvent fired');
    });
    resolveOnNetworkIdle.promise.then(() => {
      log.verbose('waitFor', 'resolveOnNetworkIdle fired');
    });
    if (!trackCriticalContinuously) {
      resolveOnCriticalNetworkIdle.promise.then(() => {
        log.verbose('waitFor', 'resolveOnCriticalNetworkIdle fired');
      });
    }
  }

  // Wait for all initial load promises. Resolves on cleanup function the clears load
  // timeout timer.
  /** @type {Promise<() => Promise<{timedOut: boolean}>>} */
  const loadPromise = Promise.all([
    resolveOnFcp.promise,
    resolveOnLoadEvent.promise,
    resolveOnNetworkIdle.promise,
    resolveOnCriticalNetworkIdle.promise,
  ]).then(async () => {
    if (done) return;
    if (continuousCriticalWaiter) {
      await continuousCriticalWaiter.waitForQuiet();
      log.verbose('waitFor', 'resolveOnCriticalNetworkIdle fired');
      if (done) return;
    }
    resolveOnCPUIdle = waitForCPUIdle(session, cpuQuietThresholdMs);
    return resolveOnCPUIdle.promise;
  }).then(() => {
    /** @return {Promise<{timedOut: boolean}>} */
    const cleanupFn = async function() {
      log.verbose('waitFor', 'loadEventFired and network considered idle');
      return {timedOut: false};
    };

    return cleanupFn;
  }).catch(err => {
    // Throw the error in the cleanupFn so we still cleanup all our handlers.
    return function() {
      throw err;
    };
  });

  // Last resort timeout. Resolves maxWaitForLoadedMs ms from now on
  // cleanup function that removes loadEvent and network idle listeners.
  /** @type {Promise<() => Promise<{timedOut: boolean}>>} */
  const maxTimeoutPromise = new Promise((resolve, reject) => {
    maxTimeoutHandle = setTimeout(resolve, maxWaitForLoadedMs);
  }).then(_ => {
    return async () => {
      log.warn('waitFor', 'Timed out waiting for page load. Checking if page is hung...');
      await throwIfPageHung(session);

      // Log remaining inflight requests if any.
      const inflightRequestUrls = networkMonitor
        .getInflightRequests()
        .map((request) => request.url);
      if (inflightRequestUrls.length > 0) {
        log.warn(
          'waitFor',
          'Remaining inflight requests URLs',
          inflightRequestUrls
        );
      }

      return {timedOut: true};
    };
  });

  /** @type {(event: Event) => void} */
  let onAbort = () => {};
  /** @type {Promise<() => Promise<{timedOut: boolean}>>} */
  const abortPromise = new Promise((resolve) => {
    signal?.throwIfAborted();
    onAbort = () => resolve(async () => ({timedOut: false}));
    signal?.addEventListener('abort', onAbort, {once: true});
  });

  // Wait for load or timeout and run the cleanup function the winner returns.
  const cleanupFn = await Promise.race([
    loadPromise,
    maxTimeoutPromise,
    abortPromise,
  ]);
  done = true;

  signal?.removeEventListener('abort', onAbort);
  maxTimeoutHandle && clearTimeout(maxTimeoutHandle);
  resolveOnFcp.cancel();
  resolveOnLoadEvent.cancel();
  resolveOnNetworkIdle.cancel();
  resolveOnCriticalNetworkIdle.cancel();
  continuousCriticalWaiter?.cancel();
  resolveOnCPUIdle.cancel();

  return cleanupFn();
}

/**
 * @param {LH.Gatherer.Driver} driver
 */
function waitForUserToContinue(driver) {
  function createInPagePromise() {
    let resolve = () => {};
    /** @type {Promise<void>} */
    const promise = new Promise(r => resolve = r);

    // eslint-disable-next-line no-console
    console.log([
      `You have enabled Lighthouse navigation debug mode.`,
      `When you have finished inspecting the page, evaluate "continueLighthouseRun()"`,
      `in the console to continue with the Lighthouse run.`,
    ].join(' '));

    window.continueLighthouseRun = resolve;
    return promise;
  }

  driver.defaultSession.setNextProtocolTimeout(Infinity);
  return driver.executionContext.evaluate(createInPagePromise, {args: [], useIsolation: false});
}

export {
  throwIfPageHung,
  waitForNothing,
  waitForFrameNavigated,
  waitForFcp,
  waitForLoadEvent,
  waitForNetworkIdle,
  waitForCPUIdle,
  waitForFullyLoaded,
  waitForUserToContinue,
  checkTimeSinceLastLongTaskInPage,
};
