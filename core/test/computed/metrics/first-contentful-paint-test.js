/**
 * @license
 * Copyright 2018 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'assert/strict';

import {FirstContentfulPaint} from '../../../computed/metrics/first-contentful-paint.js';
import {createTestTrace} from '../../create-test-trace.js';
import {networkRecordsToDevtoolsLog} from '../../network-records-to-devtools-log.js';
import {getURLArtifactFromDevtoolsLog, readJson} from '../../test-utils.js';

const trace = readJson('../../fixtures/artifacts/progressive-app/trace.json', import.meta);
const devtoolsLog = readJson('../../fixtures/artifacts/progressive-app/devtoolslog.json', import.meta);

const URL = getURLArtifactFromDevtoolsLog(devtoolsLog);

describe('Metrics: FCP', () => {
  /** @type {LH.Artifacts['GatherContext']} */
  const gatherContext = {gatherMode: 'navigation'};

  it('should compute a simulated value', async () => {
    /** @type {LH.Artifacts.ComputedSettings} */
    const settings = {throttlingMethod: 'simulate'};
    const context = {settings, computedCache: new Map()};
    const result = await FirstContentfulPaint.request(
      // eslint-disable-next-line max-len
      {trace, devtoolsLog, gatherContext, settings, URL, SourceMaps: [], HostDPR: 1, simulator: null},
      context);
    assert('optimisticEstimate' in result);

    expect({
      timing: Math.round(result.timing),
      optimistic: Math.round(result.optimisticEstimate.timeInMs),
      pessimistic: Math.round(result.pessimisticEstimate.timeInMs),
      optimisticNodeTimings: result.optimisticEstimate.nodeTimings.size,
      pessimisticNodeTimings: result.pessimisticEstimate.nodeTimings.size,
    }).toMatchSnapshot();
    assert.ok(result.optimisticGraph, 'should have created optimistic graph');
    assert.ok(result.pessimisticGraph, 'should have created pessimistic graph');
  });

  it('should use the last main-frame navigation when earlier navigations aborted', async () => {
    const traceWithAbortedNav = structuredClone(trace);
    const mainNav = traceWithAbortedNav.traceEvents.find(
      /** @param {LH.TraceEvent} e */ e => e.name === 'navigationStart'
    );
    assert.ok(mainNav);
    const abortedNav = structuredClone(mainNav);
    abortedNav.ts = mainNav.ts - 1000;
    abortedNav.args.data = {...abortedNav.args.data, navigationId: 'aborted-initial-nav'};
    traceWithAbortedNav.traceEvents.unshift(abortedNav);

    /** @type {LH.Artifacts.ComputedSettings} */
    const settings = {throttlingMethod: 'simulate'};
    const context = {settings, computedCache: new Map()};
    const result = await FirstContentfulPaint.request(
      {
        trace: traceWithAbortedNav,
        devtoolsLog,
        gatherContext,
        settings,
        URL,
        SourceMaps: [],
        HostDPR: 1,
        simulator: null,
      },
      context);

    assert.equal(Math.round(result.timing), 1107);
  });

  it('should include a preloaded stylesheet that became render-blocking', async () => {
    const mainDocUrl = 'http://www.example.com/';
    const stylesheetUrl = 'http://www.example.com/style.css';

    /** @type {Array<import('../../network-records-to-devtools-log.js').NetworkRequestInput>} */
    const networkRecords = [
      {
        requestId: '1',
        url: mainDocUrl,
        resourceType: 'Document',
        priority: 'VeryHigh',
        networkRequestTime: 0,
        networkEndTime: 100,
        transferSize: 10_000,
        frameId: 'ROOT_FRAME',
      },
      {
        requestId: '2',
        url: stylesheetUrl,
        resourceType: 'Stylesheet',
        priority: 'VeryHigh',
        isLinkPreload: true,
        // The preload request is not render-blocking when it is sent.
        renderBlocking: 'non_blocking',
        initiator: {type: 'parser', url: mainDocUrl},
        networkRequestTime: 150,
        networkEndTime: 500,
        transferSize: 50_000,
        frameId: 'ROOT_FRAME',
      },
    ];
    const testTrace = createTestTrace({
      frameUrl: mainDocUrl,
      firstContentfulPaint: 1000,
      traceEnd: 4000,
      networkRecords,
    });
    // A stylesheet link then uses the preload, which the trace notes as a status change.
    testTrace.traceEvents.push({
      name: 'PreloadRenderBlockingStatusChange',
      cat: 'devtools.timeline',
      ph: 'I',
      s: 't',
      pid: 1111,
      tid: 222,
      ts: 550_000,
      dur: 0,
      args: {data: {requestId: '2', url: stylesheetUrl, renderBlocking: 'blocking'}},
    });

    /** @type {LH.Artifacts.ComputedSettings} */
    const settings = {throttlingMethod: 'simulate'};
    const context = {settings, computedCache: new Map()};
    const result = await FirstContentfulPaint.request({
      trace: testTrace,
      devtoolsLog: networkRecordsToDevtoolsLog(networkRecords),
      gatherContext,
      settings,
      URL: {requestedUrl: mainDocUrl, mainDocumentUrl: mainDocUrl, finalDisplayedUrl: mainDocUrl},
      SourceMaps: [],
      HostDPR: 1,
      simulator: null,
    }, context);
    assert('optimisticEstimate' in result);

    /** @type {string[]} */
    const optimisticUrls = [];
    result.optimisticGraph.traverse(node => {
      if (node.type === 'network') optimisticUrls.push(node.request.url);
    });
    /** @type {string[]} */
    const pessimisticUrls = [];
    result.pessimisticGraph.traverse(node => {
      if (node.type === 'network') pessimisticUrls.push(node.request.url);
    });

    expect(optimisticUrls).toEqual([mainDocUrl, stylesheetUrl]);
    expect(pessimisticUrls).toEqual([mainDocUrl, stylesheetUrl]);
  });

  it('should compute an observed value (desktop)', async () => {
    /** @type {LH.Artifacts.ComputedSettings} */
    const settings = {throttlingMethod: 'provided', formFactor: 'desktop'};
    const context = {settings, computedCache: new Map()};
    const result = await FirstContentfulPaint.request(
      // eslint-disable-next-line max-len
      {trace, devtoolsLog, gatherContext, settings, URL: getURLArtifactFromDevtoolsLog(devtoolsLog), SourceMaps: [], HostDPR: 1, simulator: null},
      context);

    await expect(result).toMatchInlineSnapshot(`
Object {
  "timestamp": 376406173872,
  "timing": 192.308,
}
`);
  });

  it('should compute an observed value (mobile)', async () => {
    /** @type {LH.Artifacts.ComputedSettings} */
    const settings = {throttlingMethod: 'provided', formFactor: 'mobile'};
    const context = {settings, computedCache: new Map()};
    const result = await FirstContentfulPaint.request(
      // eslint-disable-next-line max-len
      {gatherContext, trace, devtoolsLog, settings, URL: getURLArtifactFromDevtoolsLog(devtoolsLog), SourceMaps: [], HostDPR: 1, simulator: null},
      context);

    await expect(result).toMatchInlineSnapshot(`
Object {
  "timestamp": 376406173872,
  "timing": 192.308,
}
`);
  });
});
