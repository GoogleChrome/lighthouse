#!/usr/bin/env node
/**
 * @license
 * Copyright 2018 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/** @typedef {{tracePath: string, devtoolsLogPath: string, lhrPath: string}} GoldenUnthrottled */
/** @typedef {Record<string, number|undefined>} GoldenWpt3g */
/**
 * @typedef Wpt3gUnthrottled
 * @property {number|undefined} firstContentfulPaint
 * @property {number|undefined} timeToConsistentlyInteractive
 * @property {number|undefined} speedIndex
 * @property {number|undefined} largestContentfulPaint
 */
/** @typedef {{url:string, unthrottled: GoldenUnthrottled, wpt3g: Wpt3gUnthrottled}} GoldenSite */
/** @typedef {{sites: GoldenSite[]}} Golden */

import fs from 'fs';
import os from 'os';
import path from 'path';
import {fork} from 'child_process';

import constants from './constants.js';
import {LH_ROOT} from '../../../shared/root.js';
import {readJson} from '../../test/test-utils.js';

const INPUT_PATH = process.argv[2] || constants.SITE_INDEX_WITH_GOLDEN_PATH;
const SITE_INDEX_PATH = path.resolve(process.cwd(), INPUT_PATH);
const SITE_INDEX_DIR = path.dirname(SITE_INDEX_PATH);
const RUN_ONCE_PATH = path.join(LH_ROOT, 'core/scripts/lantern/run-once.js');

if (!fs.existsSync(SITE_INDEX_PATH)) throw new Error('Usage $0 <expectations file>');

/** @param {string} filePath */
function getFileSize(filePath) {
  try {
    return fs.statSync(filePath).size;
  } catch {
    return 0;
  }
}

/** @type {Golden} */
const expectations = readJson(SITE_INDEX_PATH);

// Schedule largest trace/log pairs first (LPT) so big sites don't create a long tail.
const workQueue = expectations.sites.map(site => {
  const trace = path.join(SITE_INDEX_DIR, site.unthrottled.tracePath);
  const log = path.join(SITE_INDEX_DIR, site.unthrottled.devtoolsLogPath);
  const size = getFileSize(trace) + getFileSize(log);
  return {site, trace, log, size};
}).sort((a, b) => b.size - a.size);

const parallelism = os.availableParallelism();
const concurrency = Math.min(
  process.env.CI ? parallelism : Math.max(parallelism - 2, 1),
  workQueue.length
);
console.log(`Running across ${concurrency} persistent workers ...`);

let nextIdx = 0;
let hadWorkerFailure = false;

/** @return {Promise<void>} */
function spawnWorker() {
  return new Promise(resolve => {
    const child = fork(RUN_ONCE_PATH, ['--worker']);
    /** @type {typeof workQueue[number] | undefined} */
    let currentJob;
    let finishedNormally = false;
    let settled = false;

    /** @param {string=} errorMsg */
    function finish(errorMsg) {
      if (settled) return;
      settled = true;
      if (errorMsg) {
        hadWorkerFailure = true;
        console.error(errorMsg);
      }
      resolve();
    }

    function dispatchNext() {
      if (!child.connected) return;
      currentJob = workQueue[nextIdx++];
      if (currentJob) {
        console.log('Running', currentJob.site.url, '...');
        child.send({trace: currentJob.trace, log: currentJob.log}, err => {
          if (err && !finishedNormally) {
            console.error(currentJob?.site.url, err);
            child.kill();
          }
        });
      } else {
        finishedNormally = true;
        child.disconnect();
      }
    }

    child.on('message', (rawMsg) => {
      const msg = /** @type {{lantern?: unknown, error?: string}} */ (rawMsg);
      if (currentJob) {
        if (msg.error) {
          console.error(currentJob.site.url, msg.error);
        } else if (msg.lantern) {
          Object.assign(currentJob.site, {lantern: msg.lantern});
        } else {
          console.log(currentJob.site.url, 'ERROR EMPTY OUTPUT!');
        }
      }
      dispatchNext();
    });

    child.on('disconnect', () => {
      if (!finishedNormally) child.kill();
    });

    child.on('error', err => {
      if (child.pid === undefined) {
        finish(`Lantern worker failed to start: ${err.message}`);
      } else {
        console.error(`Lantern worker error (${currentJob?.site.url ?? 'idle'}):`, err);
        child.kill();
      }
    });

    child.on('exit', (code, signal) => {
      if (!finishedNormally || code !== 0 || signal) {
        finish(
          `Lantern worker exited unexpectedly (url=${currentJob?.site.url ?? 'idle'}, ` +
          `code=${code}, signal=${signal})`
        );
      } else {
        finish();
      }
    });

    dispatchNext();
  });
}

await Promise.all(Array.from({length: concurrency}, spawnWorker));

if (hadWorkerFailure || nextIdx < workQueue.length) {
  console.error('One or more lantern workers failed; aborting.');
  process.exit(1);
}

fs.mkdirSync(path.dirname(constants.SITE_INDEX_WITH_GOLDEN_WITH_COMPUTED_PATH), {recursive: true});
// eslint-disable-next-line max-len
fs.writeFileSync(constants.SITE_INDEX_WITH_GOLDEN_WITH_COMPUTED_PATH, JSON.stringify(expectations, null, 2));
