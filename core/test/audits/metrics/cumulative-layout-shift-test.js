/**
 * @license
 * Copyright 2021 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import CumulativeLayoutShift from '../../../audits/metrics/cumulative-layout-shift.js';
import {createTestTrace} from '../../create-test-trace.js';
import {readJson} from '../../test-utils.js';
import {getFormatted} from '../../../../shared/localization/format.js';

const jumpyClsTrace = readJson('../../fixtures/traces/jumpy-cls-m90.json', import.meta);

describe('Cumulative Layout Shift', () => {
  for (const [score, displayValue, pseudoLocalized] of [
    [0, '0', '0'],
    [0.00001, '<0.001', '<0,001'],
    [0.0004, '<0.001', '<0,001'],
    [0.0005, '0.001', '0,001'],
    [0.001, '0.001', '0,001'],
  ]) {
    it(`displays a CLS of ${score} as ${displayValue}`, async () => {
      const trace = createTestTrace({traceEnd: 2000});
      if (score) {
        trace.traceEvents.push({
          name: 'LayoutShift',
          cat: 'loading',
          ph: 'I',
          ts: 1_000_000,
          pid: 1111,
          tid: 222,
          args: {
            frame: 'ROOT_FRAME',
            data: {is_main_frame: true, had_recent_input: false, weighted_score_delta: score},
          },
        });
      }

      const result = await CumulativeLayoutShift.audit({Trace: trace}, {
        settings: {},
        computedCache: new Map(),
        options: CumulativeLayoutShift.defaultOptions,
      });
      expect(result.numericValue).toEqual(score);
      expect(result.displayValue).toBeDisplayString(displayValue);
      // en-XL uses de-DE number formatting, exercising ICU localization.
      expect(getFormatted(result.displayValue, 'en-XL')).toEqual(pseudoLocalized);
    });
  }

  it('evaluates CLS correctly', async () => {
    const artifacts = {
      GatherContext: {gatherMode: 'navigation'},
      Trace: jumpyClsTrace,
    };

    const context = {
      settings: {throttlingMethod: 'simulate'},
      computedCache: new Map(),
      options: CumulativeLayoutShift.defaultOptions,
    };
    const result = await CumulativeLayoutShift.audit(artifacts, context);
    expect(result).toMatchObject({
      score: 0,
      numericValue: expect.toBeApproximately(2.268816, 6),
      numericUnit: 'unitless',
      details: {
        type: 'debugdata',
        items: [{
          cumulativeLayoutShiftMainFrame: expect.toBeApproximately(2.268816, 6),
        }],
      },
    });
    expect(result.displayValue).toBeDisplayString('2.269');
  });
});
