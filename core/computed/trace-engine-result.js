/**
 * @license
 * Copyright 2023 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import log from '../lib/lighthouse-logger.js';
import * as i18n from '../lib/i18n/i18n.js';
import * as Lantern from '../lib/lantern/lantern.js';
import * as TraceEngine from '../lib/trace-engine.js';
import {makeComputedArtifact} from './computed-artifact.js';
import {CumulativeLayoutShift} from './metrics/cumulative-layout-shift.js';
import {ProcessedTrace} from './processed-trace.js';
import SDK from '../lib/cdt/SDK.js';
import * as LH from '../../types/lh.js';

/**
 * DevTools-only trace handlers that are not used by Lighthouse, its Insights,
 * Lantern, or any transitive handler dependency. Omitting them avoids running
 * their `handleEvent` / `finalize` hooks on every trace event.
 */
const UNUSED_TRACE_HANDLERS = new Set([
  'AnimationFrames',
  'ExtensionTraceData',
  'Frames',
  'GPU',
  'Invalidations',
  'LargestTextPaint',
  'LayerTree',
  'Memory',
  'PageFrames',
]);

/** @type {typeof TraceEngine.TraceHandlers} */
const LIGHTHOUSE_TRACE_HANDLERS = /** @type {typeof TraceEngine.TraceHandlers} */ (
  Object.fromEntries(
    Object.entries(TraceEngine.TraceHandlers).filter(([name]) => !UNUSED_TRACE_HANDLERS.has(name))
  )
);

/**
 * Non-`-insight` audits that consume `TraceEngineResult.insights` (directly,
 * via `NavigationInsights`, via `TimingSummary`, or via `TraceElements` trace-engine nodes).
 */
const INSIGHT_CONSUMER_AUDITS = new Set([
  'layout-shifts',
  'metrics',
  'server-response-time',
]);

/**
 * Built-in categories known not to contain any insight or insight-consuming audits.
 * Custom/plugin categories are not in this set, so they conservatively compute insights.
 */
const NON_INSIGHT_BUILTIN_CATEGORIES = new Set([
  'accessibility',
  'best-practices',
  'seo',
  'agentic-browsing',
]);

/**
 * @fileoverview Processes trace with the shared trace engine.
 */
class TraceEngineResult {
  /**
   * Returns false when the run configuration explicitly excludes all audits that
   * consume insights (e.g. `onlyCategories` with only known non-insight built-in
   * categories and no `-insight` or insight-consuming audits in `onlyAudits`).
   *
   * @param {Partial<LH.Artifacts.ComputedSettings>} settings
   * @return {boolean}
   */
  static shouldComputeInsights(settings) {
    const {onlyCategories, onlyAudits} = settings;
    if (!onlyCategories && !onlyAudits) {
      return true;
    }

    const includesPotentialInsightCategory = Boolean(
      onlyCategories?.some(id => !NON_INSIGHT_BUILTIN_CATEGORIES.has(id))
    );
    const includesInsightAudit = Boolean(
      onlyAudits?.some(id => id.endsWith('-insight') || INSIGHT_CONSUMER_AUDITS.has(id))
    );
    return includesPotentialInsightCategory || includesInsightAudit;
  }

  /**
   * @param {LH.TraceEvent[]} _traceEvents
   * @param {Partial<LH.Artifacts.ComputedSettings>} settings
   * @param {LH.Artifacts['SourceMaps']} SourceMaps
   * @param {LH.Artifacts['HostDPR']} HostDPR
   * @return {Promise<LH.Artifacts.TraceEngineResult>}
   */
  static async runTraceEngine(_traceEvents, settings, SourceMaps, HostDPR) {
    const config = TraceEngine.Types.Configuration.defaults();
    config.enableSoftNavigation = false;
    const processor = new TraceEngine.TraceProcessor(LIGHTHOUSE_TRACE_HANDLERS, config);
    const traceEvents =
      /** @type {import('@paulirish/trace_engine').Types.Events.Event[]} */ (_traceEvents);

    const lanternSettings = {};
    if (settings.throttlingMethod) lanternSettings.throttlingMethod = settings.throttlingMethod;
    if (settings.throttling) {
      lanternSettings.throttling = {
        ...Lantern.Simulation.Constants.throttling.mobileSlow4G,
        ...settings.throttling,
      };
    }
    if (settings.precomputedLanternData) {
      lanternSettings.precomputedLanternData = settings.precomputedLanternData;
    }

    const skipInsights = !TraceEngineResult.shouldComputeInsights(settings);

    // SyntheticEventsManager must be initialized prior to processor.parse().
    TraceEngine.Helpers.SyntheticEvents.SyntheticEventsManager.createAndActivate(traceEvents);

    await processor.parse(traceEvents, {
      logger: {
        start(id) {
          const logId = `lh:computed:TraceEngineResult:${id}`;
          log.time({msg: `Trace Engine ${id}`, id: logId});
        },
        end(id) {
          const logId = `lh:computed:TraceEngineResult:${id}`;
          log.timeEnd({msg: `Trace Engine ${id}`, id: logId});
        },
      },
      lanternSettings,
      metadata: {hostDPR: HostDPR},
      // TODO: Add `skipInsights?: boolean` to `@paulirish/trace_engine`'s ParseOptions so
      // `#computeInsights` is skipped upstream as well when no insight audits are requested.
      // @ts-expect-error - pending upstream `skipInsights` option in @paulirish/trace_engine.
      skipInsights,
      async resolveSourceMap(params) {
        // OOPIF scripts are keyed as `${frameId}:${scriptId}`. Check for those first, and guard
        // the raw scriptId fallback by URL so colliding ids from other isolates (e.g. workers)
        // don't match a main-target source map.
        const oopifScriptId = `${params.frame}:${params.scriptId}`;
        const sourceMap = SourceMaps.find(sm => sm.scriptId === oopifScriptId) ??
          SourceMaps.find(sm =>
            sm.scriptId === params.scriptId && (
              sm.scriptUrl === params.scriptUrl ||
              sm.scriptUrl === params.sourceUrl ||
              sm.sourceMapUrl === params.sourceMapUrl
            )
          );
        if (!sourceMap || !sourceMap.map) {
          return null;
        }

        const compiledUrl = sourceMap.scriptUrl || 'compiled.js';
        const mapUrl = sourceMap.sourceMapUrl || 'compiled.js.map';
        return new SDK.SourceMap(compiledUrl, mapUrl, sourceMap.map);
      },
    });
    if (!processor.data) throw new Error('No data');
    const data = processor.data;
    if (skipInsights) {
      return {data, insights: new Map()};
    }
    if (!processor.insights) throw new Error('No insights');
    const insights = processor.insights;
    this.localizeInsights(insights);

    return {data, insights};
  }

  /**
   * Adapts the given DevTools function that returns a localized string to one
   * that returns a LH.IcuMessage.
   *
   * @template {any[]} Args
   * @template {import('../lib/trace-engine.js').DevToolsIcuMessage} Ret
   * @param {ReturnType<typeof i18n.createIcuMessageFn>} str_
   * @param {(...args: Args) => Ret} fn
   * @return {(...args: Args) => LH.IcuMessage}
   */
  static localizeFunction(str_, fn) {
    return (...args) => this.localize(str_, fn(...args));
  }

  /**
   * Converts the input parameters given to `i18nString` usages in DevTools to a
   * LH.IcuMessage.
   *
   * @param {ReturnType<typeof i18n.createIcuMessageFn>} str_
   * @param {import('../lib/trace-engine.js').DevToolsIcuMessage} traceEngineI18nObject
   * @return {LH.IcuMessage}
   */
  static localize(str_, traceEngineI18nObject) {
    /** @type {Record<string, string|number>|undefined} */
    let values;
    if (traceEngineI18nObject.values) {
      values = {};
      for (const [key, value] of Object.entries(traceEngineI18nObject.values)) {
        if (value && typeof value === 'object' && '__i18nBytes' in value) {
          values[key] = value.__i18nBytes;
          // TODO: use an actual byte formatter. Right now, this shows the exact number of bytes.
        } else if (value && typeof value === 'object' && '__i18nMillis' in value) {
          values[key] = `${value.__i18nMillis} ms`;
          // TODO: use an actual time formatter.
        } else if (value && typeof value === 'object' && 'i18nId' in value) {
          // TODO: add support for str_ values to be IcuMessage. For now, we translate it here.
          // This means that locale swapping won't work for this portion of the IcuMessage.
          // @ts-expect-error
          values[key] = str_(value.i18nId, value.values).formattedDefault;
        } else {
          values[key] = value;
        }
      }
    }

    return str_(traceEngineI18nObject.i18nId, values);
  }

  /**
   * Recursively finds all DevToolsIcuMessage objects and replaces them with LH.IcuMessage.
   *
   * @param {ReturnType<typeof i18n.createIcuMessageFn>} str_
   * @param {object} object
   */
  static localizeObject(str_, object) {
    /**
     * Execute `cb(traceEngineI18nObject)` on every i18n object, recursively. The cb return
     * value replaces traceEngineI18nObject.
     * @param {any} obj
     * @param {(traceEngineI18nObject: {i18nId: string, values?: {}}) => LH.IcuMessage} cb
     * @param {Set<object>} seen
     */
    function recursiveReplaceLocalizableStrings(obj, cb, seen) {
      if (!obj || typeof obj !== 'object') {
        return;
      }

      // Trace events (and synthetic events) never contain DevToolsIcuMessage objects.
      // Skipping them avoids walking thousands of event objects referenced by insights.
      if ('ph' in obj && 'ts' in obj) {
        return;
      }

      if (seen.has(obj)) {
        return;
      }

      seen.add(obj);

      if (obj instanceof Map) {
        for (const [key, value] of obj) {
          if (value && typeof value === 'object' && 'i18nId' in value) {
            obj.set(key, cb(value));
          } else {
            recursiveReplaceLocalizableStrings(value, cb, seen);
          }
        }
      } else if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        Object.keys(obj).forEach(key => {
          const value = obj[key];
          if (value && typeof value === 'object' && 'i18nId' in value) {
            obj[key] = cb(value);
          } else {
            recursiveReplaceLocalizableStrings(value, cb, seen);
          }
        });
      } else if (Array.isArray(obj)) {
        for (let i = 0; i < obj.length; i++) {
          const value = obj[i];
          if (value && typeof value === 'object' && 'i18nId' in value) {
            obj[i] = cb(value);
          } else {
            recursiveReplaceLocalizableStrings(value, cb, seen);
          }
        }
      }
    }

    // Pass `{i18nId: string, values?: {}}` through Lighthouse's i18n pipeline.
    // This is equivalent to if we directly did `str_(UIStrings.whatever, ...)`
    recursiveReplaceLocalizableStrings(object, (traceEngineI18nObject) => {
      let values = traceEngineI18nObject.values;
      if (values) {
        values = structuredClone(values);
        for (const [key, value] of Object.entries(values)) {
          if (value && typeof value === 'object' && '__i18nBytes' in value) {
            // @ts-expect-error
            values[key] = value.__i18nBytes;
            // TODO: use an actual byte formatter. Right now, this shows the exact number of bytes.
          } else if (value && typeof value === 'object' && '__i18nMillis' in value) {
            // @ts-expect-error
            values[key] = `${value.__i18nMillis} ms`;
            // TODO: use an actual time formatter.
          } else if (value && typeof value === 'object' && 'i18nId' in value) {
            // TODO: add support for str_ values to be IcuMessage.
            // @ts-expect-error
            values[key] = str_(value.i18nId, value.values).formattedDefault;
          }
        }
      }

      return str_(traceEngineI18nObject.i18nId, values);
    }, new Set());
  }

  /**
   * @param {import('@paulirish/trace_engine/models/trace/insights/types.js').TraceInsightSets} insightSets
   */
  static localizeInsights(insightSets) {
    for (const insightSet of insightSets.values()) {
      for (const [name, model] of Object.entries(insightSet.model)) {
        if (model instanceof Error) {
          continue;
        }

        /** @type {Record<string, string>} */
        let traceEngineUIStrings;
        if (name in TraceEngine.Insights.Models) {
          const nameAsKey = /** @type {keyof typeof TraceEngine.Insights.Models} */ (name);
          traceEngineUIStrings = TraceEngine.Insights.Models[nameAsKey].UIStrings;
        } else {
          throw new Error(`insight missing UIStrings: ${name}`);
        }

        const key = `node_modules/@paulirish/trace_engine/models/trace/insights/${name}.js`;
        const str_ = i18n.createIcuMessageFn(key, traceEngineUIStrings);
        this.localizeObject(str_, model);
      }
    }
  }

  /**
   * @param {{trace: LH.Trace, settings: Partial<LH.Artifacts.ComputedSettings>, SourceMaps: LH.Artifacts['SourceMaps'], HostDPR: LH.Artifacts['HostDPR']}} data
   * @param {LH.Artifacts.ComputedContext} context
   * @return {Promise<LH.Artifacts.TraceEngineResult>}
   */
  static async compute_(data, context) {
    // In CumulativeLayoutShift.getLayoutShiftEvents we handle a bug in Chrome layout shift
    // trace events re: changing the viewport emulation resulting in incorrectly set `had_recent_input`.
    // Below, the same logic is applied to set those problem events' `had_recent_input` to false, so that
    // the trace engine will count them. In timespan mode, buffered LayoutShift events from before the
    // timespan marker are also excluded so the trace engine matches CumulativeLayoutShift.
    // The trace events are copied-on-write, so the original trace remains unmodified.
    const processedTrace = await ProcessedTrace.request(data.trace, context);
    const isTimespan = CumulativeLayoutShift.isTimespanTrace(processedTrace);
    const layoutShiftEvents = new Set(
      CumulativeLayoutShift.getLayoutShiftEvents(processedTrace).map(e => e.event));

    // Avoid modifying the input array, copying only if an event is modified or excluded.
    let traceEvents = data.trace.traceEvents;
    let copied = false;
    let hasExcludedEvents = false;
    for (let i = 0; i < traceEvents.length; i++) {
      let event = traceEvents[i];
      if (event.name !== 'LayoutShift') continue;
      if (!event.args.data) continue;

      if (isTimespan && event.ts < processedTrace.timestamps.timeOrigin) {
        hasExcludedEvents = true;
        continue;
      }

      const isConsidered = layoutShiftEvents.has(event);
      if (event.args.data.had_recent_input && isConsidered) {
        if (!copied) {
          traceEvents = [...traceEvents];
          copied = true;
        }
        event = JSON.parse(JSON.stringify(event));
        // @ts-expect-error impossible for data to be missing.
        event.args.data.had_recent_input = false;
        traceEvents[i] = event;
      }
    }
    if (hasExcludedEvents) {
      traceEvents = traceEvents.filter(event =>
        event.name !== 'LayoutShift' || event.ts >= processedTrace.timestamps.timeOrigin);
    }

    const result =
      await TraceEngineResult.runTraceEngine(
        traceEvents, data.settings, data.SourceMaps, data.HostDPR);
    return result;
  }
}

const TraceEngineResultComputed =
  makeComputedArtifact(TraceEngineResult, ['trace', 'settings', 'SourceMaps', 'HostDPR']);
export {TraceEngineResultComputed as TraceEngineResult};
