/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview
 * Runs all unit test suites (unit-flow, mocha, unit-lantern-trace) concurrently
 * with shared global setup/teardown. Run with `yarn unit`.
 */

import {spawn} from 'child_process';
import fs from 'fs';
import os from 'os';

import {LH_ROOT} from '../../../shared/root.js';
import {mochaGlobalSetup, mochaGlobalTeardown} from '../test-env/mocha-setup.js';

const failedTestsRoot = `${LH_ROOT}/.tmp/failing-tests`;

// Budget worker counts across the 3 concurrent phases so CI runners aren't oversubscribed.
const parallelism = os.availableParallelism();
const flowJobs = parallelism >= 8 ? 2 : 1;
const lanternJobs = parallelism >= 8 ? 2 : 1;
const mochaJobs = Math.min(6, Math.max(1, parallelism - flowJobs - lanternJobs));

const phases = [
  {name: 'unit-flow', jobs: flowJobs},
  {name: 'mocha', jobs: mochaJobs},
  {name: 'unit-lantern-trace', jobs: lanternJobs},
];

/**
 * @param {{name: string, jobs: number}} phase
 * @return {Promise<{name: string, code: number}>}
 */
function runPhase(phase) {
  return new Promise(resolve => {
    const start = Date.now();
    const child = spawn('yarn', ['--silent', phase.name, `--jobs=${phase.jobs}`], {
      cwd: LH_ROOT,
      shell: process.platform === 'win32',
      env: {
        ...process.env,
        LH_MOCHA_SKIP_GLOBAL_SETUP: '1',
        LH_FAILED_TESTS_DIR: `${failedTestsRoot}/${phase.name}`,
      },
      stdio: ['inherit', 'pipe', 'pipe'],
    });

    /** @type {string[]} */
    const stdoutChunks = [];
    /** @type {string[]} */
    const stderrChunks = [];
    let settled = false;

    child.stdout?.on('data', chunk => stdoutChunks.push(chunk.toString()));
    child.stderr?.on('data', chunk => stderrChunks.push(chunk.toString()));

    child.on('error', err => {
      if (settled) return;
      settled = true;
      console.error(`\n=== [${phase.name}] FAILED TO START: ${err.message} ===`);
      resolve({name: phase.name, code: 1});
    });

    child.on('close', (code, signal) => {
      if (settled) return;
      settled = true;
      const exitCode = code ?? (signal ? 1 : 0);
      const elapsedSec = ((Date.now() - start) / 1000).toFixed(1);
      const status = exitCode === 0 ? 'PASSED' : 'FAILED';
      console.log(`\n=== [${phase.name}] ${status} (${elapsedSec}s) ===`);
      process.stdout.write(stdoutChunks.join(''));
      process.stderr.write(stderrChunks.join(''));
      resolve({name: phase.name, code: exitCode});
    });
  });
}

async function main() {
  const start = Date.now();
  fs.rmSync(failedTestsRoot, {recursive: true, force: true});
  fs.mkdirSync(failedTestsRoot, {recursive: true});

  mochaGlobalSetup();
  /** @type {Array<{name: string, code: number}>} */
  let results;
  try {
    results = await Promise.all(phases.map(runPhase));
  } finally {
    mochaGlobalTeardown();
  }

  const totalSec = ((Date.now() - start) / 1000).toFixed(1);
  const failed = results.filter(r => r.code !== 0);
  console.log(`\nAll unit phases finished in ${totalSec}s.`);
  if (failed.length) {
    console.error(`Failed phases: ${failed.map(f => f.name).join(', ')}`);
    process.exit(1);
  }
}

await main();
