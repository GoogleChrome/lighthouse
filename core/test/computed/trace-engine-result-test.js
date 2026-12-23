/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'assert/strict';

import {TraceEngineResult} from '../../computed/trace-engine-result.js';
import {defaultSettings} from '../../config/constants.js';
import {readJson} from '../test-utils.js';

const bigTrace = readJson('../fixtures/artifacts/cnn/trace.json.gz', import.meta);
const basicTrace = readJson('../fixtures/artifacts/iframe/trace.json', import.meta);

describe('TraceEngineResult', () => {
  /** @type {LH.Config.Settings} */
  let settings;
  /** @type {LH.Artifacts.ComputedContext} */
  let context;

  beforeEach(() => {
    context = {computedCache: new Map()};
    settings = JSON.parse(JSON.stringify(defaultSettings));
  });

  describe('localizeObject', () => {
    it('handles circular references without infinite recursion', () => {
      /** @type {{self?: unknown}} */
      const circular = {};
      circular.self = circular;
      expect(() => {
        TraceEngineResult.localizeObject(
          () => /** @type {LH.IcuMessage} */ ({i18nId: 'x', formattedDefault: 'x'}),
          circular
        );
      }).not.toThrow();
    });

    it('localizes nested i18nId objects', () => {
      /** @type {{foo: LH.IcuMessage | {i18nId: string, values: {count: number}}}} */
      const object = {foo: {i18nId: 'a.b', values: {count: 3}}};
      TraceEngineResult.localizeObject(
        (id, values) => ({i18nId: id, formattedDefault: `${id}:${values?.count ?? 0}`}),
        object
      );
      assert('formattedDefault' in object.foo);
      assert.equal(object.foo.formattedDefault, 'a.b:3');
    });

    it('skips walking trace event objects', () => {
      const traceEvent = {
        ph: 'X',
        ts: 12345,
        args: {nested: {i18nId: 'should.not.localize'}},
      };
      /** @type {{label: LH.IcuMessage | {i18nId: string}, relatedEvents: unknown[]}} */
      const object = {
        label: {i18nId: 'a.b'},
        relatedEvents: [traceEvent],
      };
      TraceEngineResult.localizeObject(
        id => ({i18nId: id, formattedDefault: `localized:${id}`}),
        object
      );
      assert('formattedDefault' in object.label);
      assert.equal(object.label.formattedDefault, 'localized:a.b');
      assert.equal('formattedDefault' in traceEvent.args.nested, false);
    });
  });

  describe('shouldComputeInsights', () => {
    it('returns true by default', () => {
      assert.equal(TraceEngineResult.shouldComputeInsights(settings), true);
    });

    it('returns false when onlyCategories excludes performance', () => {
      settings.onlyCategories = ['accessibility', 'seo'];
      assert.equal(TraceEngineResult.shouldComputeInsights(settings), false);
    });

    it('returns true when onlyCategories includes performance', () => {
      settings.onlyCategories = ['performance'];
      assert.equal(TraceEngineResult.shouldComputeInsights(settings), true);
    });

    it('returns true when onlyCategories includes a custom category', () => {
      settings.onlyCategories = ['accessibility', 'my-custom-category'];
      assert.equal(TraceEngineResult.shouldComputeInsights(settings), true);
    });

    it('returns false when onlyAudits has no insight audits', () => {
      settings.onlyAudits = ['largest-contentful-paint'];
      assert.equal(TraceEngineResult.shouldComputeInsights(settings), false);
    });

    it('returns true when onlyAudits includes an insight or insight-consuming audit', () => {
      for (const auditId of [
        'lcp-breakdown-insight',
        'server-response-time',
        'layout-shifts',
        'metrics',
      ]) {
        settings.onlyCategories = ['accessibility'];
        settings.onlyAudits = [auditId];
        assert.equal(TraceEngineResult.shouldComputeInsights(settings), true, auditId);
      }
    });
  });

  describe('compute_', () => {
    it('returns empty insights when insight audits are excluded', async () => {
      settings.onlyAudits = ['largest-contentful-paint'];
      const result = await TraceEngineResult.request(
        {trace: basicTrace, SourceMaps: [], HostDPR: 1, settings},
        context
      );
      assert.ok(result.data);
      assert.equal(result.insights.size, 0);
    });

    it('works on a basic trace', async () => {
      const result = await TraceEngineResult.request(
        {trace: basicTrace, SourceMaps: [], HostDPR: 1, settings},
        context
      );
      assert.ok(result.insights);
      assert.ok(result.data);
      Array.from(result.insights.values()).forEach(insightSet => {
        Object.entries(insightSet.model).forEach(([_, value]) => {
          expect(value).not.toBeInstanceOf(Error);
        });
      });
    });

    describe('with big trace', () => {
      /** @type {Awaited<ReturnType<typeof TraceEngineResult.request>>} */
      let result;

      before(async () => {
        // We'll inject two events into this trace that should blend in.
        const refEvent = bigTrace.traceEvents[10_000];
        const {ts, pid, tid} = refEvent.ts;
        // These events excercise the ExtensionTraceDataHandler.
        const measureEvents = [
          {
            args: {
              callTime: 37560978917,
              detail: '{"devtools":{"track":"LH","trackGroup":"LH cool"}}',
              startTime: 893,
              traceId: 1241734641,
            },
            cat: 'blink.user_timing',
            id2: {local: '0x10f'},
            name: 'custom-boi',
            ph: 'b',
            pid,
            tid,
            ts,
          },
          {args: {}, cat: 'blink.user_timing',
            id2: {local: '0x10f'}, name: 'custom-boi', ph: 'e', pid, tid, ts: ts + 1000},
        ];

        const trace = {
          ...bigTrace,
          traceEvents: [...bigTrace.traceEvents, ...measureEvents],
        };

        result =
          await TraceEngineResult.request({trace, SourceMaps: [], HostDPR: 1, settings},
            context
          );
      });


      it('parses', async () => {
        assert.ok(result.insights);
        assert.ok(result.data);
        assert.equal('ExtensionTraceData' in result.data, false);
        assert.equal('Frames' in result.data, false);
        assert.equal('GPU' in result.data, false);
        assert.equal('Memory' in result.data, false);
      });


      it('insights look ok', () => {
        Array.from(result.insights.values()).forEach(insightSet => {
          Object.entries(insightSet.model).forEach(([_, value]) => {
            expect(value).not.toBeInstanceOf(Error);
          });
        });
      });


      it('numeric values are set and look legit', () => {
        const data = result.data;
        const shouldBeNumbers = [
          data.Meta.traceBounds.min,
          data.Meta.traceBounds.max,
          data.Meta.traceBounds.range,
          data.Meta.browserProcessId,
          data.Meta.browserThreadId,
          data.Meta.gpuProcessId,
          data.Meta.gpuThreadId,
          Array.from(data.Meta.topLevelRendererIds.values()).at(0),
          Array.from(data.Meta.frameByProcessId.keys()).at(0),
        ];
        for (const datum of shouldBeNumbers) {
          assert.equal(typeof datum, 'number');
          if (typeof datum !== 'number') {
            throw new Error();
          }
          assert.equal(isNaN(datum), false);
          assert.equal(datum > 10, true);
        }
      });

      it('string values are set and look legit', () => {
        const data = result.data;
        const shouldBeStrings = [
          data.Meta.mainFrameId,
          data.Meta.mainFrameURL,
          Array.from(data.Meta.navigationsByFrameId.keys()).at(0),
          Array.from(data.Meta.navigationsByNavigationId.keys()).at(0),
          data.Meta.mainFrameId,
        ];

        for (const datum of shouldBeStrings) {
          assert.equal(typeof datum, 'string');
          if (typeof datum !== 'string') {
            throw new Error();
          }
          assert.equal(datum.length > 10, true);
        }
      });
    });
  });
});
