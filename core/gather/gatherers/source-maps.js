/**
 * @license
 * Copyright 2019 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import SDK from '../../lib/cdt/SDK.js';
import BaseGatherer from '../base-gatherer.js';
import Scripts from './scripts.js';

/**
 * @fileoverview Gets JavaScript source maps.
 */
class SourceMaps extends BaseGatherer {
  static symbol = Symbol('SourceMaps');

  /** @type {LH.Gatherer.GathererMeta<'Scripts'>} */
  meta = {
    symbol: SourceMaps.symbol,
    supportedModes: ['timespan', 'navigation'],
    dependencies: {Scripts: Scripts.symbol},
  };

  /**
   * @param {LH.Gatherer.Driver} driver
   * @param {string} sourceMapUrl
   * @return {Promise<LH.Artifacts.RawSourceMap>}
   */
  async fetchSourceMap(driver, sourceMapUrl) {
    const response = await driver.fetcher.fetchResource(sourceMapUrl, {timeout: 1500});
    if (response.content === null) {
      throw new Error(`Failed fetching source map (${response.status})`);
    }
    return SDK.SourceMap.parseSourceMap(response.content);
  }

  /**
   * @param {string} sourceMapURL
   * @return {LH.Artifacts.RawSourceMap}
   */
  parseSourceMapFromDataUrl(sourceMapURL) {
    // A data URL is `data:[<media-type>][;base64],<data>`. The data is only base64-encoded if the
    // `;base64` marker is present, otherwise it is percent-encoded text.
    const commaIndex = sourceMapURL.indexOf(',');
    if (commaIndex === -1) throw new Error('Map data URL has no data');

    const metadata = sourceMapURL.slice(0, commaIndex);
    const data = sourceMapURL.slice(commaIndex + 1);
    const isBase64 = /;\s*base64\s*$/i.test(metadata);
    if (isBase64) {
      return SDK.SourceMap.parseSourceMap(Buffer.from(data, 'base64').toString());
    }

    let content = data;
    try {
      content = decodeURIComponent(data);
    } catch {
      // Not valid percent-encoding (e.g. a stray `%`), so use the data as is.
    }
    return SDK.SourceMap.parseSourceMap(content);
  }

  /**
   * @param {string} url
   * @param {string} base
   * @return {string|undefined}
   */
  _resolveUrl(url, base) {
    try {
      return new URL(url, base).href;
    } catch (e) {
      return;
    }
  }

  /**
   * @param {LH.Gatherer.Driver} driver
   * @param {string} rawSourceMapUrl
   * @param {boolean} isSourceMapADataUri
   * @return {Promise<LH.Artifacts.RawSourceMap>}
   */
  async _fetchAndValidateMap(driver, rawSourceMapUrl, isSourceMapADataUri) {
    const map = isSourceMapADataUri ?
        this.parseSourceMapFromDataUrl(rawSourceMapUrl) :
        await this.fetchSourceMap(driver, rawSourceMapUrl);

    if (typeof map.version !== 'number') throw new Error('Map has no numeric `version` field');

    // An index map has no `sources` or `mappings` of its own, only its sections do.
    if ('sections' in map) {
      if (!Array.isArray(map.sections)) throw new Error('Map has no `sections` list');

      map.sections = map.sections.filter(section => section?.map);
      for (const {offset, map: sectionMap} of map.sections) {
        if (typeof offset?.line !== 'number' || typeof offset?.column !== 'number' ||
            !Array.isArray(sectionMap?.sources) || typeof sectionMap.mappings !== 'string') {
          throw new Error('Map has an invalid section');
        }
      }
    } else {
      if (!Array.isArray(map.sources)) throw new Error('Map has no `sources` list');
      if (typeof map.mappings !== 'string') throw new Error('Map has no `mappings` field');
    }

    return map;
  }

  /**
   * @param {LH.Gatherer.Driver} driver
   * @param {LH.Artifacts.Script} script
   * @param {Map<string, Promise<LH.Artifacts.RawSourceMap>>} mapCache
   * @return {Promise<LH.Artifacts.SourceMap>}
   */
  async _retrieveMapFromScript(driver, script, mapCache) {
    if (!script.sourceMapURL) {
      throw new Error('precondition failed: event.sourceMapURL should exist');
    }

    // `sourceMapURL` is simply the URL found in either a magic comment or an x-sourcemap header.
    // It has not been resolved to a base url.
    const isSourceMapADataUri = script.sourceMapURL.startsWith('data:');
    const scriptUrl = script.name;
    const rawSourceMapUrl = isSourceMapADataUri ?
        script.sourceMapURL :
        this._resolveUrl(script.sourceMapURL, script.name);

    if (!rawSourceMapUrl) {
      return {
        scriptId: script.scriptId,
        scriptUrl,
        errorMessage: `Could not resolve map url: ${script.sourceMapURL}`,
      };
    }

    // sourceMapUrl isn't included in the the artifact if it was a data URL.
    const sourceMapUrl = isSourceMapADataUri ? undefined : rawSourceMapUrl;

    try {
      let mapPromise = mapCache.get(rawSourceMapUrl);
      if (!mapPromise) {
        mapPromise = this._fetchAndValidateMap(driver, rawSourceMapUrl, isSourceMapADataUri);
        mapCache.set(rawSourceMapUrl, mapPromise);
      }
      const map = await mapPromise;
      return {
        scriptId: script.scriptId,
        scriptUrl,
        sourceMapUrl,
        map,
      };
    } catch (err) {
      return {
        scriptId: script.scriptId,
        scriptUrl,
        sourceMapUrl,
        errorMessage: err.toString(),
      };
    }
  }

  /**
   * @param {LH.Gatherer.Context<'Scripts'>} context
   * @return {Promise<LH.Artifacts['SourceMaps']>}
   */
  async getArtifact(context) {
    /** @type {Map<string, Promise<LH.Artifacts.RawSourceMap>>} */
    const mapCache = new Map();
    const eventProcessPromises = context.dependencies.Scripts
      .filter(script => script.sourceMapURL)
      .map(script => this._retrieveMapFromScript(context.driver, script, mapCache));
    return Promise.all(eventProcessPromises);
  }
}

export default SourceMaps;
