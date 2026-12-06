/**
 * @license
 * Copyright 2018 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

declare global {
  var isDevtools: boolean | undefined;
  var isLightrider: boolean | undefined;

  // Not real globals: the execution context's evaluation preamble puts these into scope for
  // page functions. See `ExecutionContext._cachedNativesPreamble`.

  /** Everything Lighthouse keeps in the page, stored under a random, non-enumerable global. */
  var __lighthouseState: {
    /** Cached by `executionContext.cacheNativesOnNewDocument`. */
    natives?: typeof __lighthouseNatives;
    /** Used by FullPageScreenshot gatherer. */
    nodes?: Map<Element, string>;
    executionContextId?: number;
  };

  /** Cached native functions/objects for use in case the page overwrites them. */
  var __lighthouseNatives: {
    Promise?: PromiseConstructor;
    URL?: typeof URL;
    performance?: Performance;
    fetch?: typeof fetch;
    Map?: MapConstructor;
    ElementMatches?: Element['matches'];
    HTMLElementBoundingClientRect?: HTMLElement['getBoundingClientRect'];
  };

  // Some functions defined in node are stringified and run in the browser.
  // Ensure those functions are working with the correct browser environment.
  interface Window {
    /** Used for monitoring long tasks in the test page. */
    ____lastLongTask?: number;

    /** Injected into the page when the `--debug` flag is used. */
    continueLighthouseRun(): void;
  }
}

export {};
