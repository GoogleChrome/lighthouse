/**
 * @license
 * Copyright 2020 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import vm from 'vm';

import {ExecutionContext} from '../../../gather/driver/execution-context.js';
import {
  makePromiseInspectable,
  flushAllTimersAndMicrotasks,
  fnAny,
  timers,
} from '../../test-utils.js';
import {createMockSession} from '../mock-driver.js';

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

  it('should clear context on frame navigations', async () => {
    const executionContext = new ExecutionContext(sessionMock);

    const frameListener = sessionMock.on.mock.calls
      .find(call => call[0] === 'Page.frameNavigated') ?? [];
    expect(frameListener[1]).toBeDefined();

    await forceNewContextId(executionContext, 42);
    expect(executionContext.getContextId()).toEqual(42);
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
    const key = ExecutionContext._pageStateKey;
    const expected = `
(function wrapInNativePromise() {
        const __lighthouseState = globalThis.${key} ||
  Object.defineProperty(globalThis, '${key}', {value: {}}).${key};
const __lighthouseNatives = __lighthouseState.natives || {};
const Promise = __lighthouseNatives.Promise || globalThis.Promise;
const URL = __lighthouseNatives.URL || globalThis.URL;
const performance = __lighthouseNatives.performance || globalThis.performance;
const fetch = __lighthouseNatives.fetch || globalThis.fetch;
const Map = __lighthouseNatives.Map || globalThis.Map;
        __lighthouseState.executionContextId = undefined;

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

describe('page state', () => {
  /** A fresh realm standing in for the page's main world. */
  function createPage() {
    const page = vm.createContext({
      URL,
      fetch: () => {},
      performance: {},
      Element: {prototype: {matches: () => {}}},
      HTMLElement: {prototype: {getBoundingClientRect: () => {}}},
    });
    vm.runInContext('globalThis.window = globalThis', page);
    return page;
  }

  /**
   * Runs `mainFn` in `page` the way `executionContext.evaluate` would run it in the main world.
   * @template R
   * @param {ExecutionContext} executionContext
   * @param {ReturnType<typeof createMockSession>} sessionMock
   * @param {vm.Context} page
   * @param {() => R} mainFn
   * @return {Promise<R>}
   */
  async function evaluateInPage(executionContext, sessionMock, page, mainFn) {
    sessionMock.sendCommand.mockResponse('Runtime.evaluate', {result: {value: 'unused'}});
    await executionContext.evaluate(mainFn, {args: []});
    const invocations = sessionMock.sendCommand.findAllInvocations('Runtime.evaluate');
    return vm.runInContext(invocations[invocations.length - 1].expression, page);
  }

  /** @param {ReturnType<typeof createMockSession>} sessionMock */
  async function getInjectedPage(sessionMock) {
    const executionContext = new ExecutionContext(sessionMock.asSession());
    sessionMock.sendCommand
      .mockResponse('Page.addScriptToEvaluateOnNewDocument', {identifier: '1'});
    await executionContext.cacheNativesOnNewDocument();

    const page = createPage();
    const {source} =
      sessionMock.sendCommand.findInvocation('Page.addScriptToEvaluateOnNewDocument');
    vm.runInContext(source, page);
    return {executionContext, page};
  }

  it('leaves no well-known globals in the page', async () => {
    const sessionMock = createMockSession();
    const {executionContext, page} = await getInjectedPage(sessionMock);
    // Gatherers evaluate in the main world during a run, which used to leave globals too.
    await evaluateInPage(executionContext, sessionMock, page, () => 1);

    // Pages have used this exact check to detect Lighthouse and skip loading content.
    const detectionCheck = '!!(window.__nativePerformance && window.__nativePromise)';
    expect(vm.runInContext(detectionCheck, page)).toBe(false);
    /** @type {string[]} */
    const pageGlobals = vm.runInContext('Object.getOwnPropertyNames(window)', page);
    expect(pageGlobals.filter(name => name.startsWith('__'))).toEqual([
      ExecutionContext._pageStateKey,
    ]);
    // Not enumerable either.
    expect(vm.runInContext('Object.keys(window)', page))
      .not.toContain(ExecutionContext._pageStateKey);
  });

  it('uses a random global name', () => {
    expect(ExecutionContext._pageStateKey).toMatch(/^__[a-z0-9]{6,}$/);
  });

  it('still provides the cached natives to evaluated code', async () => {
    const sessionMock = createMockSession();
    const {executionContext, page} = await getInjectedPage(sessionMock);

    // The page breaks a global after the natives were cached.
    vm.runInContext('window.Promise = function BrokenPromise() {}', page);

    /** @param {ExecutionContext} context */
    const evaluateNatives = context => evaluateInPage(context, sessionMock, page, () => {
      // `__lighthouseNatives` is put into scope by the preamble.
      return [Promise.name, typeof __lighthouseNatives.ElementMatches]; // eslint-disable-line no-undef
    });
    expect(await evaluateNatives(executionContext)).toEqual(['Promise', 'function']);
    // A later user flow step on the same page uses a new execution context.
    const laterStep = new ExecutionContext(sessionMock.asSession());
    expect(await evaluateNatives(laterStep)).toEqual(['Promise', 'function']);
  });

  it('keeps state between evaluations when no natives were cached', async () => {
    // Timespan and snapshot modes don't cache natives on a new document.
    const sessionMock = createMockSession();
    const executionContext = new ExecutionContext(sessionMock.asSession());
    const page = createPage();

    const count = () => {
      const state = /** @type {Record<string, number>} */ (
        /** @type {unknown} */ (__lighthouseState)); // eslint-disable-line no-undef
      state.count = (state.count || 0) + 1;
      return state.count;
    };
    expect(await evaluateInPage(executionContext, sessionMock, page, count)).toEqual(1);
    expect(await evaluateInPage(executionContext, sessionMock, page, count)).toEqual(2);
    /** @type {string[]} */
    const pageGlobals = vm.runInContext('Object.getOwnPropertyNames(window)', page);
    expect(pageGlobals.filter(name => name.startsWith('__'))).toEqual([
      ExecutionContext._pageStateKey,
    ]);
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
