/**
 * @license
 * Copyright 2024 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Collects all stylesheets and their contents.
 */

import log from '../../lib/lighthouse-logger.js';
import BaseGatherer, {sharedDomCssDomainSymbol} from '../base-gatherer.js';
import {Sentry} from '../../lib/sentry.js';

class Stylesheets extends BaseGatherer {
  [sharedDomCssDomainSymbol] = true;

  constructor() {
    super();
    /** @type {LH.Gatherer.ProtocolSession|undefined} */
    this._session = undefined;
    /** @type {Map<string, Promise<LH.Artifacts.CSSStyleSheetInfo|null>>} */
    this._sheetPromises = new Map();
    this._onStylesheetAdded = this._onStylesheetAdded.bind(this);
  }

  /** @type {LH.Gatherer.GathererMeta} */
  meta = {
    supportedModes: ['snapshot', 'timespan', 'navigation'],
  };

  /**
   * @param {LH.Crdp.CSS.StyleSheetAddedEvent} event
   */
  _onStylesheetAdded(event) {
    if (!this._session) throw new Error('Session not initialized');
    const styleSheetId = event.header.styleSheetId;
    const sheetPromise = this._session.sendCommand('CSS.getStyleSheetText', {styleSheetId})
      .then(content => ({
        header: event.header,
        content: content.text,
      }))
      .catch(err => {
        log.warn(
          'Stylesheets',
          `Error fetching content of stylesheet with URL "${event.header.sourceURL}"`
        );
        // The stylesheet can be removed between `styleSheetAdded` and fetching its text.
        // This is an expected race, so don't report it.
        if (/No style sheet with given id/.test(err.protocolError)) return null;

        Sentry.captureException(err, {
          tags: {
            gatherer: 'Stylesheets',
          },
          extra: {
            url: event.header.sourceURL,
          },
          level: 'error',
        });
        return null;
      });
    this._sheetPromises.set(styleSheetId, sheetPromise);
  }

  /**
   * @param {LH.Gatherer.Context} context
   * @return {Promise<LH.Artifacts['Stylesheets']>}
   */
  async getArtifact(context) {
    const executionContext = context.driver.executionContext;
    const session = context.driver.defaultSession;
    this._session = session;

    /** @type {Array<LH.Artifacts.CSSStyleSheetInfo|null>} */
    let sheets;
    try {
      await session.sendCommand('DOM.enable');
      if (session.isDomainEnabled?.('CSS')) {
        // CSS.styleSheetAdded events for existing stylesheets are emitted when the CSS domain
        // transitions from disabled to enabled. Reset if an earlier gatherer already enabled it.
        await session.sendCommand('CSS.disable');
      }

      session.on('CSS.styleSheetAdded', this._onStylesheetAdded);
      try {
        await session.sendCommand('CSS.enable');

        // Force style to recompute.
        // Doesn't appear to be necessary in newer versions of Chrome.
        // `document.body` is null for some documents (e.g. XML or SVG).
        await executionContext.evaluate(() => {
          const el = document.body || document.documentElement;
          if (el) window.getComputedStyle(el);
        }, {
          args: [],
          useIsolation: true,
        });
      } finally {
        session.off('CSS.styleSheetAdded', this._onStylesheetAdded);
      }

      // Ensure we finish fetching all stylesheet contents.
      sheets = await Promise.all(this._sheetPromises.values());
    } finally {
      this._sheetPromises.clear();
      this._session = undefined;
    }

    /** @type {Map<string, LH.Artifacts.CSSStyleSheetInfo>} */
    const dedupedStylesheets = new Map();

    for (const sheet of sheets) {
      // Erroneous sheets will be reported via sentry and the log.
      // We can ignore them here without throwing a fatal error.
      if (!sheet) continue;

      // Exclude empty stylesheets.
      if (sheet.header.length === 0) {
        continue;
      }

      dedupedStylesheets.set(sheet.content, sheet);
    }

    return Array.from(dedupedStylesheets.values());
  }
}

export default Stylesheets;
