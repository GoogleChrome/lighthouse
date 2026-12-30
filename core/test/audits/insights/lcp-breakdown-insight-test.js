/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import LCPBreakdownInsight from '../../../audits/insights/lcp-breakdown-insight.js';
import {createTestTrace, rootFrame} from '../../create-test-trace.js';

const scriptA = 'https://example.com/a.js';
const scriptB = 'https://example.com/b.js';

function script(url, networkRequestTime, networkEndTime) {
  return {url, frameId: rootFrame, resourceType: 'Script', networkRequestTime, networkEndTime};
}

function imageRequest(trace) {
  return trace.traceEvents.find(e =>
    e.name === 'ResourceSendRequest' && e.args.data.resourceType === 'Image').args.data;
}

function makeTrace(initiatorUrl, extraRecords = []) {
  const trace = createTestTrace({
    traceEnd: 2000,
    largestContentfulPaint: 1500,
    topLevelTasks: [{ts: 400, duration: 180}],
    networkRecords: [
      {
        requestId: 'NAVIGATION_ID', url: 'https://example.com/', frameId: rootFrame,
        networkRequestTime: 0, responseHeadersEndTime: 100, networkEndTime: 150,
      },
      // This fetch overlaps the entire load delay and continues through paint.
      {
        url: 'https://example.com/background', resourceType: 'Fetch', frameId: rootFrame,
        networkRequestTime: 100, networkEndTime: 1700,
      },
      script(scriptA, 150, 700),
      script(scriptB, 150, 900),
      ...extraRecords,
      {
        url: 'http://www.example.com/image.png', resourceType: 'Image', frameId: rootFrame,
        networkRequestTime: 1000, networkEndTime: 1200,
      },
    ],
  });

  if (initiatorUrl) {
    const image = imageRequest(trace);
    image.isLinkPreload = true;
    image.initiator = {type: 'script', fetchType: 'link'};
    image.stackTrace = [
      {url: initiatorUrl, scriptId: '1', functionName: '', lineNumber: 1, columnNumber: 1},
    ];
  }
  return trace;
}

async function audit(trace) {
  const artifacts = {Trace: trace, TraceElements: [], SourceMaps: [], HostDPR: 1};
  const context = {computedCache: new Map(), settings: {}};
  const result = await LCPBreakdownInsight.audit(artifacts, context);
  return result.details.items[0];
}

function expectUnattributed(row) {
  expect(row.subItems?.items).toHaveLength(1);
  const [item] = row.subItems.items;
  expect(item.source.value).toBeDisplayString('[unattributed]');
  expect(item.duration).toEqual(row.duration);
}

describe('LCPBreakdownInsight audit', () => {
  it('follows the preload initiator even when another request overlaps more', async () => {
    for (const [url, duration] of [[scriptA, 550], [scriptB, 750]]) {
      const table = await audit(makeTrace(url));
      expect(table.items.map(item => item.duration)).toEqual([100, 900, 200, 300]);
      expect(table.headings.map(h => h.subItemsHeading?.key)).toEqual(['source', 'duration']);
      const [ttfb, loadDelay, loadDuration, renderDelay] = table.items;
      expect(ttfb.subItems).toBeUndefined();
      expect(loadDuration.subItems).toBeUndefined();
      expect(loadDelay.subItems.items).toHaveLength(2);
      const [initiator, remainder] = loadDelay.subItems.items;
      expect(initiator).toEqual({source: {type: 'url', value: url}, duration});
      expect(remainder.source.value).toBeDisplayString('[unattributed]');
      expect(remainder.duration).toEqual(900 - duration);
      expectUnattributed(renderDelay);
    }
  });

  it('clips initiators at TTFB and ranks only the three longest transfers', async () => {
    const records = [[50, 350], [400, 500], [550, 750], [800, 950]].map(([start, end], i) => ({
      ...script(`https://example.com/${i}.js`, start, end),
      initiator: i ? {type: 'script', url: `https://example.com/${i - 1}.js`} : undefined,
    }));
    const table = await audit(makeTrace(records[3].url, records));
    const items = table.items[1].subItems.items;
    expect(items.map(item => item.duration)).toEqual([250, 200, 150, 300]);
    expect(items.slice(0, 3).map(item => item.source.value))
      .toEqual([records[0].url, records[2].url, records[3].url]);
    expect(items[3].source.value).toBeDisplayString('[unattributed]');
  });

  it('leaves overlapping requests and tasks unattributed without an initiator', async () => {
    const table = await audit(makeTrace());
    expectUnattributed(table.items[1]);
    expectUnattributed(table.items[3]);
  });

  it('does not infer an initiator from the preload flag or an unrelated stack', async () => {
    const trace = makeTrace(scriptA);
    imageRequest(trace).initiator = {type: 'other'};
    const table = await audit(trace);
    expectUnattributed(table.items[1]);
  });

  const candidate = script('https://example.com/c.js', 200, 600);
  for (const [reason, record] of [
    ['has a duplicate URL', {...candidate, url: scriptA}],
    ['belongs to another frame', {...candidate, frameId: 'CHILD_FRAME'}],
    ['is still downloading at image discovery', {...candidate, networkEndTime: 1100}],
    ['returned an error', {...candidate, statusCode: 404}],
    ['was fetched as data', {...candidate, resourceType: 'Fetch'}],
  ]) {
    it(`rejects a matching request that ${reason}`, async () => {
      const table = await audit(makeTrace(record.url, [record]));
      expectUnattributed(table.items[1]);
    });
  }

  it('keeps only TTFB and unattributed render delay for text LCP', async () => {
    const trace = makeTrace();
    const paint = trace.traceEvents.find(e => e.name === 'largestContentfulPaint::Candidate');
    paint.args.data.type = 'text';
    trace.traceEvents = trace.traceEvents.filter(e => e.name !== 'LargestImagePaint::Candidate');
    const table = await audit(trace);
    expect(table.items.map(item => item.duration)).toEqual([100, 1400]);
    expectUnattributed(table.items[1]);
  });
});
