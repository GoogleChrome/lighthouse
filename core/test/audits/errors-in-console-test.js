/**
 * @license
 * Copyright 2017 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'assert/strict';

import ErrorLogsAudit from '../../audits/errors-in-console.js';
import {createScript, loadSourceMapFixture} from '../test-utils.js';

const KB = 1024;
const MAX_CONSOLE_ERRORS = 1000;

describe('ConsoleMessages error logs audit', () => {
  it('passes when no console messages were found', async () => {
    const context = {options: {}, computedCache: new Map()};
    const auditResult = await ErrorLogsAudit.audit({
      ConsoleMessages: [],
      SourceMaps: [],
      Scripts: [],
    }, context);
    assert.equal(auditResult.score, 1);
    assert.ok(!auditResult.displayValue, 0);
    assert.equal(auditResult.details.items.length, 0);
  });

  it('filter out the non error logs', async () => {
    const context = {options: {}, computedCache: new Map()};
    const auditResult = await ErrorLogsAudit.audit({
      ConsoleMessages: [
        {
          level: 'info',
          source: 'network',
          text: 'This is a simple info msg',
        },
      ],
      SourceMaps: [],
      Scripts: [],
    }, context);
    assert.equal(auditResult.score, 1);
    assert.equal(auditResult.details.items.length, 0);
  });

  it('fails when error logs are found ', async () => {
    const context = {options: {}, computedCache: new Map()};
    const auditResult = await ErrorLogsAudit.audit({
      ConsoleMessages: [
        {
          level: 'error',
          source: 'network',
          text: 'The server responded with a status of 404 (Not Found)',
          url: 'http://www.example.com/favicon.ico',
        }, {
          level: 'error',
          source: 'network',
          text: 'WebSocket connection failed: Unexpected response code: 500',
          url: 'http://www.example.com/wsconnect.ws',
        },
        {
          'timestamp': 1506535813608.003,
          'source': 'exception',
          'level': 'error',
          'text': 'TypeError: Cannot read property \'msie\' of undefined',
          'url': 'http://example.com/fancybox.js',
          'stackTrace': {
            'callFrames': [
              {
                'url': 'http://example.com/fancybox.js',
                'lineNumber': 28,
                'columnNumber': 20,
              },
            ],
          },
        },
      ],
      SourceMaps: [],
      Scripts: [],
    }, context);

    assert.equal(auditResult.score, 0);
    assert.equal(auditResult.details.items.length, 3);
    assert.equal(
      auditResult.details.items[0].sourceLocation.url, 'http://www.example.com/favicon.ico');
    assert.equal(auditResult.details.items[0].description,
      'The server responded with a status of 404 (Not Found)');
    assert.equal(auditResult.details.items[1].sourceLocation.url,
      'http://example.com/fancybox.js');
    assert.equal(auditResult.details.items[1].description,
      'TypeError: Cannot read property \'msie\' of undefined');
    assert.equal(
      auditResult.details.items[2].sourceLocation.url, 'http://www.example.com/wsconnect.ws');
    assert.equal(auditResult.details.items[2].description,
      'WebSocket connection failed: Unexpected response code: 500');
  });

  it('maps console.error and exception locations to the original source', async () => {
    const bundle = loadSourceMapFixture('squoosh');
    const scriptUrl = 'https://example.com/squoosh.js';
    // The generated position of a `console.error(...)` call in the bundle.
    const columnNumber = bundle.content.indexOf('console.error(');
    const location = {scriptId: '1', url: scriptUrl, lineNumber: 0, columnNumber};

    const context = {options: {}, computedCache: new Map()};
    const auditResult = await ErrorLogsAudit.audit({
      ConsoleMessages: [
        {
          eventType: 'consoleAPI',
          source: 'console.error',
          level: 'error',
          text: 'a console.error message',
          stackTrace: {callFrames: [{functionName: '', ...location}]},
          ...location,
        },
        {
          eventType: 'exception',
          source: 'exception',
          level: 'error',
          text: 'an exception',
          ...location,
        },
      ],
      SourceMaps: [{scriptId: '1', scriptUrl, map: bundle.map}],
      Scripts: [{scriptId: '1', url: scriptUrl, content: bundle.content}].map(createScript),
    }, context);

    assert.equal(auditResult.details.items.length, 2);
    for (const item of auditResult.details.items) {
      assert.equal(item.sourceLocation.url, scriptUrl);
      assert.equal(item.sourceLocation.line, 0);
      assert.equal(item.sourceLocation.column, columnNumber);
      expect(item.sourceLocation.original).toMatchObject({
        file: expect.stringMatching(/^webpack:\/\/\/.+/),
        line: expect.any(Number),
        column: expect.any(Number),
      });
    }
    assert.deepEqual(
      auditResult.details.items[0].sourceLocation.original,
      auditResult.details.items[1].sourceLocation.original);
  });

  it('handle the case when some logs fields are undefined', async () => {
    const context = {options: {}, computedCache: new Map()};
    const auditResult = await ErrorLogsAudit.audit({
      ConsoleMessages: [
        {
          level: 'error',
        },
      ],
      SourceMaps: [],
      Scripts: [],
    }, context);
    assert.equal(auditResult.score, 0);
    assert.equal(auditResult.details.items.length, 1);
    // sourceLocation is undefined
    assert.strictEqual(auditResult.details.items[0].sourceLocation, undefined);
    // text is undefined
    assert.strictEqual(auditResult.details.items[0].description, undefined);
  });

  // Checks bug #4188
  it('handle the case when exception info is not present', async () => {
    const context = {options: {}, computedCache: new Map()};
    const auditResult = await ErrorLogsAudit.audit({
      ConsoleMessages: [{
        'source': 'exception',
        'level': 'error',
        'timestamp': 1506535813608.003,
        'url': 'http://example.com/fancybox.js',
        'text': 'TypeError: Cannot read property \'msie\' of undefined',
        'stackTrace': {
          'callFrames': [
            {
              'url': 'http://example.com/fancybox.js',
              'lineNumber': 28,
              'columnNumber': 20,
            },
          ],
        },
      }],
      SourceMaps: [],
      Scripts: [],
    }, context);
    assert.equal(auditResult.score, 0);
    assert.equal(auditResult.details.items.length, 1);
    assert.strictEqual(
      auditResult.details.items[0].sourceLocation.url, 'http://example.com/fancybox.js');
    assert.strictEqual(auditResult.details.items[0].description,
      'TypeError: Cannot read property \'msie\' of undefined');
  });

  describe('options', () => {
    it('does nothing with an empty pattern', async () => {
      const options = {ignoredPatterns: ''};
      const context = {options, computedCache: new Map()};
      const result = await ErrorLogsAudit.audit({
        ConsoleMessages: [
          {
            level: 'error',
            source: 'network',
            text: 'This is a simple error msg',
          },
        ],
        SourceMaps: [],
        Scripts: [],
      }, context);

      expect(result.score).toBe(0);
      expect(result.details.items).toHaveLength(1);
    });

    it('does nothing with an empty description', async () => {
      const options = {ignoredPatterns: 'pattern'};
      const context = {options, computedCache: new Map()};
      const result = await ErrorLogsAudit.audit({
        ConsoleMessages: [
          {
            level: 'error',
          },
        ],
        SourceMaps: [],
        Scripts: [],
      }, context);

      expect(result.score).toBe(0);
      expect(result.details.items).toHaveLength(1);
    });

    it('should limit console errors length to 1000', async () => {
      const context = {options: {}, computedCache: new Map()};

      const result = await ErrorLogsAudit.audit({
        ConsoleMessages: Array.from({length: MAX_CONSOLE_ERRORS * 2}, () => ({
        level: 'error',
        source: 'network',
        text: `Error message`,
      })),
        SourceMaps: [],
        Scripts: [],
      }, context);

      expect(result.details.items).toHaveLength(MAX_CONSOLE_ERRORS);
    });

    it('should limit description to 10kb', async () => {
      const context = {options: {}, computedCache: new Map()};

      const result = await ErrorLogsAudit.audit({
        ConsoleMessages: [
          {
            level: 'error',
            source: 'network',
            text: `Error message`.repeat(KB),
          },
        ],
        SourceMaps: [],
        Scripts: [],
      }, context);

      expect(result.details.items[0].description).toHaveLength(10 * KB);
    });

    it('filters console messages as a string', async () => {
      const options = {ignoredPatterns: ['simple']};
      const context = {options, computedCache: new Map()};
      const result = await ErrorLogsAudit.audit({
        ConsoleMessages: [
          {
            level: 'error',
            source: 'network',
            text: 'This is a simple error msg',
          },
        ],
        SourceMaps: [],
        Scripts: [],
      }, context);

      expect(result.score).toBe(1);
      expect(result.details.items).toHaveLength(0);
    });

    it('filters console messages as a regex', async () => {
      const options = {ignoredPatterns: [/simple.*msg/]};
      const context = {options, computedCache: new Map()};
      const result = await ErrorLogsAudit.audit({
        ConsoleMessages: [
          {
            level: 'error',
            source: 'network',
            text: 'This is a simple error msg',
          },
        ],
        SourceMaps: [],
        Scripts: [],
      }, context);

      expect(result.score).toBe(1);
      expect(result.details.items).toHaveLength(0);
    });

    it('filters exceptions with both regex and strings', async () => {
      const options = {ignoredPatterns: [/s.mple/i, 'really']};
      const context = {options, computedCache: new Map()};
      const result = await ErrorLogsAudit.audit({
        ConsoleMessages: [
          {
            source: 'exception',
            level: 'error',
            url: 'http://example.com/url.js',
            text: 'Simple Error: You messed up',
          },
          {
            source: 'exception',
            level: 'error',
            url: 'http://example.com/url.js',
            text: 'Bad Error: You really messed up',
          },
        ],
        SourceMaps: [],
        Scripts: [],
      }, context);

      expect(result.score).toBe(1);
      expect(result.details.items).toHaveLength(0);
    });
  });

  describe('defaultOptions', () => {
    // See https://github.com/GoogleChrome/lighthouse/issues/10198
    it('filters out blocked_by_client.inspector messages by default', async () => {
      const context = {options: ErrorLogsAudit.defaultOptions, computedCache: new Map()};
      const auditResult = await ErrorLogsAudit.audit({
        ConsoleMessages: [{
          'source': 'exception',
          'level': 'error',
          'timestamp': 1506535813608.003,
          'url': 'https://www.facebook.com/tr/',
          'text': 'Failed to load resource: net::ERR_BLOCKED_BY_CLIENT.Inspector',
        }],
        SourceMaps: [],
        Scripts: [],
      }, context);
      assert.equal(auditResult.score, 1);
      assert.equal(auditResult.details.items.length, 0);
    });

    it('does not count ignored messages toward the error limit', async () => {
      const context = {options: ErrorLogsAudit.defaultOptions, computedCache: new Map()};
      const blocked = Array.from({length: MAX_CONSOLE_ERRORS}, () => ({
        source: 'network',
        level: 'error',
        text: 'Failed to load resource: net::ERR_BLOCKED_BY_CLIENT.Inspector',
      }));
      const auditResult = await ErrorLogsAudit.audit({
        ConsoleMessages: [
          ...blocked,
          {source: 'exception', level: 'error', text: 'Uncaught TypeError: x is undefined'},
        ],
        SourceMaps: [],
        Scripts: [],
      }, context);
      assert.equal(auditResult.score, 0);
      assert.equal(auditResult.details.items.length, 1);
      assert.equal(auditResult.details.items[0].description, 'Uncaught TypeError: x is undefined');
    });
  });

  describe('ignored log categories', () => {
    it('ignores fetch-4xx and xhr-4xx protocol log errors', async () => {
      const context = {options: {}, computedCache: new Map()};
      const auditResult = await ErrorLogsAudit.audit({
        ConsoleMessages: [
          {
            eventType: 'protocolLog',
            source: 'network',
            level: 'error',
            category: 'fetch-4xx',
            text: 'Failed to load resource: the server responded with a status of 404 (Not Found)',
            url: 'http://example.com/api/check',
          },
          {
            eventType: 'protocolLog',
            source: 'network',
            level: 'error',
            category: 'xhr-4xx',
            text:
              'Failed to load resource: the server responded with a status of 400 (Bad Request)',
            url: 'http://example.com/api/submit',
          },
        ],
        SourceMaps: [],
        Scripts: [],
      }, context);
      assert.equal(auditResult.score, 1);
      assert.equal(auditResult.details.items.length, 0);
    });

    it('still reports cors, untagged network errors, console.error, and exceptions', async () => {
      const context = {options: {}, computedCache: new Map()};
      const auditResult = await ErrorLogsAudit.audit({
        ConsoleMessages: [
          {
            eventType: 'protocolLog',
            source: 'network',
            level: 'error',
            category: 'fetch-4xx',
            text: 'Ignored fetch 404',
            url: 'http://example.com/api/404',
          },
          {
            eventType: 'protocolLog',
            source: 'network',
            level: 'error',
            category: 'cors',
            text: 'CORS error',
            url: 'http://other.example.com/data',
          },
          {
            eventType: 'protocolLog',
            source: 'network',
            level: 'error',
            text: 'Static 404',
            url: 'http://example.com/missing.png',
          },
          {
            eventType: 'protocolLog',
            source: 'network',
            level: 'error',
            text: 'Server 500',
            url: 'http://example.com/api/500',
          },
          {
            eventType: 'consoleAPI',
            source: 'console.error',
            level: 'error',
            text: 'console.error call',
          },
          {
            eventType: 'exception',
            source: 'exception',
            level: 'error',
            text: 'Uncaught ReferenceError: boom',
          },
        ],
        SourceMaps: [],
        Scripts: [],
      }, context);
      assert.equal(auditResult.score, 0);
      assert.deepEqual(
        auditResult.details.items.map(item => item.description),
        [
          'console.error call',
          'CORS error',
          'Server 500',
          'Static 404',
          'Uncaught ReferenceError: boom',
        ]
      );
    });

    it('does not count fetch-4xx and xhr-4xx errors toward the error limit', async () => {
      const context = {options: {}, computedCache: new Map()};
      const ignored = Array.from({length: MAX_CONSOLE_ERRORS}, (_, i) => ({
        eventType: 'protocolLog',
        source: 'network',
        level: 'error',
        category: i % 2 === 0 ? 'fetch-4xx' : 'xhr-4xx',
        text: 'Failed to load resource: the server responded with a status of 404 (Not Found)',
      }));
      const auditResult = await ErrorLogsAudit.audit({
        ConsoleMessages: [
          ...ignored,
          {
            eventType: 'exception',
            source: 'exception',
            level: 'error',
            text: 'Uncaught TypeError: real error',
          },
        ],
        SourceMaps: [],
        Scripts: [],
      }, context);
      assert.equal(auditResult.score, 0);
      assert.equal(auditResult.details.items.length, 1);
      assert.equal(auditResult.details.items[0].description, 'Uncaught TypeError: real error');
    });
  });
});
