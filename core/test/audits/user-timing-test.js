/**
 * @license
 * Copyright 2016 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'assert/strict';

import UserTimingsAudit from '../../audits/user-timings.js';
import {createTestTrace} from '../create-test-trace.js';
import {readJson} from '../test-utils.js';

const trace = readJson('../fixtures/artifacts/user-timing/trace.json', import.meta);

function generateArtifactsWithTrace(trace) {
  return {
    Trace: trace,
  };
}
describe('Performance: user-timings audit', () => {
  it('evaluates valid input correctly', () => {
    const artifacts = generateArtifactsWithTrace(trace);
    return UserTimingsAudit.audit(artifacts, {computedCache: new Map()}).then(auditResult => {
      const excludedUTs = auditResult.details.items.filter(timing => {
        return UserTimingsAudit.excludedPrefixes.some(prefix => timing.name.startsWith(prefix));
      });
      assert.equal(excludedUTs.length, 0, 'excluded usertimings included in results');

      assert.equal(auditResult.score, 0);
      expect(auditResult.displayValue).toBeDisplayString('4 user timings');

      assert.equal(auditResult.details.items[0].name, 'fetch-end');
      assert.equal(auditResult.details.items[0].timingType, 'Measure');
      expect(auditResult.details.items[0].startTime).toMatchInlineSnapshot(`1597.565`);
      expect(auditResult.details.items[0].duration).toMatchInlineSnapshot(`6.7`);

      assert.equal(auditResult.details.items[1].name, 'start');
      assert.equal(auditResult.details.items[1].timingType, 'Mark');
      expect(auditResult.details.items[1].startTime).toMatchInlineSnapshot(`688.369`);
      assert.equal(auditResult.details.items[1].duration, undefined);

      assert.equal(auditResult.details.items[2].name, 'fetch-start');
      assert.equal(auditResult.details.items[2].timingType, 'Mark');
      expect(auditResult.details.items[2].startTime).toMatchInlineSnapshot(`1604.267`);
      assert.equal(auditResult.details.items[2].duration, undefined);
    });
  });

  it('doesn\'t throw when user_timing events have a colon', () => {
    const artifacts = generateArtifactsWithTrace(trace);
    return UserTimingsAudit.audit(artifacts, {computedCache: new Map()}).then(result => {
      const fakeEvt = result.details.items.find(item => item.name === 'Zone:ZonePromise');
      assert.ok(fakeEvt, 'failed to find user timing item with colon');
    });
  });

  it('handles overlapping measures with the same name', async () => {
    const testTrace = createTestTrace({traceEnd: 1000});
    const {pid} = testTrace.traceEvents.find(e => e.name === 'navigationStart');
    const measureEvent = (ph, name, ms, id) =>
      ({name, ph, ts: ms * 1000, pid, cat: 'blink.user_timing', args: {}, ...id});
    testTrace.traceEvents.push(
      measureEvent('b', 'request', 100, {id2: {local: '0x1'}}),
      measureEvent('b', 'request', 200, {id2: {local: '0x2'}}),
      measureEvent('e', 'request', 300, {id2: {local: '0x1'}}),
      // Older versions of Chrome use `id`. Measures with different names can share an id.
      measureEvent('b', 'render', 350, {id: '0x2'}),
      measureEvent('e', 'request', 400, {id2: {local: '0x2'}}),
      measureEvent('b', 'render', 600, {id: '0x4'}),
      measureEvent('e', 'render', 700, {id: '0x4'}),
      measureEvent('e', 'render', 900, {id: '0x2'})
    );

    const artifacts = generateArtifactsWithTrace(testTrace);
    const result = await UserTimingsAudit.audit(artifacts, {computedCache: new Map()});
    expect(result.details.items).toMatchObject([
      {name: 'request', startTime: 100, duration: 200},
      {name: 'request', startTime: 200, duration: 200},
      {name: 'render', startTime: 350, duration: 550},
      {name: 'render', startTime: 600, duration: 100},
    ]);
  });
});
