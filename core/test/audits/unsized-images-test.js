/**
 * @license
 * Copyright 2020 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import UnsizedImagesAudit from '../../audits/unsized-images.js';

function generateImage(props, src = 'https://google.com/logo.png', isCss = false,
  isInShadowDOM = false, computedStyles = {position: 'static'}, node = {boundingRect: {}}) {
  const image = {src, isCss, isInShadowDOM, computedStyles, node};
  Object.assign(image, props);
  return image;
}

describe('Sized images audit', () => {
  function runAudit(props) {
    const result = UnsizedImagesAudit.audit({
      ImageElements: [
        generateImage(props),
      ],
    });
    return result;
  }

  it('passes when an image is a css image', async () => {
    const result = await runAudit({
      isCss: true,
      attributeWidth: '',
      attributeHeight: '',
      cssEffectiveRules: {
        width: null,
        height: null,
      },
    });
    expect(result.score).toEqual(1);
    expect(result.metricSavings).toEqual({CLS: 0});
  });

  it('passes when an image is a shadowroot image', async () => {
    const result = await runAudit({
      isInShadowDOM: true,
      attributeWidth: '',
      attributeHeight: '',
      cssEffectiveRules: {
        width: null,
        height: null,
      },
    });
    expect(result.score).toEqual(1);
    expect(result.metricSavings).toEqual({CLS: 0});
  });

  it('passes when an image has absolute css position', async () => {
    const result = await runAudit({
      computedStyles: {position: 'absolute'},
      attributeWidth: '',
      attributeHeight: '',
      cssEffectiveRules: {
        width: null,
        height: null,
      },
    });
    expect(result.score).toEqual(1);
    expect(result.metricSavings).toEqual({CLS: 0});
  });

  it('passes when an image has fixed css position', async () => {
    const result = await runAudit({
      computedStyles: {position: 'fixed'},
      attributeWidth: '',
      attributeHeight: '',
      cssEffectiveRules: {
        width: null,
        height: null,
      },
    });
    expect(result.score).toEqual(1);
    expect(result.metricSavings).toEqual({CLS: 0});
  });

  it('passes when an image is a non-network SVG data url base64', async () => {
    const result = await runAudit({
      attributeWidth: '',
      attributeHeight: '',
      cssEffectiveRules: {
        width: null,
        height: null,
      },
      src: 'data:image/svg+xml;base64,foo',
    });
    expect(result.score).toEqual(1);
    expect(result.metricSavings).toEqual({CLS: 0});
  });

  it('passes when an image is a non-network SVG data url with encoded characters', async () => {
    const result = await runAudit({
      attributeWidth: '',
      attributeHeight: '',
      cssEffectiveRules: {
        width: null,
        height: null,
      },
      src: 'data:image/svg+xml,%3csvg%20xmlns=%27http://www.w3.org/2000/svg%27%20version=%271.1%27%20width=%27200%27%20height=%27200%27/%3e',
    });
    expect(result.score).toEqual(1);
    expect(result.metricSavings).toEqual({CLS: 0});
  });

  it('passes when an image is a non-network SVG data url with an uppercase mime type', async () => {
    const result = await runAudit({
      attributeWidth: '',
      attributeHeight: '',
      cssEffectiveRules: {
        width: null,
        height: null,
      },
      src: 'data:IMAGE/SVG+XML;base64,foo',
    });
    expect(result.score).toEqual(1);
    expect(result.metricSavings).toEqual({CLS: 0});
  });

  describe('has empty width', () => {
    it('fails when an image only has css height', async () => {
      const result = await runAudit({
        attributeWidth: '',
        attributeHeight: '',
        cssEffectiveRules: {
          width: null,
          height: '100',
        },
      });
      expect(result.score).toEqual(0);
      expect(result.metricSavings).toEqual({CLS: 0});
    });

    it('fails a network svg', async () => {
      const result = await runAudit({
        attributeWidth: '',
        attributeHeight: '100',
        cssEffectiveRules: {
          width: null,
          height: '100',
        },
      });
      expect(result.score).toEqual(0);
      expect(result.metricSavings).toEqual({CLS: 0});
    });
  });

  describe('has empty height', () => {
    it('fails when an image only has css width', async () => {
      const result = await runAudit({
        attributeWidth: '',
        attributeHeight: '',
        cssEffectiveRules: {
          width: '100',
          height: null,
        },
      });
      expect(result.score).toEqual(0);
      expect(result.metricSavings).toEqual({CLS: 0});
    });
  });

  it('fails when an image has empty width and height', async () => {
    const result = await runAudit({
      attributeWidth: '',
      attributeHeight: '',
      cssEffectiveRules: {
        width: null,
        height: null,
      },
    });
    expect(result.score).toEqual(0);
    expect(result.metricSavings).toEqual({CLS: 0});
  });

  describe('has explicit width and height', () => {
    it('passes when an image has css width and css height', async () => {
      const result = await runAudit({
        attributeWidth: '',
        attributeHeight: '',
        cssEffectiveRules: {
          width: '100',
          height: '100',
        },
      });
      expect(result.score).toEqual(1);
      expect(result.metricSavings).toEqual({CLS: 0});
    });

    it('passes when an image has css width/height of zero', async () => {
      const result = await runAudit({
        attributeWidth: '0',
        attributeHeight: '0',
        cssEffectiveRules: {
          width: '0px',
          height: '0px',
        },
        node: {
          boundingRect: {
            width: 0,
            height: 0,
          },
        },
      });
      expect(result.score).toEqual(1);
      expect(result.metricSavings).toEqual({CLS: 0});
    });

    it('passes when an image is unsized, but its parent is not displayed', async () => {
      const result = await runAudit({
        attributeWidth: '',
        attributeHeight: '',
        cssEffectiveRules: {
          width: null,
          height: null,
        },
        node: {
          boundingRect: {
            width: 0,
            height: 0,
          },
        },
      });
      expect(result.score).toEqual(1);
      expect(result.metricSavings).toEqual({CLS: 0});
    });
  });

  describe('has invalid or non-explicit width', () => {
    it('fails when an image has percentage css height', async () => {
      const result = await runAudit({
        attributeWidth: '',
        attributeHeight: '',
        cssEffectiveRules: {
          width: '100px',
          height: '100%',
        },
      });
      expect(result.score).toEqual(0);
      expect(result.metricSavings).toEqual({CLS: 0});
    });

    it('fails when an image has percentage in css height math function', async () => {
      for (const height of ['calc(100% - 20px)', 'min(100%, 300px)']) {
        const result = await runAudit({
          attributeWidth: '',
          attributeHeight: '',
          cssEffectiveRules: {
            width: '100px',
            height,
          },
        });
        expect(result.score).toEqual(0);
        expect(result.metricSavings).toEqual({CLS: 0});
      }
    });

    it('fails when an image has percentage css height and explicit aspect-ratio', async () => {
      const result = await runAudit({
        attributeWidth: '',
        attributeHeight: '',
        cssEffectiveRules: {
          width: null,
          height: '100%',
          aspectRatio: '16 / 9',
        },
      });
      expect(result.score).toEqual(0);
      expect(result.metricSavings).toEqual({CLS: 0});
    });

    it('passes when an image has percentage css width and explicit aspect-ratio', async () => {
      const result = await runAudit({
        attributeWidth: '',
        attributeHeight: '',
        cssEffectiveRules: {
          width: '100%',
          height: null,
          aspectRatio: '16 / 9',
        },
      });
      expect(result.score).toEqual(1);
      expect(result.metricSavings).toEqual({CLS: 0});
    });

    it('fails when an image has non-explicit css width', async () => {
      const result = await runAudit({
        attributeWidth: '',
        attributeHeight: '',
        cssEffectiveRules: {
          width: 'auto',
          height: '100',
        },
      });
      expect(result.score).toEqual(0);
      expect(result.metricSavings).toEqual({CLS: 0});
    });

    it('fails when an image has non-explicit css height', async () => {
      const result = await runAudit({
        attributeWidth: '',
        attributeHeight: '',
        cssEffectiveRules: {
          width: '100',
          height: 'auto',
        },
      });
      expect(result.score).toEqual(0);
      expect(result.metricSavings).toEqual({CLS: 0});
    });

    it('fails when css overrides html width attribute to auto', async () => {
      const result = await runAudit({
        attributeWidth: '100',
        attributeHeight: '',
        cssEffectiveRules: {
          width: null,
          height: '100px',
          aspectRatio: null,
        },
      });
      expect(result.score).toEqual(0);
      expect(result.metricSavings).toEqual({CLS: 0});
    });

    it('fails when css overrides html height attribute to auto', async () => {
      const result = await runAudit({
        attributeWidth: '',
        attributeHeight: '100',
        cssEffectiveRules: {
          width: '100px',
          height: null,
          aspectRatio: null,
        },
      });
      expect(result.score).toEqual(0);
      expect(result.metricSavings).toEqual({CLS: 0});
    });

    it('fails when css overrides html width and height attributes to auto', async () => {
      const result = await runAudit({
        attributeWidth: '100',
        attributeHeight: '100',
        cssEffectiveRules: {
          width: null,
          height: null,
          aspectRatio: 'auto 100 / 100',
        },
      });
      expect(result.score).toEqual(0);
      expect(result.metricSavings).toEqual({CLS: 0});
    });

    it('passes when css overrides one html attribute to auto but synthesized aspect-ratio remains',
    async () => {
      const result = await runAudit({
        attributeWidth: '100',
        attributeHeight: '100',
        cssEffectiveRules: {
          width: '100px',
          height: null,
          aspectRatio: 'auto 100 / 100',
        },
      });
      expect(result.score).toEqual(1);
      expect(result.metricSavings).toEqual({CLS: 0});
    });
  });

  describe('has defined aspect-ratio', () => {
    it('fails when an image only has explicit CSS aspect-ratio', async () => {
      const result = await runAudit({
        attributeWidth: '',
        attributeHeight: '',
        cssEffectiveRules: {
          width: null,
          height: null,
          aspectRatio: '1 / 1',
        },
      });
      expect(result.score).toEqual(0);
      expect(result.metricSavings).toEqual({CLS: 0});
    });

    it('fails when an image only has non-explicit CSS aspect-ratio', async () => {
      const result = await runAudit({
        attributeWidth: '100',
        attributeHeight: '',
        cssEffectiveRules: {
          width: '100px',
          height: null,
          aspectRatio: 'auto',
        },
      });
      expect(result.score).toEqual(0);
      expect(result.metricSavings).toEqual({CLS: 0});
    });

    it('passes when CSS aspect-ratio and width are explicit', async () => {
      const result = await runAudit({
        attributeWidth: '',
        attributeHeight: '',
        cssEffectiveRules: {
          width: '100',
          height: null,
          aspectRatio: '1 / 1',
        },
      });
      expect(result.score).toEqual(1);
      expect(result.metricSavings).toEqual({CLS: 0});
    });

    it('passes when CSS aspect-ratio and height are explicit', async () => {
      const result = await runAudit({
        attributeWidth: '',
        attributeHeight: '',
        cssEffectiveRules: {
          width: null,
          height: '100px',
          aspectRatio: '1 / 1',
        },
      });
      expect(result.score).toEqual(1);
      expect(result.metricSavings).toEqual({CLS: 0});
    });
  });

  it('is applicable and passing when there are no images', async () => {
    const result = await UnsizedImagesAudit.audit({
      ImageElements: [],
    });
    expect(result.notApplicable).toBeUndefined();
    expect(result.score).toEqual(1);
    expect(result.metricSavings).toEqual({CLS: 0});
  });

  it('can return multiple unsized images', async () => {
    const result = await UnsizedImagesAudit.audit({
      ImageElements: [
        generateImage(
          {
            attributeWidth: '',
            attributeHeight: '',
            cssEffectiveRules: {
              width: null,
              height: null,
            },
          },
          'image1.png'
        ),
        generateImage(
          {
            attributeWidth: '100',
            attributeHeight: '150',
            cssEffectiveRules: {
              width: '100px',
              height: '150px',
            },
          },
          'image2.png'
        ),
        generateImage(
          {
            attributeWidth: '',
            attributeHeight: '',
            cssEffectiveRules: {
              width: null,
              height: null,
            },
          },
          'image3.png'
        ),
      ],
    });
    expect(result.score).toEqual(0);
    expect(result.metricSavings).toEqual({CLS: 0});
    expect(result.details.items).toHaveLength(2);
    const srcs = result.details.items.map(item => item.url);
    expect(srcs).toEqual(['image1.png', 'image3.png']);
  });

  describe('doesn\'t have enough data', () => {
    // https://github.com/GoogleChrome/lighthouse/pull/12065#discussion_r573090652
    it('passes because we didnt gather the data we need to be conclusive', async () => {
      const result = await runAudit({
        attributeWidth: '',
        attributeHeight: '',
        cssEffectiveRules: undefined,
      });
      expect(result.details.items.length).toEqual(0);
      expect(result.score).toEqual(1);
      expect(result.metricSavings).toEqual({CLS: 0});
    });
  });
});

describe('CSS property sized check', () => {
  it('fails if it was never defined', () => {
    expect(UnsizedImagesAudit.isCssPropExplicitlySet(undefined)).toEqual(false);
  });

  it('fails if it is empty', () => {
    expect(UnsizedImagesAudit.isCssPropExplicitlySet('')).toEqual(false);
  });

  it('fails if it is not explicit', () => {
    expect(UnsizedImagesAudit.isCssPropExplicitlySet('auto')).toEqual(false);
    expect(UnsizedImagesAudit.isCssPropExplicitlySet('inherit')).toEqual(false);
    expect(UnsizedImagesAudit.isCssPropExplicitlySet('unset')).toEqual(false);
    expect(UnsizedImagesAudit.isCssPropExplicitlySet('initial')).toEqual(false);
  });

  it('passes if it is defined and explicit', () => {
    expect(UnsizedImagesAudit.isCssPropExplicitlySet('200')).toEqual(true);
    expect(UnsizedImagesAudit.isCssPropExplicitlySet('300.5')).toEqual(true);
    expect(UnsizedImagesAudit.isCssPropExplicitlySet('150px')).toEqual(true);
    expect(UnsizedImagesAudit.isCssPropExplicitlySet('80%')).toEqual(true);
    expect(UnsizedImagesAudit.isCssPropExplicitlySet('5cm')).toEqual(true);
    expect(UnsizedImagesAudit.isCssPropExplicitlySet('20rem')).toEqual(true);
    expect(UnsizedImagesAudit.isCssPropExplicitlySet('7vw')).toEqual(true);
    expect(UnsizedImagesAudit.isCssPropExplicitlySet('-20')).toEqual(true);
    expect(UnsizedImagesAudit.isCssPropExplicitlySet('0')).toEqual(true);
    expect(UnsizedImagesAudit.isCssPropExplicitlySet('three')).toEqual(true);
    expect(UnsizedImagesAudit.isCssPropExplicitlySet('-20')).toEqual(true);
  });
});
