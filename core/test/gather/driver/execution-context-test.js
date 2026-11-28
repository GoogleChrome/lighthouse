/**
 * @license
 * Copyright 2020 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import {ExecutionContext} from '../../../gather/driver/execution-context.js';
import {Fetcher} from '../../../gather/fetcher.js';
import {ProtocolSession} from '../../../gather/session.js';
import {
  createDecomposedPromise,
  makePromiseInspectable,
  flushAllTimersAndMicrotasks,
  fnAny,
  timers,
} from '../../test-utils.js';
import {createMockCdpSession, createMockSession} from '../mock-driver.js';

/** @param {string} s */
function trimTrailingWhitespace(s) {
  return s.split('\n').map(line => line.trimEnd()).join('\n');
}

describe('ExecutionContext', () => {
  let sessionMock = createMockSession();
  /** @type {(executionContext: ExecutionContext, id: number) => Promise<void>} */
  let forceNewContextId;

  beforeEach(() => {
    sessionMock = createMockSession();

    forceNewContextId = async (executionContext, executionContextId) => {
      sessionMock.sendCommand
        .mockResponse('Page.enable')
        .mockResponse('Runtime.enable')
        .mockResponse('Page.getFrameTree', {frameTree: {frame: {id: '1337'}}})
        .mockResponse('Page.createIsolatedWorld', {executionContextId})
        .mockResponse('Runtime.evaluate', {result: {value: 2}});

      await executionContext.evaluateAsync('1 + 1', {useIsolation: true});
    };
  });

  it('should clear context on main frame navigations only', async () => {
    const executionContext = new ExecutionContext(sessionMock);

    const frameListener = sessionMock.on.mock.calls
      .find(call => call[0] === 'Page.frameNavigated') ?? [];
    expect(frameListener[1]).toBeDefined();

    await forceNewContextId(executionContext, 42);
    expect(executionContext.getContextId()).toEqual(42);

    // Subframe navigations should not clear the main-frame isolated context.
    frameListener[1]({frame: {id: 'sub', parentId: '1337'}});
    expect(executionContext.getContextId()).toEqual(42);

    // Main-frame navigations (with or without explicit event payload) should clear it.
    frameListener[1]({frame: {id: '1337'}});
    expect(executionContext.getContextId()).toEqual(undefined);

    await forceNewContextId(executionContext, 43);
    expect(executionContext.getContextId()).toEqual(43);
    frameListener[1]();
    expect(executionContext.getContextId()).toEqual(undefined);
  });

  it('should clear context on execution context destroyed', async () => {
    const executionContext = new ExecutionContext(sessionMock);

    const executionDestroyed = sessionMock.on.mock.calls
      .find(call => call[0] === 'Runtime.executionContextDestroyed') ?? [];
    expect(executionDestroyed[1]).toBeDefined();

    await forceNewContextId(executionContext, 42);
    expect(executionContext.getContextId()).toEqual(42);
    executionDestroyed[1]({executionContextId: 51});
    expect(executionContext.getContextId()).toEqual(42);
    executionDestroyed[1]({executionContextId: 42});
    expect(executionContext.getContextId()).toEqual(undefined);
  });

  it('should detach protocol listeners and clear context on dispose', async () => {
    const executionContext = new ExecutionContext(sessionMock);

    const frameListener = sessionMock.on.mock.calls
      .find(call => call[0] === 'Page.frameNavigated')?.[1];
    const destroyedListener = sessionMock.on.mock.calls
      .find(call => call[0] === 'Runtime.executionContextDestroyed')?.[1];

    await forceNewContextId(executionContext, 42);
    expect(executionContext.getContextId()).toEqual(42);

    executionContext.dispose();

    expect(executionContext.getContextId()).toEqual(undefined);
    expect(sessionMock.off).toHaveBeenCalledWith('Page.frameNavigated', frameListener);
    expect(sessionMock.off).toHaveBeenCalledWith(
      'Runtime.executionContextDestroyed',
      destroyedListener
    );
  });

  it('deduplicates concurrent isolated context creation', async () => {
    const executionContext = new ExecutionContext(sessionMock.asSession());
    const createWorldDeferred = createDecomposedPromise();

    sessionMock.sendCommand
      .mockResponse('Page.enable')
      .mockResponse('Runtime.enable')
      .mockResponse('Page.getFrameTree', {frameTree: {frame: {id: '1337'}}})
      .mockResponse('Page.createIsolatedWorld', createWorldDeferred.promise)
      .mockResponse('Runtime.evaluate', {result: {value: 'first'}})
      .mockResponse('Runtime.evaluate', {result: {value: 'second'}});

    const p1 = executionContext.evaluateAsync('"first"', {useIsolation: true});
    const p2 = executionContext.evaluateAsync('"second"', {useIsolation: true});

    await new Promise(resolve => setImmediate(resolve));
    expect(sessionMock.sendCommand.findAllInvocations('Page.createIsolatedWorld')).toHaveLength(1);

    createWorldDeferred.resolve({executionContextId: 77});
    expect(await Promise.all([p1, p2])).toEqual(['first', 'second']);

    expect(sessionMock.sendCommand.findAllInvocations('Page.createIsolatedWorld')).toHaveLength(1);
    const evaluateCalls = sessionMock.sendCommand.findAllInvocations('Runtime.evaluate');
    expect(evaluateCalls).toHaveLength(2);
    expect(evaluateCalls[0]).toMatchObject({contextId: 77});
    expect(evaluateCalls[1]).toMatchObject({contextId: 77});
    expect(executionContext.getContextId()).toEqual(77);
    expect(executionContext._executionContextIdentifiersCreated).toEqual(1);
  });

  it('invalidates in-flight isolated context creation on mid-flight clearContextId', async () => {
    const executionContext = new ExecutionContext(sessionMock.asSession());
    const staleCreateWorld = createDecomposedPromise();

    sessionMock.sendCommand
      .mockResponse('Page.enable')
      .mockResponse('Runtime.enable')
      .mockResponse('Page.getFrameTree', {frameTree: {frame: {id: '1337'}}})
      .mockResponse('Page.createIsolatedWorld', staleCreateWorld.promise)
      .mockResponse('Page.enable')
      .mockResponse('Runtime.enable')
      .mockResponse('Page.getFrameTree', {frameTree: {frame: {id: '1337'}}})
      .mockResponse('Page.createIsolatedWorld', {executionContextId: 88})
      .mockResponse('Runtime.evaluate', {result: {value: 'fresh'}})
      .mockResponse('Runtime.evaluate', {result: {value: 'stale'}});

    const staleEvalPromise = executionContext.evaluateAsync('"stale"', {useIsolation: true});
    await new Promise(resolve => setImmediate(resolve));
    expect(sessionMock.sendCommand.findAllInvocations('Page.createIsolatedWorld')).toHaveLength(1);

    // Clear while the first isolated world creation is still in flight.
    executionContext.clearContextId();

    // A subsequent call starts a fresh isolated world instead of reusing the cleared in-flight one.
    const freshValue = await executionContext.evaluateAsync('"fresh"', {useIsolation: true});
    expect(freshValue).toEqual('fresh');
    expect(executionContext.getContextId()).toEqual(88);
    expect(executionContext._executionContextIdentifiersCreated).toEqual(1);
    expect(sessionMock.sendCommand.findAllInvocations('Page.createIsolatedWorld')).toHaveLength(2);

    // Resolving the stale in-flight creation must not overwrite the fresh context ID or counter.
    staleCreateWorld.resolve({executionContextId: 42});
    await staleEvalPromise;
    expect(executionContext.getContextId()).toEqual(88);
    expect(executionContext._executionContextIdentifiersCreated).toEqual(1);
  });

  it('clears in-flight isolated context promise on rejection so later calls retry', async () => {
    const executionContext = new ExecutionContext(sessionMock.asSession());

    sessionMock.sendCommand
      .mockResponse('Page.enable')
      .mockResponse('Runtime.enable')
      .mockResponse('Page.getFrameTree', {frameTree: {frame: {id: '1337'}}})
      .mockResponse('Page.createIsolatedWorld', Promise.reject(new Error('world failed')))
      .mockResponse('Page.enable')
      .mockResponse('Runtime.enable')
      .mockResponse('Page.getFrameTree', {frameTree: {frame: {id: '1337'}}})
      .mockResponse('Page.createIsolatedWorld', {executionContextId: 99})
      .mockResponse('Runtime.evaluate', {result: {value: 'ok'}});

    const [r1, r2] = await Promise.allSettled([
      executionContext.evaluateAsync('"a"', {useIsolation: true}),
      executionContext.evaluateAsync('"b"', {useIsolation: true}),
    ]);
    expect(r1.status).toEqual('rejected');
    expect(r2.status).toEqual('rejected');
    expect(executionContext.getContextId()).toBeUndefined();
    expect(executionContext._executionContextIdentifiersCreated).toEqual(0);

    const retryValue = await executionContext.evaluateAsync('"c"', {useIsolation: true});
    expect(retryValue).toEqual('ok');
    expect(executionContext.getContextId()).toEqual(99);
    expect(executionContext._executionContextIdentifiersCreated).toEqual(1);
  });

  it('shares a single retry when concurrent evaluations hit Cannot find context', async () => {
    const executionContext = new ExecutionContext(sessionMock.asSession());
    const eval1Deferred = createDecomposedPromise();
    const eval2Deferred = createDecomposedPromise();

    sessionMock.sendCommand
      .mockResponse('Page.enable')
      .mockResponse('Runtime.enable')
      .mockResponse('Page.getFrameTree', {frameTree: {frame: {id: '1337'}}})
      .mockResponse('Page.createIsolatedWorld', {executionContextId: 77})
      .mockResponse('Runtime.evaluate', eval1Deferred.promise)
      .mockResponse('Runtime.evaluate', eval2Deferred.promise)
      .mockResponse('Page.enable')
      .mockResponse('Runtime.enable')
      .mockResponse('Page.getFrameTree', {frameTree: {frame: {id: '1337'}}})
      .mockResponse('Page.createIsolatedWorld', {executionContextId: 88})
      .mockResponse('Runtime.evaluate', {result: {value: 'first-retried'}})
      .mockResponse('Runtime.evaluate', {result: {value: 'second-retried'}});

    const p1 = executionContext.evaluateAsync('"first"', {useIsolation: true});
    const p2 = executionContext.evaluateAsync('"second"', {useIsolation: true});
    await new Promise(resolve => setImmediate(resolve));

    eval1Deferred.reject(new Error('Cannot find context with specified id'));
    eval2Deferred.reject(new Error('Cannot find context with specified id'));

    expect(await Promise.all([p1, p2])).toEqual(['first-retried', 'second-retried']);
    expect(sessionMock.sendCommand.findAllInvocations('Page.createIsolatedWorld')).toHaveLength(2);
    const evalCalls = sessionMock.sendCommand.findAllInvocations('Runtime.evaluate');
    expect(evalCalls.map(c => c.contextId)).toEqual([77, 77, 88, 88]);
    expect(executionContext.getContextId()).toEqual(88);
  });

  it('does not leak evaluate timeout to concurrent commands on ProtocolSession', async () => {
    /**
     * @param {boolean} useExplicitOption
     */
    async function runConcurrencyCase(useExplicitOption) {
      const mockCdp = createMockCdpSession();
      /** @type {Array<{method: string, timeout: number}>} */
      const recorded = [];
      mockCdp.send.mockImplementation((method, ...rest) => {
        const opts = rest[rest.length - 1];
        recorded.push({method, timeout: opts.timeout});
        switch (method) {
          case 'Page.enable':
          case 'Runtime.enable':
            return Promise.resolve({});
          case 'Page.getFrameTree':
            return Promise.resolve({frameTree: {frame: {id: 'MAIN'}}});
          case 'Page.createIsolatedWorld':
            return Promise.resolve({executionContextId: 55});
          case 'Runtime.evaluate':
            return Promise.resolve({result: {value: 42}});
          case 'Network.loadNetworkResource':
            return Promise.resolve({resource: {success: false, httpStatusCode: 404}});
          default:
            return Promise.reject(new Error(`Unexpected command: ${method}`));
        }
      });

      const session = new ProtocolSession(mockCdp.asCdpSession());
      const executionContext = new ExecutionContext(session);
      const fetcher = new Fetcher(session);

      try {
        /** @type {Promise<number>} */
        let evalPromise;
        if (useExplicitOption) {
          evalPromise = executionContext.evaluate(() => 42, {
            args: [],
            useIsolation: true,
            timeout: 250,
          });
        } else {
          session.setNextProtocolTimeout(250);
          evalPromise = executionContext.evaluate(() => 42, {
            args: [],
            useIsolation: true,
          });
        }

        const [evalResult, fetchResult] = await Promise.all([
          evalPromise,
          fetcher.fetchResource('https://example.com/robots.txt'),
        ]);

        expect(evalResult).toEqual(42);
        expect(fetchResult.status).toEqual(404);

        const evalEntries = recorded.filter(entry => entry.method === 'Runtime.evaluate');
        const otherEntries = recorded.filter(entry => entry.method !== 'Runtime.evaluate');
        expect(evalEntries).toEqual([{method: 'Runtime.evaluate', timeout: 300}]);
        expect(otherEntries.length).toBeGreaterThan(0);
        for (const entry of otherEntries) {
          expect(entry.timeout).toEqual(30050);
        }
      } finally {
        executionContext.dispose();
      }
    }

    await runConcurrencyCase(true);
    await runConcurrencyCase(false);
  });

  // it('TODO: should cache native objects in page');
});

describe('.evaluateAsync', () => {
  before(() => timers.useFakeTimers());
  after(() => timers.dispose());

  let sessionMock = createMockSession();
  /** @type {ExecutionContext} */
  let executionContext;

  beforeEach(() => {
    sessionMock = createMockSession();
    executionContext = new ExecutionContext(sessionMock.asSession());
  });

  it('evaluates an expression', async () => {
    const sendCommand = (sessionMock.sendCommand.mockResponse(
      'Runtime.evaluate',
      {result: {value: 2}}
    ));

    const value = await executionContext.evaluateAsync('1 + 1');
    expect(value).toEqual(2);
    sendCommand.findInvocation('Runtime.evaluate');
  });

  it('uses a high default timeout', async () => {
    const setNextProtocolTimeout = sessionMock.setNextProtocolTimeout = fnAny();
    sessionMock.hasNextProtocolTimeout = fnAny().mockReturnValue(false);
    sessionMock.sendCommand.mockRejectedValue(new Error('Timeout'));

    const evaluatePromise = makePromiseInspectable(executionContext.evaluateAsync('1 + 1'));

    await flushAllTimersAndMicrotasks();
    expect(setNextProtocolTimeout).toHaveBeenCalledWith(60000);
    expect(evaluatePromise).toBeDone();
    await expect(evaluatePromise).rejects.toBeTruthy();
  });

  it('uses the specific timeout given', async () => {
    const expectedTimeout = 5000;
    const setNextProtocolTimeout = sessionMock.setNextProtocolTimeout = fnAny();
    sessionMock.hasNextProtocolTimeout = fnAny().mockReturnValue(true);
    sessionMock.getNextProtocolTimeout = fnAny().mockReturnValue(expectedTimeout);
    sessionMock.sendCommand.mockRejectedValue(new Error('Timeout'));

    const evaluatePromise = makePromiseInspectable(executionContext.evaluateAsync('1 + 1'));

    await flushAllTimersAndMicrotasks();
    expect(setNextProtocolTimeout).toHaveBeenCalledWith(expectedTimeout);
    expect(evaluatePromise).toBeDone();
    await expect(evaluatePromise).rejects.toBeTruthy();
  });

  it('uses the specific timeout given (isolation)', async () => {
    const expectedTimeout = 5000;
    const setNextProtocolTimeout = sessionMock.setNextProtocolTimeout = fnAny();
    sessionMock.hasNextProtocolTimeout = fnAny().mockReturnValue(true);
    sessionMock.getNextProtocolTimeout = fnAny().mockReturnValue(expectedTimeout);
    sessionMock.sendCommand
      .mockResponse('Page.enable')
      .mockResponse('Runtime.enable')
      .mockResponse('Page.getFrameTree', {frameTree: {frame: {id: '1337'}}})
      .mockResponse('Page.createIsolatedWorld', {executionContextId: 1});

    const evaluatePromise = makePromiseInspectable(executionContext.evaluateAsync('1 + 1', {
      useIsolation: true,
    }));

    await flushAllTimersAndMicrotasks();
    expect(setNextProtocolTimeout).toHaveBeenCalledWith(expectedTimeout);
    expect(evaluatePromise).toBeDone();
    await expect(evaluatePromise).rejects.toBeTruthy();
  });

  it('evaluates an expression in isolation', async () => {
    sessionMock.sendCommand
      .mockResponse('Page.enable')
      .mockResponse('Runtime.enable')
      .mockResponse('Page.getFrameTree', {frameTree: {frame: {id: '1337'}}})
      .mockResponse('Page.createIsolatedWorld', {executionContextId: 1})
      .mockResponse('Runtime.evaluate', {result: {value: 2}})
      .mockResponse('Runtime.evaluate', {result: {value: 2}});

    const value = await executionContext.evaluateAsync('1 + 1', {useIsolation: true});
    expect(value).toEqual(2);

    // Check that we used the correct frame when creating the isolated context
    let createWorldInvocations =
      sessionMock.sendCommand.findAllInvocations('Page.createIsolatedWorld');
    expect(createWorldInvocations[0]).toMatchObject({frameId: '1337'});

    // Check that we used the isolated context when evaluating
    const evaluateArgs = sessionMock.sendCommand.findInvocation('Runtime.evaluate');
    expect(evaluateArgs).toMatchObject({contextId: 1});

    // Make sure we cached the isolated context from last time
    createWorldInvocations = sessionMock.sendCommand.findAllInvocations('Page.createIsolatedWorld');
    expect(createWorldInvocations).toHaveLength(1);

    await executionContext.evaluateAsync('1 + 1', {useIsolation: true});

    createWorldInvocations = sessionMock.sendCommand.findAllInvocations('Page.createIsolatedWorld');
    expect(createWorldInvocations).toHaveLength(1);
  });

  it('recovers from isolation failures', async () => {
    sessionMock.sendCommand
      .mockResponse('Page.enable')
      .mockResponse('Runtime.enable')
      .mockResponse('Page.getFrameTree', {frameTree: {frame: {id: '1337'}}})
      .mockResponse('Page.createIsolatedWorld', {executionContextId: 9001})
      .mockResponse('Runtime.evaluate', Promise.reject(new Error('Cannot find context')))
      .mockResponse('Page.enable')
      .mockResponse('Runtime.enable')
      .mockResponse('Page.getFrameTree', {frameTree: {frame: {id: '1337'}}})
      .mockResponse('Page.createIsolatedWorld', {executionContextId: 9002})
      .mockResponse('Runtime.evaluate', {result: {value: 'mocked value'}});

    const value = await executionContext.evaluateAsync('"magic"', {useIsolation: true});
    expect(value).toEqual('mocked value');
  });

  it('handles runtime evaluation exception', async () => {
    /** @type {LH.Crdp.Runtime.ExceptionDetails} */
    const exceptionDetails = {
      exceptionId: 1,
      text: 'Uncaught',
      lineNumber: 7,
      columnNumber: 8,
      stackTrace: {description: '', callFrames: []},
      exception: {
        type: 'object',
        subtype: 'error',
        className: 'ReferenceError',
        description: 'ReferenceError: Prosmise is not defined\n' +
          '    at wrapInNativePromise (_lighthouse-eval.js:8:9)\n' +
          '    at _lighthouse-eval.js:83:8',
      },
    };
    sessionMock.sendCommand
      .mockResponse('Page.enable')
      .mockResponse('Runtime.enable')
      .mockResponse('Page.getResourceTree', {frameTree: {frame: {id: '1337'}}})
      .mockResponse('Page.getFrameTree', {frameTree: {frame: {id: '1337'}}})
      .mockResponse('Page.createIsolatedWorld', {executionContextId: 9001})
      .mockResponse('Runtime.evaluate', {exceptionDetails});

    const promise = executionContext.evaluateAsync('new Prosmise', {useIsolation: true});
    await expect(promise).rejects.toThrow(/Expression: new Prosmise/);
    await expect(promise).rejects.toThrow(/elided/);
    await expect(promise).rejects.toThrow(/at wrapInNativePromise/);
  });
});

describe('.evaluate', () => {
  let sessionMock = createMockSession();
  /** @type {ExecutionContext} */
  let executionContext;

  beforeEach(() => {
    sessionMock = createMockSession();
    executionContext = new ExecutionContext(sessionMock.asSession());
  });

  it('transforms parameters into an expression given to Runtime.evaluate', async () => {
    const mockFn = sessionMock.sendCommand
      .mockResponse('Runtime.evaluate', {result: {value: 1}});

    /** @param {number} value */
    function main(value) {
      return value;
    }
    const value = await executionContext.evaluate(main, {args: [1]});
    expect(value).toEqual(1);

    const {expression} = mockFn.findInvocation('Runtime.evaluate');
    const expected = `
(function wrapInNativePromise() {
        const Promise = globalThis.__nativePromise || globalThis.Promise;
const URL = globalThis.__nativeURL || globalThis.URL;
const performance = globalThis.__nativePerformance || globalThis.performance;
const fetch = globalThis.__nativeFetch || globalThis.fetch;
const Map = globalThis.__nativeMap || globalThis.Map;
        globalThis.__lighthouseExecutionContextUniqueIdentifier =
          undefined;

        return new Promise(function (resolve) {
          return Promise.resolve()
            .then(_ => (() => {

      return (function main(value) {
      return value;
    })(1);
    })())
            .catch(function wrapRuntimeEvalErrorInBrowser(err) {
  if (!err || typeof err === 'string') {
    err = new Error(err);
  }

  return {
    __failedInBrowser: true,
    name: err.name || 'Error',
    message: err.message || 'unknown error',
    stack: err.stack,
  };
})
            .then(resolve);
        });
      }())
      //# sourceURL=_lighthouse-eval.js`.trim();
    expect(trimTrailingWhitespace(expression)).toBe(trimTrailingWhitespace(expected));
    expect(await eval(expression)).toBe(1);
  });

  it('transforms parameters into an expression (basic)', async () => {
    // Mock so the argument can be intercepted, and the generated code
    // can be evaluated without the error catching code.
    const mockFn = executionContext._evaluateInContext = fnAny()
      .mockImplementation(() => Promise.resolve());

    /** @param {number} value */
    function mainFn(value) {
      return value;
    }
    /** @type {number} */
    const value = await executionContext.evaluate(mainFn, {args: [1]}); // eslint-disable-line no-unused-vars

    const code = mockFn.mock.calls[0][0];
    expect(trimTrailingWhitespace(code)).toBe(`(() => {

      return (function mainFn(value) {
      return value;
    })(1);
    })()`);
    expect(eval(code)).toEqual(1);
  });

  it('transforms parameters into an expression (arrows)', async () => {
    // Mock so the argument can be intercepted, and the generated code
    // can be evaluated without the error catching code.
    const mockFn = executionContext._evaluateInContext = fnAny()
      .mockImplementation(() => Promise.resolve());

    /** @param {number} value */
    const mainFn = (value) => {
      return value;
    };
    /** @type {number} */
    const value = await executionContext.evaluate(mainFn, {args: [1]}); // eslint-disable-line no-unused-vars

    const code = mockFn.mock.calls[0][0];
    expect(trimTrailingWhitespace(code)).toBe(`(() => {

      return ((value) => {
      return value;
    })(1);
    })()`);
    expect(eval(code)).toEqual(1);
  });

  it('transforms parameters into an expression (complex)', async () => {
    // Mock so the argument can be intercepted, and the generated code
    // can be evaluated without the error catching code.
    const mockFn = executionContext._evaluateInContext = fnAny()
      .mockImplementation(() => Promise.resolve());

    /**
     * @param {{a: number, b: number}} _
     * @param {any} passThru
     */
    function mainFn({a, b}, passThru) {
      return {a: abs(a), b: square(b), passThru};
    }
    /**
     * @param {number} val
     */
    function abs(val) {
      return Math.abs(val);
    }
    /**
     * @param {number} val
     */
    function square(val) {
      return val * val;
    }

    /** @type {{a: number, b: number, passThru: any}} */
    const value = await executionContext.evaluate(mainFn, { // eslint-disable-line no-unused-vars
      args: [{a: -5, b: 10}, 'hello'],
      deps: [abs, square],
    });

    const code = mockFn.mock.calls[0][0];
    expect(trimTrailingWhitespace(code)).toEqual(`(() => {
      function abs(val) {
      return Math.abs(val);
    }
function square(val) {
      return val * val;
    }
      return (function mainFn({a, b}, passThru) {
      return {a: abs(a), b: square(b), passThru};
    })({"a":-5,"b":10},"hello");
    })()`);
    expect(eval(code)).toEqual({a: 5, b: 100, passThru: 'hello'});
  });
});

describe('.serializeArguments', () => {
  it('should serialize a list of differently typed arguments', () => {
    const args = [undefined, 1, 'foo', null, {x: {y: {z: [2]}}}];
    expect(ExecutionContext.serializeArguments(args)).toEqual(
      `undefined,1,"foo",null,{"x":{"y":{"z":[2]}}}`
    );
  });
});
