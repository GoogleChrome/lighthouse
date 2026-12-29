/**
 * @license
 * Copyright 2024 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import {Audit} from './audit.js';
import {MainResource} from '../computed/main-resource.js';
import * as i18n from '../lib/i18n/i18n.js';

const UIStrings = {
  /** Title of a Lighthouse audit that evaluates the security of a page's HSTS header. "HSTS" stands for "HTTP Strict Transport Security". */
  title: 'Use a strong HSTS policy',
  /** Description of a Lighthouse audit that evaluates the security of a page's HSTS header. This is displayed after a user expands the section to see more. No character length limits. The last sentence starting with 'Learn' becomes link text to additional documentation. "HSTS" stands for "HTTP Strict Transport Security". */
  description: 'Deployment of the HSTS header significantly ' +
    'reduces the risk of downgrading HTTP connections and eavesdropping attacks. ' +
    'A rollout in stages, starting with a low max-age is recommended. ' +
    '[Learn more about using a strong HSTS policy.](https://developer.chrome.com/docs/lighthouse/best-practices/has-hsts)',
  /** Summary text for the results of a Lighthouse audit that evaluates the HSTS header. This is displayed if no HSTS header is deployed. "HSTS" stands for "HTTP Strict Transport Security". */
  noHsts: 'No HSTS header found',
  /** Summary text for the results of a Lighthouse audit that evaluates the HSTS header. This is displayed if the preload directive is missing. "HSTS" stands for "HTTP Strict Transport Security". */
  noPreload: 'No `preload` directive found',
  /** Summary text for the results of a Lighthouse audit that evaluates the HSTS header. This is displayed if the includeSubDomains directive is missing. "HSTS" stands for "HTTP Strict Transport Security". */
  noSubdomain: 'No `includeSubDomains` directive found',
  /** Summary text for the results of a Lighthouse audit that evaluates the HSTS header. This is displayed if the max-age directive is missing. "HSTS" stands for "HTTP Strict Transport Security". */
  noMaxAge: 'No `max-age` directive',
  /** Summary text for the results of a Lighthouse audit that evaluates the HSTS header. This is displayed if the provided duration for the max-age directive is too low. "HSTS" stands for "HTTP Strict Transport Security". */
  lowMaxAge: '`max-age` is too low',
  /** Table item value calling out the presence of a syntax error. */
  invalidSyntax: 'Invalid syntax',
  /** Label for a column in a data table; entries will be a directive of the HSTS header. "HSTS" stands for "HTTP Strict Transport Security". */
  columnDirective: 'Directive',
  /** Label for a column in a data table; entries will be the severity of an issue with the HSTS header. "HSTS" stands for "HTTP Strict Transport Security". */
  columnSeverity: 'Severity',
};

const str_ = i18n.createIcuMessageFn(import.meta.url, UIStrings);

// Keep in sync with Chromium HSTS preload entries whose `policy` is
// `public-suffix`, `mode` is `force-https`, and `include_subdomains` is true:
// https://source.chromium.org/chromium/chromium/src/+/main:net/http/transport_security_state_static.json
// Ideally Chromium would expose static HSTS preload status via a trace event
// (or CDP) so Lighthouse wouldn't need to maintain this static list.
const HSTS_PRELOADED_PUBLIC_SUFFIXES = new Set([
  'amazon',
  'android',
  'app',
  'audible',
  'azure',
  'bank',
  'bing',
  'bmoattachments.org',
  'boo',
  'channel',
  'chrome',
  'cnpy.gdn',
  'dad',
  'day',
  'dev',
  'eat',
  'esq',
  'fire',
  'fly',
  'foo',
  'fujitsu',
  'gentapps.com',
  'gle',
  'gmail',
  'google',
  'hangout',
  'here',
  'hotmail',
  'imdb',
  'ing',
  'insurance',
  'kindle',
  'meet',
  'meme',
  'microsoft',
  'mov',
  'new',
  'nexus',
  'now.sh',
  'office',
  'onavstack.net',
  'page',
  'phd',
  'play',
  'prime',
  'prof',
  'rsvp',
  'search',
  'service.gov.scot',
  'silk',
  'skype',
  'web',
  'windows',
  'xbox',
  'xn--cckwcxetd',
  'xn--jlq480n2rg',
  'youtube',
  'zappos',
  'zip',
]);

class HasHsts extends Audit {
  /**
   * @return {LH.Audit.Meta}
   */
  static get meta() {
    return {
      id: 'has-hsts',
      scoreDisplayMode: Audit.SCORING_MODES.INFORMATIVE,
      title: str_(UIStrings.title),
      description: str_(UIStrings.description),
      requiredArtifacts: ['DevtoolsLog', 'URL'],
      supportedModes: ['navigation'],
    };
  }


  /**
   * @param {LH.Artifacts} artifacts
   * @param {LH.Audit.Context} context
   * @return {Promise<string[]>}
   */
  static async getRawHsts(artifacts, context) {
    const devtoolsLog = artifacts.DevtoolsLog;
    const mainResource =
        await MainResource.request({devtoolsLog, URL: artifacts.URL}, context);

    let hstsHeaders =
        mainResource.responseHeaders
            .filter(h => {
              return h.name.toLowerCase() === 'strict-transport-security';
            })
            .flatMap(h => h.value.split(';'));

    // Sanitize the header value / directives.
    hstsHeaders = hstsHeaders.map(v => v.trim().toLowerCase());

    return hstsHeaders;
  }

  /**
   * @param {string} hstsDirective
   * @param {LH.IcuMessage | string} findingDescription
   * @param {LH.IcuMessage=} severity
   * @return {LH.Audit.Details.TableItem}
   */
  static findingToTableItem(hstsDirective, findingDescription, severity) {
    return {
      directive: hstsDirective,
      description: findingDescription,
      severity,
    };
  }

  /**
   * @param {string=} url
   * @return {boolean}
   */
  static isUrlCoveredByHstsPreloadedPublicSuffix(url) {
    if (!url) return false;

    let hostname;
    try {
      hostname = new URL(url).hostname.toLowerCase().replace(/\.$/, '');
    } catch {
      return false;
    }

    const labels = hostname.split('.');
    for (let i = 0; i < labels.length; i++) {
      if (HSTS_PRELOADED_PUBLIC_SUFFIXES.has(labels.slice(i).join('.'))) {
        return true;
      }
    }

    return false;
  }

  /**
   * @param {string[]} hstsHeaders
   * @param {string=} mainDocumentUrl
   * @return {{score: number, results: LH.Audit.Details.TableItem[]}}
   */
  static constructResults(hstsHeaders, mainDocumentUrl) {
    const rawHsts = [...hstsHeaders];
    const allowedDirectives = ['includesubdomains', 'preload'];
    const isMaxAgeDirective =
      (/** @type {string} */ d) => /^max-age(?=$|[^!#$%&'*+\-.^_`|~0-9a-z])/.test(d);
    const violations = [];
    const warnings = [];
    const syntax = [];
    const hasPublicSuffixPreload =
        this.isUrlCoveredByHstsPreloadedPublicSuffix(mainDocumentUrl);

    if (!rawHsts.length) {
      return {
        score: 0,
        results: [{
          severity: str_(i18n.UIStrings.itemSeverityHigh),
          description: str_(UIStrings.noHsts),
          directive: undefined,
        }],
      };
    }

    // No max-age is a violation and renders the HSTS header useless.
    if (!hstsHeaders.some(isMaxAgeDirective)) {
      violations.push({
        severity: str_(i18n.UIStrings.itemSeverityHigh),
        description: str_(UIStrings.noMaxAge),
        directive: 'max-age',
      });
    }

    if (!hstsHeaders.toString().includes('includesubdomains')) {
      // No includeSubdomains might be even wanted. But would be preferred.
      warnings.push({
        severity: str_(i18n.UIStrings.itemSeverityMedium),
        description: str_(UIStrings.noSubdomain),
        directive: 'includeSubDomains',
      });
    }

    if (!hstsHeaders.toString().includes('preload') && !hasPublicSuffixPreload) {
      // No preload might be even wanted. But would be preferred.
      warnings.push({
        severity: str_(i18n.UIStrings.itemSeverityMedium),
        description: str_(UIStrings.noPreload),
        directive: 'preload',
      });
    }

    for (const actualDirective of hstsHeaders) {
      // RFC 6797 allows empty directives, e.g. from a trailing `;`.
      if (!actualDirective) continue;

      if (isMaxAgeDirective(actualDirective)) {
        // RFC 6797 allows the value as a quoted-string, e.g. `max-age="1337"`.
        const maxAge = actualDirective.match(/^max-age[ \t]*=[ \t]*("?)(\d+)\1$/)?.[2];
        if (!maxAge) {
          // Browsers ignore the whole header, e.g. `max-age=31536000, includeSubDomains`.
          violations.push({
            severity: str_(i18n.UIStrings.itemSeverityHigh),
            description: str_(UIStrings.invalidSyntax),
            directive: actualDirective,
          });
        } else if (parseInt(maxAge, 10) < 31536000) {
          // We recommend 2y max-age. But if it's lower than 1y, it's a violation.
          violations.push({
            severity: str_(i18n.UIStrings.itemSeverityHigh),
            description: str_(UIStrings.lowMaxAge),
            directive: 'max-age',
          });
        }
      } else if (!allowedDirectives.includes(actualDirective)) {
        // If there is a directive that's not an official HSTS directive.
        syntax.push({
          severity: str_(i18n.UIStrings.itemSeverityLow),
          description: str_(UIStrings.invalidSyntax),
          directive: actualDirective,
        });
      }
    }

    const results = [
      ...violations.map(
          f => this.findingToTableItem(
              f.directive, f.description,
              str_(i18n.UIStrings.itemSeverityHigh))),
      ...warnings.map(
          f => this.findingToTableItem(
              f.directive, f.description,
              str_(i18n.UIStrings.itemSeverityMedium))),
      ...syntax.map(
          f => this.findingToTableItem(
              f.directive, f.description,
              str_(i18n.UIStrings.itemSeverityLow))),
    ];
    return {score: violations.length || syntax.length ? 0 : 1, results};
  }

  /**
   * @param {LH.Artifacts} artifacts
   * @param {LH.Audit.Context} context
   * @return {Promise<LH.Audit.Product>}
   */
  static async audit(artifacts, context) {
    // A soft navigation has no document request, so there is no document response to audit.
    if (context.settings?.softNavigation) return {score: null, notApplicable: true};

    const hstsHeaders = await this.getRawHsts(artifacts, context);
    const {score, results} =
      this.constructResults(hstsHeaders, artifacts.URL.mainDocumentUrl);

    /** @type {LH.Audit.Details.Table['headings']} */
    const headings = [
      /* eslint-disable max-len */
      {key: 'description', valueType: 'text', subItemsHeading: {key: 'description'}, label: str_(i18n.UIStrings.columnDescription)},
      {key: 'directive', valueType: 'code', subItemsHeading: {key: 'directive'}, label: str_(UIStrings.columnDirective)},
      {key: 'severity', valueType: 'text', subItemsHeading: {key: 'severity'}, label: str_(UIStrings.columnSeverity)},
      /* eslint-enable max-len */
    ];
    const details = Audit.makeTableDetails(headings, results);

    return {
      score,
      notApplicable: !results.length,
      details,
    };
  }
}

export default HasHsts;
export {UIStrings};
