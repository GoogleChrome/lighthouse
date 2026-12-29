/**
 * @license Copyright 2020 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/* globals getBoundingClientRect */

import BaseGatherer from '../base-gatherer.js';
import * as emulation from '../../lib/emulation.js';
import {pageFunctions} from '../../lib/page-functions.js';
import {waitForNetworkIdle} from '../driver/wait-for-condition.js';

// JPEG quality setting
// Exploration and examples of reports using different quality settings: https://docs.google.com/document/d/1ZSffucIca9XDW2eEwfoevrk-OTl7WQFeMf0CgeJAA8M/edit#
// Note: this analysis was done for JPEG, but now we use WEBP.
const FULL_PAGE_SCREENSHOT_QUALITY = process.env.LH_FPS_TEST ? 100 : 30;
// webp currently cant do lossless encoding, so to help tests switch to png
// Remove when this is resolved: https://bugs.chromium.org/p/chromium/issues/detail?id=1469183
const FULL_PAGE_SCREENSHOT_FORMAT = process.env.LH_FPS_TEST ? 'png' : 'webp';

// https://developers.google.com/speed/webp/faq#what_is_the_maximum_size_a_webp_image_can_be
const MAX_WEBP_SIZE = 16383;

/**
 * @template {string} S
 * @param {S} str
 */
function kebabCaseToCamelCase(str) {
  return /** @type {LH.Util.KebabToCamelCase<S>} */ (
    str.replace(/(-\w)/g, m => m[1].toUpperCase())
  );
}

function getObservedDeviceMetrics() {
  // Convert the Web API's kebab case (landscape-primary) to camel case (landscapePrimary).
  const screenOrientationType = kebabCaseToCamelCase(window.screen.orientation.type);
  return {
    width: window.outerWidth,
    height: window.outerHeight,
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    maxTouchPoints: window.navigator.maxTouchPoints,
    screenOrientation: {
      type: screenOrientationType,
      angle: window.screen.orientation.angle,
    },
    deviceScaleFactor: window.devicePixelRatio,
  };
}

/**
 * @param {LH.Gatherer.Context} context
 * @param {ReturnType<typeof getObservedDeviceMetrics>} observed
 */
async function getPuppeteerViewport(context, observed) {
  // The cached viewport can be stale if another client has overridden device metrics.
  // Desktop outer dimensions include browser UI. Mobile inner dimensions can be scaled.
  const viewport = context.page.viewport();
  if (!viewport ||
      viewport.width !== (viewport.isMobile ? observed.width : observed.innerWidth) ||
      viewport.height !== (viewport.isMobile ? observed.height : observed.innerHeight)) {
    return null;
  }

  // Chrome stores the scale factor as a float. Zero requests the system default.
  const dpr = Math.fround(observed.deviceScaleFactor);
  if (viewport.deviceScaleFactor === 0) {
    const screens = await context.driver.defaultSession.sendCommand('Emulation.getScreenInfos')
      .catch(() => null);
    // If the display DPR is unknown or ambiguous, don't assume Puppeteer owns it.
    if (!screens?.screenInfos.length ||
        !screens.screenInfos.every(screen => Math.fround(screen.devicePixelRatio) === dpr)) {
      return null;
    }
  } else if (Math.fround(viewport.deviceScaleFactor ?? 1) !== dpr) {
    return null;
  }
  return viewport;
}

function waitForDoubleRaf() {
  return new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  });
}

/**
 * @param {ReturnType<typeof waitForNetworkIdle>} waitForNetworkIdleResult
 */
async function raceNetworkIdleTimeout(waitForNetworkIdleResult) {
  /** @type {NodeJS.Timeout|undefined} */
  let timeoutId;
  try {
    await Promise.race([
      new Promise(resolve => {
        timeoutId = setTimeout(resolve, 1000 * 5);
      }),
      waitForNetworkIdleResult.promise,
    ]);
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

class FullPageScreenshot extends BaseGatherer {
  /** @type {LH.Gatherer.GathererMeta} */
  meta = {
    supportedModes: ['snapshot', 'timespan', 'navigation'],
  };

  /**
   * @param {LH.Gatherer.Context} context
   */
  waitForNetworkIdle(context) {
    const session = context.driver.defaultSession;
    const networkMonitor = context.driver.networkMonitor;
    return waitForNetworkIdle(session, networkMonitor, {
      pretendDCLAlreadyFired: true,
      networkQuietThresholdMs: 1000,
      busyEvent: 'network-critical-busy',
      idleEvent: 'network-critical-idle',
      isIdle: recorder => recorder.isCriticalIdle(),
    });
  }

  /**
   * @param {LH.Gatherer.Context} context
   * @param {{height: number, width: number, mobile: boolean}} deviceMetrics
   * @param {ReturnType<LH.Puppeteer.Page['viewport']>} puppeteerViewport
   */
  async _resizeViewport(context, deviceMetrics, puppeteerViewport) {
    const session = context.driver.defaultSession;
    const metrics = await session.sendCommand('Page.getLayoutMetrics');

    // Height should be as tall as the content.
    // Scale the emulated height to reach the content height.
    const fullHeight = Math.round(
      deviceMetrics.height *
      metrics.cssContentSize.height /
      metrics.cssLayoutViewport.clientHeight
    );
    const height = Math.min(fullHeight, MAX_WEBP_SIZE);
    const resize = () => {
      if (puppeteerViewport) {
        return context.page.setViewport({...puppeteerViewport, height, deviceScaleFactor: 1});
      }
      return session.sendCommand('Emulation.setDeviceMetricsOverride', {
        mobile: deviceMetrics.mobile,
        deviceScaleFactor: 1,
        height,
        width: deviceMetrics.width,
      });
    };

    // Compare target dimensions directly against the observed layout viewport rather than
    // assuming screenEmulation is still active unchanged (handles snapshot, timespan, docked
    // DevTools, non-responsive mobile pages, and callback navigations calling setViewport).
    const viewportResized =
      height !== metrics.cssLayoutViewport.clientHeight ||
      deviceMetrics.width !== metrics.cssLayoutViewport.clientWidth;

    if (viewportResized) {
      const waitForNetworkIdleResult = this.waitForNetworkIdle(context);
      try {
        await resize();

        // Now that the viewport changed size, give the page some time to fetch new resources
        // that are now in view or triggered by media queries.
        await raceNetworkIdleTimeout(waitForNetworkIdleResult);
      } finally {
        waitForNetworkIdleResult.cancel();
      }

      // Now that new resources are (probably) fetched, wait long enough for a layout.
      await context.driver.executionContext.evaluate(waitForDoubleRaf, {
        args: [],
        useIsolation: true,
      });
      return;
    }

    let sawNewRequest = false;
    const onRequestStarted = () => {
      sawNewRequest = true;
    };
    context.driver.networkMonitor.on('requeststarted', onRequestStarted);
    try {
      await resize();

      // Viewport dimensions did not change, so no new below-the-fold content entered view.
      // Wait for layout/repaint after normalizing DPR.
      await context.driver.executionContext.evaluate(waitForDoubleRaf, {
        args: [],
        useIsolation: true,
      });
    } finally {
      context.driver.networkMonitor.off('requeststarted', onRequestStarted);
    }

    // If normalizing DPR triggered any new request (e.g. a responsive image swap, including
    // low-priority or snapshot/timespan requests) or a critical request is in flight, wait for
    // network idle and settle layout before capturing.
    if (sawNewRequest || !context.driver.networkMonitor.isCriticalIdle()) {
      const waitForNetworkIdleResult = this.waitForNetworkIdle(context);
      try {
        await raceNetworkIdleTimeout(waitForNetworkIdleResult);
      } finally {
        waitForNetworkIdleResult.cancel();
      }
      await context.driver.executionContext.evaluate(waitForDoubleRaf, {
        args: [],
        useIsolation: true,
      });
    }
  }

  /**
   * @param {LH.Gatherer.Context} context
   * @param {{clip?: LH.Crdp.Page.Viewport}=} puppeteerOptions
   * @return {Promise<LH.Result.FullPageScreenshot['screenshot']>}
   */
  async _takeScreenshot(context, puppeteerOptions) {
    const session = context.driver.defaultSession;
    const clip = puppeteerOptions?.clip;
    // Capture on the session that set the scale factor. A different session can
    // produce an image at the system DPR even when the page reports a DPR of 1.
    const [size, data] = await Promise.all([
      clip ?? session.sendCommand('Page.getLayoutMetrics').then(({cssVisualViewport}) => ({
        width: cssVisualViewport.clientWidth,
        height: cssVisualViewport.clientHeight,
      })),
      puppeteerOptions ? context.page.screenshot({
        clip,
        captureBeyondViewport: Boolean(clip),
        encoding: 'base64',
        type: FULL_PAGE_SCREENSHOT_FORMAT,
        quality: FULL_PAGE_SCREENSHOT_FORMAT === 'png' ? undefined : FULL_PAGE_SCREENSHOT_QUALITY,
      }) : session.sendCommand('Page.captureScreenshot', {
        format: FULL_PAGE_SCREENSHOT_FORMAT,
        quality: FULL_PAGE_SCREENSHOT_QUALITY,
      }).then(result => result.data),
    ]);

    return {
      data: `data:image/${FULL_PAGE_SCREENSHOT_FORMAT};base64,` + data,
      width: size.width,
      height: size.height,
    };
  }

  /**
   * Gatherers can collect details about DOM nodes, including their position on the page.
   * Layout shifts occuring after a gatherer runs can cause these positions to be incorrect,
   * resulting in a poor experience for element screenshots.
   * `getNodeDetails` maintains a collection of DOM objects in the page, which we can iterate
   * to re-collect the bounding client rectangle.
   * @see pageFunctions.getNodeDetails
   * @param {LH.Gatherer.Context} context
   * @param {boolean} useDocumentCoordinates
   * @return {Promise<LH.Result.FullPageScreenshot['nodes']>}
   */
  async _resolveNodes(context, useDocumentCoordinates) {
    /** @param {boolean} useDocumentCoordinates */
    function resolveNodes(useDocumentCoordinates) {
      /** @type {LH.Result.FullPageScreenshot['nodes']} */
      const nodes = {};
      if (!window.__lighthouseNodesDontTouchOrAllVarianceGoesAway) return nodes;

      // The full-page clip starts at the document origin, even when the viewport is scrolled.
      const scrollX = useDocumentCoordinates ? window.scrollX : 0;
      const scrollY = useDocumentCoordinates ? window.scrollY : 0;
      const lhIdToElements = window.__lighthouseNodesDontTouchOrAllVarianceGoesAway;
      for (const [node, id] of lhIdToElements.entries()) {
        // @ts-expect-error - getBoundingClientRect put into scope via stringification
        const rect = getBoundingClientRect(node);
        rect.left += scrollX;
        rect.right += scrollX;
        rect.top += scrollY;
        rect.bottom += scrollY;
        // Use the attribute: `form.id` can return a form control, which may not be serializable.
        nodes[id] = {id: node.getAttribute('id') || '', ...rect};
      }

      return nodes;
    }

    /**
     * @param {{useIsolation: boolean}} _
     */
    function resolveNodesInPage({useIsolation}) {
      return context.driver.executionContext.evaluate(resolveNodes, {
        args: [useDocumentCoordinates],
        useIsolation,
        deps: [pageFunctions.getBoundingClientRect],
      });
    }

    // Collect nodes with the page context (`useIsolation: false`) and with our own, reused
    // context (`useIsolation: true`). Gatherers use both modes when collecting node details,
    // so we must do the same here too.
    const pageContextResult = await resolveNodesInPage({useIsolation: false});
    const isolatedContextResult = await resolveNodesInPage({useIsolation: true});
    return {...pageContextResult, ...isolatedContextResult};
  }

  /**
   * @param {LH.Gatherer.Context} context
   * @return {Promise<LH.Artifacts['FullPageScreenshot']>}
   */
  async getArtifact(context) {
    const session = context.driver.defaultSession;
    const executionContext = context.driver.executionContext;
    const settings = context.settings;
    const lighthouseControlsEmulation = !settings.screenEmulation.disabled;

    // Make a copy so we don't modify the config settings.
    /** @type {{width: number, height: number, deviceScaleFactor: number, mobile: boolean}} */
    const deviceMetrics = {...settings.screenEmulation};
    let puppeteerViewport = null;
    let clip;

    if (!settings.usePassiveGathering && !lighthouseControlsEmulation) {
      const observed = await executionContext.evaluate(getObservedDeviceMetrics, {
        args: [],
        useIsolation: true,
        deps: [kebabCaseToCamelCase],
      });
      // Chrome clears overrides when the session that set them detaches. Resize and
      // restore a Puppeteer viewport through the page's persistent session.
      puppeteerViewport = await getPuppeteerViewport(context, observed);
      deviceMetrics.height = puppeteerViewport?.height ?? observed.height;
      deviceMetrics.width = puppeteerViewport?.width ?? observed.width;
      deviceMetrics.deviceScaleFactor = observed.deviceScaleFactor;
      deviceMetrics.mobile = settings.formFactor === 'mobile';

      // setViewport also resets touch emulation to zero or one touch point. If another
      // client controls touch, capture at CSS pixel resolution without resizing the page.
      if (puppeteerViewport && observed.maxTouchPoints !== (puppeteerViewport.hasTouch ? 1 : 0)) {
        const metrics = await session.sendCommand('Page.getLayoutMetrics');
        clip = {
          x: 0, y: 0,
          width: Math.round(metrics.cssVisualViewport.clientWidth),
          height: Math.min(Math.round(metrics.cssContentSize.height), MAX_WEBP_SIZE),
          scale: 1 / observed.deviceScaleFactor,
        };
      }
    }

    const shouldResize = !settings.usePassiveGathering && !clip;
    try {
      if (shouldResize) {
        await this._resizeViewport(context, deviceMetrics, puppeteerViewport);
      }

      // Issue both commands at once, to reduce the chance that the page changes between capturing
      // a screenshot and resolving the nodes. https://github.com/GoogleChrome/lighthouse/pull/14763
      const [screenshot, nodes] = await Promise.all([
        this._takeScreenshot(context, puppeteerViewport ? {clip} : undefined),
        this._resolveNodes(context, Boolean(clip)),
      ]);
      return {
        screenshot,
        nodes,
      };
    } finally {
      if (shouldResize) {
        // Revert resized page.
        if (lighthouseControlsEmulation) {
          await emulation.emulate(session, settings);
        } else if (puppeteerViewport) {
          await context.page.setViewport(puppeteerViewport);
        } else {
          // For other clients, restore the observed metrics as best we can.
          // https://github.com/GoogleChrome/lighthouse/issues/11122
          await session.sendCommand('Emulation.setDeviceMetricsOverride', {
            mobile: deviceMetrics.mobile,
            deviceScaleFactor: deviceMetrics.deviceScaleFactor,
            height: deviceMetrics.height,
            width: deviceMetrics.width,
          });
        }
      }
    }
  }
}

export default FullPageScreenshot;
