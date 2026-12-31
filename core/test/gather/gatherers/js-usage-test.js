/**
 * @license
 * Copyright 2020 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import JsUsage from '../../../gather/gatherers/js-usage.js';
import {createMockContext, createMockSession} from '../../gather/mock-driver.js';
import {flushAllTimersAndMicrotasks, timers} from '../../test-utils.js';

describe('JsUsage gatherer', () => {
  before(() => timers.useFakeTimers());
  after(() => timers.dispose());

  /**
   * `scriptParsedEvents` mocks the `Debugger.scriptParsed` events.
   * `coverage` mocks the result of `Profiler.takePreciseCoverage`.
   * @param {{coverage: Array<Partial<LH.Crdp.Profiler.ScriptCoverage>>, scriptParsedEvents?: Array<Partial<LH.Crdp.Debugger.ScriptParsedEvent>>}} _
   * @return {Promise<LH.Artifacts['JsUsage']>}
   */
  async function runJsUsage({coverage}) {
    const context = createMockContext();
    context.driver._session.sendCommand
      .mockResponse('Profiler.enable', {})
      .mockResponse('Profiler.disable', {})
      .mockResponse('Profiler.startPreciseCoverage', {})
      .mockResponse('Profiler.takePreciseCoverage', {result: coverage})
      .mockResponse('Profiler.stopPreciseCoverage', {});

    const gatherer = new JsUsage();
    await gatherer.startInstrumentation(context.asContext());
    await gatherer.startSensitiveInstrumentation(context.asContext());

    // Needed for protocol events to emit.
    await flushAllTimersAndMicrotasks(1);

    await gatherer.stopSensitiveInstrumentation(context.asContext());
    await gatherer.stopInstrumentation(context.asContext());

    expect(gatherer._scriptUsages).toEqual(coverage);

    return gatherer.getArtifact();
  }

  it('collects coverage data', async () => {
    const coverage = [
      {scriptId: '1', url: 'https://www.example.com'},
      {scriptId: '2', url: 'https://www.example.com'},
    ];
    const artifact = await runJsUsage({coverage});
    expect(artifact).toMatchInlineSnapshot(`
Object {
  "1": Object {
    "scriptId": "1",
    "url": "https://www.example.com",
  },
  "2": Object {
    "scriptId": "2",
    "url": "https://www.example.com",
  },
}
`);
  });

  it('ignore coverage data with empty url', async () => {
    const coverage = [{scriptId: '1', url: ''}];
    const artifact = await runJsUsage({coverage});
    expect(artifact).toMatchInlineSnapshot(`Object {}`);
  });

  it('ignore coverage if for empty url', async () => {
    const coverage = [
      {scriptId: '1', url: 'https://www.example.com'},
      {scriptId: '2', url: ''},
    ];
    const scriptParsedEvents = [
      {scriptId: '1', embedderName: ''},
      {scriptId: '2', embedderName: 'https://www.example.com'},
    ];
    const artifact = await runJsUsage({coverage, scriptParsedEvents});
    expect(artifact).toMatchInlineSnapshot(`
Object {
  "1": Object {
    "scriptId": "1",
    "url": "https://www.example.com",
  },
}
`);
  });

  it('does not have entry for script with no coverage data', async () => {
    const context = createMockContext();
    context.gatherMode = 'timespan';
    context.driver._session.on
      .mockEvent('Debugger.scriptParsed', {
        scriptId: '1',
        embedderName: 'https://www.example.com',
      })
      .mockEvent('Debugger.scriptParsed', {
        scriptId: '2',
        embedderName: 'https://www.example.com/script.js',
      });
    context.driver._session.sendCommand
      .mockResponse('Profiler.enable', {})
      .mockResponse('Profiler.disable', {})
      .mockResponse('Profiler.startPreciseCoverage', {})
      .mockResponse('Profiler.takePreciseCoverage', {
        result: [{
          scriptId: '1',
          url: 'https://www.example.com',
          functions: [],
        }],
      })
      .mockResponse('Profiler.stopPreciseCoverage', {});

    const gatherer = new JsUsage();
    await gatherer.startInstrumentation(context.asContext());
    await gatherer.startSensitiveInstrumentation(context.asContext());

    // Needed for protocol events to emit.
    await flushAllTimersAndMicrotasks(1);

    await gatherer.stopSensitiveInstrumentation(context.asContext());
    await gatherer.stopInstrumentation(context.asContext());

    const artifact = await gatherer.getArtifact();

    expect(artifact).toEqual({
      '1': {
        scriptId: '1',
        url: 'https://www.example.com',
        functions: [],
      },
    });
  });

  it('collects coverage from iframe targets with targetId-prefixed scriptId', async () => {
    const context = createMockContext();
    const pageSession = context.driver._session;
    const iframeSession = createMockSession();
    const closedIframeSession = createMockSession();

    pageSession.sendCommand
      .mockResponse('Profiler.enable', {})
      .mockResponse('Profiler.startPreciseCoverage', {})
      .mockResponse('Profiler.takePreciseCoverage', {
        result: [{scriptId: '1', url: 'https://www.example.com/main.js', functions: []}],
      })
      .mockResponse('Profiler.stopPreciseCoverage', {})
      .mockResponse('Profiler.disable', {});

    iframeSession.sendCommand
      .mockResponse('Profiler.enable', {})
      .mockResponse('Profiler.startPreciseCoverage', {})
      .mockResponse('Profiler.takePreciseCoverage', {
        result: [{scriptId: '1', url: 'https://oopif.example.com/frame.js', functions: []}],
      })
      .mockResponse('Profiler.stopPreciseCoverage', {})
      .mockResponse('Profiler.disable', {});

    closedIframeSession.sendCommand
      .mockResponse('Profiler.enable', {})
      .mockResponse('Profiler.startPreciseCoverage', {})
      .mockResponse(
        'Profiler.takePreciseCoverage',
        () => Promise.reject(new Error('Target closed'))
      );

    context.driver._targetManager.onTargetAttached.mockImplementation(async (listener) => {
      await listener({
        target: /** @type {any} */ ({type: 'page', targetId: 'MAIN_FRAME'}),
        session: pageSession.asSession(),
      });
      await listener({
        target: /** @type {any} */ ({type: 'iframe', targetId: 'OOPIF_FRAME'}),
        session: iframeSession.asSession(),
      });
      await listener({
        target: /** @type {any} */ ({type: 'iframe', targetId: 'CLOSED_FRAME'}),
        session: closedIframeSession.asSession(),
      });
    });

    const gatherer = new JsUsage();
    await gatherer.startInstrumentation(context.asContext());
    await gatherer.stopInstrumentation(context.asContext());
    expect(context.driver._targetManager.offTargetAttached).toHaveBeenCalledTimes(1);
    const artifact = await gatherer.getArtifact();

    expect(artifact).toEqual({
      '1': {
        scriptId: '1',
        url: 'https://www.example.com/main.js',
        functions: [],
      },
      'OOPIF_FRAME:1': {
        scriptId: 'OOPIF_FRAME:1',
        url: 'https://oopif.example.com/frame.js',
        functions: [],
      },
    });
  });

  it('ignores iframe targets that close during Profiler.enable', async () => {
    const context = createMockContext();
    const pageSession = context.driver._session;
    const closedIframeSession = createMockSession();

    pageSession.sendCommand
      .mockResponse('Profiler.enable', {})
      .mockResponse('Profiler.startPreciseCoverage', {})
      .mockResponse('Profiler.takePreciseCoverage', {result: []})
      .mockResponse('Profiler.stopPreciseCoverage', {})
      .mockResponse('Profiler.disable', {});
    closedIframeSession.sendCommand
      .mockResponse('Profiler.enable', () => Promise.reject(new Error('Session closed')));

    context.driver._targetManager.onTargetAttached.mockImplementation(async (listener) => {
      await listener({
        target: /** @type {any} */ ({type: 'page', targetId: 'MAIN_FRAME'}),
        session: pageSession.asSession(),
      });
      await listener({
        target: /** @type {any} */ ({type: 'iframe', targetId: 'CLOSED_FRAME'}),
        session: closedIframeSession.asSession(),
      });
    });

    const gatherer = new JsUsage();
    await gatherer.startInstrumentation(context.asContext());
    await gatherer.stopInstrumentation(context.asContext());
    expect(await gatherer.getArtifact()).toEqual({});
  });

  it('keeps iframe coverage if the iframe closes during Profiler.stopPreciseCoverage', async () => {
    const context = createMockContext();
    const pageSession = context.driver._session;
    const iframeSession = createMockSession();

    pageSession.sendCommand
      .mockResponse('Profiler.enable', {})
      .mockResponse('Profiler.startPreciseCoverage', {})
      .mockResponse('Profiler.takePreciseCoverage', {result: []})
      .mockResponse('Profiler.stopPreciseCoverage', {})
      .mockResponse('Profiler.disable', {});

    iframeSession.sendCommand
      .mockResponse('Profiler.enable', {})
      .mockResponse('Profiler.startPreciseCoverage', {})
      .mockResponse('Profiler.takePreciseCoverage', {
        result: [{scriptId: '1', url: 'https://oopif.example.com/frame.js', functions: []}],
      })
      .mockResponse(
        'Profiler.stopPreciseCoverage',
        () => Promise.reject(new Error('Target closed'))
      );

    context.driver._targetManager.onTargetAttached.mockImplementation(async (listener) => {
      await listener({
        target: /** @type {any} */ ({type: 'page', targetId: 'MAIN_FRAME'}),
        session: pageSession.asSession(),
      });
      await listener({
        target: /** @type {any} */ ({type: 'iframe', targetId: 'OOPIF_FRAME'}),
        session: iframeSession.asSession(),
      });
    });

    const gatherer = new JsUsage();
    await gatherer.startInstrumentation(context.asContext());
    await gatherer.stopInstrumentation(context.asContext());
    expect(await gatherer.getArtifact()).toEqual({
      'OOPIF_FRAME:1': {
        scriptId: 'OOPIF_FRAME:1',
        url: 'https://oopif.example.com/frame.js',
        functions: [],
      },
    });
  });

  it('cleans up an iframe target that finishes enabling after stopInstrumentation', async () => {
    const context = createMockContext();
    const pageSession = context.driver._session;
    const iframeSession = createMockSession();

    pageSession.sendCommand
      .mockResponse('Profiler.enable', {})
      .mockResponse('Profiler.startPreciseCoverage', {})
      .mockResponse('Profiler.takePreciseCoverage', {result: []})
      .mockResponse('Profiler.stopPreciseCoverage', {})
      .mockResponse('Profiler.disable', {});

    /** @type {() => void} */
    let resolveEnable = () => {};
    iframeSession.sendCommand
      .mockResponse('Profiler.enable', () => new Promise(
        /** @param {(v: any) => void} r */ r => {
          resolveEnable = () => r({});
        }
      ))
      .mockResponse('Profiler.startPreciseCoverage', {})
      .mockResponse('Profiler.stopPreciseCoverage', {})
      .mockResponse('Profiler.disable', {});

    /** @type {any} */
    let targetListener;
    context.driver._targetManager.onTargetAttached.mockImplementation(async (listener) => {
      targetListener = listener;
      await listener({
        target: /** @type {any} */ ({type: 'page', targetId: 'MAIN_FRAME'}),
        session: pageSession.asSession(),
      });
    });

    const gatherer = new JsUsage();
    await gatherer.startInstrumentation(context.asContext());
    const attachPromise = targetListener({
      target: /** @type {any} */ ({type: 'iframe', targetId: 'LATE_FRAME'}),
      session: iframeSession.asSession(),
    });
    await gatherer.stopInstrumentation(context.asContext());

    resolveEnable();
    await attachPromise;

    expect(iframeSession.sendCommand.mock.calls.map(c => c[0])).toEqual([
      'Profiler.enable',
      'Profiler.startPreciseCoverage',
      'Profiler.stopPreciseCoverage',
      'Profiler.disable',
    ]);
  });
});
