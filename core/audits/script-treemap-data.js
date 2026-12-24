/**
 * @license
 * Copyright 2020 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview
 * Creates nodes for treemap app.
 * Example output: treemap/app/debug.json
 */

import {Audit} from './audit.js';
import {TraceEngineResult} from '../computed/trace-engine-result.js';
import {UnusedJavascriptSummary} from '../computed/unused-javascript-summary.js';
import * as TraceEngine from '../lib/trace-engine.js';

const ALLOWED_SCRIPT_PROTOCOLS = new Set(['http:', 'https:', 'data:', 'blob:', 'file:']);

class ScriptTreemapDataAudit extends Audit {
  /**
   * @return {LH.Audit.Meta}
   */
  static get meta() {
    return {
      id: 'script-treemap-data',
      scoreDisplayMode: Audit.SCORING_MODES.INFORMATIVE,
      title: 'Script Treemap Data',
      description: 'Used for treemap app',
      requiredArtifacts: ['Trace', 'SourceMaps', 'JsUsage', 'HostDPR'],
    };
  }

  /**
   * Returns nodes where the first level of nodes are URLs.
   * Every external script has a node.
   * All inline scripts are combined into a single node.
   * If a script has a source map, that node will be created by makeScriptNode.
   *
   * Example return result:
     - index.html (inline scripts)
     - main.js
     - - webpack://
     - - - react.js
     - - - app.js
     - i-have-no-map.js
   *
   * @param {LH.Artifacts} artifacts
   * @param {LH.Audit.Context} context
   * @return {Promise<LH.Treemap.Node[]>}
   */
  static async makeNodes(artifacts, context) {
    const traceEngineResult = await TraceEngineResult.request(
      {
        trace: artifacts.Trace,
        settings: context.settings,
        SourceMaps: artifacts.SourceMaps,
        HostDPR: artifacts.HostDPR,
      },
      context
    );
    const {data} = traceEngineResult;

    /** @type {Set<import('@paulirish/trace_engine').Types.Events.SyntheticNetworkRequest>} */
    const seenRequests = new Set();
    const deduplicatedScripts = data.Scripts.scripts.filter(script => {
      if (!script.url) return false;
      // Exclude V8 internal builtins (e.g. `extensions::SafeBuiltins`, `v8/LoadTimes`)
      // and browser extension scripts.
      if (!URL.canParse(script.url) ||
          !ALLOWED_SCRIPT_PROTOCOLS.has(new URL(script.url).protocol)) {
        return false;
      }

      if (!script.inline && script.request) {
        if (seenRequests.has(script.request)) return false;
        seenRequests.add(script.request);
      }
      return true;
    });

    const scriptsData = {scripts: deduplicatedScripts};
    const {duplication} = TraceEngine.Extras.ScriptDuplication.computeScriptDuplication(
      scriptsData,
      new Map()
    );

    // Main-target JsUsage entries are keyed by raw scriptId, while OOPIF target entries
    // are disambiguated as `${frameId}:${scriptId}`. Avoid matching raw scriptIds from
    // other isolates (e.g. OOPIFs/workers) that may collide numerically.
    const mainFrameId = data.Meta.mainFrameId;
    /** @type {Set<string>} */
    const mainProcessFrames = new Set();
    if (mainFrameId) {
      mainProcessFrames.add(mainFrameId);
      const mainProcesses = data.Meta.rendererProcessesByFrame.get(mainFrameId);
      if (mainProcesses) {
        for (const pid of mainProcesses.keys()) {
          const frames = data.Meta.frameByProcessId.get(pid);
          if (frames) {
            for (const frameId of frames.keys()) mainProcessFrames.add(frameId);
          }
        }
      }
    }
    const mainIsolate = deduplicatedScripts.find(s => mainProcessFrames.has(s.frame))?.isolate;
    const uniqueIsolates = new Set(deduplicatedScripts.map(s => s.isolate));

    /** @type {Map<import('@paulirish/trace_engine').Handlers.ModelHandlers.Scripts.Script, import('@paulirish/trace_engine').Extras.Treemap.ScriptUnusedData>} */
    const unusedDataByScript = new Map();
    for (const script of deduplicatedScripts) {
      const canMatchMainIsolate = mainFrameId ?
        (mainIsolate !== undefined && script.isolate === mainIsolate) :
        uniqueIsolates.size <= 1;
      let scriptId = `${script.frame}:${script.scriptId}`;
      /** @type {LH.Artifacts['JsUsage'][string] | undefined} */
      let scriptCoverage = artifacts.JsUsage[scriptId];
      if (!scriptCoverage && canMatchMainIsolate) {
        scriptId = script.scriptId;
        scriptCoverage = artifacts.JsUsage[scriptId];
      }
      if (!scriptCoverage) continue;

      const bundle = script.sourceMap ?
        {
          script: {content: script.content},
          map: /** @type {LH.Artifacts.Bundle['map']} */ (
            /** @type {unknown} */ (script.sourceMap)
          ),
        } :
        null;
      const unusedJavascriptSummary = await UnusedJavascriptSummary.request(
        {scriptId, scriptCoverage, bundle},
        context
      );

      unusedDataByScript.set(script, {
        unusedBytes: unusedJavascriptSummary.wastedBytes,
        totalBytes: unusedJavascriptSummary.totalBytes,
        sourcesUnusedBytes: unusedJavascriptSummary.sourcesWastedBytes,
      });
    }

    return TraceEngine.Extras.Treemap.createTreemapData(scriptsData, duplication, {
      unusedDataByScript,
      networkRequests: data.NetworkRequests.byTime,
    });
  }

  /**
   * @param {LH.Artifacts} artifacts
   * @param {LH.Audit.Context} context
   * @return {Promise<LH.Audit.Product>}
   */
  static async audit(artifacts, context) {
    const nodes = await ScriptTreemapDataAudit.makeNodes(artifacts, context);

    /** @type {LH.Audit.Details.TreemapData} */
    const details = {
      type: 'treemap-data',
      nodes,
    };

    return {
      score: 1,
      details,
    };
  }
}

export default ScriptTreemapDataAudit;
