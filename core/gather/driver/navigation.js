/**
 * @license
 * Copyright 2021 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import log from '../../lib/lighthouse-logger.js';
import {waitForFullyLoaded, waitForFrameNavigated, waitForUserToContinue} from './wait-for-condition.js';
import * as constants from '../../config/constants.js';
import * as i18n from '../../lib/i18n/i18n.js';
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

/** @typedef {{waitUntil: Array<'fcp'|'load'|'navigated'>, signal?: AbortSignal, criticalNetworkQuietThresholdMs?: number} & Partial<LH.Config.Settings>} NavigationOptions */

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

  const waitForNavigated = options.waitUntil.includes('navigated');
  const waitForLoad = options.waitUntil.includes('load');
  const waitForFcp = options.waitUntil.includes('fcp');
  if (waitForFcp && !waitForLoad) {
    throw new Error('Cannot wait for FCP without waiting for page load');
  }

  const session = driver.defaultSession;
  const networkMonitor = driver.networkMonitor;

  // Enable the events and network monitor needed to track navigation progress.
  await session.sendCommand('Page.enable');
  await session.sendCommand('Page.setLifecycleEventsEnabled', {enabled: true});

  let waitForNavigationTriggered;
  if (typeof requestor === 'string') {
    // No timeout needed for Page.navigate. See https://github.com/GoogleChrome/lighthouse/pull/6413
    session.setNextProtocolTimeout(Infinity);
    waitForNavigationTriggered = session.sendCommand('Page.navigate', {url: requestor});
  } else {
    waitForNavigationTriggered = requestor();
  }

  // No navigation is coming if it could not be triggered (e.g. `Page.navigate` rejected the URL),
  // so fail right away rather than once the wait conditions below have timed out.
  // See https://github.com/GoogleChrome/lighthouse/issues/13956.
  /** @type {Promise<never>} */
  const navigationTriggerFailedPromise = new Promise((_, reject) => {
    Promise.resolve(waitForNavigationTriggered).catch(reject);
  });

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
    // Aborted in the cleanups so the load wait never outlives this function, whatever ended it
    // (including `options.signal`, which is handled by `abortPromise` above).
    const loadWaitController = new AbortController();
    cleanups.push(() => loadWaitController.abort());
    waitConditionPromises.push(
      waitForFullyLoaded(session, networkMonitor, waitOptions, loadWaitController.signal)
    );
  }

  const waitConditionsRace = [
    session.onCrashPromise(),
    navigationTriggerFailedPromise,
    Promise.all(waitConditionPromises),
  ];
  if (options.signal) waitConditionsRace.push(abortPromise);

  let waitConditions;
  try {
    waitConditions = await Promise.race(waitConditionsRace);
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
  if (!requestedUrl) throw Error('No navigations detected when running user defined requestor.');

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
