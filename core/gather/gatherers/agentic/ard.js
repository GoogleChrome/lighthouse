/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Gatherer that discovers and fetches a site's Agentic Resource Discovery (ARD)
 * manifest, following the discovery mechanisms and consumer resolution rules in ARD §5.1.
 * @see https://agenticresourcediscovery.org/spec/
 */

import LinkHeader from 'http-link-header';

import log from '../../../lib/lighthouse-logger.js';
import BaseGatherer from '../../base-gatherer.js';
import {Fetcher} from '../../fetcher.js';
import RobotsTxt from '../seo/robots-txt.js';
import * as Lantern from '../../../lib/lantern/lantern.js';

/**
 * Link relations and well-known paths for ARD entry sources. A consumer MUST honour both
 * relations and fetch both paths (ARD §5.1); `ai-catalog` is the name new publishers use.
 */
const REL_ARD = 'ard';
const REL_AI_CATALOG = 'ai-catalog';

const WELL_KNOWN_PATH = '/.well-known/ard.json';
const AI_CATALOG_WELL_KNOWN_PATH = '/.well-known/ai-catalog.json';

const HTTP_OK = 200;

/** @typedef {{ard: string|null, aiCatalog: string|null}} ArdLinks */

/** @typedef {LH.Artifacts['AgentResourceDiscovery']['discoverySignals']} DiscoverySignals */

/**
 * @typedef FetchResult
 * @property {number|null} status
 * @property {string|null} content
 * @property {Record<string, string>|null} headers
 * @property {string} [errorMessage]
 */

/**
 * A location to try when resolving the manifest. `advertised` locations are ones the site
 * points at (robots.txt, link tags, Link headers); the well-known paths are probed by
 * Lighthouse, so a failure there is not the site's fault and is not reported.
 * @typedef ManifestCandidate
 * @property {LH.Artifacts.ArdDiscoverySource} source
 * @property {string|null} url
 * @property {boolean} advertised
 */

/**
 * ARD §5.1 orders a response's `Link` header, then its `<link>` elements, then the well-known
 * paths. Within each, `ai-catalog` comes first, as in the conformance test's publisher
 * resolution. The spec gives the Agentmap directive no rank; it is the most explicit signal.
 * @type {ReadonlyArray<LH.Artifacts.ArdDiscoverySource>}
 */
const SOURCE_PRIORITY = [
  'robotsTxtAgentmap',
  'aiCatalogHttpHeaderLink',
  'httpHeaderLink',
  'aiCatalogHtmlLink',
  'htmlLink',
  'aiCatalogWellKnown',
  'wellKnown',
];

/** @type {Set<LH.Artifacts.ArdDiscoverySource>} */
const PROBED_SOURCES = new Set(['wellKnown', 'aiCatalogWellKnown']);

/**
 * @param {DiscoverySignals} discoverySignals
 * @return {ManifestCandidate[]}
 */
function getManifestCandidates(discoverySignals) {
  return SOURCE_PRIORITY.map(source => ({
    source,
    url: discoverySignals[source],
    advertised: !PROBED_SOURCES.has(source),
  }));
}

/**
 * @param {FetchResult} fetchResult
 * @return {fetchResult is FetchResult & {content: string}}
 */
function isLoaded(fetchResult) {
  return fetchResult.status === HTTP_OK && Boolean(fetchResult.content);
}

/**
 * @param {number|null} status
 * @return {boolean}
 */
function isClientError(status) {
  return status !== null && status >= 400 && status < 500;
}

/**
 * @param {string} content
 * @return {boolean}
 */
function isJson(content) {
  try {
    JSON.parse(content);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolves `href` against `baseUrl`, returning null for empty or unparseable values.
 * @param {string|null|undefined} href
 * @param {string} baseUrl
 * @return {string|null}
 */
function resolveUrl(href, baseUrl) {
  if (!href) return null;
  try {
    return new URL(href, baseUrl).href;
  } catch {
    return null;
  }
}

/**
 * Runs in the page. Returns the `href` of the first `<link>` for each relation, or null.
 * @param {string} relArd
 * @param {string} relAiCatalog
 * @return {ArdLinks}
 */
function getArdLinksInDOM(relArd, relAiCatalog) {
  /** @param {string} rel */
  const getHref = rel => {
    const link = document.querySelector(`link[rel~="${rel}" i]`);
    return link instanceof HTMLLinkElement ? link.href : null;
  };
  return {ard: getHref(relArd), aiCatalog: getHref(relAiCatalog)};
}

/** @type {ArdLinks} */
const NO_LINKS = {ard: null, aiCatalog: null};

class AgentResourceDiscovery extends BaseGatherer {
  /** @type {LH.Gatherer.GathererMeta<'RobotsTxt'>} */
  meta = {
    supportedModes: ['snapshot', 'navigation'],
    dependencies: {RobotsTxt: RobotsTxt.symbol},
  };

  /**
   * Returns the absolute URL from the first `Agentmap:` directive in robots.txt, if any.
   * @param {LH.Artifacts['RobotsTxt']|null|undefined} robotsTxt
   * @param {string} finalDisplayedUrl
   * @return {string|null}
   */
  static getRobotsTxtAgentmap(robotsTxt, finalDisplayedUrl) {
    if (!robotsTxt?.content) return null;
    const match = robotsTxt.content.match(/^\s*Agentmap:\s*(\S+)/im);
    if (!match) return null;
    return resolveUrl(match[1], finalDisplayedUrl);
  }

  /**
   * Finds `<link rel="ard">` and `<link rel="ai-catalog">` in the page.
   * @param {LH.Gatherer.Context} context
   * @param {string} finalDisplayedUrl
   * @return {Promise<ArdLinks>}
   */
  static async getHtmlLinksFromDom(context, finalDisplayedUrl) {
    try {
      const links = await context.driver.executionContext.evaluate(getArdLinksInDOM, {
        args: [REL_ARD, REL_AI_CATALOG],
        useIsolation: true,
      });
      return {
        ard: resolveUrl(links?.ard, finalDisplayedUrl),
        aiCatalog: resolveUrl(links?.aiCatalog, finalDisplayedUrl),
      };
    } catch (err) {
      log.verbose('AgentResourceDiscovery', `Could not read link tags: ${err.message}`);
      return NO_LINKS;
    }
  }

  /**
   * Finds `rel="ard"` and `rel="ai-catalog"` in the main document's HTTP `Link` header.
   * @param {LH.Gatherer.Context} context
   * @param {string} finalDisplayedUrl
   * @return {Promise<ArdLinks>}
   */
  static async getHttpHeaderLinks(context, finalDisplayedUrl) {
    if (context.gatherMode !== 'navigation') return NO_LINKS;

    const {mainDocumentUrl} = context.baseArtifacts.URL;
    if (!mainDocumentUrl) return NO_LINKS;

    try {
      // Read the headers from the network monitor rather than a DevtoolsLog dependency, since
      // this gatherer also supports snapshot mode and so cannot depend on DevtoolsLog.
      const records = context.driver.networkMonitor.getRawRecords();
      const mainResource = Lantern.Core.NetworkAnalyzer.findLastDocumentForUrl(
        records,
        mainDocumentUrl
      );
      if (!mainResource) return NO_LINKS;

      // NetworkRequest already splits multi-value headers into separate entries.
      const refs = mainResource.responseHeaders
        .filter(header => header.name.toLowerCase() === 'link')
        .flatMap(header => LinkHeader.parse(header.value).refs);
      /** @param {string} rel */
      const getUri = rel =>
        resolveUrl(refs.find(ref => ref.rel?.toLowerCase() === rel)?.uri, finalDisplayedUrl);
      return {ard: getUri(REL_ARD), aiCatalog: getUri(REL_AI_CATALOG)};
    } catch (err) {
      log.verbose('AgentResourceDiscovery', `Could not read Link header: ${err.message}`);
      return NO_LINKS;
    }
  }

  /**
   * Fetches a candidate manifest URL. Never throws; network errors are returned as a
   * null status with an `errorMessage`.
   * @param {LH.Gatherer.Context} context
   * @param {string} url
   * @return {Promise<FetchResult>}
   */
  static async fetchManifest(context, url) {
    try {
      const {status, content, headers} = await context.driver.fetcher.fetchResource(url);
      return {status, content, headers: headers || null};
    } catch (err) {
      log.error('AgentResourceDiscovery', err);
      return {status: null, content: null, headers: null, errorMessage: err.message};
    }
  }

  /**
   * @param {Array<{source: LH.Artifacts.ArdDiscoverySource, url: string, fetchResult: FetchResult}>} attempts
   * @return {LH.Artifacts['AgentResourceDiscovery']['failedSources']}
   */
  static toFailedSources(attempts) {
    return attempts.map(({source, url, fetchResult}) => ({
      source,
      url,
      status: fetchResult.status,
      errorMessage: fetchResult.errorMessage,
    }));
  }

  /**
   * Tries each advertised candidate in order and returns the first that loads; the ones that
   * fail are recorded in `failedSources`. If none loads, both well-known paths are fetched,
   * because a consumer reads both. If nothing loads at all, the result describes the first
   * advertised location that failed, or else a well-known path.
   * @param {LH.Gatherer.Context} context
   * @param {ManifestCandidate[]} candidates
   * @return {Promise<{
   *   discoverySource: LH.Artifacts.ArdDiscoverySource,
   *   catalogUrl: string,
   *   fetchResult: FetchResult,
   *   failedSources: LH.Artifacts['AgentResourceDiscovery']['failedSources'],
   *   conflictingWellKnownUrl?: string,
   * }>}
   */
  static async resolveManifest(context, candidates) {
    /** @typedef {{source: LH.Artifacts.ArdDiscoverySource, url: string, fetchResult: FetchResult}} Attempt */
    /** @type {Attempt[]} */
    const failedAdvertised = [];
    /** @type {Attempt[]} */
    const probes = [];

    for (const {source, url, advertised} of candidates) {
      if (!url || failedAdvertised.some(attempt => attempt.url === url)) continue;

      const fetchResult = await AgentResourceDiscovery.fetchManifest(context, url);
      if (!advertised) {
        probes.push({source, url, fetchResult});
      } else if (isLoaded(fetchResult)) {
        return {discoverySource: source, catalogUrl: url, fetchResult,
          failedSources: AgentResourceDiscovery.toFailedSources(failedAdvertised)};
      } else {
        failedAdvertised.push({source, url, fetchResult});
      }
    }

    // A host that answers unknown paths with a 200 HTML page serves a body at both well-known
    // paths, so a body that parses as JSON is preferred and only two JSON bodies are compared.
    // Such a page also does not stand in for a location the site advertised.
    const loaded = probes.filter(probe => isLoaded(probe.fetchResult));
    const manifests = loaded.filter(probe => isJson(probe.fetchResult.content || ''));
    const resolved = manifests[0] || failedAdvertised[0] || loaded[0] ||
      probes.find(probe =>
        !isClientError(probe.fetchResult.status) &&
        !Fetcher.isCspViolationError(probe.fetchResult.errorMessage)) ||
      probes.find(probe => !isClientError(probe.fetchResult.status)) ||
      probes[0];
    if (!resolved) throw new Error('ARD discovery attempted no candidates');

    const conflicting = manifests.find(probe =>
      probe !== resolved && probe.fetchResult.content !== resolved.fetchResult.content);

    return {
      discoverySource: resolved.source,
      catalogUrl: resolved.url,
      fetchResult: resolved.fetchResult,
      failedSources: AgentResourceDiscovery.toFailedSources(failedAdvertised),
      conflictingWellKnownUrl: conflicting?.url,
    };
  }

  /**
   * Resolves the manifest following ARD §5.1: the locations the site advertises first, then
   * the two well-known paths consumers MUST fetch.
   * @param {LH.Gatherer.Context<'RobotsTxt'>} context
   * @return {Promise<LH.Artifacts['AgentResourceDiscovery']>}
   */
  async getArtifact(context) {
    const {finalDisplayedUrl} = context.baseArtifacts.URL;
    const robotsTxtAgentmap = AgentResourceDiscovery.getRobotsTxtAgentmap(
      context.dependencies.RobotsTxt, finalDisplayedUrl);
    const [htmlLinks, httpHeaderLinks] = await Promise.all([
      AgentResourceDiscovery.getHtmlLinksFromDom(context, finalDisplayedUrl),
      AgentResourceDiscovery.getHttpHeaderLinks(context, finalDisplayedUrl),
    ]);

    /** @type {DiscoverySignals} */
    const discoverySignals = {
      robotsTxtAgentmap,
      htmlLink: htmlLinks.ard,
      httpHeaderLink: httpHeaderLinks.ard,
      aiCatalogHtmlLink: htmlLinks.aiCatalog,
      aiCatalogHttpHeaderLink: httpHeaderLinks.aiCatalog,
      wellKnown: new URL(WELL_KNOWN_PATH, finalDisplayedUrl).href,
      aiCatalogWellKnown: new URL(AI_CATALOG_WELL_KNOWN_PATH, finalDisplayedUrl).href,
    };

    const candidates = getManifestCandidates(discoverySignals);
    const {discoverySource, catalogUrl, fetchResult, failedSources, conflictingWellKnownUrl} =
      await AgentResourceDiscovery.resolveManifest(context, candidates);

    return {
      ...fetchResult,
      catalogUrl,
      discoverySource,
      discoverySignals,
      failedSources,
      conflictingWellKnownUrl,
    };
  }
}

export default AgentResourceDiscovery;
