/**
 * @license
 * Copyright 2017 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Gathers all images used on the page with their src, size,
 * and attribute information. Executes script in the context of the page.
 */

import log from '../../lib/lighthouse-logger.js';
import BaseGatherer from '../base-gatherer.js';
import {pageFunctions} from '../../lib/page-functions.js';

/* global getElementsInDocument, getNodeDetails */

// Don't do more than 5s of this expensive devtools protocol work. See #11289
const GATHERING_BUDGET_MS = 5000;
// 250ms should be enough for images that are already cached.
const NATURAL_SIZE_TIMEOUT_MS = 250;
const NATURAL_SIZE_BATCH_SIZE = 16;
// Keep at least 1000ms headroom above NATURAL_SIZE_TIMEOUT_MS so Node's PROTOCOL_TIMEOUT
// doesn't beat the in-page timer under Chrome's 1000ms background-tab timer clamp.
const MIN_NATURAL_SIZE_PROTOCOL_TIMEOUT_MS = 1250;
const NATURAL_SIZE_PROTOCOL_TIMEOUT_MS = 2500;

/** @param {Element} element */
function getClientRect(element) {
  const clientRect = element.getBoundingClientRect();
  return {
    // Just grab the DOMRect properties we want, excluding x/y/width/height
    top: clientRect.top,
    bottom: clientRect.bottom,
    left: clientRect.left,
    right: clientRect.right,
  };
}

/**
 * If an image is within `picture`, the `picture` element's css position
 * is what we want to collect, since that position is relevant to CLS.
 * @param {Element} element
 * @param {CSSStyleDeclaration} computedStyle
 */
function getPosition(element, computedStyle) {
  if (element.parentElement && element.parentElement.tagName === 'PICTURE') {
    const parentStyle = window.getComputedStyle(element.parentElement);
    return parentStyle.getPropertyValue('position');
  }
  return computedStyle.getPropertyValue('position');
}

/**
 * Finds the size that CSS gives to an image. `getComputedStyle` can't be used for this because it
 * returns the pixels used in layout, even if they only come from the image file. The computed style
 * map comes from the same cascade, but keeps `auto` and percentages.
 * @param {Element} element
 * @return {LH.Artifacts.ImageElement['cssEffectiveRules']}
 */
function getCssEffectiveRules(element) {
  const styleMap = element.computedStyleMap();
  /** @param {string} property */
  const getValue = property => {
    const value = styleMap.get(property)?.toString();
    return !value || value === 'auto' ? null : value;
  };

  return {
    width: getValue('width'),
    height: getValue('height'),
    aspectRatio: getValue('aspect-ratio'),
  };
}

/**
 * @param {Array<Element>} allElements
 * @return {Array<LH.Artifacts.ImageElement>}
 */
function getHTMLImages(allElements) {
  const allImageElements = /** @type {Array<HTMLImageElement>} */ (allElements.filter(element => {
    return element.localName === 'img';
  }));

  return allImageElements.map(element => {
    const computedStyle = window.getComputedStyle(element);
    const isPicture = !!element.parentElement && element.parentElement.tagName === 'PICTURE';
    const canTrustNaturalDimensions = !isPicture && !element.srcset;
    return {
      // currentSrc used over src to get the url as determined by the browser
      // after taking into account srcset/media/sizes/etc.
      src: element.currentSrc,
      srcset: element.srcset,
      displayedWidth: element.width,
      displayedHeight: element.height,
      clientRect: getClientRect(element),
      attributeWidth: element.getAttribute('width'),
      attributeHeight: element.getAttribute('height'),
      naturalDimensions: canTrustNaturalDimensions ?
        {width: element.naturalWidth, height: element.naturalHeight} :
        undefined,
      cssEffectiveRules: getCssEffectiveRules(element),
      computedStyles: {
        position: getPosition(element, computedStyle),
        objectFit: computedStyle.getPropertyValue('object-fit'),
        imageRendering: computedStyle.getPropertyValue('image-rendering'),
      },
      isCss: false,
      isPicture,
      loading: element.loading,
      isInShadowDOM: element.getRootNode() instanceof ShadowRoot,
      fetchPriority: element.fetchPriority,
      // @ts-expect-error - getNodeDetails put into scope via stringification
      node: getNodeDetails(element),
    };
  });
}

/**
 * @param {Array<Element>} allElements
 * @return {Array<LH.Artifacts.ImageElement>}
 */
function getCSSImages(allElements) {
  // Chrome normalizes background image style from getComputedStyle to be an absolute URL in quotes.
  // Only match basic background-image: url("http://host/image.jpeg") declarations
  const CSS_URL_REGEX = /^url\("([^"]+)"\)$/;

  /** @type {Array<LH.Artifacts.ImageElement>} */
  const images = [];

  for (const element of allElements) {
    const style = window.getComputedStyle(element);
    // If the element didn't have a CSS background image, we're not interested.
    if (!style.backgroundImage || !CSS_URL_REGEX.test(style.backgroundImage)) continue;

    const imageMatch = style.backgroundImage.match(CSS_URL_REGEX);
    // @ts-expect-error test() above ensures that there is a match.
    const url = imageMatch[1];

    images.push({
      src: url,
      srcset: '',
      displayedWidth: element.clientWidth,
      displayedHeight: element.clientHeight,
      clientRect: getClientRect(element),
      attributeWidth: null,
      attributeHeight: null,
      naturalDimensions: undefined,
      cssEffectiveRules: undefined,
      computedStyles: {
        position: getPosition(element, style),
        objectFit: '',
        imageRendering: style.getPropertyValue('image-rendering'),
      },
      isCss: true,
      isPicture: false,
      isInShadowDOM: element.getRootNode() instanceof ShadowRoot,
      // @ts-expect-error - getNodeDetails put into scope via stringification
      node: getNodeDetails(element),
    });
  }

  return images;
}

/** @return {Array<LH.Artifacts.ImageElement>} */
function collectImageElementInfo() {
  /** @type {Array<Element>} */
  // @ts-expect-error - added by getElementsInDocumentFnString
  const allElements = getElementsInDocument();
  return getHTMLImages(allElements).concat(getCSSImages(allElements));
}

/**
 * Determines the natural dimensions of multiple image URLs in parallel.
 * Resolves each entry to `{naturalWidth, naturalHeight}`, or `null` on load error or timeout.
 * @param {string[]} urls
 * @param {number} timeoutMs
 * @return {Promise<Array<{naturalWidth: number, naturalHeight: number} | null>>}
 */
function determineNaturalSizes(urls, timeoutMs) {
  return Promise.all(urls.map(url => new Promise(resolve => {
    const img = new Image();
    let settled = false;
    /** @param {{naturalWidth: number, naturalHeight: number} | null} result */
    const finish = result => {
      if (settled) return;
      settled = true;
      clearTimeout(timerId);
      img.removeEventListener('load', onLoad);
      img.removeEventListener('error', onError);
      resolve(result);
    };
    const onLoad = () => finish({
      naturalWidth: img.naturalWidth,
      naturalHeight: img.naturalHeight,
    });
    const onError = () => finish(null);
    const timerId = setTimeout(() => {
      // Remove listeners before clearing src so aborting doesn't fire an error event.
      img.removeEventListener('load', onLoad);
      img.removeEventListener('error', onError);
      img.removeAttribute('src');
      finish(null);
    }, timeoutMs);

    img.addEventListener('load', onLoad);
    img.addEventListener('error', onError);
    img.src = url;
  })));
}

/**
 * Images within `picture` or with `srcset` can report inaccurate natural sizes, and CSS
 * background images have none at all.
 * @param {LH.Artifacts.ImageElement} element
 * @return {boolean}
 */
function needsNaturalSize(element) {
  return Boolean((element.isPicture || element.isCss || element.srcset) && element.src);
}

/**
 * @param {LH.Artifacts.ImageElement} element
 * @return {number}
 */
function getPixelArea(element) {
  if (element.naturalDimensions) {
    return element.naturalDimensions.height * element.naturalDimensions.width;
  }
  return element.displayedHeight * element.displayedWidth;
}

class ImageElements extends BaseGatherer {
  /** @type {LH.Gatherer.GathererMeta} */
  meta = {
    supportedModes: ['snapshot', 'timespan', 'navigation'],
  };

  /**
   * Resolves natural dimensions for `elements` in parallel batches, deduplicating URLs.
   * Returns any elements skipped because the budget was exceeded.
   * @param {LH.Gatherer.Driver} driver
   * @param {LH.Artifacts.ImageElement[]} elements
   * @param {{deadline?: number}=} options
   * @return {Promise<LH.Artifacts.ImageElement[]>}
   */
  async fetchElementsWithSizeInformation(driver, elements, options = {}) {
    const {deadline} = options;
    /** @type {Map<string, LH.Artifacts.ImageElement[]>} */
    const elementsByUrl = new Map();
    for (const element of elements) {
      const url = element.src;
      if (!url) continue;

      let group = elementsByUrl.get(url);
      if (!group) {
        group = [];
        elementsByUrl.set(url, group);
      }
      group.push(element);
    }

    const urls = Array.from(elementsByUrl.keys());
    /** @type {LH.Artifacts.ImageElement[]} */
    const skippedElements = [];

    for (let i = 0; i < urls.length; i += NATURAL_SIZE_BATCH_SIZE) {
      if (deadline !== undefined && deadline - Date.now() < NATURAL_SIZE_TIMEOUT_MS) {
        for (let j = i; j < urls.length; j++) {
          for (const element of elementsByUrl.get(urls[j]) || []) {
            skippedElements.push(element);
          }
        }
        break;
      }

      const batchUrls = urls.slice(i, i + NATURAL_SIZE_BATCH_SIZE);

      const protocolTimeout = deadline !== undefined ?
        Math.min(
          NATURAL_SIZE_PROTOCOL_TIMEOUT_MS,
          Math.max(MIN_NATURAL_SIZE_PROTOCOL_TIMEOUT_MS, deadline - Date.now())
        ) :
        NATURAL_SIZE_PROTOCOL_TIMEOUT_MS;

      try {
        driver.defaultSession.setNextProtocolTimeout(protocolTimeout);
        const sizes = await driver.executionContext.evaluate(determineNaturalSizes, {
          args: [batchUrls, NATURAL_SIZE_TIMEOUT_MS],
          useIsolation: true,
        });
        for (let j = 0; j < batchUrls.length; j++) {
          const url = batchUrls[j];
          const size = sizes?.[j];
          if (!size) continue;
          for (const element of elementsByUrl.get(url) || []) {
            element.naturalDimensions = {
              width: size.naturalWidth,
              height: size.naturalHeight,
            };
          }
        }
      } catch (err) {
        if (err?.code === 'TARGET_CRASHED') {
          throw err;
        }
        // determineNaturalSizes fails on protocol/eval errors, which we treat as non-visible
      }
    }

    return skippedElements;
  }

  /**
   * @param {LH.Gatherer.Driver} driver
   * @param {LH.Artifacts.ImageElement[]} elements
   */
  async collectExtraDetails(driver, elements) {
    // Don't do more than 5s of this expensive devtools protocol work. See #11289
    const deadline = Date.now() + GATHERING_BUDGET_MS;
    const naturalSizeElements = elements.filter(needsNaturalSize);
    const skippedElements = await this.fetchElementsWithSizeInformation(
      driver,
      naturalSizeElements,
      {deadline}
    );

    if (skippedElements.length > 0) {
      log.warn('ImageElements', `Reached gathering budget of 5s. Skipped extra details for ${skippedElements.length}/${elements.length}`); // eslint-disable-line max-len
    }
  }

  /**
   * @param {LH.Gatherer.Context} context
   * @return {Promise<LH.Artifacts['ImageElements']>}
   */
  async getArtifact(context) {
    const executionContext = context.driver.executionContext;

    const elements = await executionContext.evaluate(collectImageElementInfo, {
      args: [],
      useIsolation: true,
      deps: [
        pageFunctions.getElementsInDocument,
        pageFunctions.getBoundingClientRect,
        pageFunctions.getNodeDetails,
        getClientRect,
        getPosition,
        getCssEffectiveRules,
        getHTMLImages,
        getCSSImages,
      ],
    });

    // Spend our extra details budget on highest impact images.
    // Our best approximation of impact without network records is to use pixel area.
    elements.sort((a, b) => getPixelArea(b) - getPixelArea(a));

    await this.collectExtraDetails(context.driver, elements);

    return elements;
  }
}

export default ImageElements;
