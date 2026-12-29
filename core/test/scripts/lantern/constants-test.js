/**
 * @license
 * Copyright 2020 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import constants from '../../../scripts/lantern/constants.js';

/** @typedef {import('../../../scripts/lantern/constants.js').LanternSiteDefinition} LanternSite */

describe('Lantern script helpers', () => {
  /** @param {{url?: string, wpt3g: number, lantern: number}} param @return {LanternSite} */
  const getSite = ({url, lantern, wpt3g}) => ({
    url: url || 'http://example.com',
    wpt3g: {firstContentfulPaint: wpt3g},
    lantern: /** @type {LanternSite['lantern']} */ ({roughEstimateOfFCP: lantern}),
  });

  /** @param {{url: string, value: number}} param */
  const getBaseline = ({url, value}) => /** @type {LanternSite['lantern'] & {url: string}} */ ({
    url,
    roughEstimateOfFCP: value,
  });

  describe('#combineBaselineAndComputedDatasets', () => {
    it('should combine the two datasets on URL', () => {
      const siteIndex = {
        sites: [
          getSite({url: 'urlA', wpt3g: 150, lantern: 100}),
          getSite({url: 'urlB', wpt3g: 150, lantern: 100}),
        ],
      };
      const baseline = {
        sites: [getBaseline({url: 'urlA', value: 100}), getBaseline({url: 'urlC', value: 100})],
      };

      expect(constants.combineBaselineAndComputedDatasets(siteIndex, baseline)).toEqual([
        {
          url: 'urlA',
          wpt3g: {firstContentfulPaint: 150},
          lantern: {roughEstimateOfFCP: 100},
          baseline: {roughEstimateOfFCP: 100, url: 'urlA'},
        },
      ]);
    });

    it('should throw on empty data', () => {
      const siteIndex = {
        sites: [getSite({url: 'urlB', wpt3g: 150, lantern: 100})],
      };
      const baseline = {
        sites: [getBaseline({url: 'urlA', value: 100}), getBaseline({url: 'urlC', value: 100})],
      };

      expect(() => constants.combineBaselineAndComputedDatasets(siteIndex, baseline)).toThrow();
    });
  });

  describe('#evaluateSite', () => {
    it('should compute the diff', () => {
      const site = getSite({url: 'http://example.com', wpt3g: 1000, lantern: 900});

      expect(
        constants.evaluateSite(
          site,
          site.wpt3g,
          site.lantern,
          'firstContentfulPaint',
          'roughEstimateOfFCP'
        )
      ).toEqual({
        url: 'http://example.com',
        expected: 1000,
        actual: 900,
        diff: 100,
        diffAsPercent: 0.1,
        metric: 'firstContentfulPaint',
        lanternMetric: 'roughEstimateOfFCP',
        lantern: site.lantern,
        wpt3g: site.wpt3g,
      });
    });

    it('should return null on 0-data', () => {
      const site = getSite({url: 'http://example.com', wpt3g: 0, lantern: 900});

      expect(
        constants.evaluateSite(
          site,
          site.wpt3g,
          site.lantern,
          'firstContentfulPaint',
          'roughEstimateOfFCP'
        )
      ).toEqual(null);
    });
  });

  describe('#evaluateAccuracy', () => {
    /** @param {Array<{url?: string, wpt3g: number, lantern: number}>} entries */
    const evaluate = entries =>
      constants.evaluateAccuracy(
        entries.map(getSite),
        'firstContentfulPaint',
        'roughEstimateOfFCP'
      );

    it('should build evaluations', () => {
      const entries = [
        {url: 'pageA', lantern: 1000, wpt3g: 2000},
        {url: 'pageB', lantern: 3000, wpt3g: 2000},
        {url: 'pageC', lantern: 5000, wpt3g: 1000},
        {url: 'pageD', lantern: 1000, wpt3g: 1000},
      ];

      expect(evaluate(entries)).toEqual({
        p50: 0.5,
        p90: 4,
        p95: 4,
        evaluations: [
          {
            actual: 1000,
            diff: 1000,
            diffAsPercent: 0.5,
            expected: 2000,
            lantern: {roughEstimateOfFCP: 1000},
            lanternMetric: 'roughEstimateOfFCP',
            metric: 'firstContentfulPaint',
            url: 'pageA',
            wpt3g: {firstContentfulPaint: 2000},
          },
          {
            actual: 3000,
            diff: 1000,
            diffAsPercent: 0.5,
            expected: 2000,
            lantern: {roughEstimateOfFCP: 3000},
            lanternMetric: 'roughEstimateOfFCP',
            metric: 'firstContentfulPaint',
            url: 'pageB',
            wpt3g: {firstContentfulPaint: 2000},
          },
          {
            actual: 5000,
            diff: 4000,
            diffAsPercent: 4,
            expected: 1000,
            lantern: {roughEstimateOfFCP: 5000},
            lanternMetric: 'roughEstimateOfFCP',
            metric: 'firstContentfulPaint',
            url: 'pageC',
            wpt3g: {firstContentfulPaint: 1000},
          },
          {
            actual: 1000,
            diff: 0,
            diffAsPercent: 0,
            expected: 1000,
            lantern: {roughEstimateOfFCP: 1000},
            lanternMetric: 'roughEstimateOfFCP',
            metric: 'firstContentfulPaint',
            url: 'pageD',
            wpt3g: {firstContentfulPaint: 1000},
          },
        ],
      });
    });

    it('should compute p90 and p95 correctly', () => {
      const entries = [];
      for (let i = 0; i < 100; i++) {
        // Construct a test array of 100 items where the error percent for each is equal to its index
        // i=0, lantern=1000, wpt3g=1000, error=0, errorPercent=0
        // i=1, lantern=2000, wpt3g=1000, error=1000, errorPercent=1
        // i=2, lantern=3000, wpt3g=1000, error=2000, errorPercent=2
        // ...
        entries.push({lantern: (i + 1) * 1000, wpt3g: 1000});
      }

      // Shuffle the array to make sure it's sorting
      entries.sort(() => Math.random() - 0.5);

      const data = evaluate(entries);
      expect(data).toMatchObject({
        p50: 50,
        p90: 90,
        p95: 95,
      });
    });
  });

  describe('#evaluateAllMetrics', () => {
    it('should round accuracy percentiles to the nearest thousandth', () => {
      const siteIndex = {
        sites: [
          getSite({url: 'urlA', wpt3g: 1000, lantern: 1000}),
          getSite({url: 'urlB', wpt3g: 1123, lantern: 123}),
          getSite({url: 'urlC', wpt3g: 300, lantern: 650}),
        ],
      };
      const baseline = {
        sites: [
          getBaseline({url: 'urlA', value: 1000}),
          getBaseline({url: 'urlB', value: 123}),
          getBaseline({url: 'urlC', value: 650}),
        ],
      };

      const result = constants.evaluateAllMetrics(siteIndex, baseline);
      expect(result.roughEstimateOfFCP).toEqual({
        p50: 0.89,
        p90: 1.167,
        p95: 1.167,
      });
      expect(result.roughEstimateOfSI).toEqual({
        p50: undefined,
        p90: undefined,
        p95: undefined,
      });
    });
  });
});
