/**
 * @license
 * Copyright 2020 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import GeneratedSourceMap from './generated/SourceMap.js';

// TODO: remove subclass once chrome-devtools-frontend exposes SourceMap.sourceRoot().
class SourceMap extends GeneratedSourceMap {
  /** @type {string|undefined} */
  #sourceRoot;

  /**
   * @param {string} compiledURL
   * @param {string} sourceMappingURL
   * @param {LH.Artifacts.RawSourceMap} payload
   */
  constructor(compiledURL, sourceMappingURL, payload) {
    super(compiledURL, sourceMappingURL, payload);
    this.#sourceRoot = payload.sourceRoot;
  }

  /**
   * @return {string|undefined}
   */
  sourceRoot() {
    return this.#sourceRoot;
  }
}

const SDK = {
  SourceMap,
};

// Add `lastColumnNumber` to mappings. This will eventually be added to CDT.
// @ts-expect-error
SDK.SourceMap.prototype.computeLastGeneratedColumns = function() {
  const mappings = this.mappings();
  if (mappings.length && mappings[0].lastColumnNumber !== undefined) return;

  for (let i = 0; i < mappings.length - 1; i++) {
    const mapping = mappings[i];
    const nextMapping = mappings[i + 1];
    if (mapping.lineNumber === nextMapping.lineNumber) {
      mapping.lastColumnNumber = nextMapping.columnNumber;
    }
  }

  // Now, all but the last mapping on each line will have 'lastColumnNumber' set to a number.
};

export default SDK;
