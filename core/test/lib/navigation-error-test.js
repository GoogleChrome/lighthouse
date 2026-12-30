/**
 * @license
 * Copyright 2021 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  getNetworkError,
  getInterstitialError,
  getPageLoadError,
  getNonHtmlError,
} from '../../lib/navigation-error.js';
import {NetworkRequest} from '../../lib/network-request.js';

const LoadFailureMode = /** @type {const} */ ({
  fatal: 'fatal',
  ignore: 'ignore',
  warn: 'warn',
});

/**
 * Unless the test specifies otherwise, all status codes will be 200.
 * @return {NetworkRequest}
 */
function makeNetworkRequest() {
  const record = new NetworkRequest();
  record.statusCode = 200;
  return record;
}

describe('#getNetworkError', () => {
  /**
   * @param {NetworkRequest=} mainRecord
   * @param {{warnings: Array<string | LH.IcuMessage>, ignoreStatusCode?: LH.Config.Settings['ignoreStatusCode']}=} context
   */
  function getAndExpectError(mainRecord, context) {
    const error = getNetworkError(mainRecord, {warnings: [], ...context});
    if (!error) throw new Error('expected a network error');
    return error;
  }

  it('passes when the page is loaded', () => {
    const url = 'http://the-page.com';
    const mainRecord = makeNetworkRequest();
    mainRecord.url = url;
    expect(getNetworkError(mainRecord, {warnings: []})).toBeUndefined();
  });

  it('fails when page fails to load', () => {
    const url = 'http://the-page.com';
    const mainRecord = makeNetworkRequest();
    mainRecord.url = url;
    mainRecord.failed = true;
    mainRecord.localizedFailDescription = 'foobar';
    const error = getAndExpectError(mainRecord);
    expect(error.message).toEqual('FAILED_DOCUMENT_REQUEST');
    expect(error.code).toEqual('FAILED_DOCUMENT_REQUEST');
    expect(error.friendlyMessage).toBeDisplayString(
      /^Lighthouse was unable to reliably load.*foobar/
    );
  });

  it('fails when page times out', () => {
    const error = getAndExpectError(undefined);
    expect(error.message).toEqual('NO_DOCUMENT_REQUEST');
    expect(error.code).toEqual('NO_DOCUMENT_REQUEST');
    expect(error.friendlyMessage).toBeDisplayString(/^Lighthouse was unable to reliably load/);
  });

  it('warns when page returns with a 404 with flag', () => {
    const url = 'http://the-page.com';
    const mainRecord = makeNetworkRequest();
    mainRecord.url = url;
    mainRecord.statusCode = 404;
    const context = {
      url,
      networkRecords: [mainRecord],
      warnings: [],
      loadFailureMode: LoadFailureMode.warn,
      ignoreStatusCode: true,
    };

    const error = getNetworkError(mainRecord, context);
    expect(error).toBeUndefined();
    expect(context.warnings[0]).toBeDisplayString(/^Lighthouse was unable to reliably load/);
  });

  it('fails when page returns with a 404 without flag', () => {
    const url = 'http://the-page.com';
    const mainRecord = makeNetworkRequest();
    mainRecord.url = url;
    mainRecord.statusCode = 404;
    const context = {
      url,
      networkRecords: [mainRecord],
      warnings: [],
      loadFailureMode: LoadFailureMode.warn,
    };

    const error = getAndExpectError(mainRecord, context);
    expect(error).toBeDefined();
    expect(error.message).toEqual('ERRORED_DOCUMENT_REQUEST');
    expect(error.code).toEqual('ERRORED_DOCUMENT_REQUEST');
    expect(error.friendlyMessage).toBeDisplayString(/^Lighthouse was unable to reliably load.*404/);
  });

  it('fails when page returns with a 500 without flag', () => {
    const url = 'http://the-page.com';
    const mainRecord = makeNetworkRequest();
    mainRecord.url = url;
    mainRecord.statusCode = 500;
    const error = getAndExpectError(mainRecord);
    expect(error.message).toEqual('ERRORED_DOCUMENT_REQUEST');
    expect(error.code).toEqual('ERRORED_DOCUMENT_REQUEST');
    expect(error.friendlyMessage).toBeDisplayString(/^Lighthouse was unable to reliably load.*500/);
  });

  it('uses standard message for plain 403 without WAF headers', () => {
    const mainRecord = makeNetworkRequest();
    mainRecord.url = 'http://the-page.com';
    mainRecord.statusCode = 403;
    mainRecord.responseHeaders = [
      {name: 'Server', value: 'nginx'},
      {name: 'Content-Type', value: 'text/html'},
    ];
    const error = getAndExpectError(mainRecord);
    expect(error.message).toEqual('ERRORED_DOCUMENT_REQUEST');
    expect(error.code).toEqual('ERRORED_DOCUMENT_REQUEST');
    expect(error.friendlyMessage).toBeDisplayString(
      /Make sure you are testing the correct URL.*Status code: 403/
    );
  });

  it('uses standard message for 403 with empty responseHeaders', () => {
    const mainRecord = makeNetworkRequest();
    mainRecord.url = 'http://the-page.com';
    mainRecord.statusCode = 403;
    const error = getAndExpectError(mainRecord);
    expect(error.code).toEqual('ERRORED_DOCUMENT_REQUEST');
    expect(error.friendlyMessage).toBeDisplayString(
      /Make sure you are testing the correct URL.*Status code: 403/
    );
  });

  it('uses standard message for 403 with server: cloudflare but without cf-ray', () => {
    const mainRecord = makeNetworkRequest();
    mainRecord.url = 'http://the-page.com';
    mainRecord.statusCode = 403;
    mainRecord.responseHeaders = [{name: 'Server', value: 'cloudflare'}];
    const error = getAndExpectError(mainRecord);
    expect(error.code).toEqual('ERRORED_DOCUMENT_REQUEST');
    expect(error.friendlyMessage).toBeDisplayString(
      /Make sure you are testing the correct URL.*Status code: 403/
    );
  });

  it('uses standard message for 404 and 500 even when WAF headers are present', () => {
    for (const statusCode of [404, 500]) {
      const mainRecord = makeNetworkRequest();
      mainRecord.url = 'http://the-page.com';
      mainRecord.statusCode = statusCode;
      mainRecord.responseHeaders = [
        {name: 'Server', value: 'cloudflare'},
        {name: 'CF-Ray', value: '123456-SJC'},
        {name: 'cf-mitigated', value: 'challenge'},
      ];
      const error = getAndExpectError(mainRecord);
      expect(error.code).toEqual('ERRORED_DOCUMENT_REQUEST');
      expect(error.friendlyMessage).toBeDisplayString(
        new RegExp(`Make sure you are testing the correct URL.*Status code: ${statusCode}`)
      );
    }
  });

  describe('WAF / bot-protection and rate-limit detection', () => {
    const wafHeaderCases = [
      {
        name: 'Cloudflare cf-mitigated challenge',
        headers: [{name: 'CF-Mitigated', value: 'Challenge'}],
      },
      {
        name: 'Cloudflare server + cf-ray',
        headers: [
          {name: 'Server', value: 'cloudflare'},
          {name: 'CF-RAY', value: '8a1b2c3d4e5f-SJC'},
        ],
      },
      {
        name: 'Akamai akamai-grn',
        headers: [{name: 'Akamai-GRN', value: '0.a1b2c3d4.1700000000.12345'}],
      },
      {
        name: 'Akamai AkamaiGHost server',
        headers: [{name: 'server', value: 'AkamaiGHost'}],
      },
      {
        name: 'AWS WAF x-amzn-waf-action',
        headers: [{name: 'x-amzn-waf-action', value: 'challenge'}],
      },
      {
        name: 'AWS WAF x-amzn-errortype',
        headers: [{name: 'X-Amzn-ErrorType', value: 'AccessDeniedException'}],
      },
      {
        name: 'DataDome x-datadome',
        headers: [{name: 'X-DataDome', value: 'protected'}],
      },
      {
        name: 'DataDome x-dd-b',
        headers: [{name: 'x-dd-b', value: '1'}],
      },
      {
        name: 'Imperva x-iinfo',
        headers: [{name: 'X-Iinfo', value: '10-123456-0'}],
      },
      {
        name: 'Imperva x-cdn',
        headers: [{name: 'X-CDN', value: 'Imperva'}],
      },
      {
        name: 'Incapsula x-cdn',
        headers: [{name: 'x-cdn', value: 'Incapsula'}],
      },
      {
        name: 'CloudFront x-cache error',
        headers: [{name: 'X-Cache', value: 'Error from cloudfront'}],
      },
    ];

    for (const {name, headers} of wafHeaderCases) {
      it(`reports bot protection for 403 with ${name}`, () => {
        const mainRecord = makeNetworkRequest();
        mainRecord.url = 'http://the-page.com';
        mainRecord.statusCode = 403;
        mainRecord.responseHeaders = headers;
        const error = getAndExpectError(mainRecord);
        expect(error.message).toEqual('ERRORED_DOCUMENT_REQUEST');
        expect(error.code).toEqual('ERRORED_DOCUMENT_REQUEST');
        expect(error.friendlyMessage).toBeDisplayString(
          /bot protection, a firewall \(WAF\), or rate limiting.*Status code: 403/
        );
      });
    }

    it('reports bot protection / rate limiting for 429 with retry-after', () => {
      const mainRecord = makeNetworkRequest();
      mainRecord.url = 'http://the-page.com';
      mainRecord.statusCode = 429;
      mainRecord.responseHeaders = [{name: 'Retry-After', value: '60'}];
      const error = getAndExpectError(mainRecord);
      expect(error.message).toEqual('ERRORED_DOCUMENT_REQUEST');
      expect(error.code).toEqual('ERRORED_DOCUMENT_REQUEST');
      expect(error.friendlyMessage).toBeDisplayString(
        /bot protection, a firewall \(WAF\), or rate limiting.*Status code: 429/
      );
    });

    it('reports bot protection / rate limiting for generic 429 without headers', () => {
      const mainRecord = makeNetworkRequest();
      mainRecord.url = 'http://the-page.com';
      mainRecord.statusCode = 429;
      const error = getAndExpectError(mainRecord);
      expect(error.message).toEqual('ERRORED_DOCUMENT_REQUEST');
      expect(error.code).toEqual('ERRORED_DOCUMENT_REQUEST');
      expect(error.friendlyMessage).toBeDisplayString(
        /bot protection, a firewall \(WAF\), or rate limiting.*Status code: 429/
      );
    });
  });

  it('fails when page domain doesn\'t resolve', () => {
    const url = 'http://the-page.com';
    const mainRecord = makeNetworkRequest();
    mainRecord.url = url;
    mainRecord.failed = true;
    mainRecord.localizedFailDescription = 'net::ERR_NAME_NOT_RESOLVED';
    const error = getAndExpectError(mainRecord);
    expect(error.message).toEqual('DNS_FAILURE');
    expect(error.code).toEqual('DNS_FAILURE');
    expect(error.friendlyMessage).toBeDisplayString(/^DNS servers could not resolve/);
  });
});

describe('#getInterstitialError', () => {
  /**
   * @param {NetworkRequest} mainRecord
   * @param {NetworkRequest[]} networkRecords
   */
  function getAndExpectError(mainRecord, networkRecords) {
    const error = getInterstitialError(mainRecord, networkRecords);
    if (!error) throw new Error('expected an interstitial error');
    return error;
  }

  it('passes when the page was not requested', () => {
    expect(getInterstitialError(undefined, [])).toBeUndefined();
  });

  it('passes when the page is loaded', () => {
    const url = 'http://the-page.com';
    const mainRecord = makeNetworkRequest();
    mainRecord.url = url;
    expect(getInterstitialError(mainRecord, [mainRecord])).toBeUndefined();
  });

  it('passes when page fails to load normally', () => {
    const url = 'http://the-page.com';
    const mainRecord = makeNetworkRequest();
    mainRecord.url = url;
    mainRecord.failed = true;
    mainRecord.localizedFailDescription = 'foobar';
    expect(getInterstitialError(mainRecord, [mainRecord])).toBeUndefined();
  });

  it('passes when page gets a generic interstitial but somehow also loads everything', () => {
    // This case, AFAIK, is impossible, but we'll err on the side of not tanking the run.
    const url = 'http://the-page.com';
    const mainRecord = makeNetworkRequest();
    mainRecord.url = url;
    const interstitialRecord = makeNetworkRequest();
    interstitialRecord.url = 'data:text/html;base64,abcdef';
    interstitialRecord.documentURL = 'chrome-error://chromewebdata/';
    const records = [mainRecord, interstitialRecord];
    expect(getInterstitialError(mainRecord, records)).toBeUndefined();
  });

  it('fails when page gets a generic interstitial', () => {
    const url = 'http://the-page.com';
    const mainRecord = makeNetworkRequest();
    mainRecord.url = url;
    mainRecord.failed = true;
    mainRecord.localizedFailDescription = 'ERR_CONNECTION_RESET';
    const interstitialRecord = makeNetworkRequest();
    interstitialRecord.url = 'data:text/html;base64,abcdef';
    interstitialRecord.documentURL = 'chrome-error://chromewebdata/';
    const records = [mainRecord, interstitialRecord];
    const error = getAndExpectError(mainRecord, records);
    expect(error.message).toEqual('CHROME_INTERSTITIAL_ERROR');
    expect(error.code).toEqual('CHROME_INTERSTITIAL_ERROR');
    expect(error.friendlyMessage).toBeDisplayString(/^Chrome prevented/);
  });

  it('fails when page gets a security interstitial', () => {
    const url = 'http://the-page.com';
    const mainRecord = makeNetworkRequest();
    mainRecord.url = url;
    mainRecord.failed = true;
    mainRecord.localizedFailDescription = 'net::ERR_CERT_COMMON_NAME_INVALID';
    const interstitialRecord = makeNetworkRequest();
    interstitialRecord.url = 'data:text/html;base64,abcdef';
    interstitialRecord.documentURL = 'chrome-error://chromewebdata/';
    const records = [mainRecord, interstitialRecord];
    const error = getAndExpectError(mainRecord, records);
    expect(error.message).toEqual('INSECURE_DOCUMENT_REQUEST');
    expect(error.code).toEqual('INSECURE_DOCUMENT_REQUEST');
    expect(error.friendlyMessage).toBeDisplayString(/valid security certificate/);
    expect(error.friendlyMessage).toBeDisplayString(/net::ERR_CERT_COMMON_NAME_INVALID/);
  });

  it('passes when page iframe gets a generic interstitial', () => {
    const url = 'http://the-page.com';
    const mainRecord = makeNetworkRequest();
    mainRecord.url = url;
    mainRecord.failed = false;
    const iframeRecord = makeNetworkRequest();
    iframeRecord.failed = true;
    iframeRecord.url = 'https://the-ad.com';
    iframeRecord.documentURL = 'https://the-ad.com';
    const interstitialRecord = makeNetworkRequest();
    interstitialRecord.url = 'data:text/html;base64,abcdef';
    interstitialRecord.documentURL = 'chrome-error://chromewebdata/';
    const records = [mainRecord, iframeRecord, interstitialRecord];
    const error = getInterstitialError(mainRecord, records);
    expect(error).toBeUndefined();
  });
});

describe('#getNonHtmlError', () => {
  /**
   * @param {NetworkRequest} mainRecord
   */
  function getAndExpectError(mainRecord) {
    const error = getNonHtmlError(mainRecord);
    if (!error) throw new Error('expected a non-HTML error');
    return error;
  }

  it('passes when the page was not requested', () => {
    expect(getNonHtmlError(undefined)).toBeUndefined();
  });

  it('passes when the page is of MIME type text/html', () => {
    const url = 'http://the-page.com';
    const mainRecord = makeNetworkRequest();
    const mimeType = 'text/html';
    mainRecord.url = url;
    mainRecord.mimeType = mimeType;
    expect(getNonHtmlError(mainRecord)).toBeUndefined();
  });

  it('passes when the page is of MIME type application/xhtml+xml', () => {
    const url = 'http://the-page.com';
    const mainRecord = makeNetworkRequest();
    const mimeType = 'application/xhtml+xml';
    mainRecord.url = url;
    mainRecord.mimeType = mimeType;
    expect(getNonHtmlError(mainRecord)).toBeUndefined();
  });

  it('passes when the page document did not load', () => {
    const url = 'http://the-page.com';
    const mainRecord = makeNetworkRequest();
    mainRecord.statusCode = -1;
    mainRecord.url = url;
    mainRecord.mimeType = '';
    expect(getNonHtmlError(mainRecord)).toBeUndefined();
  });

  it('fails when the page is not of MIME type text/html', () => {
    const url = 'http://the-page.com';
    const mimeType = 'application/xml';
    const mainRecord = makeNetworkRequest();
    mainRecord.url = url;
    mainRecord.mimeType = mimeType;
    const error = getAndExpectError(mainRecord);
    expect(error.message).toEqual('NOT_HTML');
    expect(error.code).toEqual('NOT_HTML');
    expect(error.friendlyMessage).toBeDisplayString(/is not HTML \(served as/);
  });
});

describe('#getPageLoadError', () => {
  /**
   * @param {LH.LighthouseError|undefined} navigationError
   * @param {Parameters<typeof getPageLoadError>[1]} context
   */
  function getAndExpectError(navigationError, context) {
    const error = getPageLoadError(navigationError, context);
    if (!error) throw new Error('expected a page load error');
    return error;
  }

  /** @type {LH.LighthouseError} */
  let navigationError;

  beforeEach(() => {
    navigationError = /** @type {LH.LighthouseError} */ (new Error('NAVIGATION_ERROR'));
  });

  it('passes when the page is loaded', () => {
    const mainRecord = makeNetworkRequest();
    const context = {
      url: 'http://the-page.com',
      networkRecords: [mainRecord],
      loadFailureMode: LoadFailureMode.fatal,
      warnings: [],
    };
    mainRecord.url = context.url;
    mainRecord.mimeType = 'text/html';
    const error = getPageLoadError(undefined, context);
    expect(error).toBeUndefined();
  });

  it('passes when the page is loaded, ignoring any fragment', () => {
    const mainRecord = makeNetworkRequest();
    const context = {
      url: 'http://example.com/#/page/list',
      networkRecords: [mainRecord],
      loadFailureMode: LoadFailureMode.fatal,
      warnings: [],
    };
    mainRecord.url = 'http://example.com';
    mainRecord.mimeType = 'text/html';
    const error = getPageLoadError(undefined, context);
    expect(error).toBeUndefined();
  });

  it('passes when the page redirects to MIME type text/html', () => {
    const mainRecord = makeNetworkRequest();
    const context = {
      url: 'http://the-page.com',
      networkRecords: [mainRecord],
      loadFailureMode: LoadFailureMode.fatal,
      warnings: [],
    };
    const finalRecord = makeNetworkRequest();

    mainRecord.url = context.url;
    mainRecord.redirectDestination = finalRecord;
    finalRecord.url = 'http://the-redirected-page.com';
    finalRecord.mimeType = 'text/html';

    const error = getPageLoadError(undefined, context);
    expect(error).toBeUndefined();
  });

  describe('multiple requests for the same URL', () => {
    const url = 'https://example.com/products';
    const startUrl = 'https://example.com/start';
    const hopUrl = 'https://example.com/hop';
    const jsonFetch = {resourceType: NetworkRequest.TYPES.Fetch, mimeType: 'application/json'};
    const iframe = {frameId: 'child'};

    /**
     * @param {number} statusCode
     * @param {Partial<NetworkRequest>} [overrides]
     * @return {NetworkRequest}
     */
    function request(statusCode, overrides = {}) {
      return Object.assign(makeNetworkRequest(), {
        url, frameId: 'main', statusCode, resourceType: NetworkRequest.TYPES.Document,
        mimeType: 'text/html', ...overrides,
      });
    }

    /** @param {NetworkRequest} destination */
    function redirectTo(destination, from = url) {
      // NetworkRequest clears resourceType when it processes a redirect response.
      return request(302, {url: from, resourceType: undefined, redirectDestination: destination});
    }

    /** @param {NetworkRequest[]} networkRecords */
    function getError(networkRecords) {
      return getPageLoadError(undefined, {url, networkRecords, warnings: []});
    }

    it('accepts a successful document after a 404', () => {
      expect(getError([request(404), request(200)])).toBeUndefined();
    });

    it('reports the final 404 even if an iframe and a fetch later succeed', () => {
      const error = getError([
        request(200), request(404), request(200, iframe), request(200, jsonFetch),
      ]);
      expect(error?.code).toBe('ERRORED_DOCUMENT_REQUEST');
    });

    it('reports a 404 after a server redirect and a client-side redirect back', () => {
      const hop = request(200, {url: hopUrl});
      expect(getError([redirectTo(hop), hop, request(404)])?.code).toBe('ERRORED_DOCUMENT_REQUEST');
    });

    it('reports a 404 after two server redirects back to the original URL', () => {
      const final = request(404);
      const hop = redirectTo(final, hopUrl);
      expect(getError([redirectTo(hop), hop, final])?.code).toBe('ERRORED_DOCUMENT_REQUEST');
    });

    it('reports a 404 after a redirect to itself', () => {
      const final = request(404);
      expect(getError([redirectTo(final), final])?.code).toBe('ERRORED_DOCUMENT_REQUEST');
    });

    for (const [name, options] of Object.entries({'JSON fetch': jsonFetch, iframe})) {
      it(`accepts a successful document after a 404 from ${name}`, () => {
        const start = request(200, {url: startUrl});
        expect(getError([start, request(404, options), request(200)])).toBeUndefined();
      });

      it(`reports a 404 after a successful ${name}`, () => {
        const start = request(200, {url: startUrl});
        const error = getError([start, request(200, options), request(404)]);
        expect(error?.code).toBe('ERRORED_DOCUMENT_REQUEST');
      });
    }

    it('checks the HTML document MIME type even if a JSON fetch succeeded first', () => {
      const start = request(200, {url: startUrl});
      expect(getError([start, request(200, jsonFetch), request(200)])).toBeUndefined();
    });

    const frameIds = [[undefined, 'main'], ['main', undefined], [undefined, undefined]];
    for (const [first, last] of frameIds) {
      it(`uses the last document with frame IDs ${first} then ${last}`, () => {
        const error = getError([request(404, {frameId: first}), request(200, {frameId: last})]);
        expect(error).toBeUndefined();
      });
    }

    it('reports a failed main document despite an earlier iframe and fetch', () => {
      const start = request(200, {url: startUrl});
      const failed = request(-1, {failed: true, localizedFailDescription: 'net::ERR_ABORTED'});
      const error = getError([start, request(200, iframe), request(200, jsonFetch), failed]);
      expect(error?.code).toBe('FAILED_DOCUMENT_REQUEST');
    });

    it('reports a DNS failure after a redirect to the same URL', () => {
      const failed = request(-1, {
        failed: true, localizedFailDescription: 'net::ERR_NAME_NOT_RESOLVED',
      });
      expect(getError([redirectTo(failed), failed])?.code).toBe('DNS_FAILURE');
    });
  });

  it('fails with interstitial error first', () => {
    const mainRecord = makeNetworkRequest();
    const interstitialRecord = makeNetworkRequest();
    const context = {
      url: 'http://the-page.com',
      networkRecords: [mainRecord, interstitialRecord],
      loadFailureMode: LoadFailureMode.fatal,
      warnings: [],
    };

    mainRecord.url = context.url;
    mainRecord.failed = true;
    interstitialRecord.url = 'data:text/html;base64,abcdef';
    interstitialRecord.documentURL = 'chrome-error://chromewebdata/';

    const error = getAndExpectError(navigationError, context);
    expect(error.message).toEqual('CHROME_INTERSTITIAL_ERROR');
  });

  it('fails with network error second', () => {
    const mainRecord = makeNetworkRequest();
    const context = {
      url: 'http://the-page.com',
      networkRecords: [mainRecord],
      loadFailureMode: LoadFailureMode.fatal,
      warnings: [],
    };

    mainRecord.url = context.url;
    mainRecord.failed = true;

    const error = getAndExpectError(navigationError, context);
    expect(error.message).toEqual('FAILED_DOCUMENT_REQUEST');
  });

  it('fails with non-HTML error third', () => {
    const mainRecord = makeNetworkRequest();
    const context = {
      url: 'http://the-page.com',
      networkRecords: [mainRecord],
      loadFailureMode: LoadFailureMode.fatal,
      warnings: [],
    };

    mainRecord.url = context.url;
    mainRecord.mimeType = 'application/xml';

    const error = getAndExpectError(navigationError, context);
    expect(error.message).toEqual('NOT_HTML');
  });

  it('warns with XHTML type', () => {
    const mainRecord = makeNetworkRequest();
    const context = {
      url: 'http://the-page.com',
      networkRecords: [mainRecord],
      loadFailureMode: LoadFailureMode.fatal,
      warnings: [],
    };

    mainRecord.url = context.url;
    mainRecord.mimeType = 'application/xhtml+xml';

    const error = getPageLoadError(undefined, context);
    expect(error).toBeUndefined();
    expect(context.warnings[0]).toBeDisplayString(
      'The page MIME type is XHTML: Lighthouse does not explicitly support this document type');
  });

  it('fails with nav error last', () => {
    const mainRecord = makeNetworkRequest();
    const context = {
      url: 'http://the-page.com',
      networkRecords: [mainRecord],
      loadFailureMode: LoadFailureMode.fatal,
      warnings: [],
    };

    mainRecord.url = context.url;
    mainRecord.mimeType = 'text/html';

    const error = getAndExpectError(navigationError, context);
    expect(error.message).toEqual('NAVIGATION_ERROR');
  });

  it('fails when loadFailureMode is warn', () => {
    const mainRecord = makeNetworkRequest();
    const context = {
      url: 'http://the-page.com',
      networkRecords: [mainRecord],
      loadFailureMode: LoadFailureMode.warn,
      warnings: [],
    };

    mainRecord.url = context.url;
    mainRecord.mimeType = 'text/html';

    const error = getAndExpectError(navigationError, context);
    expect(error.message).toEqual('NAVIGATION_ERROR');
  });

  it('fails with non-HTML when redirect is not HTML', () => {
    const mainRecord = makeNetworkRequest();
    const context = {
      url: 'http://the-page.com',
      networkRecords: [mainRecord],
      loadFailureMode: LoadFailureMode.fatal,
      warnings: [],
    };
    const finalRecord = makeNetworkRequest();

    mainRecord.url = context.url;
    mainRecord.redirectDestination = finalRecord;
    finalRecord.url = 'http://the-redirected-page.com';
    finalRecord.mimeType = 'text/todo';

    const error = getAndExpectError(navigationError, context);
    expect(error.message).toEqual('NOT_HTML');
  });
});
