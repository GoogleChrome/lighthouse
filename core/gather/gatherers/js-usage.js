/**
 * @license
 * Copyright 2017 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import BaseGatherer from '../base-gatherer.js';

/**
 * @fileoverview Tracks unused JavaScript
 */
class JsUsage extends BaseGatherer {
  /** @type {LH.Gatherer.GathererMeta} */
  meta = {
    supportedModes: ['snapshot', 'timespan', 'navigation'],
  };

  constructor() {
    super();
    /** @type {LH.Crdp.Profiler.ScriptCoverage[]} */
    this._scriptUsages = [];
    /** @type {Array<LH.Gatherer.TargetWithSession>} */
    this._sessions = [];
    /** @type {((targetWithSession: LH.Gatherer.TargetWithSession) => Promise<void>)|undefined} */
    this._onTargetAttached = undefined;
  }

  /**
   * @param {LH.Gatherer.Context} context
   */
  async startInstrumentation(context) {
    this._scriptUsages = [];
    this._sessions = [];
    /** @param {LH.Gatherer.TargetWithSession} targetWithSession */
    const onTargetAttached = async (targetWithSession) => {
      const {target, session} = targetWithSession;
      if (target.type !== 'page' && target.type !== 'iframe') return;

      try {
        await session.sendCommand('Profiler.enable');
        await session.sendCommand('Profiler.startPreciseCoverage', {detailed: false});
        if (this._onTargetAttached !== onTargetAttached) {
          await session.sendCommandAndIgnore('Profiler.stopPreciseCoverage');
          await session.sendCommandAndIgnore('Profiler.disable');
          return;
        }
        this._sessions.push(targetWithSession);
      } catch (err) {
        // OOPIF targets may close at any time; only the main target is required.
        if (target.type === 'page') throw err;
      }
    };
    this._onTargetAttached = onTargetAttached;
    await context.driver.targetManager.onTargetAttached(onTargetAttached);
  }

  /**
   * @param {LH.Gatherer.Context} context
   */
  async stopInstrumentation(context) {
    if (this._onTargetAttached) {
      context.driver.targetManager.offTargetAttached(this._onTargetAttached);
      this._onTargetAttached = undefined;
    }
    for (const {target, session} of this._sessions) {
      try {
        const coverageResponse = await session.sendCommand('Profiler.takePreciseCoverage');
        for (const entry of coverageResponse.result) {
          // Match the OOPIF scriptIds in the Scripts artifact.
          if (target.type === 'iframe') entry.scriptId = `${target.targetId}:${entry.scriptId}`;
          this._scriptUsages.push(entry);
        }
        await session.sendCommand('Profiler.stopPreciseCoverage');
        await session.sendCommand('Profiler.disable');
      } catch (err) {
        if (target.type === 'page') throw err;
      }
    }
    this._sessions = [];
  }

  /**
   * @return {Promise<LH.Artifacts['JsUsage']>}
   */
  async getArtifact() {
    /** @type {Record<string, LH.Crdp.Profiler.ScriptCoverage>} */
    const usageByScriptId = {};

    for (const scriptUsage of this._scriptUsages) {
      // If `url` is blank, that means the script was dynamically
      // created (eval, new Function, onload, ...)
      if (scriptUsage.url === '' || scriptUsage.url === '_lighthouse-eval.js') {
        // We currently don't consider coverage of dynamic scripts, and we definitely don't want
        // coverage of code Lighthouse ran to inspect the page, so we ignore this ScriptCoverage.
        // Audits would work the same without this, it is only an optimization (not tracking coverage
        // for scripts we don't care about).
        continue;
      }

      // Scripts run via puppeteer's evaluate interface will have this url.
      if (scriptUsage.url === '__puppeteer_evaluation_script__') {
        continue;
      }

      usageByScriptId[scriptUsage.scriptId] = scriptUsage;
    }

    this._scriptUsages = [];

    return usageByScriptId;
  }
}

export default JsUsage;
