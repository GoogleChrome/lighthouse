/**
 * @license
 * Copyright 2021 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @type {Smokehouse.ExpectedRunnerResult}
 * Expected Lighthouse results a site with mixed-content issues.
 */
const expectations = {
  artifacts: {
    InspectorIssues: {
      mixedContentIssue: {
        0: {
          resourceType: 'Script',
          resolutionStatus: 'MixedContentBlocked',
          insecureURL: 'http://googlesamples.github.io/web-fundamentals/fundamentals/security/prevent-mixed-content/simple-example.js',
          mainResourceURL: 'https://googlesamples.github.io/web-fundamentals/fundamentals/security/prevent-mixed-content/simple-example.html',
          request: {
            url: 'http://googlesamples.github.io/web-fundamentals/fundamentals/security/prevent-mixed-content/simple-example.js',
          },
        },
      },
    },
  },
  lhr: {
    requestedUrl: 'https://googlesamples.github.io/web-fundamentals/fundamentals/security/prevent-mixed-content/simple-example.html',
    finalDisplayedUrl: 'https://googlesamples.github.io/web-fundamentals/fundamentals/security/prevent-mixed-content/simple-example.html',
    audits: {
      'is-on-https': {
        score: 0,
      },
    },
  },
};

export default {
  id: 'issues-mixed-content',
  expectations,
};
