/**
 * @license
 * Copyright 2017 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'assert/strict';

import * as Lantern from '../../lib/lantern/lantern.js';
import {PageDependencyGraph} from '../../computed/page-dependency-graph.js';
import {createTestTrace} from '../create-test-trace.js';
import {networkRecordsToDevtoolsLog} from '../network-records-to-devtools-log.js';
import {getURLArtifactFromDevtoolsLog, readJson} from '../test-utils.js';

/** @typedef {import('../network-records-to-devtools-log.js').NetworkRequestInput} NetworkRequestInput */

const sampleTrace = readJson('../fixtures/artifacts/iframe/trace.json', import.meta);
const sampleDevtoolsLog = readJson('../fixtures/artifacts/iframe/devtoolslog.json', import.meta);
const pwaTrace = readJson('../fixtures/artifacts/progressive-app/trace.json', import.meta);
const pwaDevtoolsLog = readJson('../fixtures/artifacts/progressive-app/devtoolslog.json', import.meta);

describe('PageDependencyGraph computed artifact', () => {
  describe('#compute_', () => {
    it('should compute the dependency graph', async () => {
      const context = {computedCache: new Map()};
      const output = await PageDependencyGraph.request({
        trace: sampleTrace,
        devtoolsLog: sampleDevtoolsLog,
        URL: getURLArtifactFromDevtoolsLog(sampleDevtoolsLog),
        SourceMaps: [],
        HostDPR: 1,
        settings: {},
        fromTrace: process.env.INTERNAL_LANTERN_USE_TRACE !== undefined,
      }, context);
      assert.ok(output instanceof Lantern.Graph.BaseNode, 'did not return a graph');
      const dependents = output.getDependents();
      const nodeWithNestedDependents = dependents.find(node => node.getDependents().length);
      assert.ok(nodeWithNestedDependents, 'did not link initiators');
    });

    it('should strip #hash fragments from trace ResourceSendRequest URLs', async () => {
      const traceWithHash = structuredClone(sampleTrace);
      const urlArtifact = getURLArtifactFromDevtoolsLog(sampleDevtoolsLog);
      for (const event of traceWithHash.traceEvents) {
        if (
          event.name === 'ResourceSendRequest' &&
          event.args?.data?.url === urlArtifact.requestedUrl
        ) {
          event.args.data.url = `${urlArtifact.requestedUrl}#fragment`;
        }
      }

      const context = {computedCache: new Map()};
      const output = await PageDependencyGraph.request({
        trace: traceWithHash,
        devtoolsLog: sampleDevtoolsLog,
        URL: urlArtifact,
        SourceMaps: [],
        HostDPR: 1,
        settings: {},
        fromTrace: true,
      }, context);
      assert.ok(output instanceof Lantern.Graph.BaseNode, 'did not return a graph');
      assert.equal(output.type, 'network');
      assert.equal(output.request.url, urlArtifact.requestedUrl);
      const dependents = output.getDependents();
      const nodeWithNestedDependents = dependents.find(node => node.getDependents().length);
      assert.ok(nodeWithNestedDependents, 'did not link initiators');
    });

    it('should exclude data: URIs from the dependency graph', async () => {
      const context = {computedCache: new Map()};
      const output = await PageDependencyGraph.request({
        trace: pwaTrace,
        devtoolsLog: pwaDevtoolsLog,
        URL: getURLArtifactFromDevtoolsLog(pwaDevtoolsLog),
        SourceMaps: [],
        HostDPR: 1,
        settings: {},
        fromTrace: process.env.INTERNAL_LANTERN_USE_TRACE !== undefined,
      }, context);
      /** @type {Array<string>} */
      const dataUrls = [];
      output.traverse(node => {
        if (node.type === 'network' && node.request.url.startsWith('data:')) {
          dataUrls.push(node.request.url);
        }
      });
      assert.deepEqual(dataUrls, []);
    });

    describe('render-blocking status of preloaded requests', () => {
      const mainDocUrl = 'https://example.com/';
      const stylesheetUrl = 'https://example.com/style.css';

      /** @type {NetworkRequestInput} */
      const mainDocRecord = {
        requestId: '1',
        url: mainDocUrl,
        resourceType: 'Document',
        priority: 'VeryHigh',
        networkRequestTime: 0,
        networkEndTime: 100,
      };
      /** @type {NetworkRequestInput} */
      const preloadRecord = {
        requestId: '2',
        url: stylesheetUrl,
        resourceType: 'Stylesheet',
        priority: 'VeryHigh',
        isLinkPreload: true,
        // The protocol gives the status a request had when it was sent.
        renderBlocking: 'non_blocking',
        initiator: {type: 'parser', url: mainDocUrl},
        networkRequestTime: 150,
        networkEndTime: 500,
      };

      /**
       * @param {number} ts
       * @param {Lantern.Types.RenderBlocking} [renderBlocking]
       * @return {LH.TraceEvent}
       */
      function createStatusChangeEvent(ts, renderBlocking) {
        return {
          name: 'PreloadRenderBlockingStatusChange',
          cat: 'devtools.timeline',
          ph: 'I',
          s: 't',
          pid: 1111,
          tid: 222,
          ts: ts * 1000,
          dur: 0,
          args: {data: {requestId: '2', url: stylesheetUrl, renderBlocking}},
        };
      }

      /**
       * Computes the graph from the protocol and returns the nodes of the preloaded request(s).
       * @param {LH.TraceEvent[]} statusChangeEvents
       * @param {NetworkRequestInput[]} [preloadRecords]
       */
      async function computePreloadNodes(statusChangeEvents, preloadRecords = [preloadRecord]) {
        const networkRecords = [mainDocRecord, ...preloadRecords];
        const trace = createTestTrace({frameUrl: mainDocUrl, traceEnd: 2000, networkRecords});
        trace.traceEvents.push(...statusChangeEvents);

        const URL = {
          requestedUrl: mainDocUrl,
          mainDocumentUrl: mainDocUrl,
          finalDisplayedUrl: mainDocUrl,
        };

        const context = {computedCache: new Map()};
        const graph = await PageDependencyGraph.request({
          trace,
          devtoolsLog: networkRecordsToDevtoolsLog(networkRecords),
          URL,
          SourceMaps: [],
          HostDPR: 1,
          settings: {},
          fromTrace: false,
        }, context);

        /** @type {Array<LH.Gatherer.Simulation.GraphNetworkNode>} */
        const preloadNodes = [];
        graph.traverse(node => {
          if (node.type === 'network' && node.request.isLinkPreload) preloadNodes.push(node);
        });
        return preloadNodes;
      }

      it('should use the status of a preload that became render-blocking', async () => {
        const [node] = await computePreloadNodes([createStatusChangeEvent(550, 'blocking')]);
        assert.equal(node.request.renderBlocking, 'blocking');
        assert.equal(node.hasRenderBlockingPriority(), true);
      });

      it('should keep the status of a preload that did not change', async () => {
        const [node] = await computePreloadNodes([]);
        assert.equal(node.request.renderBlocking, 'non_blocking');
        assert.equal(node.hasRenderBlockingPriority(), false);
      });

      it('should ignore a status change with no status', async () => {
        const [node] = await computePreloadNodes([createStatusChangeEvent(550)]);
        assert.equal(node.request.renderBlocking, 'non_blocking');
        assert.equal(node.hasRenderBlockingPriority(), false);
      });

      it('should ignore a status change of a request that is not in the devtools log', async () => {
        // The trace covers the whole browser, so it can have events of requests from other pages.
        const event = createStatusChangeEvent(550, 'blocking');
        event.args.data = {...event.args.data, requestId: '9999.2'};
        const [node] = await computePreloadNodes([event]);
        assert.equal(node.request.renderBlocking, 'non_blocking');
        assert.equal(node.hasRenderBlockingPriority(), false);
      });

      it('should use the last status change', async () => {
        // Trace events are not necessarily in order.
        const [node] = await computePreloadNodes([
          createStatusChangeEvent(600, 'blocking'),
          createStatusChangeEvent(550, 'potentially_blocking'),
        ]);
        assert.equal(node.request.renderBlocking, 'blocking');
        assert.equal(node.hasRenderBlockingPriority(), true);
      });

      it('should use the status change for every request of a redirect', async () => {
        const redirectUrl = 'https://example.com/redirect-to-style.css';
        const nodes = await computePreloadNodes([createStatusChangeEvent(550, 'blocking')], [
          {...preloadRecord, url: redirectUrl, resourceType: undefined, networkEndTime: 200},
          {...preloadRecord, requestId: '2:redirect', networkRequestTime: 200},
        ]);
        assert.deepEqual(
          Object.fromEntries(nodes.map(node => [node.request.url, node.request.renderBlocking])),
          {[redirectUrl]: 'blocking', [stylesheetUrl]: 'blocking'});
      });

      it('should not add a status if the protocol did not provide one', async () => {
        // Without a status (before M145), Lantern uses the priority of the request instead.
        const [node] = await computePreloadNodes([createStatusChangeEvent(550, 'non_blocking')],
          [{...preloadRecord, renderBlocking: undefined}]);
        assert.equal(node.request.renderBlocking, undefined);
        assert.equal(node.hasRenderBlockingPriority(), true);
      });
    });
  });
});
