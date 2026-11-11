/**
 * @license
 * Copyright 2019 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Refer to driver-test.js and source-maps-test.js for intended usage.
 */

import {fnAny} from '../test-utils.js';

/**
 * @template {keyof LH.CrdpCommands} C
 * @typedef {((...args: LH.CrdpCommands[C]['paramsType']) => MockResponse<C>) | LH.Util.RecursivePartial<LH.CrdpCommands[C]['returnType']> | (LH.CrdpCommands[C]['returnType'] extends void ? Record<string, never> : never) | Promise<Error>} MockResponse
 */

/**
 * @template {keyof LH.CrdpEvents} E
 * @typedef {LH.Util.RecursivePartial<LH.CrdpEvents[E][0]>} MockEvent
 */

/**
 * @template {keyof LH.CrdpCommands} [C=keyof LH.CrdpCommands]
 * @typedef {{command: C|any, sessionId?: string, response?: MockResponse<C>, delay?: number}} MockSendCommandEntry
 */

/**
 * @template {keyof LH.CrdpEvents} [E=keyof LH.CrdpEvents]
 * @typedef {{event: E|any, response?: MockEvent<E>}} MockEventEntry
 */

/**
 * Creates a jest mock function whose implementation consumes mocked protocol responses matching the
 * requested command in the order they were mocked.
 *
 * It is decorated with two methods:
 *    - `mockResponse` which pushes protocol message responses for consumption
 *    - `findInvocation` which asserts that `sendCommand` was invoked with the given command and
 *      returns the protocol message argument.
 *
 * To mock an error response, use `send.mockResponse('Command', () => Promise.reject(error))`.
 */
function createMockSendCommandFn() {
  /**
   * Typescript fails to equate template type `C` here with `C` when pushing to this array.
   * Instead of sprinkling a couple ts-ignores, make `command` be any, but leave `C` for just
   * documentation purposes. This is an internal type, so it doesn't matter much.
   * @type {Array<MockSendCommandEntry>}
   */
  const mockResponses = [];
  /** @type {Set<string>} */
  const enabledDomains = new Set();
  const mockFnImpl = fnAny().mockImplementation(
    /**
     * @template {keyof LH.CrdpCommands} C
     * @param {C} command
     * @param {LH.CrdpCommands[C]['paramsType']} args
     */
    async (command, ...args) => {
      const indexOfResponse = mockResponses
        .findIndex(entry => entry.command === command && entry.sessionId === undefined);
      if (indexOfResponse === -1) throw new Error(`${command} unimplemented`);
      const {response, delay} = mockResponses[indexOfResponse];
      mockResponses.splice(indexOfResponse, 1);
      const updateDomainState = () => {
        if (typeof command !== 'string') return;
        if (command.endsWith('.enable')) {
          enabledDomains.add(command.slice(0, -'.enable'.length));
        } else if (command.endsWith('.disable')) {
          enabledDomains.delete(command.slice(0, -'.disable'.length));
        }
      };
      const returnValue = typeof response === 'function' ? response(...args) : response;
      if (delay) {
        return new Promise(resolve => setTimeout(() => resolve(returnValue), delay)).then(val => {
          updateDomainState();
          return val;
        });
      }
      if (returnValue && typeof /** @type {any} */ (returnValue).then === 'function') {
        return /** @type {Promise<any>} */ (returnValue).then(val => {
          updateDomainState();
          return val;
        });
      }
      updateDomainState();
      return returnValue;
    });

  const mockFn = Object.assign(mockFnImpl, {
    /**
     * @param {string} domain
     * @return {boolean}
     */
    isDomainEnabled(domain) {
      return enabledDomains.has(domain);
    },
    clearEnabledDomains() {
      enabledDomains.clear();
    },
    /**
     * @template {keyof LH.CrdpCommands} C
     * @param {C} command
     * @param {MockResponse<C>=} response
     * @param {number=} delay
     */
    mockResponse(command, response, delay) {
      mockResponses.push({command, response, delay});
      return mockFn;
    },
    /**
     * @template {keyof LH.CrdpCommands} C
     * @param {C} command
     * @param {string} sessionId
     * @param {MockResponse<C>=} response
     * @param {number=} delay
     */
    mockResponseToSession(command, sessionId, response, delay) {
      mockResponses.push({command, sessionId, response, delay});
      return mockFn;
    },
    /**
     * @param {keyof LH.CrdpCommands} command
     */
    findInvocation(command) {
      expect(mockFn).toHaveBeenCalledWith(command, expect.anything());
      const call = mockFn.mock.calls.find(call => call[0] === command);
      if (!call) throw new Error(`missing invocation for command: ${command}`);
      return call[1];
    },
    /**
     * @param {keyof LH.CrdpCommands} command
     */
    findAllInvocations(command) {
      return mockFn.mock.calls.filter(
        call => call[0] === command
      ).map(invocation => invocation[1]);
    },
  });

  return mockFn;
}

/**
 * Creates a jest mock function whose implementation invokes `.on`/`.once` listeners after a setTimeout tick.
 * Closely mirrors `createMockSendCommandFn`.
 *
 * It is decorated with two methods:
 *    - `mockEvent` which pushes protocol event payload for consumption
 *    - `findListener` which asserts that `on` was invoked with the given event name and
 *      returns the listener .
 */
function createMockOnceFn() {
  /**
   * @type {Array<MockEventEntry>}
   */
  const mockEvents = [];
  const mockFnImpl = fnAny().mockImplementation((eventName, listener) => {
    const indexOfResponse = mockEvents.findIndex(entry => entry.event === eventName);
    if (indexOfResponse === -1) return;
    const {response} = mockEvents[indexOfResponse];
    mockEvents.splice(indexOfResponse, 1);
    // Wait a tick because real events never fire immediately
    setTimeout(() => listener(response), 0);
  });

  const mockFn = Object.assign(mockFnImpl, {
    /**
     * @template {keyof LH.CrdpEvents} E
     * @param {E} event
     * @param {MockEvent<E>} response
     */
    mockEvent(event, response) {
      mockEvents.push({event, response});
      return mockFn;
    },
    /**
     * @param {keyof LH.CrdpEvents} event
     */
    findListener(event) {
      expect(mockFn).toHaveBeenCalledWith(event, expect.anything());
      const call = mockFn.mock.calls.find(call => call[0] === event);
      if (!call) throw new Error(`missing listener for event: ${event}`);
      return call[1];
    },
    /**
     * @param {keyof LH.CrdpEvents} event
     */
    getListeners(event) {
      return mockFn.mock.calls.filter(call => call[0] === event).map(call => call[1]);
    },
  });

  return mockFn;
}

/**
 * Very much like `createMockOnceFn`, but will fire all the events (not just one for every call).
 * So it's good for .on w/ many events.
 */
function createMockOnFn() {
  /**
   * @type {Array<MockEventEntry>}
   */
  const mockEvents = [];
  const mockFnImpl = fnAny().mockImplementation((eventName, listener) => {
    const events = mockEvents.filter(entry => entry.event === eventName);
    if (!events.length) return;
    for (const event of events) {
      const indexOfEvent = mockEvents.indexOf(event);
      mockEvents.splice(indexOfEvent, 1);
    }
    // Wait a tick because real events never fire immediately
    setTimeout(() => {
      for (const event of events) {
        listener(event.response);
      }
    }, 0);
  });

  const mockFn = Object.assign(mockFnImpl, {
    /**
     * @template {keyof LH.CrdpEvents} E
     * @param {E} event
     * @param {MockEvent<E>} response
     */
    mockEvent(event, response) {
      mockEvents.push({event, response});
      return mockFn;
    },
    /**
     * @param {keyof LH.CrdpEvents} event
     */
    findListener(event) {
      expect(mockFn).toHaveBeenCalledWith(event, expect.anything());
      const call = mockFn.mock.calls.find(call => call[0] === event);
      if (!call) throw new Error(`missing listener for event: ${event}`);
      return call[1];
    },
    /**
     * @param {keyof LH.CrdpEvents} event
     */
    getListeners(event) {
      return mockFn.mock.calls.filter(call => call[0] === event).map(call => call[1]);
    },
  });

  return mockFn;
}

export {
  createMockSendCommandFn,
  createMockOnceFn,
  createMockOnFn,
};
