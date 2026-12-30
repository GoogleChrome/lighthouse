/**
 * @license
 * Copyright 2021 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import * as jestMock from 'jest-mock';
import * as preact from 'preact';

import {createJsdom} from '../../../core/test/test-env/jsdom-setup.js';

const rootHooks = {
  beforeAll() {
    // @ts-expect-error
    global.React = preact;
  },
  beforeEach() {
    const {window} = createJsdom(undefined, {
      url: 'file:///Users/example/report.html/',
    });
    global.window = window as any;
    global.document = window.document;
    global.location = window.location;
    global.self = global.window;

    // Use JSDOM types as necessary.
    global.Blob = window.Blob;
    global.HTMLElement = window.HTMLElement;
    global.HTMLInputElement = window.HTMLInputElement;
    global.CustomEvent = window.CustomEvent;

    // Functions not implemented in JSDOM.
    window.Element.prototype.scrollIntoView = jestMock.fn();
    global.self.matchMedia = jestMock.fn<any>(() => ({
      matches: false,
      addEventListener: jestMock.fn(),
      removeEventListener: jestMock.fn(),
      addListener: jestMock.fn(),
    }));

    // @ts-expect-error
    global.requestAnimationFrame = fn => fn();
  },
};

export {
  rootHooks,
};
