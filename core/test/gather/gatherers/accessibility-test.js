/**
 * @license
 * Copyright 2016 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import fs from 'fs';
import assert from 'assert/strict';

import puppeteer from 'puppeteer';
import {getChromePath} from 'chrome-launcher';

import AccessibilityGather from '../../../gather/gatherers/accessibility.js';
import FrameTitleUnique from '../../../audits/accessibility/frame-title-unique.js';
import {LH_ROOT} from '../../../../shared/root.js';
import {axeSource} from '../../../../core/lib/axe.js';
import {pageFunctions} from '../../../../core/lib/page-functions.js';
import {createMockContext} from '../mock-driver.js';

describe('Accessibility gatherer', () => {
  /** @type {AccessibilityGather} */
  let accessibilityGather;
  // Reset the Gatherer before each test.
  beforeEach(() => {
    accessibilityGather = new AccessibilityGather();
  });

  it('propagates error retrieving the results', () => {
    const error = 'There was an error.';
    const mockContext = createMockContext();
    mockContext.driver._executionContext.evaluate.mockRejectedValue(new Error(error));
    return accessibilityGather.getArtifact(mockContext.asContext()).then(
      _ => assert.ok(false),
      err => assert.ok(err.message.includes(error)));
  });

  it('passes the ids of the audits that need the artifact to the page', async () => {
    const mockContext = createMockContext();
    mockContext.driver._executionContext.evaluate.mockResolvedValue({});
    const context = {...mockContext.asContext(), __internalAuditIds: ['image-alt']};
    await accessibilityGather.getArtifact(context);
    const options = mockContext.driver._executionContext.evaluate.mock.calls[0][1];
    assert.deepStrictEqual(options.args, [['image-alt']]);
  });
});

describe('a11y audits + aXe', () => {
  /** @type {import('puppeteer').Browser} */
  let browser;

  before(async () => {
    browser = await puppeteer.launch({
      executablePath: getChromePath(),
    });
  });

  after(async () => {
    await browser.close();
  });

  it('only runs the axe rules we have audits defined for', async () => {
    const page = await browser.newPage();
    page.setContent(`<!doctype html><meta charset="utf8"><title>hi</title>valid.`);
    await page.evaluate(axeSource);
    await page.evaluate(pageFunctions.getNodeDetails.toString());
    await page.evaluate(AccessibilityGather.pageFns.runA11yChecks.toString());
    await page.evaluate(AccessibilityGather.pageFns.createAxeRuleResultArtifact.toString());

    // 1. Run axe in the browser.
    const a11yArtifact = /** @type {Record<string, Array<{id: string}> | undefined>} */ (
      await page.evaluate(`runA11yChecks()`)
    );
    // 2. Get list of the axe rules that ran.
    const axeRuleIds = new Set();
    for (const key of ['violations', 'incomplete', 'notApplicable', 'passes']) {
      if (a11yArtifact[key]) {
        a11yArtifact[key].forEach(/** @param {{id: string}} result */ result => {
          axeRuleIds.add(result.id);
        });
      }
    }

    // 3. Get audit list we have implementations for.
    // Note: audit ids match their filenames, thx to the getAuditList test in runner-test.js
    const filenames = fs.readdirSync(`${LH_ROOT}/core/audits/accessibility/`)
        .map(f => f.replace('.js', ''))
        .filter(f => f !== 'axe-audit' && f !== 'manual');

    // 4. Compare. (Received from aXe, Expected is LH audits)
    expect(Array.from(axeRuleIds).sort()).toEqual(filenames.sort());
  });

  it('surfaces duplicate frame titles for manual review', async () => {
    const page = await browser.newPage();
    await page.setContent(`<!doctype html><title>Frames</title>
      <iframe id="first" title="Preview"></iframe>
      <iframe id="second" title="Preview"></iframe>`);
    await page.evaluate(axeSource);
    await page.evaluate(pageFunctions.getNodeDetails.toString());
    await page.evaluate(AccessibilityGather.pageFns.runA11yChecks.toString());
    await page.evaluate(AccessibilityGather.pageFns.createAxeRuleResultArtifact.toString());

    const a11yArtifact = /** @type {LH.Artifacts['Accessibility']} */ (
      await page.evaluate('runA11yChecks()')
    );
    const output = FrameTitleUnique.audit(
      /** @type {LH.Artifacts} */ ({Accessibility: a11yArtifact})
    );

    expect(FrameTitleUnique.meta.scoreDisplayMode).toBe('informative');
    const details = /** @type {LH.Audit.Details.Table} */ (output.details);
    expect(details.items).toHaveLength(1);
    expect(details.items[0].node).toMatchObject({selector: 'body > iframe#first'});

    await page.$eval('#second', frame => frame.setAttribute('title', 'Other preview'));
    const uniqueTitlesArtifact = /** @type {LH.Artifacts['Accessibility']} */ (
      await page.evaluate('runA11yChecks()')
    );
    const uniqueTitlesOutput = FrameTitleUnique.audit(
      /** @type {LH.Artifacts} */ ({Accessibility: uniqueTitlesArtifact})
    );
    expect(uniqueTitlesOutput.notApplicable).toBe(true);
    await page.close();
  });

  it('does not message frames, which have no axe to answer', async () => {
    const page = await browser.newPage();
    await page.setContent(`<!doctype html><title>Frames</title>
      <iframe title="Preview"></iframe>`);
    await page.evaluate(axeSource);
    await page.evaluate(pageFunctions.getNodeDetails.toString());
    await page.evaluate(AccessibilityGather.pageFns.runA11yChecks.toString());
    await page.evaluate(AccessibilityGather.pageFns.createAxeRuleResultArtifact.toString());

    // axe waits 500ms for an answer from the frames it messages, so count the messages.
    await page.evaluate(`
      window.messagesToFrames = 0;
      axe.frameMessenger({
        open() {},
        post() {
          window.messagesToFrames++;
          return false;
        },
      });
    `);
    const a11yArtifact = /** @type {LH.Artifacts['Accessibility']} */ (
      await page.evaluate('runA11yChecks()')
    );

    expect(await page.evaluate('window.messagesToFrames')).toBe(0);
    // The frame element itself is still checked.
    expect(a11yArtifact.passes.map(result => result.id)).toContain('frame-title');
    await page.close();
  });

  /**
   * @param {string[]=} auditIds
   * @return {Promise<string[]>} the ids of the axe rules that ran
   */
  async function getRuleIdsThatRan(auditIds) {
    const page = await browser.newPage();
    await page.setContent(`<!doctype html><meta charset="utf8"><title>hi</title>valid.`);
    await page.evaluate(axeSource);
    await page.evaluate(pageFunctions.getNodeDetails.toString());
    await page.evaluate(AccessibilityGather.pageFns.runA11yChecks.toString());
    await page.evaluate(AccessibilityGather.pageFns.createAxeRuleResultArtifact.toString());

    const a11yArtifact = /** @type {Record<string, Array<{id: string}> | undefined>} */ (
      await page.evaluate(`runA11yChecks(${JSON.stringify(auditIds)})`)
    );
    await page.close();

    const axeRuleIds = new Set();
    for (const key of ['violations', 'incomplete', 'notApplicable', 'passes']) {
      for (const result of a11yArtifact[key] || []) {
        axeRuleIds.add(result.id);
      }
    }
    return Array.from(axeRuleIds).sort();
  }

  it('only runs the rules of the audits that need the artifact', async () => {
    const axeRuleIds = await getRuleIdsThatRan(['image-alt', 'document-title']);
    expect(axeRuleIds).toEqual(['document-title', 'image-alt']);
  });

  it('runs every rule when an audit is not named after an axe rule', async () => {
    const allRuleIds = await getRuleIdsThatRan();
    expect(allRuleIds.length).toBeGreaterThan(2);
    expect(await getRuleIdsThatRan(['image-alt', 'custom-plugin-audit'])).toEqual(allRuleIds);
  });

  it('runs every rule when no audit needs the artifact', async () => {
    const allRuleIds = await getRuleIdsThatRan();
    expect(await getRuleIdsThatRan([])).toEqual(allRuleIds);
  });
});
