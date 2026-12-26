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
const EXTRA_DETAILS_CHUNK_SIZE = 16;
// 250ms should be enough for images that are already cached.
const NATURAL_SIZE_TIMEOUT_MS = 250;
const NATURAL_SIZE_BATCH_SIZE = EXTRA_DETAILS_CHUNK_SIZE;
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
   * An img size attribute prevents layout shifts if it is a non-negative integer (incl zero!).
   * @url https://html.spec.whatwg.org/multipage/embedded-content-other.html#dimension-attributes
   * @param {string | null} attrValue
   * @return {boolean}
   */
  static doesHtmlAttrProvideExplicitSize(attrValue) {
    if (!attrValue) return false;

    // First, superweird edge case of using the positive-sign. The spec _sorta_ says it's valid...
    // https://html.spec.whatwg.org/multipage/common-microsyntaxes.html#rules-for-parsing-integers
    //   > Otherwise, if the character is … (+): Advance position to the next character.
    //   > (The "+" is ignored, but it is not conforming.)
    // lol.  Irrelevant though b/c Chrome (at least) doesn't ignore. It rejects this as a non-conforming value.
    if (attrValue.startsWith('+')) return false;

    // Percentage attributes (e.g. "100%") are not valid non-negative integers per the HTML spec
    // and do not synthesize an aspect-ratio or reliably reserve height.
    if (attrValue.includes('%')) return false;

    // parseInt isn't exactly the same as the html's spec for parsing integers, but it's close enough
    // https://tc39.es/ecma262/#sec-parseint-string-radix
    const int = parseInt(attrValue, 10);
    return int >= 0;
  }

  constructor() {
    super();
    /** @type {Map<string, {naturalWidth: number, naturalHeight: number}>} */
    this._naturalSizeCache = new Map();
  }

  /**
   * Resolves natural dimensions for `elements` in parallel batches, deduplicating URLs and
   * reusing `_naturalSizeCache`. Returns any elements skipped because the budget was exceeded.
   * @param {LH.Gatherer.Driver} driver
   * @param {LH.Artifacts.ImageElement[]} elements
   * @param {{isBudgetExceeded?: () => boolean, deadline?: number, attemptedUrls?: Set<string>}=} options
   * @return {Promise<LH.Artifacts.ImageElement[]>}
   */
  async fetchElementsWithSizeInformation(driver, elements, options = {}) {
    const {isBudgetExceeded, deadline, attemptedUrls} = options;
    /** @type {Map<string, LH.Artifacts.ImageElement[]>} */
    const elementsByUrl = new Map();
    for (const element of elements) {
      const url = element.src;
      if (!url) continue;

      const cachedSize = this._naturalSizeCache.get(url);
      if (cachedSize) {
        element.naturalDimensions = {
          width: cachedSize.naturalWidth,
          height: cachedSize.naturalHeight,
        };
        continue;
      }

      if (attemptedUrls?.has(url)) continue;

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
      if (
        isBudgetExceeded?.() ||
        (deadline !== undefined && deadline - Date.now() < NATURAL_SIZE_TIMEOUT_MS)
      ) {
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
          attemptedUrls?.add(url);
          const size = sizes?.[j];
          if (!size) continue;
          this._naturalSizeCache.set(url, size);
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
        if (err?.code !== 'PROTOCOL_TIMEOUT') {
          for (const url of batchUrls) {
            attemptedUrls?.add(url);
          }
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
    const isBudgetExceeded = () => Date.now() >= deadline;
    /** @type {Set<LH.Artifacts.ImageElement>} */
    const skippedElements = new Set();
    /** @type {Set<string>} */
    const attemptedUrls = new Set();

    const naturalSizeElements = elements.filter(needsNaturalSize);

    // Process in priority-ordered chunks so the largest images are inspected first.
    for (
      let chunkStart = 0;
      chunkStart < naturalSizeElements.length;
      chunkStart += EXTRA_DETAILS_CHUNK_SIZE
    ) {
      if (isBudgetExceeded()) {
        for (let i = chunkStart; i < naturalSizeElements.length; i++) {
          skippedElements.add(naturalSizeElements[i]);
        }
        break;
      }

      const skippedSizeElements = await this.fetchElementsWithSizeInformation(
        driver,
        naturalSizeElements.slice(chunkStart, chunkStart + EXTRA_DETAILS_CHUNK_SIZE),
        {isBudgetExceeded, deadline, attemptedUrls}
      );
      for (const element of skippedSizeElements || []) {
        skippedElements.add(element);
      }
    }

    if (skippedElements.size > 0) {
      log.warn('ImageElements', `Reached gathering budget of 5s. Skipped extra details for ${skippedElements.size}/${elements.length}`); // eslint-disable-line max-len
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

    try {
      await this.collectExtraDetails(context.driver, elements);
    } finally {
      this._naturalSizeCache.clear();
    }

    return elements;
  }
}

export default ImageElements;
