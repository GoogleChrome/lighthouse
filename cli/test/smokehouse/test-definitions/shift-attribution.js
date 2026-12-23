/**
 * @license
 * Copyright 2023 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @type {Smokehouse.ExpectedRunnerResult}
 */
const expectations = {
  lhr: {
    requestedUrl: 'http://localhost:10200/shift-attribution.html',
    finalDisplayedUrl: 'http://localhost:10200/shift-attribution.html',
    audits: {
      'layout-shifts': {
        details: {
          items: {
            // Order (aka shift size) may vary due to environment.
            _includes: [
              {
                node: {selector: 'body > div#blue'},
                subItems: {items: [
                  {cause: /Media/, extra: {selector: 'body > img'}},
                  {cause: /font/, extra: {value: /Regular\.ttf/}},
                ]},
              },
              {
                node: {selector: 'body > div#blue'},
                subItems: {items: [
                  {cause: /Media/, extra: {selector: 'body > img'}},
                  {cause: /iframe/, extra: {value: 'http://localhost:10200/simple-page.html'}},
                ]},
              },
              {
                node: {selector: 'body > div#blue'},
                subItems: {items: [{cause: /Media/, extra: {selector: 'body > img'}}]},
              },
            ],
          },
        },
      },
      'cls-culprits-insight': {
        details: {
          items: {
            _includes: [
              {
                type: 'table',
                items: {
                  _includes: [
                    {
                      node: {selector: 'body > div#blue'},
                      subItems: {items: [
                        {cause: /Unsized image/, extra: {selector: 'body > img'}},
                        {cause: /iframe/, extra: {value: 'http://localhost:10200/simple-page.html'}},
                      ]},
                    },
                  ],
                },
              },
            ],
          },
        },
      },
    },
  },
};

export default {
  id: 'shift-attribution',
  expectations,
};
