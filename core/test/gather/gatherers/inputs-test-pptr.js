/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import {Driver} from '../../../gather/driver.js';
import Inputs from '../../../gather/gatherers/inputs.js';
import {createTestState} from '../../scenarios/pptr-test-utils.js';
import {createMockContext} from '../mock-driver.js';

describe('Inputs (real Chrome)', function() {
  // eslint-disable-next-line no-invalid-this
  this.timeout(60_000);

  const state = createTestState();

  state.installSetupAndTeardownHooks();

  /**
   * Returns `preventsPaste` for each input, in document order.
   * @param {string} html
   * @return {Promise<Array<boolean|undefined>>}
   */
  async function gatherPreventsPaste(html) {
    await state.page.setContent(`<!doctype html>${html}`);
    const driver = new Driver(state.page);
    await driver.connect();
    try {
      const context = {...createMockContext().asContext(), driver};
      const {inputs} = await new Inputs().getArtifact(context);
      return inputs.map(input => input.preventsPaste);
    } finally {
      await driver.disconnect();
    }
  }

  describe('preventsPaste', () => {
    it('finds listeners on the input', async () => {
      expect(await gatherPreventsPaste(`
        <input>
        <input onpaste="return false">
        <textarea onpaste="event.preventDefault()"></textarea>`))
        .toEqual([false, true, true]);
    });

    it('finds listeners on an ancestor', async () => {
      expect(await gatherPreventsPaste(`
        <form onpaste="return false"><input type="email"></form>
        <form><input type="email"></form>`))
        .toEqual([true, false]);
    });

    it('finds listeners outside of the shadow tree of the input', async () => {
      expect(await gatherPreventsPaste(`
        <div onpaste="return false">
          <template shadowrootmode="open"><input type="email"></template>
        </div>
        <script>
          // \`setContent\` does not create declarative shadow roots.
          const template = document.querySelector('template');
          template?.parentElement.attachShadow({mode: 'open'}).append(template.content);
        </script>`))
        .toEqual([true]);
    });

    it('ignores inputs that do not take pasted text', async () => {
      expect(await gatherPreventsPaste(`
        <form onpaste="return false">
          <input type="email" readonly>
          <input type="email" disabled>
          <input type="hidden">
          <input type="checkbox">
          <input type="submit">
          <select></select>
        </form>`))
        .toEqual(Array(6).fill(undefined));
    });

    it('ignores one-character inputs', async () => {
      expect(await gatherPreventsPaste(`
        <div onpaste="event.preventDefault(); /* Fills in all boxes. */">
          <input maxlength="1">
          <input maxlength="1">
        </div>`))
        .toEqual([undefined, undefined]);
    });
  });
});
