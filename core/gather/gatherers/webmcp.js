/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Capture WebMCP data
 */

import BaseGatherer from '../base-gatherer.js';
import {resolveNodeIdToObjectId} from '../driver/dom.js';
import {pageFunctions} from '../../lib/page-functions.js';

/**
 * @typedef {Object} WebMCPTool
 * @property {string} [toolId] Unique per registration. Missing before Chrome added it to CDP.
 * @property {string} name
 * @property {string} description
 * @property {Record<string, any>} inputSchema
 * @property {Record<string, any>} [outputSchema]
 * @property {string} frameId
 * @property {number} [backendNodeId]
 * @property {any} [stackTrace]
 * @property {LH.Artifacts.NodeDetails} [nodeDetails]
 */

/**
 * Identifies a tool registration. Falls back to the name on Chrome versions without `toolId`.
 * @param {{toolId?: string, name: string}} tool
 * @return {string}
 */
function getToolKey(tool) {
  return tool.toolId ?? tool.name;
}

class WebMCP extends BaseGatherer {
  /** @type {LH.Gatherer.GathererMeta} */
  meta = {
    supportedModes: ['navigation', 'snapshot'],
  };

  constructor() {
    super();
    /** @type {WebMCPTool[]} */
    this._tools = [];
    this._isSupported = true;
    this._onToolsAdded = this.onToolsAdded.bind(this);
    this._onToolsRemoved = this.onToolsRemoved.bind(this);
  }

  /**
   * @param {{tools: WebMCPTool[]}} event
   */
  // TODO: Handle WebMCP tools per frame.
  onToolsAdded(event) {
    // Note that as of M148, there is a bug in WebMCP CDP.
    // While WebMCP is enabled, any newly registered tool will
    // have an empty schema.
    if (event.tools) {
      this._tools.push(...event.tools);
    }
  }

  /**
   * @param {{tools: WebMCPTool[]}} event
   */
  onToolsRemoved(event) {
    if (event.tools) {
      const removedKeys = new Set(event.tools.map(getToolKey));
      this._tools = this._tools.filter(t => !removedKeys.has(getToolKey(t)));
    }
  }

  /**
   * @param {LH.Gatherer.Context} passContext
   */
  async startInstrumentation(passContext) {
    const session = passContext.driver.defaultSession;

    // @ts-expect-error - WebMCP domain might not be in types yet.
    session.on('WebMCP.toolsAdded', this._onToolsAdded);
    // @ts-expect-error
    session.on('WebMCP.toolsRemoved', this._onToolsRemoved);

    try {
      await session.sendCommand('WebMCP.enable');
    } catch (err) {
      if (err.message.includes('\'WebMCP.enable\' wasn\'t found')) {
        this._isSupported = false;
        return;
      }
      throw err;
    }
  }

  /**
   * @param {LH.Gatherer.Context} passContext
   */
  async stopInstrumentation(passContext) {
    const session = passContext.driver.defaultSession;
    // @ts-expect-error
    session.off('WebMCP.toolsAdded', this._onToolsAdded);
    // @ts-expect-error
    session.off('WebMCP.toolsRemoved', this._onToolsRemoved);
    try {
      await session.sendCommand('WebMCP.disable');
    } catch (err) {
      // Ignore errors
    }
  }

  /**
   * @param {LH.Gatherer.Context} context
   * @param {WebMCPTool} tool
   */
  async _tryResolveToolNodeDetails(context, tool) {
    if (!tool.backendNodeId) {
      return;
    }

    const session = context.driver.defaultSession;

    try {
      const objectId = await resolveNodeIdToObjectId(session, tool.backendNodeId);
      if (!objectId) {
        return;
      }

      const nodeDetails = await context.driver.executionContext.evaluateOnObject(
        pageFunctions.getNodeDetails, {
          objectId,
          args: [],
        }
      );
      if (nodeDetails) {
        tool.nodeDetails = nodeDetails;
      }
    } catch (err) {
      // Ignore error
    }
  }

  /**
   * @param {LH.Gatherer.Context} context
   * @return {Promise<LH.Artifacts['WebMCP']>}
   */
  async getArtifact(context) {
    if (context.gatherMode === 'snapshot') {
      // Snapshot mode has no instrumentation phase. `WebMCP.enable` replays
      // the registered tools.
      await this.startInstrumentation(context);
      await this.stopInstrumentation(context);
    }

    // WebMCP API surface is churning (as of Nov 2026):
    // - `navigator.modelContext`: original location, Chrome 143-151 (deprecated in 150, removed
    //   in 152).
    // - `document.modelContext`: current location since Chrome 150; Chrome plans to remove it
    //   after M161 once usage drops.
    // - `window.toolManager`: new location; shipping alongside `document.modelContext` in M161.
    // See https://github.com/webmachinelearning/webmcp
    const isSupported = await context.driver.executionContext.evaluate(
      () => typeof (/** @type {any} */ (navigator)).modelContext !== 'undefined' ||
        typeof (/** @type {any} */ (document)).modelContext !== 'undefined' ||
        typeof (/** @type {any} */ (window)).toolManager !== 'undefined',
      {args: [], useIsolation: true}
    );
    if (!isSupported || !this._isSupported) {
      return {isSupported: false, tools: []};
    }

    // Remove duplicates, keeping the latest occurrence.
    /** @type {Map<string, WebMCPTool>} */
    const toolMap = new Map();
    for (const tool of this._tools) {
      toolMap.set(getToolKey(tool), tool);
    }

    const resolvedTools = [];
    for (const tool of toolMap.values()) {
      await this._tryResolveToolNodeDetails(context, tool);
      resolvedTools.push(tool);
    }

    return {
      isSupported: true,
      tools: resolvedTools,
    };
  }
}

export default WebMCP;
