/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @param {[string, string][]} headers
 * @return {string}
 */
function headersParam(headers) {
  const headerString = new URLSearchParams(headers).toString();
  return new URLSearchParams([['extra_header', headerString]]).toString();
}

const trustedTypesCsp = headersParam([[
  'Content-Security-Policy',
  'require-trusted-types-for \'script\'',
]]);

/**
 * @type {Smokehouse.ExpectedRunnerResult}
 * Expected Lighthouse results for a site with present DOM-XSS mitigations
 * (through a Trusted-Types directive in the Content-Security-Policy header).
 */
const expectations = {
  lhr: {
    requestedUrl: 'http://localhost:10200/simple-page.html?' + trustedTypesCsp,
    finalDisplayedUrl: 'http://localhost:10200/simple-page.html?' + trustedTypesCsp,
    audits: {
      'trusted-types-xss': {
        score: null,
      },
    },
  },
};

export default {
  id: 'trusted-types-directive-present',
  expectations,
};
