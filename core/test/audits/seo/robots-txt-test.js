/**
 * @license
 * Copyright 2018 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'assert/strict';

import RobotsTxtAudit from '../../../audits/seo/robots-txt.js';

describe('SEO: robots.txt audit', () => {
  it('fails and reports error when no robots.txt was provided', () => {
    const testData = [
      {
        status: null,
        content: null,
      },
      {
        status: 300,
        content: null,
      },
      {
        status: 304,
        content: null,
      },
    ];

    testData.forEach(RobotsTxt => {
      const artifacts = {
        RobotsTxt,
      };

      const auditResult = RobotsTxtAudit.audit(artifacts);
      assert.equal(auditResult.score, 0);
      expect(auditResult.explanation).toBeDisplayString('Fetch of robots.txt failed');
    });
  });

  it('fails when fetch fails with a non-CSP error message', () => {
    const auditResult = RobotsTxtAudit.audit({
      RobotsTxt: {
        status: null,
        content: null,
        errorMessage: 'Timed out fetching resource',
      },
    });

    assert.equal(auditResult.score, 0);
    assert.equal(auditResult.notApplicable, undefined);
    expect(auditResult.explanation).toBeDisplayString(
      'Fetch of robots.txt failed: Timed out fetching resource'
    );
  });

  it('is not applicable when fetch is blocked by CSP', () => {
    const errorMessage = 'Protocol error (Network.loadNetworkResource): CSP violation';
    const auditResult = RobotsTxtAudit.audit({
      RobotsTxt: {
        status: null,
        content: null,
        errorMessage,
      },
    });

    assert.equal(auditResult.score, 1);
    assert.equal(auditResult.notApplicable, true);
    expect(auditResult.explanation).toBeDisplayString(
      `Fetch of robots.txt failed: ${errorMessage}`
    );
  });

  it('fails when request for /robots.txt returns a HTTP500+ or 429 error', () => {
    const testData = [
      {
        status: 429,
        content: null,
      },
      {
        status: 500,
        content: null,
      },
      {
        status: 503,
        content: 'There is some content',
      },
      {
        status: 599,
        content: null,
      },
    ];

    testData.forEach(RobotsTxt => {
      const artifacts = {
        RobotsTxt,
      };

      const auditResult = RobotsTxtAudit.audit(artifacts);
      assert.equal(auditResult.score, 0);
      expect(auditResult.displayValue).toBeDisplayString(
        `Request for robots.txt returned HTTP status: ${RobotsTxt.status}`
      );
    });
  });

  it('fails when robots.txt file contains errors', () => {
    const testData = [
      {
        RobotsTxt: {
          status: 200,
          content: 'Allow: /',
        },
        expectedErrors: 1,
      },
      {
        RobotsTxt: {
          status: 201,
          content: 'syntax error',
        },
        expectedErrors: 1,
      },
      {
        RobotsTxt: {
          status: 301,
          content: 'unknown: directive',
        },
        expectedErrors: 1,
      },
      {
        RobotsTxt: {
          status: 200,
          content: 'unknown: directive',
        },
        expectedErrors: 1,
      },
      {
        RobotsTxt: {
          status: 200,
          content: 'sitemap: /cant/be/relative.xml',
        },
        expectedErrors: 1,
      },
      {
        RobotsTxt: {
          status: 200,
          content: 'sitemap:#can\'t be empty',
        },
        expectedErrors: 1,
      },
      {
        RobotsTxt: {
          status: 200,
          content: 'user-agent: *\nallow: https://cant.be/absolute',
        },
        expectedErrors: 1,
      },
      {
        RobotsTxt: {
          status: 399,
          content: 'user-agent: *\nallow: must/start/with/a/slash',
        },
        expectedErrors: 1,
      },
      {
        RobotsTxt: {
          status: 200,
          content: 'user-agent: *\nallow: /dolar/sign$in/the/middle',
        },
        expectedErrors: 1,
      },
      {
        RobotsTxt: {
          status: 200,
          content: 'user-agent: *\nallow: must/start/with/a/slash',
        },
        expectedErrors: 1,
      },
      {
        RobotsTxt: {
          status: 200,
          content: `user-agent: *
allow: /
disallow: /test

user agent: wrong
alow: /wrong
disallow /wrong
`,
        },
        expectedErrors: 3,
      },
      {
        RobotsTxt: {
          status: 200,
          content: `every
single
line
is
wrong
`,
        },
        expectedErrors: 5,
      },
    ];

    testData.forEach(({RobotsTxt, expectedErrors}) => {
      const artifacts = {
        RobotsTxt,
      };

      const auditResult = RobotsTxtAudit.audit(artifacts);

      assert.equal(auditResult.score, 0);
      assert.equal(auditResult.details.items.length, expectedErrors);
      expect(auditResult.displayValue).toBeDisplayString(/\d errors? found/);
    });
  });

  it('not applicable when there is no robots.txt or it\'s empty', () => {
    const testData = [
      {
        status: 404,
        content: 'invalid content',
      },
      {
        status: 401,
        content: 'invalid content',
      },
      {
        status: 200,
        content: '',
      },
    ];

    testData.forEach(RobotsTxt => {
      const artifacts = {
        RobotsTxt,
      };

      const auditResult = RobotsTxtAudit.audit(artifacts);
      assert.equal(auditResult.score, 1);
      assert.equal(auditResult.notApplicable, true);
    });
  });

  it('passes when robots.txt is valid', () => {
    const testData = [
      {
        status: 200,
        content: '#just a comment',
      },
      {
        status: 201,
        content: 'user-agent:*\ndisallow:',
      },
      {
        status: 200,
        content: 'USER-AGENT:  *\nALLOW:    /         \nDISALLOW:#comment',
      },
      {
        status: 204,
        content: `User-agent: Twitterbot
Disallow:

User-agent: BadBot
Disallow: / # go away!

Sitemap: https://example.com/sitemap.xml
License: https://example.com/license.xml
Agentmap: https://example.com/.well-known/ard.json
Schemamap: https://example.com/schemamap.xml

User-agent: Yandex
Host: https://brainly.com
clean-param: bla

User-agent: Bing
Disallow: /*.swf$
crawl-delay: 10

User-agent: NotOfficial
noindex: /bla
Visit-time: 0600-0845
Request-rate: 1/30m

User-agent: RespectfulAI
Content-Signal: ai-train=yes, search=yes, ai-input=yes
`,
      },
    ];

    testData.forEach(RobotsTxt => {
      const artifacts = {
        RobotsTxt,
      };

      const auditResult = RobotsTxtAudit.audit(artifacts);
      assert.equal(auditResult.score, 1);
    });
  });
});
