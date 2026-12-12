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
const SOURCE_RULES_CONCURRENCY = 4;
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
      cssRules: undefined, // this will get overwritten below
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
 * @param {Partial<Pick<LH.Crdp.CSS.CSSStyle, 'cssProperties'>>|undefined} rule
 * @param {string} property
 * @return {string | undefined}
 */
function findSizeDeclaration(rule, property) {
  if (!rule || !rule.cssProperties) return;

  const definedProp = rule.cssProperties.find(({name}) => name === property);
  if (!definedProp) return;

  return definedProp.value;
}

/**
 * Finds the most specific directly matched CSS font-size rule from the list.
 *
 * @param {Array<LH.Crdp.CSS.RuleMatch>} matchedCSSRules
 * @param {(style: LH.Crdp.CSS.CSSStyle) => boolean|string|undefined} isDeclarationOfInterest
 */
function findMostSpecificMatchedCSSRule(matchedCSSRules = [], isDeclarationOfInterest) {
  let mostSpecificRule;
  for (let i = matchedCSSRules.length - 1; i >= 0; i--) {
    if (isDeclarationOfInterest(matchedCSSRules[i].rule.style)) {
      mostSpecificRule = matchedCSSRules[i].rule;
      break;
    }
  }

  if (mostSpecificRule) {
    return {
      type: 'Regular',
      ...mostSpecificRule.style,
      parentRule: {
        origin: mostSpecificRule.origin,
        selectors: mostSpecificRule.selectorList.selectors,
      },
    };
  }
}

/**
 * Finds the most specific directly matched CSS font-size rule from the list.
 *
 * @param {Array<LH.Crdp.CSS.RuleMatch>|undefined} matchedCSSRules
 * @param {string} property
 * @return {string | undefined}
 */
function findMostSpecificCSSRule(matchedCSSRules, property) {
  /** @param {LH.Crdp.CSS.CSSStyle} declaration */
  const isDeclarationofInterest = (declaration) => findSizeDeclaration(declaration, property);
  const rule = findMostSpecificMatchedCSSRule(matchedCSSRules, isDeclarationofInterest);
  if (!rule) return;

  return findSizeDeclaration(rule, property);
}

/**
 * @param {LH.Crdp.CSS.GetMatchedStylesForNodeResponse} matched CSS rules}
 * @param {string} property
 * @return {string | null}
 */
function getEffectiveSizingRule({attributesStyle, inlineStyle, matchedCSSRules}, property) {
  // CSS sizing can't be inherited.
  // We only need to check inline & matched styles.
  // Inline styles have highest priority.
  const inlineRule = findSizeDeclaration(inlineStyle, property);
  if (inlineRule) return inlineRule;

  const attributeRule = findSizeDeclaration(attributesStyle, property);
  if (attributeRule) return attributeRule;

  // Rules directly referencing the node come next.
  const matchedRule = findMostSpecificCSSRule(matchedCSSRules, property);
  if (matchedRule) return matchedRule;

  return null;
}

/**
 * @param {LH.Artifacts.ImageElement} element
 * @return {boolean}
 */
function needsSourceRules(element) {
  if (element.isInShadowDOM || element.isCss) return false;
  if (
    ImageElements.doesHtmlAttrProvideExplicitSize(element.attributeWidth) &&
    ImageElements.doesHtmlAttrProvideExplicitSize(element.attributeHeight)
  ) {
    return false;
  }
  return true;
}

/**
 * `unsized-images` ignores `fixed`/`absolute` positioned and `0x0` images. Deprioritize their
 * CSS rule lookups behind in-flow, non-0x0 images so real audit targets are never starved if
 * the gathering budget is hit, while still preserving `ImageElements.cssEffectiveRules` when
 * within budget.
 * @param {LH.Artifacts.ImageElement} element
 * @return {boolean}
 */
function isDeprioritizedForSourceRules(element) {
  if (
    element.computedStyles.position === 'fixed' ||
    element.computedStyles.position === 'absolute'
  ) {
    return true;
  }
  const boundingRect = element.node.boundingRect;
  return boundingRect.width === 0 && boundingRect.height === 0;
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
   * Images might be sized via CSS. In order to compute unsized-images failures, we need to collect
   * matched CSS rules to see if this is the case.
   * @url http://go/dwoqq (googlers only)
   * @param {LH.Gatherer.ProtocolSession} session
   * @param {string} devtoolsNodePath
   * @param {LH.Artifacts.ImageElement} element
   */
  async fetchSourceRules(session, devtoolsNodePath, element) {
    try {
      const {nodeId} = await session.sendCommand('DOM.pushNodeByPathToFrontend', {
        path: devtoolsNodePath,
      });
      if (!nodeId) return;

      const matchedRules = await session.sendCommand('CSS.getMatchedStylesForNode', {
        nodeId: nodeId,
      });
      const width = getEffectiveSizingRule(matchedRules, 'width');
      const height = getEffectiveSizingRule(matchedRules, 'height');
      const aspectRatio = getEffectiveSizingRule(matchedRules, 'aspect-ratio');
      element.cssEffectiveRules = {width, height, aspectRatio};
    } catch (err) {
      if (/No node.*found/.test(err.message)) return;
      throw err;
    }
  }

  /**
   * Runs `fetchSourceRules` over `sourceRuleElements` with bounded concurrency while respecting
   * the overall gathering budget.
   * @param {LH.Gatherer.ProtocolSession} session
   * @param {LH.Artifacts.ImageElement[]} sourceRuleElements
   * @param {{isBudgetExceeded: () => boolean, skippedElements: Set<LH.Artifacts.ImageElement>}} options
   */
  async _fetchSourceRulesWithConcurrency(session, sourceRuleElements, options) {
    const {isBudgetExceeded, skippedElements} = options;
    if (sourceRuleElements.length === 0) return;

    if (isBudgetExceeded()) {
      for (const element of sourceRuleElements) {
        skippedElements.add(element);
      }
      return;
    }

    let nextIndex = 0;
    let failed = false;
    const workerCount = Math.min(SOURCE_RULES_CONCURRENCY, sourceRuleElements.length);

    const worker = async () => {
      while (!failed && nextIndex < sourceRuleElements.length) {
        if (isBudgetExceeded()) return;
        const element = sourceRuleElements[nextIndex++];
        try {
          await this.fetchSourceRules(session, element.node.devtoolsNodePath, element);
        } catch (err) {
          failed = true;
          throw err;
        }
      }
    };

    const results = await Promise.allSettled(Array.from({length: workerCount}, worker));
    const firstRejection = results.find(
      /** @return {r is PromiseRejectedResult} */
      r => r.status === 'rejected'
    );
    if (firstRejection) {
      throw firstRejection.reason;
    }

    if (isBudgetExceeded()) {
      for (let i = nextIndex; i < sourceRuleElements.length; i++) {
        skippedElements.add(sourceRuleElements[i]);
      }
    }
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

    const needsPrimarySourceRules = (/** @type {LH.Artifacts.ImageElement} */ el) =>
      needsSourceRules(el) && !isDeprioritizedForSourceRules(el);

    const primaryElements = elements.filter(
      element => needsNaturalSize(element) || needsPrimarySourceRules(element)
    );
    const deprioritizedSourceRuleElements = elements.filter(
      element => needsSourceRules(element) && isDeprioritizedForSourceRules(element)
    );

    // Process in priority-ordered chunks so the largest in-flow images get both natural
    // dimensions and CSS source rules before lower-priority images are inspected.
    for (
      let chunkStart = 0;
      chunkStart < primaryElements.length;
      chunkStart += EXTRA_DETAILS_CHUNK_SIZE
    ) {
      if (isBudgetExceeded()) {
        for (let i = chunkStart; i < primaryElements.length; i++) {
          skippedElements.add(primaryElements[i]);
        }
        break;
      }

      const chunk = primaryElements.slice(chunkStart, chunkStart + EXTRA_DETAILS_CHUNK_SIZE);

      const naturalSizeElements = chunk.filter(needsNaturalSize);
      if (naturalSizeElements.length > 0) {
        const skippedSizeElements = await this.fetchElementsWithSizeInformation(
          driver,
          naturalSizeElements,
          {isBudgetExceeded, deadline, attemptedUrls}
        );
        for (const element of skippedSizeElements || []) {
          skippedElements.add(element);
        }
      }

      // Need source rules to determine if sized via CSS (for unsized-images).
      const sourceRuleElements = chunk.filter(needsPrimarySourceRules);
      await this._fetchSourceRulesWithConcurrency(
        driver.defaultSession,
        sourceRuleElements,
        {isBudgetExceeded, skippedElements}
      );
    }

    // Collect CSS source rules for fixed, absolute, and 0x0 images last with remaining budget.
    await this._fetchSourceRulesWithConcurrency(
      driver.defaultSession,
      deprioritizedSourceRuleElements,
      {isBudgetExceeded, skippedElements}
    );

    if (skippedElements.size > 0) {
      log.warn('ImageElements', `Reached gathering budget of 5s. Skipped extra details for ${skippedElements.size}/${elements.length}`); // eslint-disable-line max-len
    }
  }

  /**
   * @param {LH.Gatherer.Context} context
   * @return {Promise<LH.Artifacts['ImageElements']>}
   */
  async getArtifact(context) {
    const session = context.driver.defaultSession;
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
        getHTMLImages,
        getCSSImages,
      ],
    });

    const shouldFetchSourceRules = elements.some(needsSourceRules);

    // Spend our extra details budget on highest impact images.
    // Our best approximation of impact without network records is to use pixel area.
    elements.sort((a, b) => getPixelArea(b) - getPixelArea(a));

    try {
      if (shouldFetchSourceRules) {
        await Promise.all([
          session.sendCommand('DOM.enable'),
          session.sendCommand('CSS.enable'),
          session.sendCommand('DOM.getDocument', {depth: -1, pierce: true}),
        ]);
      }

      await this.collectExtraDetails(context.driver, elements);
    } finally {
      if (shouldFetchSourceRules) {
        await Promise.all([
          session.sendCommandAndIgnore('CSS.disable'),
          session.sendCommandAndIgnore('DOM.disable'),
        ]);
      }
      this._naturalSizeCache.clear();
    }

    return elements;
  }
}

export default ImageElements;
