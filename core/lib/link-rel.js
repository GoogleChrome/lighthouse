/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Link types are case-insensitive tokens separated by ASCII whitespace.
 * @param {string} rel
 * @return {string[]}
 */
export function getRelTokens(rel) {
  return rel.toLowerCase().split(/[\t\n\f\r ]+/);
}
