/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'assert/strict';

import LlmsTxtAudit from '../../../audits/agentic/llms-txt.js';

describe('Agentic: llms.txt audit', () => {
  it('fails when the network request for /llms.txt fails entirely (no status)', () => {
    // The gatherer returns status: null when the fetch throws (network error).
    const testData = [
      {status: null, content: null},
      {status: 0, content: null},
    ];

    testData.forEach(LlmsTxt => {
      const artifacts = {LlmsTxt};
      const auditResult = LlmsTxtAudit.audit(artifacts);

      assert.equal(auditResult.score, 0);
      expect(auditResult.explanation).toBeDisplayString('Fetch of llms.txt failed');
    });
  });

  it('fails when fetch fails with a non-CSP error message', () => {
    const auditResult = LlmsTxtAudit.audit({
      LlmsTxt: {
        status: null,
        content: null,
        errorMessage: 'Timed out fetching resource',
      },
    });

    assert.equal(auditResult.score, 0);
    assert.equal(auditResult.notApplicable, undefined);
    expect(auditResult.explanation).toBeDisplayString(
      'Fetch of llms.txt failed: Timed out fetching resource'
    );
  });

  it('is not applicable when fetch is blocked by CSP', () => {
    const errorMessage = 'Protocol error (Network.loadNetworkResource): CSP violation';
    const auditResult = LlmsTxtAudit.audit({
      LlmsTxt: {
        status: null,
        content: null,
        errorMessage,
      },
    });

    assert.equal(auditResult.score, 1);
    assert.equal(auditResult.notApplicable, true);
    expect(auditResult.explanation).toBeDisplayString(
      `Fetch of llms.txt failed: ${errorMessage}`
    );
  });

  it('fails when request for /llms.txt returns a HTTP500+ or 429 error', () => {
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

    testData.forEach(LlmsTxt => {
      const artifacts = {
        LlmsTxt,
      };

      const auditResult = LlmsTxtAudit.audit(artifacts);
      assert.equal(auditResult.score, 0);
      expect(auditResult.displayValue).toBeDisplayString(
        `Failed with HTTP status ${LlmsTxt.status}`
      );
    });
  });

  it('fails when llms.txt file is missing required elements', () => {
    const testData = [
      {
        LlmsTxt: {
          status: 200,
          content: 'Long enough file with a link [Link](https://example.com) but no H1.',
        },
        expectedErrors: 1, // Missing H1
      },
      {
        LlmsTxt: {
          status: 200,
          content: '# Title\nThis file is long enough and has an H1 header but no links.',
        },
        expectedErrors: 1, // Missing links
      },
      {
        LlmsTxt: {
          status: 200,
          content: '# Title\n[Link](url)',
        },
        expectedErrors: 1, // Too short
      },
      {
        LlmsTxt: {
          status: 200,
          content: 'Short text with no H1 and no links',
        },
        expectedErrors: 3, // Missing H1, Missing links, Too short
      },
      {
        LlmsTxt: {
          status: 200,
          content: '',
        },
        expectedErrors: 3, // Missing H1, Missing links, Too short
      },
      {
        // ## is an H2 — the regex /^#\s+.+/m requires a single leading #,
        // so this must not satisfy the H1 requirement.
        LlmsTxt: {
          status: 200,
          content: '## Section\nLong enough file with a link [Link](https://example.com) but only an H2.',
        },
        expectedErrors: 1, // Missing H1 only
      },
    ];

    testData.forEach(({LlmsTxt, expectedErrors}) => {
      const artifacts = {
        LlmsTxt,
      };

      const auditResult = LlmsTxtAudit.audit(artifacts);

      assert.equal(auditResult.score, 0);
      assert.equal(auditResult.details.items.length, expectedErrors);
    });
  });

  it('fails when request for /llms.txt returns a non-error status with null content', () => {
    const testData = [
      {status: 300, content: null},
      {status: 304, content: null},
    ];

    testData.forEach(LlmsTxt => {
      const artifacts = {LlmsTxt};

      const auditResult = LlmsTxtAudit.audit(artifacts);
      assert.equal(auditResult.score, 0);
      expect(auditResult.explanation).toBeDisplayString('Fetch of llms.txt failed');
    });
  });

  it('fails with a clear message when /llms.txt returns an HTML page', () => {
    const htmlContentType = {'content-type': 'text/html; charset=utf-8'};
    const testData = [
      {status: 200, content: '<!DOCTYPE html>\n<html><body># Title</body></html>'},
      {status: 200, content: '\uFEFF\n  <html lang="en"><body>Just a moment...</body></html>'},
      {status: 200, content: '<!doctype html><title>Checking your browser</title>'},
      {status: 200, content: '<!DOCTYPE\nhtml><html></html>', headers: null},
      {status: 200, content: '<script>location.reload()</script>', headers: htmlContentType},
      {status: 200, content: '<meta http-equiv="refresh" content="0">',
        headers: {'content-type': 'TEXT/HTML; charset=UTF-8'}},
    ];

    testData.forEach(LlmsTxt => {
      const artifacts = {LlmsTxt};

      const auditResult = LlmsTxtAudit.audit(artifacts);
      assert.equal(auditResult.score, 0);
      assert.equal(auditResult.details, undefined);
      expect(auditResult.explanation).toBeDisplayString(
        /^Received an HTML page instead of the llms.txt file/);
    });
  });

  it('does not treat Markdown as HTML', () => {
    const content = '# Title\n\nHow the <html> element works, with a [Link](https://example.com).';
    const html = {'content-type': 'text/html'};
    const text = {'content-type': 'text/plain'};
    const testData = [
      {status: 200, content},
      {status: 200, content, headers: html},
      {status: 200, content: `<!-- Generated by a plugin -->\n${content}`, headers: html},
      {status: 200, content: `<script></script>\n${content}`, headers: text},
    ];

    testData.forEach(LlmsTxt => {
      const artifacts = {LlmsTxt};

      const auditResult = LlmsTxtAudit.audit(artifacts);
      assert.equal(auditResult.score, 1);
    });
  });

  it('not applicable when there is no llms.txt', () => {
    const testData = [
      {
        status: 404,
        content: 'invalid content',
      },
      {
        status: 401,
        content: 'invalid content',
      },
    ];

    testData.forEach(LlmsTxt => {
      const artifacts = {
        LlmsTxt,
      };

      const auditResult = LlmsTxtAudit.audit(artifacts);
      assert.equal(auditResult.score, 1);
      assert.equal(auditResult.notApplicable, true);
    });
  });

  it('passes when llms.txt is valid Markdown', () => {
    const testData = [
      {
        status: 200,
        content: `# Title\nLong enough file with a link [Link](https://example.com) to pass.`,
      },
      {
        status: 201,
        content: `# Another Title\n\nLong enough with a link [Link](https://example.com) as required.`,
      },
      {
        status: 200,
        content: `
# Title with spacing

This content is long enough to pass the length check and has a link [Here](https://example.com).
`,
      },
      {
        status: 200,
        content: `\uFEFF# Title with BOM

This content is long enough to pass the length check and has a link [Here](https://example.com).
`,
      },
    ];

    testData.forEach(LlmsTxt => {
      const artifacts = {
        LlmsTxt,
      };

      const auditResult = LlmsTxtAudit.audit(artifacts);
      assert.equal(auditResult.score, 1);
    });
  });

  it('handles adversarial inputs in linear time (no ReDoS)', () => {
    const payloads = [
      '['.repeat(5000) + ']('.repeat(5000),
      ' \n'.repeat(50000),
    ];

    for (const content of payloads) {
      const start = performance.now();
      const auditResult = LlmsTxtAudit.audit({
        LlmsTxt: {status: 200, content},
      });
      const elapsedMs = performance.now() - start;

      assert.equal(auditResult.score, 0);
      assert.ok(elapsedMs < 500, `Expected audit to finish in <500ms, took ${elapsedMs}ms`);
    }
  });
});
