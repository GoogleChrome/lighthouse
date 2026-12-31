/**
 * @license
 * Copyright 2022 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import BaseGatherer from '../base-gatherer.js';
import Trace from './trace.js';

/**
 * @typedef {Object} TraceScript
 * @property {string} scriptId
 * @property {string} [isolate]
 * @property {string} [sourceText]
 * @property {string[]} [chunks]
 * @property {string} [url]
 * @property {string} [sourceUrl]
 * @property {number} [executionContextId]
 * @property {string} [frame]
 */

/**
 * @template T, U
 * @param {Array<T>} values
 * @param {(value: T, index: number) => Promise<U>} promiseMapper
 * @param {boolean} runInSeries
 * @return {Promise<Array<U>>}
 */
async function runInSeriesOrParallel(values, promiseMapper, runInSeries) {
  if (runInSeries) {
    const results = [];
    for (let i = 0; i < values.length; i++) {
      const result = await promiseMapper(values[i], i);
      results.push(result);
    }
    return results;
  } else {
    const promises = values.map(promiseMapper);
    return await Promise.all(promises);
  }
}

/**
 * Extracts script source text and disambiguating metadata from trace rundown events,
 * grouped by `scriptId`.
 * @param {LH.TraceEvent[]} traceEvents
 * @return {Map<string, TraceScript[]>}
 */
function collectTraceScripts(traceEvents) {
  /** @type {Map<string, TraceScript>} */
  const byIsolateAndScriptId = new Map();
  /** @type {Map<string, Set<string>>} */
  const framesByIsolate = new Map();

  /**
   * @param {NonNullable<LH.TraceEvent['args']['data']>} data
   * @return {TraceScript}
   */
  const getOrCreateRecord = (data) => {
    const scriptId = String(data.scriptId);
    const isolate = data.isolate !== undefined ? String(data.isolate) : undefined;
    const key = `${isolate ?? ''}.${scriptId}`;
    let record = byIsolateAndScriptId.get(key);
    if (!record) {
      record = {scriptId, isolate};
      byIsolateAndScriptId.set(key, record);
    }
    return record;
  };

  for (const event of traceEvents) {
    const data = event.args?.data;
    if (!data || data.scriptId === undefined) continue;

    if (event.cat === 'disabled-by-default-devtools.target-rundown') {
      if (typeof data.frame === 'string') {
        getOrCreateRecord(data).frame = data.frame;
        if (data.isolate !== undefined) {
          const isolate = String(data.isolate);
          const frames = framesByIsolate.get(isolate) ?? new Set();
          frames.add(data.frame);
          framesByIsolate.set(isolate, frames);
        }
      }
    } else if (event.cat === 'disabled-by-default-devtools.v8-source-rundown' &&
        event.name === 'ScriptCatchup') {
      const record = getOrCreateRecord(data);
      if (typeof data.url === 'string') record.url = data.url;
      if (typeof data.sourceUrl === 'string') record.sourceUrl = data.sourceUrl;
      if (typeof data.executionContextId === 'number') {
        record.executionContextId = data.executionContextId;
      }
    } else if (event.cat === 'disabled-by-default-devtools.v8-source-rundown-sources' &&
        typeof data.sourceText === 'string') {
      const record = getOrCreateRecord(data);
      if (event.name === 'ScriptCatchup') {
        record.sourceText = data.sourceText;
      } else if (event.name === 'LargeScriptCatchup') {
        if (!record.chunks || data.splitIndex === 0) record.chunks = [];
        record.chunks.push(data.sourceText);
      }
    }
  }

  /** @type {Map<string, TraceScript[]>} */
  const byScriptId = new Map();
  for (const record of byIsolateAndScriptId.values()) {
    // Some scripts (e.g. ES modules) have no target-rundown event. If every other script in the
    // same isolate belongs to a single frame (typical for an OOPIF), assume this one does too.
    if (!record.frame && record.isolate !== undefined) {
      const frames = framesByIsolate.get(record.isolate);
      if (frames?.size === 1) record.frame = [...frames][0];
    }
    if (record.chunks) record.sourceText = record.chunks.join('');
    if (record.sourceText === undefined) continue;

    let list = byScriptId.get(record.scriptId);
    if (!list) {
      list = [];
      byScriptId.set(record.scriptId, list);
    }
    list.push(record);
  }

  return byScriptId;
}

/**
 * @param {TraceScript} traceScript
 * @param {LH.Crdp.Debugger.ScriptParsedEvent} script
 * @return {boolean}
 */
function matchesScriptParsedEvent(traceScript, script) {
  const frameId = script.executionContextAuxData?.frameId;
  if (frameId && traceScript.frame !== undefined && traceScript.frame !== frameId) {
    return false;
  }
  const scriptUrl = script.embedderName || script.url;
  if (traceScript.url !== undefined &&
      traceScript.url !== scriptUrl &&
      traceScript.sourceUrl !== script.url) {
    return false;
  }
  if (script.executionContextId !== undefined &&
      traceScript.executionContextId !== undefined &&
      traceScript.executionContextId !== script.executionContextId) {
    return false;
  }
  return true;
}

/**
 * @param {LH.Crdp.Debugger.ScriptParsedEvent} script
 * @param {Map<string, TraceScript[]>} traceScriptsByScriptId
 * @return {string|undefined}
 */
function findTraceScriptSource(script, traceScriptsByScriptId) {
  const candidates = traceScriptsByScriptId.get(script.scriptId);
  if (!candidates) return undefined;

  const matches = candidates.filter((candidate) => matchesScriptParsedEvent(candidate, script));
  if (matches.length === 1) return matches[0].sourceText;

  const frameId = script.executionContextAuxData?.frameId;
  if (matches.length > 1 && frameId) {
    const frameMatches = matches.filter((candidate) => candidate.frame === frameId);
    if (frameMatches.length === 1) return frameMatches[0].sourceText;
  }

  return undefined;
}

/**
 * Returns true if the script was created via our own calls
 * to Runtime.evaluate.
 * @param {LH.Crdp.Debugger.ScriptParsedEvent} script
 */
function isLighthouseRuntimeEvaluateScript(script) {
  // Scripts created by Runtime.evaluate that run on the main session/frame
  // result in an empty string for the embedderName.
  // Or, it means the script was dynamically created (eval, new Function, onload, ...)
  if (!script.embedderName) return true;

  // Otherwise, when running our own code inside other frames, the embedderName
  // is set to the frame's url. In that case, we rely on the special sourceURL that
  // we set.
  return script.hasSourceURL && script.url === '_lighthouse-eval.js';
}

/**
 * @fileoverview Gets JavaScript file contents.
 */
class Scripts extends BaseGatherer {
  static symbol = Symbol('Scripts');

  /** @type {LH.Gatherer.GathererMeta<'Trace'>} */
  meta = {
    symbol: Scripts.symbol,
    supportedModes: ['timespan', 'navigation'],
    dependencies: {Trace: Trace.symbol},
  };

  /** @type {Array<{event: LH.Crdp.Debugger.ScriptParsedEvent, scriptId: string, session: LH.Gatherer.ProtocolSession}>} */
  _scripts = [];
  /** @type {Array<{session: LH.Gatherer.ProtocolSession, onScriptParsed: (event: LH.Crdp.Debugger.ScriptParsedEvent) => void}>} */
  _sessions = [];
  /** @type {((targetWithSession: LH.Gatherer.TargetWithSession) => Promise<void>)|undefined} */
  _onTargetAttached = undefined;

  /**
   * @param {LH.Crdp.Debugger.ScriptParsedEvent} event
   * @param {LH.Gatherer.TargetWithSession} targetWithSession
   */
  onScriptParsed(event, {target, session}) {
    if (isLighthouseRuntimeEvaluateScript(event)) return;

    // scriptIds are only unique per V8 isolate, so qualify OOPIF scriptIds with the target id
    // (which is the same as the iframe's frame id).
    const scriptId = target.type === 'iframe' ?
      `${target.targetId}:${event.scriptId}` :
      event.scriptId;
    this._scripts.push({event, scriptId, session});
  }

  /**
   * @param {LH.Gatherer.Context} context
   */
  async startInstrumentation(context) {
    this._scripts = [];
    this._sessions = [];
    /** @param {LH.Gatherer.TargetWithSession} targetWithSession */
    const onTargetAttached = async (targetWithSession) => {
      const {target, session} = targetWithSession;
      if (target.type !== 'page' && target.type !== 'iframe') return;

      /** @param {LH.Crdp.Debugger.ScriptParsedEvent} event */
      const onScriptParsed = (event) => this.onScriptParsed(event, targetWithSession);
      session.on('Debugger.scriptParsed', onScriptParsed);
      try {
        await session.sendCommand('Debugger.enable');
        // The main target gets this from `enableAsyncStacks` in `prepare.js`.
        if (target.type === 'iframe') {
          await session.sendCommandAndIgnore('Debugger.setSkipAllPauses', {skip: true});
        }
        if (this._onTargetAttached !== onTargetAttached) {
          session.off('Debugger.scriptParsed', onScriptParsed);
          await session.sendCommandAndIgnore('Debugger.disable');
          return;
        }
        this._sessions.push({session, onScriptParsed});
      } catch (err) {
        session.off('Debugger.scriptParsed', onScriptParsed);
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
    for (const {session, onScriptParsed} of this._sessions) {
      session.off('Debugger.scriptParsed', onScriptParsed);
    }
  }

  /**
   * @param {LH.Gatherer.Context<'Trace'>} context
   * @return {Promise<LH.Artifacts['Scripts']>}
   */
  async getArtifact(context) {
    const formFactor = context.baseArtifacts.HostFormFactor;
    const traceScriptsByScriptId = collectTraceScripts(context.dependencies.Trace.traceEvents);
    const traceSources = this._scripts.map(
      ({event}) => findTraceScriptSource(event, traceScriptsByScriptId)
    );

    // `disableAsyncStacks()` in `prepare.js` runs after `stopInstrumentation` and calls
    // `Debugger.disable` on the main target, so re-enable `Debugger` there if we need to call
    // `Debugger.getScriptSource` on it. OOPIF sessions stay enabled until we disable them below.
    const defaultSession = context.driver.defaultSession;
    const defaultSessionNeedsSource = this._scripts.some(
      (s, i) => traceSources[i] === undefined && s.session === defaultSession
    );
    if (defaultSessionNeedsSource) {
      await defaultSession.sendCommandAndIgnore('Debugger.enable');
    }

    // If run on a mobile device, be sensitive to memory limitations and only
    // request one at a time.
    const scriptContents = await runInSeriesOrParallel(
      this._scripts,
      ({event, session}, i) => {
        if (traceSources[i] !== undefined) return Promise.resolve(traceSources[i]);
        return session.sendCommand('Debugger.getScriptSource', {scriptId: event.scriptId})
          .then((resp) => resp.scriptSource)
          .catch(() => undefined);
      },
      formFactor === 'mobile' /* runInSeries */
    );

    for (const {session} of this._sessions) {
      await session.sendCommandAndIgnore('Debugger.disable');
    }

    /** @type {LH.Artifacts['Scripts']} */
    const scripts = this._scripts.map(({event, scriptId}, i) => {
      // 'embedderName' and 'url' are confusingly named, so we rewrite them here.
      // On the protocol, 'embedderName' always refers to the URL of the script (or HTML if inline).
      // Same for 'url' ... except, magic "sourceURL=" comments will override the value.
      // It's nice to display the user-provided value in Lighthouse, so we add a field 'name'
      // to make it clear this is for presentational purposes.
      // See https://chromium-review.googlesource.com/c/v8/v8/+/2317310
      return {
        name: event.url,
        ...event,
        scriptId,
        // embedderName is optional on the protocol because backends like Node may not set it.
        // For our purposes, it is always set. But just in case it isn't... fallback to the url.
        url: event.embedderName || event.url,
        content: scriptContents[i],
      };
    });

    this._scripts = [];
    this._sessions = [];

    return scripts;
  }
}

export default Scripts;
