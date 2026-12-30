/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import {UIStrings} from '@paulirish/trace_engine/models/trace/insights/LCPBreakdown.js';
import {UIStrings as ReflowStrings} from '@paulirish/trace_engine/models/trace/insights/ForcedReflow.js';
import {getNetworkInitiator} from '@paulirish/trace_engine/models/trace/extras/Initiators.js';

import {Audit} from '../audit.js';
import * as i18n from '../../lib/i18n/i18n.js';
import {adaptInsightToAuditProduct, makeNodeItemForNodeId} from './insight-audit.js';

// eslint-disable-next-line max-len
const str_ = i18n.createIcuMessageFn('node_modules/@paulirish/trace_engine/models/trace/insights/LCPBreakdown.js', UIStrings);
// eslint-disable-next-line max-len
const reflowStr_ = i18n.createIcuMessageFn('node_modules/@paulirish/trace_engine/models/trace/insights/ForcedReflow.js', ReflowStrings);

/** @typedef {import('@paulirish/trace_engine/models/trace/insights/LCPBreakdown.js').LCPBreakdownInsightModel} LCPBreakdown */
/** @typedef {{url: string, duration: number}} Contributor */

/**
 * Only follow explicit initiators of the LCP request. An overlapping fetch or
 * main-thread task alone doesn't establish a dependency, even for a preload.
 * @param {LCPBreakdown} insight
 * @param {LH.Artifacts.TraceEngineResult['data']} data
 * @return {Contributor[]}
 */
function getLoadDelayContributors(insight, data) {
  const {frameId, subparts} = insight;
  let request = insight.lcpRequest;
  if (!subparts?.loadDelay || !frameId || request?.args.data.frame !== frameId) return [];

  const {ttfb, loadDelay} = subparts;
  const contributors = [];
  while (request.ts > loadDelay.min) {
    // getNetworkInitiator can infer an async caller or pick the last of several
    // requests. Require a unique match to the explicit URL or top script frame.
    const {initiator, stackTrace} = request.args.data;
    if (initiator?.type !== 'script' && initiator?.type !== 'parser') break;
    const url = initiator.url || (initiator.type === 'script' && stackTrace?.[0]?.url);
    if (!url || data.NetworkRequests.requestIdsByURL.get(url)?.length !== 1) break;

    const parent = getNetworkInitiator(data, request);
    if (!parent || parent.ts >= request.ts || parent.ts < ttfb.min) break;
    const {frame, resourceType, finished, failed, syntheticData} = parent.args.data;
    if (frame !== frameId || parent.args.data.url !== url) break;
    if (resourceType !== (initiator.type === 'script' ? 'Script' : 'Stylesheet')) break;
    if (!parent.args.data.hasResponse || parent.args.data.statusCode >= 400) break;
    if (!finished || failed || syntheticData.finishTime > request.ts) break;

    // Each transfer ends before the next starts, so these intervals are disjoint.
    const duration = syntheticData.finishTime - Math.max(parent.ts, loadDelay.min);
    if (duration > 0) contributors.push({url, duration});
    request = parent;
  }
  return contributors.sort((a, b) => b.duration - a.duration).slice(0, 3);
}

class LCPBreakdownInsight extends Audit {
  /**
   * @return {LH.Audit.Meta}
   */
  static get meta() {
    return {
      id: 'lcp-breakdown-insight',
      title: str_(UIStrings.title),
      failureTitle: str_(UIStrings.title),
      description: str_(UIStrings.description),
      guidanceLevel: 3,
      requiredArtifacts: ['Trace', 'TraceElements', 'SourceMaps', 'HostDPR'],
      replacesAudits: ['largest-contentful-paint-element'],
    };
  }

  /**
   * @param {number} duration
   * @param {Contributor[]} [contributors]
   * @return {LH.Audit.Details.TableSubItems|undefined}
   */
  static makeDelaySubItems(duration, contributors = []) {
    if (duration <= 0) return;

    /** @type {LH.Audit.Details.TableItem[]} */
    const items = [];
    let remaining = duration;
    for (const contributor of contributors) {
      items.push({
        source: {type: 'url', value: contributor.url},
        duration: contributor.duration / 1000,
      });
      remaining -= contributor.duration;
    }
    if (remaining > 0) {
      items.push({
        source: {type: 'text', value: reflowStr_(ReflowStrings.unattributed)},
        duration: remaining / 1000,
      });
    }
    return {type: 'subitems', items};
  }

  /**
   * @param {Required<LCPBreakdown>['subparts']} subparts
   * @param {Contributor[]} contributors
   * @return {LH.Audit.Details.Table}
   */
  static makeSubpartsTable(subparts, contributors) {
    const {ttfb, loadDelay, loadDuration, renderDelay} = subparts;

    /** @type {LH.Audit.Details.Table['headings']} */
    const headings = [
      /* eslint-disable max-len */
      {key: 'label', valueType: 'text', label: str_(UIStrings.subpart), subItemsHeading: {key: 'source'}},
      {key: 'duration', valueType: 'ms', label: str_(i18n.UIStrings.columnDuration), subItemsHeading: {key: 'duration'}},
      /* eslint-enable max-len */
    ];

    /** @type {LH.Audit.Details.Table['items']} */
    let items = [
      /* eslint-disable max-len */
      {subpart: 'timeToFirstByte', label: str_(UIStrings.timeToFirstByte), duration: ttfb.range / 1000},
      {
        subpart: 'resourceLoadDelay',
        label: str_(UIStrings.resourceLoadDelay),
        duration: (loadDelay?.range ?? 0) / 1000,
        subItems: this.makeDelaySubItems(loadDelay?.range ?? 0, contributors),
      },
      {subpart: 'resourceLoadDuration', label: str_(UIStrings.resourceLoadDuration), duration: (loadDuration?.range ?? 0) / 1000},
      {
        subpart: 'elementRenderDelay',
        label: str_(UIStrings.elementRenderDelay),
        duration: renderDelay.range / 1000,
        subItems: this.makeDelaySubItems(renderDelay.range),
      },
      /* eslint-enable max-len */
    ];

    if (loadDelay === undefined) {
      items = items.filter(item => item.subpart !== 'resourceLoadDelay');
    }
    if (loadDuration === undefined) {
      items = items.filter(item => item.subpart !== 'resourceLoadDuration');
    }

    return Audit.makeTableDetails(headings, items);
  }

  /**
   * @param {LH.Artifacts} artifacts
   * @param {LH.Audit.Context} context
   * @return {Promise<LH.Audit.Product>}
   */
  static async audit(artifacts, context) {
    return adaptInsightToAuditProduct(artifacts, context, 'LCPBreakdown', (insight, {data}) => {
      if (!insight.subparts) {
        return;
      }

      return Audit.makeListDetails([
        this.makeSubpartsTable(insight.subparts, getLoadDelayContributors(insight, data)),
        makeNodeItemForNodeId(artifacts.TraceElements, insight.lcpEvent?.args.data?.nodeId),
      ].filter(table => table !== undefined));
    });
  }
}

export default LCPBreakdownInsight;
