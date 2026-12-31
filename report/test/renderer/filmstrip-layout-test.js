/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/* eslint-env browser */

import fs from 'fs';

import puppeteer from 'puppeteer';
import {getChromePath} from 'chrome-launcher';

import {ReportGenerator} from '../../generator/report-generator.js';
import {readJson} from '../../../core/test/test-utils.js';
import {LH_ROOT} from '../../../shared/root.js';

const sampleResults = readJson('../../../core/test/results/sample_v2.json', import.meta);

const desktopThumbnail = 'data:image/jpeg;base64,' + fs.readFileSync(
  `${LH_ROOT}/cli/test/fixtures/byte-efficiency/lighthouse-480x320.jpg`, 'base64');

describe('filmstrip layout', () => {
  let browser;

  before(async () => {
    browser = await puppeteer.launch({
      executablePath: getChromePath(),
    });
  });

  after(async () => {
    await browser.close();
  });

  /**
   * @param {LH.Result} lhr
   * @param {number} viewportWidth
   */
  async function getRenderedThumbnails(lhr, viewportWidth) {
    const page = await browser.newPage();
    await page.setViewport({width: viewportWidth, height: 800});
    await page.setContent(ReportGenerator.generateReportHtml(lhr));

    return page.evaluate(async () => {
      const imgEls = [...document.querySelectorAll('img.lh-filmstrip__thumbnail')];
      await Promise.all(imgEls.map(imgEl => imgEl.decode()));

      return imgEls.map(imgEl => {
        const imgRect = imgEl.getBoundingClientRect();
        const frameRect = imgEl.parentElement.getBoundingClientRect();
        return {
          isClipped: imgRect.width - frameRect.width > 0.5,
          aspectRatio: imgRect.width / imgRect.height,
          height: imgRect.height,
        };
      });
    });
  }

  for (const viewportWidth of [1350, 800, 400]) {
    it(`fits desktop thumbnails in a ${viewportWidth}px wide report`, async () => {
      const lhr = structuredClone(sampleResults);
      for (const item of lhr.audits['screenshot-thumbnails'].details.items) {
        item.data = desktopThumbnail;
      }

      const thumbnails = await getRenderedThumbnails(lhr, viewportWidth);
      expect(thumbnails).toHaveLength(8);
      for (const thumbnail of thumbnails) {
        expect(thumbnail.isClipped).toEqual(false);
        expect(thumbnail.aspectRatio).toBeCloseTo(480 / 320, 1);
      }
    });
  }

  it('renders mobile thumbnails at full size when there is space', async () => {
    const thumbnails = await getRenderedThumbnails(sampleResults, 1350);
    expect(thumbnails).toHaveLength(8);
    for (const thumbnail of thumbnails) {
      expect(thumbnail.isClipped).toEqual(false);
      expect(thumbnail.height).toBeCloseTo(150, 0);
    }
  });
});
