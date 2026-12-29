/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import LCPBreakdownInsight from '../../../audits/insights/lcp-breakdown-insight.js';

describe('LCPBreakdownInsight audit', () => {
  it('labels trace durations as observed and keeps the measured times in milliseconds', () => {
    const table = LCPBreakdownInsight.makeSubpartsTable({
      ttfb: {range: 123000},
      renderDelay: {range: 456000},
    });

    expect(table.headings[1].label).toBeDisplayString('Duration (observed)');
    expect(table.items.map(item => item.duration)).toEqual([123, 456]);
  });
});
