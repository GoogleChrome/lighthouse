/**
 * @license
 * Copyright 2024 Google LLC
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

const coopHeader = headersParam([[
  'Cross-Origin-Opener-Policy',
  'same-origin',
]]);

/**
 * @type {Smokehouse.ExpectedRunnerResult}
 * Expected Lighthouse results for a site with a configured COOP header.
 */
const expectations = {
  lhr: {
    requestedUrl: 'http://localhost:10200/simple-page.html?' + coopHeader,
    finalDisplayedUrl: 'http://localhost:10200/simple-page.html?' + coopHeader,
    audits: {
      'origin-isolation': {
        score: null,
      },
    },
  },
};

export default {
  id: 'origin-isolation-coop-present',
  expectations,
};
