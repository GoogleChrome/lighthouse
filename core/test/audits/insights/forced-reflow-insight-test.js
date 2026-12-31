/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import ForcedReflowInsight from '../../../audits/insights/forced-reflow-insight.js';
import {createTestTrace, rootFrame} from '../../create-test-trace.js';

const url = 'https://example.com/script.js';

describe('ForcedReflowInsight audit', () => {
  it('reports zero-indexed source locations', async () => {
    // Line and column numbers in these trace events are one-indexed.
    const onTimer = {functionName: 'onTimer', scriptId: '1', url, lineNumber: 8, columnNumber: 17};
    const measure = {functionName: 'measure', scriptId: '1', url, lineNumber: 4, columnNumber: 13};
    const trace = createTestTrace({
      traceEnd: 10_000,
      topLevelTasks: [{
        ts: 1000,
        duration: 100,
        children: [{ts: 1000, duration: 90, url, data: {...onTimer, frame: rootFrame}}],
      }],
    });
    trace.traceEvents.push({
      name: 'Layout',
      ts: 1_010_000,
      dur: 50_000,
      pid: 1111,
      tid: 222,
      ph: 'X',
      cat: 'devtools.timeline',
      args: {beginData: {frame: rootFrame, stackTrace: [measure]}, endData: {layoutRoots: []}},
    });

    const artifacts = {Trace: trace, TraceElements: [], SourceMaps: [], HostDPR: 1};
    const context = {computedCache: new Map(), settings: {}};
    const auditResult = await ForcedReflowInsight.audit(artifacts, context);

    const [topFunctionTable, bottomUpTable] = auditResult.details.items;
    expect(topFunctionTable.items).toEqual([{
      source: expect.objectContaining({url, line: 7, column: 16}),
      reflowTime: 50,
    }]);
    expect(bottomUpTable.items).toEqual([{
      source: expect.objectContaining({url, line: 3, column: 12}),
      reflowTime: 50,
    }]);
  });

  it('does not change a top function call from a CPU profile', () => {
    // Call frames in a CPU profile are already zero-indexed.
    const callFrame = {functionName: 'init', scriptId: '1', url, lineNumber: 7, columnNumber: 16};
    const table = ForcedReflowInsight.makeTopFunctionTable({
      topLevelFunctionCall: callFrame,
      topLevelFunctionCallEvents: [{name: 'ProfileCall', callFrame}],
      totalReflowTime: 50_000,
    });

    expect(table.items).toEqual([{
      source: expect.objectContaining({url, line: 7, column: 16}),
      reflowTime: 50,
    }]);
  });
});
