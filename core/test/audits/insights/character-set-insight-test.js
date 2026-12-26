/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import CharacterSetInsight from '../../../audits/insights/character-set-insight.js';
import {createTestTrace} from '../../create-test-trace.js';

/**
 * @param {Array<{name: string, value: string}>} responseHeaders
 */
function createArtifacts(responseHeaders) {
  // The insight looks up the document request by the navigation id.
  const trace = createTestTrace({
    traceEnd: 2_000,
    networkRecords: [{
      requestId: 'NAVIGATION_ID',
      url: 'https://example.com/',
      priority: 'VeryHigh',
      networkRequestTime: 0,
      networkEndTime: 500,
      responseHeaders,
    }],
  });

  return {
    Trace: trace,
    SourceMaps: [],
    HostDPR: 1,
  };
}

describe('CharacterSetInsight audit', () => {
  it('passes when the Content-Type header declares a charset', async () => {
    const artifacts = createArtifacts([
      {name: 'Content-Type', value: 'text/html; charset=utf-8'},
    ]);

    const auditResult = await CharacterSetInsight.audit(artifacts, {
      computedCache: new Map(),
      settings: {},
    });

    expect(auditResult.score).toEqual(1);
    const {httpCharset} = auditResult.details.items;
    expect(httpCharset.value).toEqual(true);
    expect(httpCharset.label).toBeDisplayString('Declares charset in HTTP header');
  });

  it('fails when no charset is declared', async () => {
    const artifacts = createArtifacts([
      {name: 'Content-Type', value: 'text/html'},
    ]);

    const auditResult = await CharacterSetInsight.audit(artifacts, {
      computedCache: new Map(),
      settings: {},
    });

    expect(auditResult.score).toEqual(0);
    const {httpCharset, metaCharset} = auditResult.details.items;
    expect(httpCharset.value).toEqual(false);
    expect(httpCharset.label).toBeDisplayString('Doesn’t declare charset in HTTP header');
    expect(metaCharset.value).toEqual(false);
  });
});
