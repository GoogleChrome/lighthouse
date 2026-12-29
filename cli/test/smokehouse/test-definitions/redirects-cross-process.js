/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/** @type {LH.Config} */
const config = {
  extends: 'lighthouse:default',
  settings: {
    onlyAudits: [
      'first-contentful-paint',
      'total-blocking-time',
      'mainthread-work-breakdown',
      'bootup-time',
      'long-tasks',
      'diagnostics',
    ],
    throttlingMethod: 'provided',
  },
};

/**
 * @type {Smokehouse.ExpectedRunnerResult}
 * Expected Lighthouse audit values for a client-side redirect to another origin/process
 * whose destination embeds an iframe back to the original origin/process.
 */
const expectations = {
  lhr: {
    requestedUrl: 'http://localhost:10200/redirects-cross-process.html',
    finalDisplayedUrl: 'http://localhost:10503/redirects-cross-process-final.html',
    audits: {
      'first-contentful-paint': {
        numericValue: '>0',
      },
      'total-blocking-time': {
        // 6 x 150ms tasks -> ~600ms blocking time.
        numericValue: '>=400',
      },
      'mainthread-work-breakdown': {
        scoreDisplayMode: 'metricSavings',
        numericValue: '>=750',
      },
      'bootup-time': {
        scoreDisplayMode: 'metricSavings',
        numericValue: '>=750',
      },
      'long-tasks': {
        scoreDisplayMode: 'informative',
        details: {
          items: {
            length: '>=6',
          },
        },
      },
      'diagnostics': {
        scoreDisplayMode: 'informative',
        details: {
          items: [{
            numTasksOver50ms: '>=6',
          }],
        },
      },
    },
    runWarnings: [
      /The page may not be loading as expected because your test URL \(.*redirects-cross-process\.html\) was redirected to .*redirects-cross-process-final\.html\. Try testing the second URL directly\./,
    ],
  },
};

export default {
  id: 'redirects-cross-process',
  expectations,
  config,
};
