#!/usr/bin/env node
/**
 * @license
 * Copyright 2018 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import fs from 'fs';
import path from 'path';
import {gunzipSync} from 'zlib';

import * as Lantern from '../../lib/lantern/lantern.js';
import PredictivePerf from '../../audits/predictive-perf.js';
import traceSaver from '../../lib/lantern-trace-saver.js';
import {LH_ROOT} from '../../../shared/root.js';
import {DocumentUrls} from '../../computed/document-urls.js';

/**
 * @param {string} filePath
 */
function readJsonFile(filePath) {
  const resolved = path.resolve(process.cwd(), filePath);
  if (resolved.endsWith('.gz')) {
    return JSON.parse(gunzipSync(fs.readFileSync(resolved)).toString('utf-8'));
  }
  return JSON.parse(fs.readFileSync(resolved, 'utf-8'));
}

/**
 * @param {string} traceFilePath
 * @param {string} devtoolsLogFilePath
 */
async function runOnce(traceFilePath, devtoolsLogFilePath) {
  const tracePath = path.resolve(process.cwd(), traceFilePath);
  const trace = readJsonFile(tracePath);
  const devtoolsLog = readJsonFile(devtoolsLogFilePath);
  const context = {computedCache: new Map(), settings: {locale: 'en-us'}};

  Lantern.Simulation.Simulator.allNodeTimings.clear();

  const URL = await DocumentUrls.request({trace, devtoolsLog}, context);

  const artifacts = {
    Trace: trace,
    DevtoolsLog: devtoolsLog,
    GatherContext: {gatherMode: 'navigation'},
    URL,
    SourceMaps: [],
    HostDPR: 1,
  };

  // @ts-expect-error - We don't need the full artifacts or context.
  const result = await PredictivePerf.audit(artifacts, context);
  if (!result.details || result.details.type !== 'debugdata') {
    throw new Error('Unexpected audit details from PredictivePerf');
  }

  // Dump the TTI graph with simulated timings to a trace if LANTERN_DEBUG is enabled.
  const pessimisticTTINodeTimings =
    Lantern.Simulation.Simulator.allNodeTimings.get('pessimisticInteractive');
  if (process.env.LANTERN_DEBUG && pessimisticTTINodeTimings) {
    const outputTraceFile = path.basename(tracePath).replace(/.trace.json$/, '.lantern.trace.json');
    const outputTracePath = path.join(LH_ROOT, '.tmp', outputTraceFile);
    const lanternTrace = traceSaver.convertNodeTimingsToTrace(pessimisticTTINodeTimings);
    fs.writeFileSync(outputTracePath, JSON.stringify(lanternTrace, null, 2));
  }

  return result.details.items[0];
}

function runWorker() {
  process.on('message', async (rawMsg) => {
    const {trace, log} = /** @type {{trace: string, log: string}} */ (rawMsg);
    try {
      const lantern = await runOnce(trace, log);
      if (process.connected && process.send) process.send({lantern}, () => {});
    } catch (err) {
      const error = err instanceof Error ? err.stack || err.message : String(err);
      if (process.connected && process.send) process.send({error}, () => {});
    }
  });
}

if (process.argv[2] === '--worker') {
  runWorker();
} else {
  if (process.argv.length !== 4) throw new Error('Usage $0 <trace file> <devtools file>');
  const item = await runOnce(process.argv[2], process.argv[3]);
  process.stdout.write(JSON.stringify(item, null, 2));
}
