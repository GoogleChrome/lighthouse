/**
 * @license
 * Copyright 2021 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import log from '../../lib/lighthouse-logger.js';
import {waitForFullyLoaded, waitForFrameNavigated, waitForUserToContinue} from './wait-for-condition.js';
import * as constants from '../../config/constants.js';
import * as i18n from '../../lib/i18n/i18n.js';
import {LighthouseError} from '../../lib/lh-error.js';
import UrlUtils from '../../lib/url-utils.js';

const UIStrings = {
  /**
   * @description Warning that the web page redirected during testing and that may have affected the load.
   * @example {https://example.com/requested/page} requested
   * @example {https://example.com/final/resolved/page} final
   */
  warningRedirected: 'The page may not be loading as expected because your test URL ' +
  `({requested}) was redirected to {final}. ` +
  'Try testing the second URL directly.',
  /**
   * @description Warning that Lighthouse timed out while waiting for the page to load.
   */
  warningTimeout: 'The page loaded too slowly to finish within the time limit. ' +
  'Results may be incomplete.',
};

const str_ = i18n.createIcuMessageFn(import.meta.url, UIStrings);


// Controls how long to wait after FCP before continuing
const DEFAULT_PAUSE_AFTER_FCP = 0;
// Controls how long to wait after onLoad before continuing
const DEFAULT_PAUSE_AFTER_LOAD = 0;
// Controls how long to wait between network requests before determining the network is quiet
const DEFAULT_NETWORK_QUIET_THRESHOLD = 5000;
// Controls how long to wait between longtasks before determining the CPU is idle, off by default
const DEFAULT_CPU_QUIET_THRESHOLD = 0;
// Controls how long to wait after a user-defined requestor settles before concluding that a
// same-document navigation it triggered will not be followed by a cross-document navigation.
const SOFT_NAVIGATION_GRACE_PERIOD_MS = 3000;

/** @typedef {{waitUntil: Array<'fcp'|'load'|'navigated'>, signal?: AbortSignal, criticalNetworkQuietThresholdMs?: number} & Partial<LH.Config.Settings>} NavigationOptions */

/**
 * @typedef SoftNavigationWatcher
 * @prop {Promise<never>} promise
 * @prop {() => void} requestorSettled
 * @prop {() => void} cancel
 * @prop {() => boolean} isSoftNavigationOnly
 */

/** @param {NavigationOptions} options */
function resolveWaitForFullyLoadedOptions(options) {
  let {
    pauseAfterFcpMs,
    pauseAfterLoadMs,
    networkQuietThresholdMs,
    criticalNetworkQuietThresholdMs,
    cpuQuietThresholdMs,
  } = options;
  let maxWaitMs = options.maxWaitForLoad;
  let maxFCPMs = options.maxWaitForFcp;

  if (typeof pauseAfterFcpMs !== 'number') pauseAfterFcpMs = DEFAULT_PAUSE_AFTER_FCP;
  if (typeof pauseAfterLoadMs !== 'number') pauseAfterLoadMs = DEFAULT_PAUSE_AFTER_LOAD;
  if (typeof networkQuietThresholdMs !== 'number') {
    networkQuietThresholdMs = DEFAULT_NETWORK_QUIET_THRESHOLD;
  }
  if (typeof cpuQuietThresholdMs !== 'number') cpuQuietThresholdMs = DEFAULT_CPU_QUIET_THRESHOLD;
  if (typeof maxWaitMs !== 'number') maxWaitMs = constants.defaultSettings.maxWaitForLoad;
  if (typeof maxFCPMs !== 'number') maxFCPMs = constants.defaultSettings.maxWaitForFcp;

  if (!options.waitUntil.includes('fcp')) maxFCPMs = undefined;

  const isObservedThrottling = Boolean(
    options.throttlingMethod && options.throttlingMethod !== 'simulate'
  );
  if (
    typeof criticalNetworkQuietThresholdMs !== 'number' &&
    isObservedThrottling &&
    networkQuietThresholdMs === constants.nonSimulatedSettingsOverrides.networkQuietThresholdMs
  ) {
    // Observed throttling raises networkQuietThresholdMs to 5250ms for TTI's network-2-idle
    // window, but critical network idle only needs the 1000ms default so periodic High-priority
    // beacons don't reset a 5250ms timer. Leave explicit custom networkQuietThresholdMs values
    // untouched.
    criticalNetworkQuietThresholdMs = constants.defaultSettings.networkQuietThresholdMs;
  }

  return {
    pauseAfterFcpMs,
    pauseAfterLoadMs,
    networkQuietThresholdMs,
    criticalNetworkQuietThresholdMs,
    cpuQuietThresholdMs,
    maxWaitForLoadedMs: maxWaitMs,
    maxWaitForFcpMs: maxFCPMs,
  };
}

/**
 * Watches for a user-defined requestor that only performs a same-document navigation
 * (History API `pushState`/`replaceState` or a fragment change) instead of loading a new document.
 * Navigation mode has no load event or FCP to wait for in that case, so without this check
 * Lighthouse would wait for `maxWaitForFcp`/`maxWaitForLoad` and then fail with a misleading error.
 *
 * The returned promise rejects with `SOFT_NAVIGATION_NOT_SUPPORTED` once `requestorSettled()` has
 * been called, a same-document navigation was observed, and no cross-document main frame
 * navigation followed within a short grace period. It never resolves. `isSoftNavigationOnly()`
 * reports the same condition without the grace period so later failures can be attributed.
 *
 * @param {LH.Gatherer.ProtocolSession} session
 * @return {SoftNavigationWatcher}
 */
function watchForSoftNavigation(session) {
  let sawSoftNavigation = false;
  let sawFullNavigation = false;
  let requestorHasSettled = false;
  let canceled = false;
  /** @type {NodeJS.Timeout|undefined} */
  let graceTimeout;
  /** @type {(err: Error) => void} */
  let reject = () => {};
  /** @type {Promise<never>} */
  const promise = new Promise((_, r) => {
    reject = r;
  });

  const scheduleCheck = () => {
    if (canceled || graceTimeout) return;
    if (!requestorHasSettled || !sawSoftNavigation || sawFullNavigation) return;
    graceTimeout = setTimeout(() => {
      if (canceled || sawFullNavigation) return;
      log.warn('Navigation', 'Requestor only performed a same-document navigation');
      reject(new LighthouseError(LighthouseError.errors.SOFT_NAVIGATION_NOT_SUPPORTED));
    }, SOFT_NAVIGATION_GRACE_PERIOD_MS);
  };

  // Same-document navigations in iframes are counted too. That is acceptable because the error is
  // only raised when no cross-document navigation of the main frame happens either, in which case
  // the navigation would have failed anyway.
  const onNavigatedWithinDocument = () => {
    sawSoftNavigation = true;
    scheduleCheck();
  };
  /** @param {LH.Crdp.Page.FrameNavigatedEvent} event */
  const onFrameNavigated = event => {
    if (event.frame.parentId) return;
    sawFullNavigation = true;
  };

  session.on('Page.navigatedWithinDocument', onNavigatedWithinDocument);
  session.on('Page.frameNavigated', onFrameNavigated);

  return {
    promise,
    requestorSettled() {
      requestorHasSettled = true;
      scheduleCheck();
    },
    cancel() {
      if (canceled) return;
      canceled = true;
      session.off('Page.navigatedWithinDocument', onNavigatedWithinDocument);
      session.off('Page.frameNavigated', onFrameNavigated);
      if (graceTimeout) clearTimeout(graceTimeout);
    },
    isSoftNavigationOnly() {
      return sawSoftNavigation && !sawFullNavigation;
    },
  };
}

/**
 * Navigates to the given URL, assuming that the page is not already on this URL.
 * Resolves on the url of the loaded page, taking into account any redirects.
 * Typical use of this method involves navigating to a neutral page such as `about:blank` in between
 * navigations.
 *
 * @param {LH.Gatherer.Driver} driver
 * @param {LH.NavigationRequestor} requestor
 * @param {NavigationOptions} options
 * @return {Promise<{requestedUrl: string, mainDocumentUrl: string, warnings: Array<LH.IcuMessage>}>}
 */
async function gotoURL(driver, requestor, options) {
  const status = typeof requestor === 'string' ?
    {msg: `Navigating to ${requestor}`, id: 'lh:driver:navigate'} :
    {msg: 'Navigating using a user defined function', id: 'lh:driver:navigate'};
  log.time(status);

  const session = driver.defaultSession;
  const networkMonitor = driver.networkMonitor;

  // Enable the events and network monitor needed to track navigation progress.
  await session.sendCommand('Page.enable');
  await session.sendCommand('Page.setLifecycleEventsEnabled', {enabled: true});

  let waitForNavigationTriggered;
  /** @type {SoftNavigationWatcher|undefined} */
  let softNavigationWatcher;
  if (typeof requestor === 'string') {
    // No timeout needed for Page.navigate. See https://github.com/GoogleChrome/lighthouse/pull/6413
    session.setNextProtocolTimeout(Infinity);
    waitForNavigationTriggered = session.sendCommand('Page.navigate', {url: requestor});
  } else {
    // Attach listeners before invoking the callback so a same-document navigation performed
    // synchronously inside it is observed.
    const watcher = watchForSoftNavigation(session);
    softNavigationWatcher = watcher;
    try {
      waitForNavigationTriggered = Promise.resolve(requestor())
        .finally(() => watcher.requestorSettled());
    } catch (err) {
      watcher.cancel();
      throw err;
    }
  }

  const waitForNavigated = options.waitUntil.includes('navigated');
  const waitForLoad = options.waitUntil.includes('load');
  const waitForFcp = options.waitUntil.includes('fcp');

  /** @type {Array<Promise<{timedOut: boolean}>>} */
  const waitConditionPromises = [];
  /** @type {Array<() => void>} */
  const cleanups = [];

  /** @type {(event: Event) => void} */
  let onAbort = () => {};
  /** @type {Promise<never>} */
  const abortPromise = new Promise((_, reject) => {
    if (!options.signal) return;
    options.signal.throwIfAborted();
    onAbort = () => reject(new Error('Navigation aborted by signal'));
    options.signal.addEventListener('abort', onAbort, {once: true});
  });
  if (options.signal) cleanups.push(() => options.signal?.removeEventListener('abort', onAbort));

  if (waitForNavigated) {
    const {promise, cancel} = waitForFrameNavigated(session);
    cleanups.push(() => cancel());
    waitConditionPromises.push(promise
      .then(() => ({timedOut: false}))
      .catch(() => ({timedOut: false})));
  }

  if (waitForLoad) {
    const waitOptions = resolveWaitForFullyLoadedOptions(options);
    waitConditionPromises.push(
      waitForFullyLoaded(session, networkMonitor, waitOptions, options.signal)
    );
  } else if (waitForFcp) {
    throw new Error('Cannot wait for FCP without waiting for page load');
  }

  const waitConditionsRace = [
    session.onCrashPromise(),
    Promise.all(waitConditionPromises),
  ];
  if (options.signal) waitConditionsRace.push(abortPromise);
  if (softNavigationWatcher) {
    waitConditionsRace.push(softNavigationWatcher.promise);
    cleanups.push(() => softNavigationWatcher?.cancel());
  }

  let waitConditions;
  try {
    waitConditions = await Promise.race(waitConditionsRace);
  } catch (err) {
    // Waiting for FCP/load fails when the requestor only changed the URL within the current
    // document. Report that instead of the misleading `NO_FCP`/`PAGE_HUNG` error.
    if (softNavigationWatcher?.isSoftNavigationOnly() && err instanceof LighthouseError &&
        (err.code === 'NO_FCP' || err.code === 'PAGE_HUNG')) {
      throw new LighthouseError(LighthouseError.errors.SOFT_NAVIGATION_NOT_SUPPORTED);
    }
    throw err;
  } finally {
    for (const cleanup of cleanups) cleanup();
  }
  const timedOut = waitConditions.some(condition => condition.timedOut);
  const navigationUrls = await networkMonitor.getNavigationUrls();

  let requestedUrl = navigationUrls.requestedUrl;
  if (typeof requestor === 'string') {
    if (requestedUrl && !UrlUtils.equalWithExcludedFragments(requestor, requestedUrl)) {
      log.error(
        'Navigation',
        `Provided URL (${requestor}) did not match initial navigation URL (${requestedUrl})`
      );
    }
    requestedUrl = requestor;
  }
  if (!requestedUrl) {
    if (softNavigationWatcher?.isSoftNavigationOnly()) {
      throw new LighthouseError(LighthouseError.errors.SOFT_NAVIGATION_NOT_SUPPORTED);
    }
    throw Error('No navigations detected when running user defined requestor.');
  }

  const mainDocumentUrl = navigationUrls.mainDocumentUrl || requestedUrl;

  // Bring `Page.navigate` errors back into the promise chain. See https://github.com/GoogleChrome/lighthouse/pull/6739.
  await Promise.race(options.signal ?
    [waitForNavigationTriggered, abortPromise] :
    [waitForNavigationTriggered]);

  if (options.debugNavigation) {
    await waitForUserToContinue(driver);
  }

  log.timeEnd(status);
  return {
    requestedUrl,
    mainDocumentUrl,
    warnings: getNavigationWarnings({timedOut, mainDocumentUrl, requestedUrl}),
  };
}

/**
 * @param {{timedOut: boolean, requestedUrl: string, mainDocumentUrl: string; }} navigation
 * @return {Array<LH.IcuMessage>}
 */
function getNavigationWarnings(navigation) {
  const {requestedUrl, mainDocumentUrl} = navigation;
  /** @type {Array<LH.IcuMessage>} */
  const warnings = [];

  if (navigation.timedOut) warnings.push(str_(UIStrings.warningTimeout));

  if (!UrlUtils.equalWithExcludedFragments(requestedUrl, mainDocumentUrl)) {
    warnings.push(str_(UIStrings.warningRedirected, {
      requested: requestedUrl,
      final: mainDocumentUrl,
    }));
  }

  return warnings;
}

export {gotoURL, getNavigationWarnings, resolveWaitForFullyLoadedOptions, UIStrings};
