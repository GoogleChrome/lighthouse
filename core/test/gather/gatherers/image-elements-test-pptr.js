/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import {Driver} from '../../../gather/driver.js';
import ImageElements from '../../../gather/gatherers/image-elements.js';
import {createTestState} from '../../scenarios/pptr-test-utils.js';
import {createMockContext} from '../mock-driver.js';

const IMAGE = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

describe('ImageElements (real Chrome)', function() {
  // eslint-disable-next-line no-invalid-this
  this.timeout(60_000);

  const state = createTestState();

  state.installSetupAndTeardownHooks();

  /**
   * @param {string} html
   * @return {Promise<LH.Artifacts.ImageElement['cssEffectiveRules']>}
   */
  async function gatherCssEffectiveRules(html) {
    await state.page.setContent(`<!doctype html>${html}`);
    const driver = new Driver(state.page);
    await driver.connect();
    try {
      const context = {...createMockContext().asContext(), driver};
      const images = await new ImageElements().getArtifact(context);
      expect(images).toHaveLength(1);
      return images[0].cssEffectiveRules;
    } finally {
      await driver.disconnect();
    }
  }

  it('finds no size if the size only comes from the image file', async () => {
    expect(await gatherCssEffectiveRules(`<img src="${IMAGE}">`))
      .toEqual({width: null, height: null, aspectRatio: null});
    expect(await gatherCssEffectiveRules(`
      <img src="${IMAGE}" style="width: auto; height: auto; aspect-ratio: auto">`))
      .toEqual({width: null, height: null, aspectRatio: null});
  });

  it('finds sizes in inline styles and stylesheets', async () => {
    expect(await gatherCssEffectiveRules(`
      <img src="${IMAGE}" style="width: 200px; height: 100px">`))
      .toEqual({width: '200px', height: '100px', aspectRatio: null});
    expect(await gatherCssEffectiveRules(`
      <style>img {width: 200px; aspect-ratio: 2 / 1}</style>
      <img src="${IMAGE}">`))
      .toEqual({width: '200px', height: null, aspectRatio: '2 / 1'});
  });

  it('finds sizes in HTML attributes', async () => {
    expect(await gatherCssEffectiveRules(`<img src="${IMAGE}" width="200">`))
      .toEqual({width: '200px', height: null, aspectRatio: null});
    expect(await gatherCssEffectiveRules(`<img src="${IMAGE}" width="200" height="100">`))
      .toEqual({width: '200px', height: '100px', aspectRatio: 'auto 200 / 100'});
    expect(await gatherCssEffectiveRules(`
      <picture>
        <source srcset="${IMAGE}" width="200" height="100">
        <img src="${IMAGE}">
      </picture>`))
      .toEqual({width: '200px', height: '100px', aspectRatio: 'auto 200 / 100'});
  });

  it('finds sizes of images that are not displayed', async () => {
    expect(await gatherCssEffectiveRules(`
      <div hidden><img src="${IMAGE}" style="width: 200px; height: 100px"></div>`))
      .toEqual({width: '200px', height: '100px', aspectRatio: null});
  });

  it('keeps percentages', async () => {
    expect(await gatherCssEffectiveRules(`
      <img src="${IMAGE}" style="width: 50%; height: calc(100% - 20px)">`))
      .toEqual({width: '50%', height: expect.stringContaining('%'), aspectRatio: null});
  });

  it('respects !important', async () => {
    expect(await gatherCssEffectiveRules(`
      <style>img {height: auto !important}</style>
      <img src="${IMAGE}" style="width: 200px; height: 100px">`))
      .toEqual({width: '200px', height: null, aspectRatio: null});
    expect(await gatherCssEffectiveRules(`
      <style>
        img {height: 100px !important}
        img#more-specific {height: auto}
      </style>
      <img src="${IMAGE}" id="more-specific" style="width: 200px !important">`))
      .toEqual({width: '200px', height: '100px', aspectRatio: null});
  });

  it('uses the last valid declaration', async () => {
    expect(await gatherCssEffectiveRules(`
      <img src="${IMAGE}" style="width: 200px; height: auto; height: 100px; height: invalid">`))
      .toEqual({width: '200px', height: '100px', aspectRatio: null});
  });

  it('prefers stylesheets to HTML attributes', async () => {
    expect(await gatherCssEffectiveRules(`
      <style>img {height: auto}</style>
      <img src="${IMAGE}" height="100" style="width: 200px">`))
      .toEqual({width: '200px', height: null, aspectRatio: null});
  });

  it('resolves custom properties and logical properties', async () => {
    expect(await gatherCssEffectiveRules(`
      <style>img {--height: auto; width: 200px; height: var(--height)}</style>
      <img src="${IMAGE}">`))
      .toEqual({width: '200px', height: null, aspectRatio: null});
    expect(await gatherCssEffectiveRules(`
      <img src="${IMAGE}" style="inline-size: 200px; block-size: 100px">`))
      .toEqual({width: '200px', height: '100px', aspectRatio: null});
  });

  it('does not collect sizes for CSS images', async () => {
    expect(await gatherCssEffectiveRules(`
      <div style="width: 200px; height: 100px; background-image: url(${IMAGE})"></div>`))
      .toBeUndefined();
  });
});
