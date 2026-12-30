/**
 * @license
 * Copyright 2024 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import ClickjackingMitigation from '../../audits/clickjacking-mitigation.js';
import {networkRecordsToDevtoolsLog} from '../network-records-to-devtools-log.js';

it('marked N/A if no violations found', async () => {
  const artifacts = {
    URL: {
      requestedUrl: 'https://example.com',
      mainDocumentUrl: 'https://example.com',
      finalDisplayedUrl: 'https://example.com',
    },
    DevtoolsLog: networkRecordsToDevtoolsLog([
      {
        url: 'https://example.com',
        responseHeaders: [
          {name: 'X-Frame-Options', value: `SAMEORIGIN`},
          {
            name: 'Content-Security-Policy',
            value:
                  `script-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'; report-uri https://csp.example.com`,
          },
        ],
      },
    ]),
  };
  const results =
      await ClickjackingMitigation.audit(artifacts, {computedCache: new Map()});
  expect(results.details.items).toHaveLength(0);
  expect(results.notApplicable).toBeTruthy();
});

it('No XFO header but CSP header found', async () => {
  const artifacts = {
    DevtoolsLog: networkRecordsToDevtoolsLog([
      {
        url: 'https://example.com',
        responseHeaders: [
          {
            name: 'Content-Security-Policy',
            value:
                  `script-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'; report-uri https://csp.example.com`,
          },
        ],
      },
    ]),
    URL: {
      requestedUrl: 'https://example.com',
      mainDocumentUrl: 'https://example.com',
      finalDisplayedUrl: 'https://example.com',
    },
  };

  const results =
      await ClickjackingMitigation.audit(artifacts, {computedCache: new Map()});
  expect(results.details.items).toHaveLength(0);
  expect(results.notApplicable).toBeTruthy();
});

it('No CSP header but XFO header found', async () => {
  const artifacts = {
    DevtoolsLog: networkRecordsToDevtoolsLog([
      {
        url: 'https://example.com',
        responseHeaders: [
          {
            name: 'X-Frame-Options',
            value:
                  `SAMEORIGIN`,
          },
        ],
      },
    ]),
    URL: {
      requestedUrl: 'https://example.com',
      mainDocumentUrl: 'https://example.com',
      finalDisplayedUrl: 'https://example.com',
    },
  };

  const results =
      await ClickjackingMitigation.audit(artifacts, {computedCache: new Map()});
  expect(results.details.items).toHaveLength(0);
  expect(results.notApplicable).toBeTruthy();
});

it('No CSP and no XFO headers but foo header found', async () => {
  const artifacts = {
    DevtoolsLog: networkRecordsToDevtoolsLog([
      {
        url: 'https://example.com',
        responseHeaders: [
          {name: 'Foo-Header', value: `same-origin`},
        ],
      },
    ]),
    URL: {
      requestedUrl: 'https://example.com',
      mainDocumentUrl: 'https://example.com',
      finalDisplayedUrl: 'https://example.com',
    },
  };

  const results =
      await ClickjackingMitigation.audit(artifacts, {computedCache: new Map()});
  expect(results.notApplicable).toBeFalsy();
  expect(results.details.items[0].severity).toBeDisplayString('High');
  expect(results.details.items[0].description)
      .toBeDisplayString('No frame control policy found');
});

it('Messed up XFO directive and no CSP present.', async () => {
  const artifacts = {
    DevtoolsLog: networkRecordsToDevtoolsLog([
      {
        url: 'https://example.com',
        responseHeaders: [
          {name: 'X-Frame-Options', value: `fooDirective`},
        ],
      },
    ]),
    URL: {
      requestedUrl: 'https://example.com',
      mainDocumentUrl: 'https://example.com',
      finalDisplayedUrl: 'https://example.com',
    },
  };

  const results =
      await ClickjackingMitigation.audit(artifacts, {computedCache: new Map()});
  expect(results.notApplicable).toBeFalsy();
  expect(results.details.items[0].severity).toBeDisplayString('High');
  expect(results.details.items[0].description)
      .toBeDisplayString('No frame control policy found');
});

it('Messed up CSP directive and no XFO present.', async () => {
  const artifacts = {
    DevtoolsLog: networkRecordsToDevtoolsLog([
      {
        url: 'https://example.com',
        responseHeaders: [
          {name: 'Content-Security-Policy', value: `foo-directive 'none'; report-uri https://csp.example.com`},
        ],
      },
    ]),
    URL: {
      requestedUrl: 'https://example.com',
      mainDocumentUrl: 'https://example.com',
      finalDisplayedUrl: 'https://example.com',
    },
  };

  const results =
      await ClickjackingMitigation.audit(artifacts, {computedCache: new Map()});
  expect(results.notApplicable).toBeFalsy();
  expect(results.details.items[0].severity).toBeDisplayString('High');
  expect(results.details.items[0].description)
      .toBeDisplayString('No frame control policy found');
});

it('Messed up CSP and XFO directives.', async () => {
  const artifacts = {
    DevtoolsLog: networkRecordsToDevtoolsLog([
      {
        url: 'https://example.com',
        responseHeaders: [
          {name: 'X-Frame-Options', value: `fooDirective`},
          {name: 'Content-Security-Policy', value: `foo-directive 'none'; report-uri https://csp.example.com`},
        ],
      },
    ]),
    URL: {
      requestedUrl: 'https://example.com',
      mainDocumentUrl: 'https://example.com',
      finalDisplayedUrl: 'https://example.com',
    },
  };

  const results =
      await ClickjackingMitigation.audit(artifacts, {computedCache: new Map()});
  expect(results.notApplicable).toBeFalsy();
  expect(results.details.items[0].severity).toBeDisplayString('High');
  expect(results.details.items[0].description)
      .toBeDisplayString('No frame control policy found');
});

describe('getRawCspsAndXfo', () => {
  it('basic case', async () => {
    const artifacts = {
      URL: {
        requestedUrl: 'https://example.com',
        mainDocumentUrl: 'https://example.com',
        finalDisplayedUrl: 'https://example.com',
      },
      DevtoolsLog: networkRecordsToDevtoolsLog([
        {
          url: 'https://example.com',
          responseHeaders: [
            {
              name: 'X-Frame-Options',
              value: `SAMEORIGIN`,
            },
            {
              name: 'Content-Security-Policy',
              value: `frame-ancestors 'self'`,
            },
          ],
        },
      ]),
    };
    const {cspHeaders, xfoHeaders} =
      await ClickjackingMitigation.getRawCspsAndXfo(artifacts, {computedCache: new Map()});
    expect(cspHeaders).toEqual([`frame-ancestors 'self'`]);
    expect(xfoHeaders).toEqual([`sameorigin`]);
  });

  it('ignore if empty', async () => {
    const artifacts = {
      URL: {
        requestedUrl: 'https://example.com',
        mainDocumentUrl: 'https://example.com',
        finalDisplayedUrl: 'https://example.com',
      },
      DevtoolsLog: networkRecordsToDevtoolsLog([
        {
          url: 'https://example.com',
          responseHeaders: [
            {
              name: 'Content-Security-Policy',
              value: ``,
            },
            {
              name: 'X-Frame-Options',
              value: `deny`,
            },
          ],
        },
      ]),
    };
    const {cspHeaders, xfoHeaders} =
      await ClickjackingMitigation.getRawCspsAndXfo(artifacts, {computedCache: new Map()});
    expect(cspHeaders).toEqual([]);
    expect(xfoHeaders).toEqual([
      `deny`,
    ]);
  });

  it('ignore if only whitespace', async () => {
    const artifacts = {
      URL: {
        requestedUrl: 'https://example.com',
        mainDocumentUrl: 'https://example.com',
        finalDisplayedUrl: 'https://example.com',
      },
      DevtoolsLog: networkRecordsToDevtoolsLog([
        {
          url: 'https://example.com',
          responseHeaders: [
            {
              name: 'Content-Security-Policy',
              value: '   \t',
            },
            {
              name: 'X-Frame-Options',
              value: 'DENY',
            },
          ],
        },
      ]),
    };
    const {cspHeaders, xfoHeaders} =
      await ClickjackingMitigation.getRawCspsAndXfo(artifacts, {computedCache: new Map()});
    expect(cspHeaders).toEqual([]);
    expect(xfoHeaders).toEqual([
      `deny`,
    ]);
  });

  it('splits a comma-separated XFO header', async () => {
    const artifacts = {
      URL: {
        requestedUrl: 'https://example.com',
        mainDocumentUrl: 'https://example.com',
        finalDisplayedUrl: 'https://example.com',
      },
      DevtoolsLog: networkRecordsToDevtoolsLog([
        {
          url: 'https://example.com',
          responseHeaders: [
            {
              name: 'X-Frame-Options',
              value: 'SAMEORIGIN, SAMEORIGIN',
            },
          ],
        },
      ]),
    };
    const {xfoHeaders} =
      await ClickjackingMitigation.getRawCspsAndXfo(artifacts, {computedCache: new Map()});
    expect(xfoHeaders).toEqual(['sameorigin', 'sameorigin']);

    const results = await ClickjackingMitigation.audit(artifacts, {computedCache: new Map()});
    expect(results.score).toEqual(1);
    expect(results.details.items).toHaveLength(0);
  });
});

describe('constructResults', () => {
  it('passes with no findings', () => {
    const {score, results} =
        ClickjackingMitigation.constructResults(``, [`deny`]);
    expect(score).toEqual(1);
    expect(results).toEqual([]);
  });

  it('constructs result based on misconfigured XFO header', () => {
    const {score, results} =
        ClickjackingMitigation.constructResults(``, ['foo-directive']);
    expect(score).toEqual(0);
    expect(results[0].severity).toBeDisplayString('High');
    expect(results[0].description)
        .toBeDisplayString(
            'No frame control policy found');
  });

  it('passes when the frame-ancestors directive name is not lowercase', () => {
    const {score, results} = ClickjackingMitigation.constructResults(
        [`default-src 'self'; Frame-Ancestors 'none'`], []);
    expect(score).toEqual(1);
    expect(results).toEqual([]);
  });

  it('fails when frame-ancestors only appears inside another directive', () => {
    const {score, results} = ClickjackingMitigation.constructResults([
      `script-src https://cdn.example.com/frame-ancestors.js`,
      `default-src 'self'; report-uri https://example.com/csp?frame-ancestors`,
    ], []);
    expect(score).toEqual(0);
    expect(results[0].description)
        .toBeDisplayString('No frame control policy found');
  });

  it('fails when frame-ancestors allows every site', () => {
    const permissiveSources = [
      '*',
      '*:*',
      'https:',
      'http: https:',
      `'self' https://*`,
      'https://*:*',
      'https://*/',
      'http://*:*/',
    ];
    for (const sources of permissiveSources) {
      const {score, results} =
          ClickjackingMitigation.constructResults([`frame-ancestors ${sources}`], []);
      expect(score).toEqual(0);
      expect(results[0].description)
          .toBeDisplayString('No frame control policy found');
    }
  });

  it('passes when frame-ancestors only allows some sites', () => {
    const restrictiveSources = [
      `'self'`,
      '',
      '*.example.com',
      'https://*.example.com',
      'https://*:8443',
      'https://*/allowed/',
    ];
    for (const sources of restrictiveSources) {
      const {score} = ClickjackingMitigation.constructResults([`frame-ancestors ${sources}`], []);
      expect(score).toEqual(1);
    }
  });

  it('passes when one of several CSPs restricts frame-ancestors', () => {
    const {score} = ClickjackingMitigation.constructResults(
        ['frame-ancestors *', `frame-ancestors 'self'`], []);
    expect(score).toEqual(1);
  });

  it('ignores XFO when there is a frame-ancestors directive', () => {
    const {score} = ClickjackingMitigation.constructResults(['frame-ancestors *'], ['deny']);
    expect(score).toEqual(0);
  });

  it('returns single item for no XFO and no CSP', () => {
    const {score, results} = ClickjackingMitigation.constructResults(``, []);
    expect(score).toEqual(0);
    expect(results[0].severity).toBeDisplayString('High');
    expect(results[0].description)
        .toBeDisplayString('No frame control policy found');
  });
});
