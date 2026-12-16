/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import AgentResourceDiscovery from '../../../../gather/gatherers/agentic/ard.js';

describe('ARD Gatherer Static Helpers', () => {
  const finalUrl = 'https://example.com/page';

  describe('getRobotsTxtAgentmap', () => {
    it('returns null if robotsTxt is null or has no content', () => {
      expect(AgentResourceDiscovery.getRobotsTxtAgentmap(null, finalUrl)).toBeNull();
      expect(AgentResourceDiscovery.getRobotsTxtAgentmap(
        {status: 200, content: null}, finalUrl)).toBeNull();
      expect(AgentResourceDiscovery.getRobotsTxtAgentmap(
        {status: 404, content: null}, finalUrl)).toBeNull();
    });

    it('returns null if no Agentmap directive exists', () => {
      const robotsTxt = {
        status: 200,
        content: 'User-agent: *\nDisallow: /admin\nSitemap: https://example.com/sitemap.xml\n',
      };
      expect(AgentResourceDiscovery.getRobotsTxtAgentmap(robotsTxt, finalUrl)).toBeNull();
    });

    it('extracts absolute URL from Agentmap directive', () => {
      const robotsTxt = {
        status: 200,
        content: 'User-agent: *\nAgentmap: https://example.com/custom-catalog.json\n',
      };
      expect(AgentResourceDiscovery.getRobotsTxtAgentmap(robotsTxt, finalUrl))
        .toEqual('https://example.com/custom-catalog.json');
    });

    it('resolves relative URL from Agentmap directive', () => {
      const robotsTxt = {
        status: 200,
        content: 'User-agent: *\nAgentmap: /ard.json\n',
      };
      expect(AgentResourceDiscovery.getRobotsTxtAgentmap(robotsTxt, finalUrl))
        .toEqual('https://example.com/ard.json');
    });

    it('handles case-insensitivity in directive name', () => {
      const robotsTxt = {
        status: 200,
        content: 'agentmap: https://example.com/ai.json\n',
      };
      expect(AgentResourceDiscovery.getRobotsTxtAgentmap(robotsTxt, finalUrl))
        .toEqual('https://example.com/ai.json');
    });
  });

  describe('getHtmlLinksFromDom', () => {
    /**
     * @param {() => Promise<any>} evaluate
     * @return {LH.Gatherer.Context}
     */
    function contextWithEvaluate(evaluate) {
      return /** @type {LH.Gatherer.Context} */ (/** @type {unknown} */ ({
        driver: {executionContext: {evaluate}},
      }));
    }

    it('returns resolved absolute URLs for ard and ai-catalog links', async () => {
      const context = contextWithEvaluate(() => Promise.resolve({
        ard: '/ard.json',
        aiCatalog: '/ai-catalog.json',
      }));
      const result = await AgentResourceDiscovery.getHtmlLinksFromDom(context, finalUrl);
      expect(result).toEqual({
        ard: 'https://example.com/ard.json',
        aiCatalog: 'https://example.com/ai-catalog.json',
      });
    });

    it('returns nulls when DOM elements do not exist', async () => {
      const context = contextWithEvaluate(() => Promise.resolve({ard: null, aiCatalog: null}));
      const result = await AgentResourceDiscovery.getHtmlLinksFromDom(context, finalUrl);
      expect(result).toEqual({ard: null, aiCatalog: null});
    });

    it('returns nulls when evaluate throws', async () => {
      const context = contextWithEvaluate(() => Promise.reject(new Error('DOM evaluate error')));
      const result = await AgentResourceDiscovery.getHtmlLinksFromDom(context, finalUrl);
      expect(result).toEqual({ard: null, aiCatalog: null});
    });
  });

  describe('getHttpHeaderLinks', () => {
    /**
     * @param {Array<{name: string, value: string}>|null} responseHeaders
     * @param {{resourceType?: string, failed?: boolean}} [recordOverrides]
     * @return {LH.Gatherer.Context}
     */
    function contextWithResponseHeaders(responseHeaders, recordOverrides = {}) {
      return /** @type {LH.Gatherer.Context} */ (/** @type {unknown} */ ({
        gatherMode: 'navigation',
        baseArtifacts: {
          URL: {mainDocumentUrl: finalUrl, finalDisplayedUrl: finalUrl},
        },
        driver: {
          networkMonitor: {
            getRawRecords: () => {
              if (!responseHeaders) return [];
              return [{
                url: finalUrl,
                resourceType: 'Document',
                failed: false,
                responseHeaders,
                ...recordOverrides,
              }];
            },
          },
        },
      }));
    }

    it('returns nulls when gatherMode is not navigation', async () => {
      const context = /** @type {LH.Gatherer.Context} */ (/** @type {unknown} */ ({
        gatherMode: 'snapshot',
      }));
      const result = await AgentResourceDiscovery.getHttpHeaderLinks(context, finalUrl);
      expect(result).toEqual({ard: null, aiCatalog: null});
    });

    it('extracts and resolves rel="ard" and rel="ai-catalog" URLs', async () => {
      const context = contextWithResponseHeaders([{
        name: 'Link',
        value: '<https://example.com/header-ard.json>; rel="ard", </catalog.json>; rel=ai-catalog',
      }]);
      const result = await AgentResourceDiscovery.getHttpHeaderLinks(context, finalUrl);
      expect(result).toEqual({
        ard: 'https://example.com/header-ard.json',
        aiCatalog: 'https://example.com/catalog.json',
      });
    });

    it('matches rel values case-insensitively in Link headers', async () => {
      const context = contextWithResponseHeaders([{
        name: 'link',
        value: '<https://example.com/header-ard.json>; rel="ARD", </catalog.json>; rel="AI-Catalog"',
      }]);
      const result = await AgentResourceDiscovery.getHttpHeaderLinks(context, finalUrl);
      expect(result).toEqual({
        ard: 'https://example.com/header-ard.json',
        aiCatalog: 'https://example.com/catalog.json',
      });
    });

    it('reads both links across multiple Link header entries', async () => {
      const context = contextWithResponseHeaders([
        {name: 'Link', value: '</catalog.json>; rel=ai-catalog'},
        {name: 'link', value: '</header-ard.json>; rel="ard"'},
      ]);
      const result = await AgentResourceDiscovery.getHttpHeaderLinks(context, finalUrl);
      expect(result).toEqual({
        ard: 'https://example.com/header-ard.json',
        aiCatalog: 'https://example.com/catalog.json',
      });
    });

    it('returns nulls when Link header has neither relation', async () => {
      const context = contextWithResponseHeaders([
        {name: 'Link', value: '<https://example.com/styles.css>; rel="stylesheet"'},
      ]);
      const result = await AgentResourceDiscovery.getHttpHeaderLinks(context, finalUrl);
      expect(result).toEqual({ard: null, aiCatalog: null});
    });

    it('returns nulls when there is no main document record', async () => {
      const result = await AgentResourceDiscovery.getHttpHeaderLinks(
        contextWithResponseHeaders(null), finalUrl);
      expect(result).toEqual({ard: null, aiCatalog: null});
    });

    it('ignores failed and non-document records for the main document URL', async () => {
      const headers = [{name: 'Link', value: '</header-ard.json>; rel="ard"'}];
      expect(await AgentResourceDiscovery.getHttpHeaderLinks(
        contextWithResponseHeaders(headers, {failed: true}), finalUrl))
        .toEqual({ard: null, aiCatalog: null});
      expect(await AgentResourceDiscovery.getHttpHeaderLinks(
        contextWithResponseHeaders(headers, {resourceType: 'Fetch'}), finalUrl))
        .toEqual({ard: null, aiCatalog: null});
    });
  });
});

describe('AgentResourceDiscovery Gatherer', () => {
  const pageUrl = 'https://example.com/page';
  const wellKnown = 'https://example.com/.well-known/ard.json';
  const aiCatalogWellKnown = 'https://example.com/.well-known/ai-catalog.json';
  const manifest = {
    status: 200,
    content: '{"entries": []}',
    headers: {'content-type': 'application/json'},
  };

  /**
   * @param {object} options
   * @param {string|null} [options.robotsTxtContent]
   * @param {{ard?: string|null, aiCatalog?: string|null}} [options.domLinks]
   * @param {string|null} [options.linkHeader]
   * @param {Record<string, {status: number|null, content: string|null, headers?: Record<string, string>|null}|Error>} [options.responses]
   *   Responses by URL. Unlisted URLs return a 404; an Error is thrown instead of a response.
   */
  function getContext({robotsTxtContent = null, domLinks = {}, linkHeader = null, responses = {}}) {
    /** @type {string[]} */
    const fetched = [];
    const context = /** @type {LH.Gatherer.Context<'RobotsTxt'>} */ (/** @type {unknown} */ ({
      gatherMode: 'navigation',
      baseArtifacts: {
        URL: {mainDocumentUrl: pageUrl, finalDisplayedUrl: pageUrl},
      },
      dependencies: {
        RobotsTxt: {status: robotsTxtContent ? 200 : 404, content: robotsTxtContent},
      },
      driver: {
        executionContext: {
          evaluate: () => Promise.resolve({ard: null, aiCatalog: null, ...domLinks}),
        },
        networkMonitor: {
          getRawRecords: () => [{
            url: pageUrl,
            resourceType: 'Document',
            failed: false,
            responseHeaders: linkHeader ? [{name: 'link', value: linkHeader}] : [],
          }],
        },
        fetcher: {
          fetchResource: (/** @type {string} */ targetUrl) => {
            fetched.push(targetUrl);
            const response = responses[targetUrl];
            if (response instanceof Error) return Promise.reject(response);
            return Promise.resolve(response || {status: 404, content: null, headers: null});
          },
        },
      },
    }));
    return {context, fetched};
  }

  it('discovers catalog via robots.txt Agentmap directive', async () => {
    const {context} = getContext({
      robotsTxtContent: 'User-agent: *\nAgentmap: https://example.com/custom-catalog.json\n',
      responses: {
        'https://example.com/custom-catalog.json': {
          ...manifest,
          headers: {'content-type': 'application/json', 'access-control-allow-origin': '*'},
        },
      },
    });

    const artifact = await new AgentResourceDiscovery().getArtifact(context);

    expect(artifact.catalogUrl).toEqual('https://example.com/custom-catalog.json');
    expect(artifact.discoverySource).toEqual('robotsTxtAgentmap');
    expect(artifact.discoverySignals.robotsTxtAgentmap).toEqual('https://example.com/custom-catalog.json');
    expect(artifact.status).toEqual(200);
    expect(artifact.headers?.['content-type']).toEqual('application/json');
    expect(artifact.headers?.['access-control-allow-origin']).toEqual('*');
  });

  it('discovers catalog via <link rel="ard">', async () => {
    const {context} = getContext({
      domLinks: {ard: 'https://example.com/dom-ard.json'},
      responses: {'https://example.com/dom-ard.json': manifest},
    });

    const artifact = await new AgentResourceDiscovery().getArtifact(context);

    expect(artifact.catalogUrl).toEqual('https://example.com/dom-ard.json');
    expect(artifact.discoverySource).toEqual('htmlLink');
    expect(artifact.discoverySignals.htmlLink).toEqual('https://example.com/dom-ard.json');
  });

  it('discovers catalog via HTTP Link header with rel="ard"', async () => {
    const {context} = getContext({
      linkHeader: '<https://example.com/header-ard.json>; rel="ard"',
      responses: {'https://example.com/header-ard.json': manifest},
    });

    const artifact = await new AgentResourceDiscovery().getArtifact(context);

    expect(artifact.catalogUrl).toEqual('https://example.com/header-ard.json');
    expect(artifact.discoverySource).toEqual('httpHeaderLink');
    expect(artifact.discoverySignals.httpHeaderLink).toEqual('https://example.com/header-ard.json');
  });

  it('discovers catalog at /.well-known/ard.json without any other signal', async () => {
    const {context, fetched} = getContext({responses: {[wellKnown]: manifest}});

    const artifact = await new AgentResourceDiscovery().getArtifact(context);

    expect(artifact.catalogUrl).toEqual(wellKnown);
    expect(artifact.discoverySource).toEqual('wellKnown');
    expect(artifact.status).toEqual(200);
    expect(fetched).toEqual([wellKnown]);
  });

  it('prefers /.well-known/ard.json over predecessor ai-catalog signals', async () => {
    const {context, fetched} = getContext({
      domLinks: {aiCatalog: 'https://example.com/dom-catalog.json'},
      linkHeader: '<https://example.com/header-catalog.json>; rel="ai-catalog"',
      responses: {
        [wellKnown]: manifest,
        'https://example.com/dom-catalog.json': manifest,
        [aiCatalogWellKnown]: manifest,
      },
    });

    const artifact = await new AgentResourceDiscovery().getArtifact(context);

    expect(artifact.catalogUrl).toEqual(wellKnown);
    expect(artifact.discoverySource).toEqual('wellKnown');
    expect(artifact.discoverySignals.aiCatalogHtmlLink).toEqual('https://example.com/dom-catalog.json');
    expect(artifact.discoverySignals.aiCatalogHttpHeaderLink)
      .toEqual('https://example.com/header-catalog.json');
    expect(fetched).toEqual([wellKnown]);
  });

  it('falls back to <link rel="ai-catalog"> when /.well-known/ard.json is missing', async () => {
    const {context} = getContext({
      domLinks: {aiCatalog: 'https://example.com/dom-catalog.json'},
      responses: {'https://example.com/dom-catalog.json': manifest},
    });

    const artifact = await new AgentResourceDiscovery().getArtifact(context);

    expect(artifact.catalogUrl).toEqual('https://example.com/dom-catalog.json');
    expect(artifact.discoverySource).toEqual('aiCatalogHtmlLink');
  });

  it('falls back to Link rel="ai-catalog" when /.well-known/ard.json is missing', async () => {
    const {context} = getContext({
      linkHeader: '<https://example.com/header-catalog.json>; rel="ai-catalog"',
      responses: {'https://example.com/header-catalog.json': manifest},
    });

    const artifact = await new AgentResourceDiscovery().getArtifact(context);

    expect(artifact.catalogUrl).toEqual('https://example.com/header-catalog.json');
    expect(artifact.discoverySource).toEqual('aiCatalogHttpHeaderLink');
  });

  it('falls back to /.well-known/ai-catalog.json as a last resort', async () => {
    const {context, fetched} = getContext({responses: {[aiCatalogWellKnown]: manifest}});

    const artifact = await new AgentResourceDiscovery().getArtifact(context);

    expect(artifact.catalogUrl).toEqual(aiCatalogWellKnown);
    expect(artifact.discoverySource).toEqual('aiCatalogWellKnown');
    expect(artifact.status).toEqual(200);
    expect(artifact.failedSources).toEqual([]);
    expect(fetched).toEqual([wellKnown, aiCatalogWellKnown]);
  });

  it('reports the /.well-known/ard.json result when nothing is found', async () => {
    const {context} = getContext({});

    const artifact = await new AgentResourceDiscovery().getArtifact(context);

    expect(artifact.catalogUrl).toEqual(wellKnown);
    expect(artifact.discoverySource).toEqual('wellKnown');
    expect(artifact.status).toEqual(404);
    expect(artifact.discoverySignals).toEqual({
      robotsTxtAgentmap: null,
      htmlLink: null,
      httpHeaderLink: null,
      aiCatalogHtmlLink: null,
      aiCatalogHttpHeaderLink: null,
      wellKnown,
      aiCatalogWellKnown,
    });
    expect(artifact.failedSources).toEqual([]);
  });

  it('falls through a broken Agentmap to /.well-known/ard.json and records it', async () => {
    const {context, fetched} = getContext({
      robotsTxtContent: 'Agentmap: https://example.com/stale.json\n',
      responses: {[wellKnown]: manifest},
    });

    const artifact = await new AgentResourceDiscovery().getArtifact(context);

    expect(artifact.catalogUrl).toEqual(wellKnown);
    expect(artifact.discoverySource).toEqual('wellKnown');
    expect(artifact.status).toEqual(200);
    expect(artifact.failedSources).toEqual([
      {source: 'robotsTxtAgentmap', url: 'https://example.com/stale.json', status: 404},
    ]);
    expect(fetched).toEqual(['https://example.com/stale.json', wellKnown]);
  });

  it('falls through broken rel="ard" links to a legacy link, recording each', async () => {
    const {context} = getContext({
      domLinks: {ard: 'https://example.com/dom-ard.json', aiCatalog: 'https://example.com/dom-catalog.json'},
      linkHeader: '<https://example.com/header-ard.json>; rel="ard"',
      responses: {
        'https://example.com/dom-ard.json': {status: 500, content: null},
        'https://example.com/dom-catalog.json': manifest,
      },
    });

    const artifact = await new AgentResourceDiscovery().getArtifact(context);

    expect(artifact.catalogUrl).toEqual('https://example.com/dom-catalog.json');
    expect(artifact.discoverySource).toEqual('aiCatalogHtmlLink');
    // The probed /.well-known/ard.json 404 is not recorded.
    expect(artifact.failedSources).toEqual([
      {source: 'htmlLink', url: 'https://example.com/dom-ard.json', status: 500},
      {source: 'httpHeaderLink', url: 'https://example.com/header-ard.json', status: 404},
    ]);
  });

  it('treats a 200 response with no content as a failed location', async () => {
    const {context} = getContext({
      domLinks: {ard: 'https://example.com/empty.json'},
      responses: {
        'https://example.com/empty.json': {status: 200, content: ''},
        [wellKnown]: manifest,
      },
    });

    const artifact = await new AgentResourceDiscovery().getArtifact(context);

    expect(artifact.discoverySource).toEqual('wellKnown');
    expect(artifact.failedSources).toEqual([
      {source: 'htmlLink', url: 'https://example.com/empty.json', status: 200},
    ]);
  });

  it('records the error message when an advertised location cannot be fetched', async () => {
    const {context} = getContext({
      domLinks: {ard: 'https://example.com/unreachable.json'},
      responses: {
        'https://example.com/unreachable.json': new Error('Timed out fetching resource'),
        [wellKnown]: manifest,
      },
    });

    const artifact = await new AgentResourceDiscovery().getArtifact(context);

    expect(artifact.discoverySource).toEqual('wellKnown');
    expect(artifact.failedSources).toEqual([{
      source: 'htmlLink',
      url: 'https://example.com/unreachable.json',
      status: null,
      errorMessage: 'Timed out fetching resource',
    }]);
  });

  it('does not fall back to ai-catalog.json on a soft-404 200 HTML response', async () => {
    const {context, fetched} = getContext({
      responses: {
        [wellKnown]: {
          status: 200,
          content: '<!doctype html><title>Not Found</title>',
          headers: {'content-type': 'text/html'},
        },
        [aiCatalogWellKnown]: manifest,
      },
    });

    const artifact = await new AgentResourceDiscovery().getArtifact(context);

    expect(artifact.catalogUrl).toEqual(wellKnown);
    expect(artifact.discoverySource).toEqual('wellKnown');
    expect(artifact.status).toEqual(200);
    expect(artifact.content).toEqual('<!doctype html><title>Not Found</title>');
    expect(fetched).toEqual([wellKnown]);
  });

  it('reports the first broken advertised location when nothing loads', async () => {
    const {context, fetched} = getContext({
      robotsTxtContent: 'Agentmap: https://example.com/stale.json\n',
      linkHeader: '<https://example.com/header-catalog.json>; rel="ai-catalog"',
      responses: {
        'https://example.com/stale.json': {status: 410, content: null},
      },
    });

    const artifact = await new AgentResourceDiscovery().getArtifact(context);

    expect(artifact.catalogUrl).toEqual('https://example.com/stale.json');
    expect(artifact.discoverySource).toEqual('robotsTxtAgentmap');
    expect(artifact.status).toEqual(410);
    expect(artifact.failedSources).toEqual([
      {source: 'robotsTxtAgentmap', url: 'https://example.com/stale.json', status: 410},
      {source: 'aiCatalogHttpHeaderLink', url: 'https://example.com/header-catalog.json', status: 404},
    ]);
    expect(fetched).toEqual([
      'https://example.com/stale.json',
      wellKnown,
      'https://example.com/header-catalog.json',
      aiCatalogWellKnown,
    ]);
  });

  it('fetches and reports a URL only once when several signals share it', async () => {
    const {context, fetched} = getContext({
      domLinks: {ard: wellKnown},
      linkHeader: `<${wellKnown}>; rel="ard"`,
    });

    const artifact = await new AgentResourceDiscovery().getArtifact(context);

    expect(artifact.failedSources).toEqual([{source: 'htmlLink', url: wellKnown, status: 404}]);
    expect(fetched).toEqual([wellKnown, aiCatalogWellKnown]);
  });

  it('prioritizes robots.txt, then rel="ard" in the DOM, then the Link header', async () => {
    const {context} = getContext({
      robotsTxtContent: 'Agentmap: https://example.com/robots-catalog.json\n',
      domLinks: {ard: 'https://example.com/dom-ard.json'},
      linkHeader: '<https://example.com/header-ard.json>; rel="ard"',
      responses: {'https://example.com/robots-catalog.json': manifest},
    });

    const artifact = await new AgentResourceDiscovery().getArtifact(context);

    expect(artifact.catalogUrl).toEqual('https://example.com/robots-catalog.json');
    expect(artifact.discoverySignals.robotsTxtAgentmap).toEqual('https://example.com/robots-catalog.json');
    expect(artifact.discoverySignals.htmlLink).toEqual('https://example.com/dom-ard.json');
    expect(artifact.discoverySignals.httpHeaderLink).toEqual('https://example.com/header-ard.json');

    const {context: noRobots} = getContext({
      domLinks: {ard: 'https://example.com/dom-ard.json'},
      linkHeader: '<https://example.com/header-ard.json>; rel="ard"',
    });
    expect((await new AgentResourceDiscovery().getArtifact(noRobots)).discoverySource)
      .toEqual('htmlLink');
  });

  it('handles fetch failure gracefully and captures errorMessage', async () => {
    const context = /** @type {LH.Gatherer.Context<'RobotsTxt'>} */ (/** @type {unknown} */ ({
      gatherMode: 'navigation',
      baseArtifacts: {
        URL: {finalDisplayedUrl: pageUrl},
      },
      dependencies: {
        RobotsTxt: {status: 404, content: null},
      },
      driver: {
        executionContext: {
          evaluate: () => Promise.resolve({ard: null, aiCatalog: null}),
        },
        networkMonitor: {
          getRawRecords: () => [],
        },
        fetcher: {
          fetchResource: () => Promise.reject(new Error('Connection refused')),
        },
      },
    }));

    const artifact = await new AgentResourceDiscovery().getArtifact(context);

    expect(artifact.catalogUrl).toEqual(wellKnown);
    expect(artifact.status).toBeNull();
    expect(artifact.content).toBeNull();
    expect(artifact.errorMessage).toEqual('Connection refused');
  });
});
