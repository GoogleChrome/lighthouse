/**
 * @license
 * Copyright 2019 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/* global getNodeDetails */

import BaseGatherer from '../base-gatherer.js';
import {pageFunctions} from '../../lib/page-functions.js';
import {resolveDevtoolsNodePathToObjectId} from '../driver/dom.js';

const EVENT_LISTENERS_CONCURRENCY = 16;

const HREF_ASSOCIATED_ATTRIBUTES = [
  'target',
  'download',
  'ping',
  'rel',
  'hreflang',
  'type',
  'referrerpolicy',
];

/**
 * Function that is stringified and run in the page to collect anchor elements.
 * Additional complexity is introduced because anchors can be HTML or SVG elements.
 *
 * We use this evaluateAsync method because the `node.getAttribute` method doesn't actually normalize
 * the values like access from JavaScript in-page does.
 *
 * @return {LH.Artifacts['AnchorElements']}
 */
function collectAnchorElements() {
  /** @param {string} url */
  const resolveURLOrEmpty = url => {
    try {
      return new URL(url, window.location.href).href;
    } catch (_) {
      return '';
    }
  };

  /** @param {HTMLAnchorElement|SVGAElement} node */
  function getTruncatedOnclick(node) {
    const onclick = node.getAttribute('onclick') || '';
    return onclick.slice(0, 1024);
  }

  /**
   * @param {HTMLElement|SVGElement} node
   * @return {string|null}
   */
  function getLangOfInnerText(node) {
    let curNodeLang = null;

    // If we find multiple languages within this element, return null.
    for (const child of node.querySelectorAll('*')) {
      if (!child.textContent) continue;

      const childLang = child.closest('[lang]')?.getAttribute('lang');
      if (!childLang) continue;

      if (!curNodeLang) {
        curNodeLang = childLang;
        continue;
      }

      if (curNodeLang.split('-')[0] !== childLang.split('-')[0]) {
        return null;
      }
    }

    return curNodeLang ?? node.closest('[lang]')?.getAttribute('lang') ?? null;
  }

  /** @type {Array<HTMLAnchorElement|SVGAElement>} */
  // @ts-expect-error - put into scope via stringification
  const anchorElements = getElementsInDocument('a'); // eslint-disable-line no-undef

  // Check, if document has only one lang attribute in opening html or in body tag. If so,
  // there is no need to run the `getLangOfInnerText()` function with multiple
  // possible DOM traversals
  /** @type {Array<HTMLElement|SVGElement>} */
  // @ts-expect-error - put into scope via stringification
  const langElements = getElementsInDocument('[lang]'); // eslint-disable-line no-undef
  const documentHasSingleLang = langElements.length === 1 &&
    (langElements[0].nodeName === 'BODY' || langElements[0].nodeName === 'HTML');
  const singleLang = documentHasSingleLang ? langElements[0].getAttribute('lang') : null;

  // TODO: consider Content-Language.

  return anchorElements.map(node => {
    if (node instanceof HTMLAnchorElement) {
      return {
        href: node.href,
        rawHref: node.getAttribute('href') || '',
        onclick: getTruncatedOnclick(node),
        role: node.getAttribute('role') || '',
        name: node.name,
        text: node.innerText, // we don't want to return hidden text, so use innerText
        textLang: singleLang ?? getLangOfInnerText(node) ?? undefined,
        rel: node.rel,
        target: node.target,
        id: node.getAttribute('id') || '',
        attributeNames: node.getAttributeNames(),
        // @ts-expect-error - getNodeDetails put into scope via stringification
        node: getNodeDetails(node),
      };
    }

    return {
      href: resolveURLOrEmpty(node.href.baseVal),
      rawHref: node.getAttribute('href') || '',
      onclick: getTruncatedOnclick(node),
      role: node.getAttribute('role') || '',
      text: node.textContent || '',
      textLang: singleLang ?? getLangOfInnerText(node) ?? undefined,
      rel: '',
      target: node.target.baseVal || '',
      id: node.getAttribute('id') || '',
      attributeNames: node.getAttributeNames(),
      // @ts-expect-error - getNodeDetails put into scope via stringification
      node: getNodeDetails(node),
    };
  });
}

/**
 * Only `crawlable-anchors` consumes `AnchorElement.listeners`, and only when an anchor has no
 * `role`, `name`, `id`, `href`, or href-associated attribute. Skip CDP listener inspection for
 * anchors that `crawlable-anchors` evaluates without inspecting `listeners`.
 * @param {LH.Artifacts.AnchorElement} anchor
 * @return {boolean}
 */
function needsEventListeners(anchor) {
  if ((anchor.role || '').trim().length > 0) return false;
  if ((anchor.name || '').trim().length > 0) return false;
  if (anchor.id) return false;

  const attributeNames = anchor.attributeNames || [];
  if (attributeNames.includes('href')) return false;
  if (HREF_ASSOCIATED_ATTRIBUTES.some(attr => attributeNames.includes(attr))) return false;

  return true;
}

/**
 * @param {LH.Gatherer.ProtocolSession} session
 * @param {string} devtoolsNodePath
 * @return {Promise<Array<{type: string}>>}
 */
async function getEventListeners(session, devtoolsNodePath) {
  const objectId = await resolveDevtoolsNodePathToObjectId(session, devtoolsNodePath);
  if (!objectId) return [];

  const response = await session.sendCommand('DOMDebugger.getEventListeners', {
    objectId,
  });

  return response.listeners.map(({type}) => ({type}));
}

class AnchorElements extends BaseGatherer {
  /** @type {LH.Gatherer.GathererMeta} */
  meta = {
    supportedModes: ['snapshot', 'navigation'],
  };

  /**
   * @param {LH.Gatherer.Context} passContext
   * @return {Promise<LH.Artifacts['AnchorElements']>}
   */
  async getArtifact(passContext) {
    const session = passContext.driver.defaultSession;

    const anchors = await passContext.driver.executionContext.evaluate(collectAnchorElements, {
      args: [],
      useIsolation: true,
      deps: [
        pageFunctions.getElementsInDocument,
        pageFunctions.getNodeDetails,
      ],
    });

    const anchorsNeedingListeners = anchors.filter(needsEventListeners);
    if (anchorsNeedingListeners.length === 0) {
      return anchors;
    }

    await session.sendCommand('DOM.enable');
    try {
      // DOM.getDocument is necessary for pushNodeByPathToFrontend to properly retrieve nodeIds
      // if the `DOM` domain was enabled before this gatherer, invoke it to be safe.
      await session.sendCommand('DOM.getDocument', {depth: -1, pierce: true});

      let nextIndex = 0;
      let failed = false;
      const workerCount = Math.min(EVENT_LISTENERS_CONCURRENCY, anchorsNeedingListeners.length);

      const worker = async () => {
        while (!failed && nextIndex < anchorsNeedingListeners.length) {
          const anchor = anchorsNeedingListeners[nextIndex++];
          try {
            anchor.listeners = await getEventListeners(session, anchor.node.devtoolsNodePath);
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
    } finally {
      await session.sendCommandAndIgnore('DOM.disable');
    }

    return anchors;
  }
}

export default AnchorElements;
export {HREF_ASSOCIATED_ATTRIBUTES};
