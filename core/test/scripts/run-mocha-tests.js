/**
 * @license
 * Copyright 2022 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview
 * CLI tool for running mocha tests. Run with `yarn mocha`
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import {fork} from 'child_process';
import {fileURLToPath} from 'url';

import Mocha from 'mocha';
import yargs from 'yargs';
import * as yargsHelpers from 'yargs/helpers';

import {LH_ROOT} from '../../../shared/root.js';
import {mochaGlobalSetup, mochaGlobalTeardown} from '../test-env/mocha-setup.js';

// Tell gatherer to use 100 quality for FPS tests.
process.env.LH_FPS_TEST = '1';

const failedTestsDir = process.env.LH_FAILED_TESTS_DIR || `${LH_ROOT}/.tmp/failing-tests`;

/** @param {string} text */
function escapeRegex(text) {
  return text.replace(/[-\\^$*+?.()|[\]{}]/g, '\\$&');
}

function getFailedTests() {
  const allFailedTests = [];
  for (const file of fs.globSync('**/*.json', {cwd: failedTestsDir}).sort()) {
    allFailedTests.push(...JSON.parse(fs.readFileSync(path.join(failedTestsDir, file), 'utf-8')));
  }
  return allFailedTests;
}

const y = yargs(yargsHelpers.hideBin(process.argv));
// TODO: -t => --fgrep
const rawArgv = y
  .help('help')
  .usage('node $0 [<options>] <paths>')
  .parserConfiguration({'unknown-options-as-args': true})
  .option('_', {
    array: true,
    type: 'string',
  })
  .options({
    'testMatch': {
      type: 'string',
      describe: 'Glob pattern for collecting test files',
    },
    'update': {
      alias: 'u',
      type: 'boolean',
      default: false,
      describe: 'Update snapshots',
    },
    'bail': {
      alias: 'b',
      type: 'boolean',
      default: false,
    },
    't': {
      type: 'string',
      describe: 'an alias for --grep, to run only tests with matching titles',
    },
    'onlyFailures': {
      type: 'boolean',
    },
    'require': {
      type: 'string',
    },
    'retries': {
      type: 'number',
      default: process.env.CI ? 5 : undefined,
    },
    'forbidOnly': {
      type: 'boolean',
      default: Boolean(process.env.CI),
    },
    'jobs': {
      alias: 'j',
      type: 'number',
      default: Math.min(os.availableParallelism(), 6),
      describe: 'Number of parallel worker processes',
    },
  })
  .wrap(y.terminalWidth())
  .argv;
const argv =
  /** @type {Awaited<typeof rawArgv> & LH.Util.CamelCasify<Awaited<typeof rawArgv>>} */ (rawArgv);

// This captures all of our mocha tests except for:
// * flow-report, because it needs to provide additional mocha flags
// * various *-test-pptr.js integration tests, which are long so are handled explicitly in
//   specific package.json scripts
const defaultTestMatches = [
  'build/**/*-test.js',
  'clients/test/**/*-test.js',
  'cli/**/*-test.js',
  'core/**/*-test.js',
  'core/test/**/*-test-pptr.js',
  'report/**/*-test.js',
  'shared/**/*-test.js',
  'third-party/**/*-test.js',
  'treemap/**/*-test.js',
  'viewer/**/*-test.js',
];

const filterFilePatterns = argv._.filter(arg => !(typeof arg !== 'string' || arg.startsWith('--')))
  .map(pattern => {
    if (path.isAbsolute(pattern)) {
      // Allows this to work:
      //     yarn mocha /Users/cjamcl/src/lighthouse/core/test/runner-test.js
      return path.relative(LH_ROOT, pattern);
    } else {
      // fs.globSync returns native separators, so match `core/test/runner-test.js` on Windows too.
      return pattern.replaceAll('/', path.sep);
    }
  });

function getTestFiles() {
  // Collect all the possible test files, based off the provided testMatch glob pattern
  // or the default patterns defined above.
  const testsGlob = argv.testMatch || defaultTestMatches;
  const allTestFiles = fs.globSync(testsGlob, {
    cwd: LH_ROOT,
    exclude: ['**/node_modules/**'],
  }).sort();

  // If provided, filter the test files using a basic string includes on the absolute path of
  // each test file.
  let filteredTests = filterFilePatterns.length ?
    allTestFiles.filter((file) => filterFilePatterns.some(pattern => file.includes(pattern))) :
    allTestFiles;

  let grep;
  if (argv.onlyFailures) {
    const failedTests = getFailedTests();
    if (failedTests.length === 0) throw new Error('no tests failed');

    const titles = failedTests.map(failed => failed.title);
    grep = new RegExp(titles.map(escapeRegex).join('|'));

    filteredTests = filteredTests.filter(file => failedTests.some(failed => failed.file === file));
  } else if (argv.t) {
    grep = argv.t;
  }

  if (filterFilePatterns.length) {
    console.log(`applied test filters: ${JSON.stringify(filterFilePatterns, null, 2)}`);
  }

  return {filteredTests, grep};
}

/**
 * @typedef RetriedTest
 * @property {string} file
 * @property {string} title
 * @property {number} attempt
 * @property {number} maxRetries
 * @property {string} error
 */

/**
 * @param {{numberFailures: number, retriedTests: RetriedTest[]}} params
 */
function exit({numberFailures, retriedTests}) {
  if (retriedTests.length) {
    console.log(`\nRetried tests (${retriedTests.length}):`);
    for (const {file, title, attempt, maxRetries, error} of retriedTests) {
      console.log(`  [${attempt}/${maxRetries}] ${file} > ${title}: ${error.split('\n')[0]}`);
    }
    console.log('');
  }

  if (!numberFailures) {
    console.log('Tests passed');
    process.exit(0);
  }

  // If running many instances of mocha, failed results can get lost in the output.
  // So keep track of failures and re-print them at the very end.
  // See mocha-setup.js afterAll.

  const allFailedTests = getFailedTests();
  const groupedByFile = new Map();
  for (const failedTest of allFailedTests) {
    const failedTests = groupedByFile.get(failedTest.file) || [];
    failedTests.push(failedTest);
    groupedByFile.set(failedTest.file, failedTests);
  }

  console.log(`${allFailedTests.length} tests failed`);
  console.log('Printing failing tests:\n===========\n');

  for (const [file, failedTests] of groupedByFile) {
    console.log(`${file}\n`);
    for (const failedTest of failedTests) {
      console.log(`= ${failedTest.title}\n`);
      console.log(`${failedTest.error}\n`);
    }
  }

  process.exit(1);
}

/**
 * @typedef OurMochaArgs
 * @property {RegExp | string | undefined} grep
 * @property {boolean} bail
 * @property {boolean} forbidOnly
 * @property {string | undefined} require
 * @property {number | undefined} retries
 * @property {string | undefined} [reporter]
 */

/**
 * @param {string[]} tests
 * @param {OurMochaArgs} mochaArgs
 * @param {string} [workerId]
 * @param {number} [batchIndex]
 */
async function runMocha(tests, mochaArgs, workerId, batchIndex) {
  const suffix = workerId ? `-${workerId}` : '';
  const batchSuffix = batchIndex ? `-${batchIndex}` : '';
  const failedTestsFile = `${failedTestsDir}/output${suffix}.json`;
  const notRunnableTestsFile = `${failedTestsDir}/output-not-runnable${suffix}${batchSuffix}.json`;
  process.env.LH_FAILED_TESTS_FILE = failedTestsFile;

  const rootHooksPath = mochaArgs.require || '../test-env/mocha-setup.js';
  const {rootHooks} = await import(rootHooksPath);

  const mocha = new Mocha({
    rootHooks,
    timeout: 20_000,
    bail: mochaArgs.bail,
    grep: mochaArgs.grep,
    forbidOnly: mochaArgs.forbidOnly,
    retries: mochaArgs.retries,
    reporter: mochaArgs.reporter,
  });

  // Load a single test module at a time, so we know which ones fail to even import.
  const notRunnableTests = [];
  const parsableTests = [];
  for (const test of tests) {
    try {
      mocha.files = [test];
      await mocha.loadFilesAsync();
      parsableTests.push(test);
    } catch (e) {
      notRunnableTests.push({
        file: path.relative(LH_ROOT, test),
        title: '',
        error: `Failed to parse module: ${e}`,
      });
    }
  }
  mocha.files = [];

  let failingTestCount = 0;
  let passingTestCount = 0;
  /** @type {RetriedTest[]} */
  const retriedTests = [];
  if (parsableTests.length) {
    try {
      failingTestCount = await new Promise(resolve => {
        const runner = mocha.run(resolve);
        runner.on(Mocha.Runner.constants.EVENT_TEST_PASS, () => {
          passingTestCount++;
        });
        runner.on(Mocha.Runner.constants.EVENT_TEST_RETRY, (test, err) => {
          const file = test.file ? path.relative(LH_ROOT, test.file) : '(unknown file)';
          const title = test.fullTitle();
          const attempt = test.currentRetry() + 1;
          const maxRetries = test.retries();
          const error = err?.message || String(err);
          const firstLine = error.split('\n')[0];
          console.warn(
            `Retrying test (${attempt}/${maxRetries}): ${file} > ${title}\n  ${firstLine}`
          );
          retriedTests.push({file, title, attempt, maxRetries, error: firstLine});
        });
      });
    } catch (err) {
      // Something awful happened, and maybe no tests ran at all.
      const errorMessage = `Mocha failed to run: ${err}`;
      notRunnableTests.push(...parsableTests.map((test, i) => {
        return {
          file: path.relative(LH_ROOT, test),
          title: '',
          error: i === 0 ? errorMessage : '(see above failure)',
        };
      }));
    }
  }

  if (notRunnableTests.length) {
    fs.writeFileSync(notRunnableTestsFile, JSON.stringify(notRunnableTests, null, 2));
  }

  mocha.dispose();

  return {
    numberFailures: failingTestCount + notRunnableTests.length,
    passingTestCount,
    retriedTests,
  };
}

/**
 * @param {string} file
 */
function isSlowTestFile(file) {
  const normalized = file.replaceAll('\\', '/');
  return normalized.includes('-test-pptr.') ||
    normalized.includes('-pptr-test.') ||
    normalized.startsWith('build/test/') ||
    normalized.startsWith('report/test/') ||
    normalized.endsWith('full-page-screenshot-test.js') ||
    normalized.endsWith('asset-saver-test.js');
}

/**
 * @typedef WorkerBatchMessage
 * @property {'batch'} type
 * @property {string[]} tests
 * @property {string | {source: string, flags: string} | undefined} grep
 */

/**
 * @typedef WorkerDoneMessage
 * @property {'done'} type
 */

/**
 * @typedef {WorkerBatchMessage | WorkerDoneMessage} ParentToWorkerMessage
 */

/**
 * @typedef WorkerBatchResult
 * @property {number} numberFailures
 * @property {number} passingTestCount
 * @property {RetriedTest[]} retriedTests
 */

/**
 * @param {string[]} testsToRun
 * @param {RegExp | string | undefined} grep
 * @param {number} jobs
 * @return {Promise<{numberFailures: number, retriedTests: RetriedTest[]}>}
 */
async function runInWorkers(testsToRun, grep, jobs) {
  // Schedule known-slow files first (LPT) so they don't become a long tail.
  const slowFiles = testsToRun.filter(isSlowTestFile);
  const regularFiles = testsToRun.filter(f => !isSlowTestFile(f));
  /** @type {string[][]} */
  const batches = slowFiles.map(f => [f]);
  for (let i = 0; i < regularFiles.length; i += 5) {
    batches.push(regularFiles.slice(i, i + 5));
  }
  let batchIdx = 0;
  const numWorkers = Math.min(jobs, batches.length);

  console.log(`running ${testsToRun.length} test files across ${numWorkers} workers`);
  const scriptPath = fileURLToPath(import.meta.url);
  const workerArgv = process.argv.slice(2);
  const serializedGrep = grep instanceof RegExp ? {source: grep.source, flags: grep.flags} : grep;
  const startTime = Date.now();

  let totalFailures = 0;
  let totalPassing = 0;
  /** @type {RetriedTest[]} */
  const allRetriedTests = [];

  await Promise.all(Array.from({length: numWorkers}, (_, index) => new Promise(resolve => {
    const workerId = String(index + 1);
    const workerStart = Date.now();
    const child = fork(scriptPath, workerArgv, {
      env: {
        ...process.env,
        LH_MOCHA_WORKER_ID: workerId,
        LH_MOCHA_SKIP_GLOBAL_SETUP: '1',
        LH_FAILED_TESTS_DIR: failedTestsDir,
      },
      stdio: ['inherit', 'pipe', 'pipe', 'ipc'],
    });

    let workerFailures = 0;
    let workerPassing = 0;
    let workerFiles = 0;
    let finishedNormally = false;
    let settled = false;
    /** @type {string[]} */
    const stdoutChunks = [];
    /** @type {string[]} */
    const stderrChunks = [];

    child.stdout?.on('data', chunk => {
      stdoutChunks.push(chunk.toString());
    });
    child.stderr?.on('data', chunk => {
      stderrChunks.push(chunk.toString());
    });

    function dispatchNext() {
      if (!child.connected) return;
      const batch = batches[batchIdx++];
      /** @type {ParentToWorkerMessage} */
      let msg;
      if (batch) {
        workerFiles += batch.length;
        msg = {type: 'batch', tests: batch, grep: serializedGrep};
      } else {
        finishedNormally = true;
        msg = {type: 'done'};
      }
      child.send(msg, err => {
        if (err) {
          console.error(`worker ${workerId}/${numWorkers} IPC send failed: ${err.message}`);
        }
      });
    }

    child.on('message', (msg) => {
      const result = /** @type {WorkerBatchResult} */ (msg);
      workerFailures += result.numberFailures;
      workerPassing += result.passingTestCount;
      totalFailures += result.numberFailures;
      totalPassing += result.passingTestCount;
      allRetriedTests.push(...result.retriedTests);
      dispatchNext();
    });

    child.on('error', err => {
      if (settled) return;
      settled = true;
      totalFailures += 1;
      console.error(`worker ${workerId}/${numWorkers} failed to start: ${err.message}`);
      resolve(undefined);
    });

    child.on('close', (code, signal) => {
      if (settled) return;
      settled = true;
      const elapsedSec = ((Date.now() - workerStart) / 1000).toFixed(1);
      if (finishedNormally) {
        console.log(
          `worker ${workerId}/${numWorkers} finished in ${elapsedSec}s ` +
          `(${workerFiles} files, ${workerPassing} passing, ${workerFailures} failing)`
        );
      } else {
        totalFailures += 1;
        console.error(
          `worker ${workerId}/${numWorkers} exited unexpectedly ` +
          `(code=${code}, signal=${signal}) after ${elapsedSec}s`
        );
      }
      if (!finishedNormally || workerFailures > 0) {
        process.stdout.write(stdoutChunks.join(''));
        process.stderr.write(stderrChunks.join(''));
      }
      resolve(undefined);
    });

    dispatchNext();
  })));

  const totalSec = ((Date.now() - startTime) / 1000).toFixed(1);
  console.log(`\n  ${totalPassing} passing (${totalSec}s)`);
  return {numberFailures: totalFailures, retriedTests: allRetriedTests};
}

/**
 * @param {string} workerId
 */
async function runWorkerLoop(workerId) {
  const baseMochaArgs = {
    bail: false,
    require: argv.require,
    retries: argv.retries,
    forbidOnly: argv.forbidOnly,
    reporter: 'min',
  };
  let batchIndex = 0;
  await new Promise(resolve => {
    process.on('message', async (rawMsg) => {
      const msg = /** @type {ParentToWorkerMessage} */ (rawMsg);
      if (msg.type === 'done') {
        resolve(undefined);
        return;
      }
      batchIndex++;
      const grep = msg.grep && typeof msg.grep === 'object'
        ? new RegExp(msg.grep.source, msg.grep.flags)
        : msg.grep;
      const result = await runMocha(msg.tests, {...baseMochaArgs, grep}, workerId, batchIndex);
      if (process.send) process.send(result);
    });
  });
  process.exit(0);
}

async function main() {
  process.env.SNAPSHOT_UPDATE = argv.update ? '1' : '';

  const workerId = process.env.LH_MOCHA_WORKER_ID;
  if (workerId) {
    await runWorkerLoop(workerId);
    return;
  }

  const {filteredTests: testsToRun, grep} = getTestFiles();

  fs.rmSync(failedTestsDir, {recursive: true, force: true});
  fs.mkdirSync(failedTestsDir, {recursive: true});

  const skipGlobalSetup = Boolean(process.env.LH_MOCHA_SKIP_GLOBAL_SETUP);
  if (!skipGlobalSetup) mochaGlobalSetup();
  let numberFailures = 0;
  /** @type {RetriedTest[]} */
  let retriedTests = [];
  try {
    if (testsToRun.length) {
      if (argv.jobs > 1 && testsToRun.length > 1 && !argv.bail) {
        ({numberFailures, retriedTests} = await runInWorkers(testsToRun, grep, argv.jobs));
      } else {
        console.log(`running ${testsToRun.length} test files`);
        /** @type {OurMochaArgs} */
        const mochaArgs = {
          grep,
          bail: argv.bail,
          require: argv.require,
          retries: argv.retries,
          forbidOnly: argv.forbidOnly,
        };
        ({numberFailures, retriedTests} = await runMocha(testsToRun, mochaArgs));
      }
    }
  } finally {
    if (!skipGlobalSetup) mochaGlobalTeardown();
  }

  exit({numberFailures, retriedTests});
}

await main();
