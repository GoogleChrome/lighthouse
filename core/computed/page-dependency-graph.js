/**
 * @license
 * Copyright 2017 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import * as Lantern from '../lib/lantern/lantern.js';
import {makeComputedArtifact} from './computed-artifact.js';
import {NetworkRequest} from '../lib/network-request.js';
import {ProcessedTrace} from './processed-trace.js';
import {NetworkRecords} from './network-records.js';
import {TraceEngineResult} from './trace-engine-result.js';

/**
 * A preloaded request is not render-blocking when it is sent, but that changes if something that
 * blocks rendering (e.g. a stylesheet link) uses the preload afterwards. The protocol only
 * reports the status from when the request was sent, while the trace also has these changes.
 * @param {LH.Trace} trace
 * @return {Map<string, LH.TraceEvent>} The last status change of each request, by request id.
 */
function getPreloadRenderBlockingStatusChanges(trace) {
  /** @type {Map<string, LH.TraceEvent>} */
  const statusChanges = new Map();
  for (const event of trace.traceEvents) {
    if (event.name !== 'PreloadRenderBlockingStatusChange') continue;

    const requestId = event.args.data?.requestId;
    if (!requestId) continue;

    // Trace events are not necessarily sorted.
    const lastStatusChange = statusChanges.get(requestId);
    if (!lastStatusChange || event.ts >= lastStatusChange.ts) {
      statusChanges.set(requestId, event);
    }
  }
  return statusChanges;
}

class PageDependencyGraph {
  /**
   * @param {{trace: LH.Trace, devtoolsLog: LH.DevtoolsLog, settings: Partial<LH.Artifacts.ComputedSettings>, URL: LH.Artifacts['URL'], SourceMaps: LH.Artifacts['SourceMaps'], HostDPR: LH.Artifacts['HostDPR'], fromTrace: boolean}} data
   * @param {LH.Artifacts.ComputedContext} context
   * @return {Promise<LH.Gatherer.Simulation.GraphNode>}
   */
  static async compute_(data, context) {
    const {trace, settings, devtoolsLog, URL, SourceMaps, HostDPR} = data;
    const [{mainThreadEvents}, networkRecords] = await Promise.all([
      ProcessedTrace.request(trace, context),
      NetworkRecords.request(devtoolsLog, context),
    ]);

    if (data.fromTrace) {
      const traceEngineResult =
        await TraceEngineResult.request({trace, settings, SourceMaps, HostDPR}, context);
      const parsedTrace = traceEngineResult.data;
      const requests =
        Lantern.TraceEngineComputationData.createNetworkRequests(trace, parsedTrace);
      const graph =
        Lantern.TraceEngineComputationData.createGraph(requests, trace, parsedTrace, URL);
      // @ts-expect-error for now, ignore that this is a SyntheticNetworkEvent instead of LH's NetworkEvent.
      return graph;
    }

    // Exclude data: URIs to match TraceEngine's NetworkRequestsHandler.
    const lanternRequests = networkRecords
      .filter(record => !record.url.startsWith('data:'))
      .map(NetworkRequest.asLanternNetworkRequest);

    // Use the last render-blocking status of preloaded requests to match TraceEngine's
    // NetworkRequestsHandler.
    const statusChanges = getPreloadRenderBlockingStatusChanges(trace);
    if (statusChanges.size) {
      for (const request of lanternRequests) {
        // Without a status from the protocol (before M145), Lantern uses the priority instead.
        if (!request.renderBlocking) continue;

        const requestId = NetworkRequest.getRequestIdForBackend(request.requestId);
        const renderBlocking = statusChanges.get(requestId)?.args.data?.renderBlocking;
        if (renderBlocking) request.renderBlocking = renderBlocking;
      }
    }

    return Lantern.Graph.PageDependencyGraph.createGraph(mainThreadEvents, lanternRequests, URL);
  }
}

const PageDependencyGraphComputed = makeComputedArtifact(PageDependencyGraph,
  ['devtoolsLog', 'settings', 'trace', 'URL', 'SourceMaps', 'HostDPR', 'fromTrace']);
export {PageDependencyGraphComputed as PageDependencyGraph};
