// Copyright 2022 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import {assert} from 'chai';

import {expectError} from '../../conductor/events.js';
import {describe, it} from '../conductor/mocha-interface.js';
import {
  clickStartButton,
  endTimespan,
  getAuditsBreakdown,
  getServiceWorkerCount,
  navigateToLighthouseTab,
  registerServiceWorker,
  selectDevice,
  selectMode,
  setThrottlingMethod,
  waitForResult,
  waitForTimespanStarted,
} from '../helpers/lighthouse-helpers.js';

// This test will fail (by default) in headful mode, as the target page never gets painted.
// To resolve this when debugging, just make sure the target page is visible during the lighthouse run.

function expectErrors() {
  // https://github.com/GoogleChrome/lighthouse/issues/14572
  expectError(/Request CacheStorage\.requestCacheNames failed/);

  // https://bugs.chromium.org/p/chromium/issues/detail?id=1357791
  expectError(/Protocol Error: the message with wrong session id/);
  expectError(/Protocol Error: the message with wrong session id/);
  expectError(/Protocol Error: the message with wrong session id/);
  expectError(/Protocol Error: the message with wrong session id/);
  expectError(/Protocol Error: the message with wrong session id/);
}

describe('Timespan', function() {
  // The tests in this suite are particularly slow
  if (this.timeout() !== 0) {
    this.timeout(60_000);
  }

  it('successfully returns a Lighthouse report for user interactions', async ({devToolsPage, inspectedPage}) => {
    expectErrors();

    await navigateToLighthouseTab(devToolsPage, inspectedPage, 'lighthouse/hello.html');
    await registerServiceWorker(inspectedPage);

    // https://bugs.chromium.org/p/chromium/issues/detail?id=1364257
    await selectDevice(devToolsPage, 'desktop');

    await selectMode(devToolsPage, 'timespan');
    await setThrottlingMethod(devToolsPage, 'simulate');

    let numNavigations = 0;
    inspectedPage.page.on('framenavigated', () => ++numNavigations);

    await clickStartButton(devToolsPage);
    await waitForTimespanStarted(devToolsPage);

    await inspectedPage.bringToFront();
    await inspectedPage.waitForFunction(() => inspectedPage.evaluate(() => document.visibilityState === 'visible'));
    // Wait for at least one full frame to paint and commit after bringing the
    // page to the front. The first rAF runs before paint, and the second runs
    // on the next frame after that paint completes.
    await inspectedPage.raf();
    await inspectedPage.raf();

    const initialInteractions =
        await inspectedPage.evaluate(() => (performance as Performance & {interactionCount: number}).interactionCount);

    await inspectedPage.page.click('button');
    await inspectedPage.page.click('button');
    await inspectedPage.page.click('button');

    // Wait for content to be painted and all 3 interactions to be flushed after presentation feedback
    // so that the INP trace events are guaranteed to be recorded.
    // If we don't do this, `devToolsPage.bringToFront()` can disable paints on the target page before INP is emitted.
    await inspectedPage.waitForFunction(
        () => inspectedPage.evaluate(
            expectedCount =>
                (performance as Performance & {interactionCount: number}).interactionCount >= expectedCount,
            initialInteractions + 3));
    await inspectedPage.raf();

    await devToolsPage.bringToFront();

    await endTimespan(devToolsPage);

    const {lhr, artifacts, reportEl} = await waitForResult(devToolsPage, inspectedPage);

    assert.strictEqual(numNavigations, 0);

    assert.strictEqual(lhr.gatherMode, 'timespan');

    // Even though the dropdown is set to "simulate", throttling method should be overriden to "devtools".
    assert.strictEqual(lhr.configSettings.throttlingMethod, 'devtools');

    const {innerWidth, innerHeight, devicePixelRatio} = artifacts.ViewportDimensions;
    // TODO: Figure out why outerHeight can be different depending on OS
    assert.strictEqual(innerHeight, 720);
    assert.strictEqual(innerWidth, 1280);
    assert.strictEqual(devicePixelRatio, 1);

    const {auditResults, erroredAudits, failedAudits} =
        getAuditsBreakdown(lhr, ['interaction-to-next-paint', 'total-blocking-time']);
    assert.lengthOf(auditResults, 49);
    assert.deepEqual(erroredAudits, []);
    assert.deepEqual(failedAudits.map(audit => audit.id), []);

    // Ensure the timespan captured the user interaction.
    const interactionAudit = lhr.audits['interaction-to-next-paint'];
    assert.exists(interactionAudit.score);
    assert.isAtLeast(interactionAudit.score, 0);
    assert.exists(interactionAudit.numericValue);
    assert.isAtLeast(interactionAudit.numericValue, 0);
    assert.strictEqual(interactionAudit.scoreDisplayMode, 'numeric');

    // Trace was collected in timespan mode.
    // Timespan mode can only do DevTools throttling so the text will be "View Trace".
    const viewTraceButton = await devToolsPage.waitForElementWithTextContent('View Trace', reportEl);
    assert.isOk(viewTraceButton);

    // Ensure service worker is not cleared in timespan mode.
    assert.strictEqual(await getServiceWorkerCount(inspectedPage), 1);
  });
});
