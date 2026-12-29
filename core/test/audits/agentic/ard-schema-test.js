/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Unit tests for ARD Schema Conformance Audit.
 */

import ArdSchema from '../../../audits/agentic/ard-schema.js';

/** @typedef {LH.Artifacts['AgentResourceDiscovery']} AgentResourceDiscovery */

const WELL_KNOWN = 'https://example.com/.well-known/ard.json';
const AI_CATALOG_WELL_KNOWN = 'https://example.com/.well-known/ai-catalog.json';

/** @return {AgentResourceDiscovery['discoverySignals']} */
function emptySignals() {
  return {
    robotsTxtAgentmap: null,
    htmlLink: null,
    httpHeaderLink: null,
    aiCatalogHtmlLink: null,
    aiCatalogHttpHeaderLink: null,
    wellKnown: WELL_KNOWN,
    aiCatalogWellKnown: AI_CATALOG_WELL_KNOWN,
  };
}

const validEntry = {
  identifier: 'urn:air:google:search:web-search',
  displayName: 'Web Search API',
  type: 'application/mcp-server-card+json',
  url: 'https://example.com/mcp.json',
  representativeQueries: ['search web', 'find articles'],
  trustManifests: [{contributor: 'did:web:google'}],
};

describe('ARD Schema Audit', () => {
  /**
   * Helper to construct mock artifacts for testing.
   * @param {number} status
   * @param {any} manifest
   * @param {Partial<AgentResourceDiscovery>=} overrides
   * @param {Partial<AgentResourceDiscovery['discoverySignals']>=} customSignals
   * @return {LH.Artifacts}
   */
  function createArtifacts(status, manifest, overrides = {}, customSignals = {}) {
    let content = null;
    if (manifest !== null) {
      content = typeof manifest === 'string' ? manifest : JSON.stringify(manifest);
    }
    const discoverySignals = {
      ...emptySignals(),
      robotsTxtAgentmap: 'https://example.com/ard.json',
      ...customSignals,
    };
    /** @type {AgentResourceDiscovery} */
    const AgentResourceDiscovery = {
      status,
      content,
      headers: {'content-type': 'application/json'},
      catalogUrl: 'https://example.com/ard.json',
      discoverySource: 'robotsTxtAgentmap',
      discoverySignals,
      failedSources: [],
      ...overrides,
    };
    // @ts-expect-error - Only the artifact under test is needed.
    return {AgentResourceDiscovery};
  }

  it('is not applicable when no manifest is found', () => {
    const artifacts = createArtifacts(404, null, {
      headers: null,
      catalogUrl: WELL_KNOWN,
      discoverySource: 'wellKnown',
      discoverySignals: emptySignals(),
    });

    const result = ArdSchema.audit(artifacts);
    expect(result.score).toEqual(1);
    expect(result.notApplicable).toEqual(true);
  });

  it('is applicable when /.well-known/ard.json is found with no other signal', () => {
    for (const status of [200, 201]) {
      const artifacts = createArtifacts(status, {specVersion: '1.0', entries: [validEntry]}, {
        catalogUrl: WELL_KNOWN,
        discoverySource: 'wellKnown',
        discoverySignals: emptySignals(),
      });

      const result = ArdSchema.audit(artifacts);
      expect(result.notApplicable).toBeUndefined();
      expect(result.score).toEqual(1);
    }
  });

  it('fails with score 0 when manifest content could not be loaded', () => {
    for (const [status, content] of /** @type {const} */ ([[500, null], [null, null], [200, '']])) {
      const artifacts = createArtifacts(status ?? 0, content, {
        status,
        catalogUrl: WELL_KNOWN,
        discoverySource: 'wellKnown',
        discoverySignals: emptySignals(),
      });
      const result = ArdSchema.audit(artifacts);
      expect(result.score).toEqual(0);
      expect(result.explanation).toBeDisplayString(
        'ARD manifest could not be loaded for schema validation.'
      );
    }
  });

  it('fails with score 0 (not notApplicable) when a rel="ai-catalog" link is broken', () => {
    const artifacts = createArtifacts(404, null, {
      catalogUrl: 'https://example.com/ai-catalog.json',
      discoverySource: 'aiCatalogHtmlLink',
    }, {
      robotsTxtAgentmap: null,
      aiCatalogHtmlLink: 'https://example.com/ai-catalog.json',
    });

    const result = ArdSchema.audit(artifacts);
    expect(result.notApplicable).toBeUndefined();
    expect(result.score).toEqual(0);
  });

  it('fails with score 0 when manifest is malformed JSON', () => {
    const artifacts = createArtifacts(200, '{ invalid json');
    const result = ArdSchema.audit(artifacts);
    expect(result.score).toEqual(0);
    expect(result.details.items[0].severity).toBeDisplayString('Error');
    expect(result.details.items[0].issue).toContain('Malformed JSON in manifest');
  });

  it('passes completely when schema is fully conformant with URL', () => {
    const manifest = {specVersion: '1.0', entries: [validEntry]};
    const result = ArdSchema.audit(createArtifacts(200, manifest));
    expect(result.score).toEqual(1);
    expect(result.details).toBeUndefined();
  });

  it('returns low severity and score 0.9 when specVersion is missing', () => {
    const result = ArdSchema.audit(createArtifacts(200, {entries: [validEntry]}));
    expect(result.score).toEqual(0.9);
    expect(result.details.items).toHaveLength(1);
    expect(result.details.items[0].element).toEqual('Root');
    expect(result.details.items[0].severity).toBeDisplayString('Low');
    expect(result.details.items[0].issue).toContain('Missing \'specVersion\'');
  });

  it('passes when the manifest has unrecognized top-level members', () => {
    const manifest = {
      specVersion: '1.0',
      entries: [validEntry],
      host: {displayName: 'Example'},
      extra: true,
    };
    const result = ArdSchema.audit(createArtifacts(200, manifest));
    expect(result.score).toEqual(1);
    expect(result.details).toBeUndefined();
  });

  it('returns low severity and score 0.9 when root collections are present', () => {
    const manifest = {specVersion: '1.0', entries: [validEntry], collections: []};
    const result = ArdSchema.audit(createArtifacts(200, manifest));
    expect(result.score).toEqual(0.9);
    expect(result.details.items).toHaveLength(1);
    expect(result.details.items[0].element).toEqual('Root');
    expect(result.details.items[0].severity).toBeDisplayString('Low');
    expect(result.details.items[0].issue).toContain('Found \'collections\' at root');
  });

  it('returns low severity and score 0.9 when representativeQueries is missing', () => {
    const {representativeQueries: _, ...entry} = validEntry;
    const result = ArdSchema.audit(createArtifacts(200, {specVersion: '1.0', entries: [entry]}));
    expect(result.score).toEqual(0.9);
    expect(result.details.items[0].severity).toBeDisplayString('Low');
    expect(result.details.items[0].issue).toContain('No \'representativeQueries\'');
  });

  it('returns low severity and score 0.9 when an identifier is outside the URN convention ' +
      'or displayName is missing', () => {
    const {displayName: _, ...entry} = {...validEntry, identifier: 'https://example.com/search'};
    entry.type = 'application/agent-skills+zip';
    const result = ArdSchema.audit(createArtifacts(200, {specVersion: '1.0', entries: [entry]}));
    expect(result.score).toEqual(0.9);
    expect(result.details.items).toHaveLength(2);
    expect(result.details.items[0].severity).toBeDisplayString('Low');
    expect(result.details.items[0].issue).toContain('does not follow the URN convention');
    expect(result.details.items[1].severity).toBeDisplayString('Low');
    expect(result.details.items[1].issue).toContain('No \'displayName\'');
  });

  it('fails with score 0 when an entry violates the ArdEntry schema', () => {
    const {type: _, ...entry} = validEntry;
    const result = ArdSchema.audit(createArtifacts(200, {specVersion: '1.0', entries: [entry]}));
    expect(result.score).toEqual(0);
    const issues = result.details.items.map(item => item.issue);
    expect(issues).toContainEqual(expect.stringContaining('ArdEntry validation failed'));
    expect(issues).toContain('Missing required \'type\' (mediaType).');
  });

  it('returns low severity and score 0.9 when an advertised location is broken ' +
      'but a manifest is found elsewhere', () => {
    const brokenUrl = 'https://example.com/old/ard.json';
    const artifacts = createArtifacts(200, {specVersion: '1.0', entries: [validEntry]}, {
      catalogUrl: WELL_KNOWN,
      discoverySource: 'wellKnown',
      failedSources: [{source: 'htmlLink', url: brokenUrl, status: 404}],
    }, {robotsTxtAgentmap: null, htmlLink: brokenUrl});

    const result = ArdSchema.audit(artifacts);
    expect(result.score).toEqual(0.9);
    expect(result.details.items).toHaveLength(1);
    expect(result.details.items[0].element).toEqual(brokenUrl);
    expect(result.details.items[0].severity).toBeDisplayString('Low');
    expect(result.details.items[0].issue).toBeDisplayString(
      'Advertised ARD manifest location could not be loaded (HTTP status 404).'
    );
  });

  it('lists every broken advertised location as an error when nothing loads', () => {
    const robotsUrl = 'https://example.com/robots-ard.json';
    const linkUrl = 'https://example.com/old/ard.json';
    const artifacts = createArtifacts(404, null, {
      catalogUrl: robotsUrl,
      discoverySource: 'robotsTxtAgentmap',
      failedSources: [
        {source: 'robotsTxtAgentmap', url: robotsUrl, status: 404},
        {source: 'htmlLink', url: linkUrl, status: null},
      ],
    }, {robotsTxtAgentmap: robotsUrl, htmlLink: linkUrl});

    const result = ArdSchema.audit(artifacts);
    expect(result.score).toEqual(0);
    expect(result.explanation).toBeDisplayString(
      'ARD manifest could not be loaded for schema validation.'
    );
    expect(result.details.items).toHaveLength(2);
    expect(result.details.items[0].element).toEqual(robotsUrl);
    expect(result.details.items[0].severity).toBeDisplayString('Error');
    expect(result.details.items[0].issue).toBeDisplayString(
      'Advertised ARD manifest location could not be loaded (HTTP status 404).'
    );
    expect(result.details.items[1].element).toEqual(linkUrl);
    expect(result.details.items[1].issue).toBeDisplayString(
      'Advertised ARD manifest location could not be loaded.'
    );
  });

  for (const discoverySource of /** @type {const} */ (
    ['aiCatalogHtmlLink', 'aiCatalogHttpHeaderLink', 'aiCatalogWellKnown'])) {
    it(`passes when discovered via ${discoverySource}`, () => {
      const artifacts = createArtifacts(200, {specVersion: '1.0', entries: [validEntry]}, {
        catalogUrl: AI_CATALOG_WELL_KNOWN,
        discoverySource,
      }, {robotsTxtAgentmap: null});

      const result = ArdSchema.audit(artifacts);
      expect(result.score).toEqual(1);
      expect(result.details).toBeUndefined();
    });
  }

  it('returns low severity and score 0.9 when the two well-known manifests differ', () => {
    const artifacts = createArtifacts(200, {specVersion: '1.0', entries: [validEntry]}, {
      catalogUrl: AI_CATALOG_WELL_KNOWN,
      discoverySource: 'aiCatalogWellKnown',
      conflictingWellKnownUrl: WELL_KNOWN,
    }, {robotsTxtAgentmap: null});

    const result = ArdSchema.audit(artifacts);
    expect(result.score).toEqual(0.9);
    expect(result.details.items).toHaveLength(1);
    expect(result.details.items[0].element).toEqual(WELL_KNOWN);
    expect(result.details.items[0].severity).toBeDisplayString('Low');
    expect(result.details.items[0].issue).toBeDisplayString(
      '`/.well-known/ai-catalog.json` and `/.well-known/ard.json` serve different content. ' +
      'ARD consumers read both, so serve the same manifest at both paths.'
    );
  });

  it('is not applicable when manifest fetch is blocked by CSP', () => {
    const artifacts = createArtifacts(0, null, {
      status: null,
      headers: null,
      catalogUrl: WELL_KNOWN,
      discoverySource: 'wellKnown',
      discoverySignals: emptySignals(),
      errorMessage: 'Protocol error (Network.loadNetworkResource): CSP violation',
    });

    const result = ArdSchema.audit(artifacts);
    expect(result.score).toEqual(1);
    expect(result.notApplicable).toEqual(true);
    expect(result.explanation).toBeDisplayString(
      'ARD manifest could not be loaded for schema validation.'
    );
  });

  it('ignores CSP-blocked advertised sources when a fallback manifest loads', () => {
    const blockedUrl = 'https://cdn.example.com/ard.json';
    const artifacts = createArtifacts(200, {specVersion: '1.0', entries: [validEntry]}, {
      catalogUrl: WELL_KNOWN,
      discoverySource: 'wellKnown',
      failedSources: [{
        source: 'htmlLink',
        url: blockedUrl,
        status: null,
        errorMessage: 'Protocol error (Network.loadNetworkResource): CSP violation',
      }],
    }, {robotsTxtAgentmap: null, htmlLink: blockedUrl});

    const result = ArdSchema.audit(artifacts);
    expect(result.score).toEqual(1);
    expect(result.details).toBeUndefined();
  });

  it('reports non-CSP advertised failures alongside a CSP-blocked source', () => {
    const blockedUrl = 'https://cdn.example.com/ard.json';
    const brokenUrl = 'https://example.com/missing-ard.json';
    const cspError = 'Protocol error (Network.loadNetworkResource): CSP violation';

    // CSP-blocked source first, non-CSP failure second.
    const cspFirst = createArtifacts(0, null, {
      status: null,
      headers: null,
      catalogUrl: blockedUrl,
      discoverySource: 'aiCatalogHtmlLink',
      errorMessage: cspError,
      failedSources: [
        {source: 'aiCatalogHtmlLink', url: blockedUrl, status: null, errorMessage: cspError},
        {source: 'htmlLink', url: brokenUrl, status: 404},
      ],
    }, {robotsTxtAgentmap: null, aiCatalogHtmlLink: blockedUrl, htmlLink: brokenUrl});

    const cspFirstResult = ArdSchema.audit(cspFirst);
    expect(cspFirstResult.score).toEqual(0);
    expect(cspFirstResult.notApplicable).toBeUndefined();
    expect(cspFirstResult.details.items).toHaveLength(1);
    expect(cspFirstResult.details.items[0].element).toEqual(brokenUrl);

    // Non-CSP failure first, CSP-blocked source second.
    const brokenFirst = createArtifacts(404, null, {
      status: 404,
      headers: null,
      catalogUrl: brokenUrl,
      discoverySource: 'aiCatalogHtmlLink',
      failedSources: [
        {source: 'aiCatalogHtmlLink', url: brokenUrl, status: 404},
        {source: 'htmlLink', url: blockedUrl, status: null, errorMessage: cspError},
      ],
    }, {robotsTxtAgentmap: null, aiCatalogHtmlLink: brokenUrl, htmlLink: blockedUrl});

    const brokenFirstResult = ArdSchema.audit(brokenFirst);
    expect(brokenFirstResult.score).toEqual(0);
    expect(brokenFirstResult.notApplicable).toBeUndefined();
    expect(brokenFirstResult.details.items).toHaveLength(1);
    expect(brokenFirstResult.details.items[0].element).toEqual(brokenUrl);
  });
});
