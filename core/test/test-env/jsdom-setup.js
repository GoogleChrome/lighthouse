/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import {JSDOM, VirtualConsole} from 'jsdom';

/**
 * Creates a JSDOM instance with a VirtualConsole that forwards console output
 * and throws on JSDOM errors (e.g. uncaught exceptions in event listeners).
 *
 * @param {ConstructorParameters<typeof JSDOM>[0]=} html
 * @param {ConstructorParameters<typeof JSDOM>[1]=} options
 * @return {JSDOM}
 */
function createJsdom(html, options) {
  const virtualConsole = options?.virtualConsole ?? new VirtualConsole();
  virtualConsole.forwardTo(console, {jsdomErrors: 'none'});
  virtualConsole.on('jsdomError', (err) => {
    throw err;
  });

  return new JSDOM(html, {
    ...options,
    virtualConsole,
  });
}

export {createJsdom};
