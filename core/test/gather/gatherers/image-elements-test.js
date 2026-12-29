/**
 * @license
 * Copyright 2021 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import * as jestMock from 'jest-mock';

import ImageElements from '../../../gather/gatherers/image-elements.js';
import log from '../../../lib/lighthouse-logger.js';
import {LighthouseError} from '../../../lib/lh-error.js';
import {createMockContext, createMockDriver} from '../mock-driver.js';
import {fnAny, readJson, timers} from '../../test-utils.js';

const devtoolsLog = readJson('../../fixtures/artifacts/paul/devtoolslog.json', import.meta);

/**
 * @param {Partial<LH.Artifacts.ImageElement>=} partial
 * @return {LH.Artifacts.ImageElement}
 */
function mockElement(partial = {}) {
  return {
    src: 'https://www.paulirish.com/avatar150.jpg',
    srcset: '',
    displayedWidth: 200,
    displayedHeight: 200,
    clientRect: {
      top: 50,
      bottom: 250,
      left: 50,
      right: 250,
    },
    attributeWidth: '',
    attributeHeight: '',
    naturalDimensions: undefined,
    cssEffectiveRules: undefined,
    computedStyles: {position: 'static', objectFit: '', imageRendering: ''},
    isCss: false,
    isPicture: false,
    isInShadowDOM: false,
    node: {
      lhId: '__nodeid__',
      devtoolsNodePath: '1,HTML,1,BODY,1,DIV,1,IMG',
      selector: 'body > div > img',
      nodeLabel: 'img',
      snippet: '<img src="https://www.paulirish.com/avatar150.jpg">',
      boundingRect: {
        top: 50,
        bottom: 250,
        left: 50,
        right: 250,
        width: 200,
        height: 200,
      },
    },
    ...partial,
  };
}

function makeImageElements() {
  const gatherer = new ImageElements();
  jestMock.spyOn(gatherer, 'collectExtraDetails');
  jestMock.spyOn(gatherer, 'fetchElementsWithSizeInformation');
  return gatherer;
}

describe('ImageElements', () => {
  describe('.fetchElementsWithSizeInformation', () => {
    before(() => timers.useFakeTimers());
    after(() => timers.dispose());

    const originalImage = globalThis.Image;
    let gatherer = makeImageElements();
    let driver = createMockDriver();
    beforeEach(() => {
      gatherer = makeImageElements();
      driver = createMockDriver();
    });
    afterEach(() => {
      if (originalImage === undefined) {
        // @ts-expect-error - restoring undefined browser Image global in Node
        delete globalThis.Image;
      } else {
        globalThis.Image = originalImage;
      }
    });

    it('deduplicates URLs, skips empty src, and handles partial failures in one batch',
      async () => {
        const elA1 = mockElement({src: 'https://example.com/a.png'});
        const elA2 = mockElement({src: 'https://example.com/a.png'});
        const elB = mockElement({src: 'https://example.com/broken.png'});
        const elEmpty = mockElement({src: ''});

        driver._executionContext.evaluate.mockResolvedValue([
          {naturalWidth: 400, naturalHeight: 300},
          null,
        ]);

        const skipped = await gatherer.fetchElementsWithSizeInformation(
          driver.asDriver(),
          [elA1, elA2, elB, elEmpty]
        );

        expect(skipped).toEqual([]);
        expect(driver.defaultSession.setNextProtocolTimeout).toHaveBeenCalledWith(2500);
        expect(driver._executionContext.evaluate).toHaveBeenCalledTimes(1);
        expect(driver._executionContext.evaluate.mock.calls[0][1]).toEqual({
          args: [['https://example.com/a.png', 'https://example.com/broken.png'], 250],
          useIsolation: true,
        });
        expect(elA1.naturalDimensions).toEqual({width: 400, height: 300});
        expect(elA2.naturalDimensions).toEqual({width: 400, height: 300});
        expect(elB.naturalDimensions).toBeUndefined();
        expect(elEmpty.naturalDimensions).toBeUndefined();
      }
    );

    it('clamps protocol timeout with headroom and skips batches when <250ms remain', async () => {
      driver._executionContext.evaluate.mockResolvedValue([{naturalWidth: 10, naturalHeight: 10}]);

      const skipped1 = await gatherer.fetchElementsWithSizeInformation(
        driver.asDriver(),
        [mockElement({src: 'https://example.com/a.png'})],
        {deadline: Date.now() + 1800}
      );
      expect(skipped1).toEqual([]);
      expect(driver.defaultSession.setNextProtocolTimeout).toHaveBeenLastCalledWith(1800);

      const skipped2 = await gatherer.fetchElementsWithSizeInformation(
        driver.asDriver(),
        [mockElement({src: 'https://example.com/b.png'})],
        {deadline: Date.now() + 900}
      );
      expect(skipped2).toEqual([]);
      expect(driver.defaultSession.setNextProtocolTimeout).toHaveBeenLastCalledWith(1250);

      const skippedEl = mockElement({src: 'https://example.com/c.png'});
      const skipped3 = await gatherer.fetchElementsWithSizeInformation(
        driver.asDriver(),
        [skippedEl],
        {deadline: Date.now() + 100}
      );
      expect(skipped3).toEqual([skippedEl]);
      expect(skippedEl.naturalDimensions).toBeUndefined();
      expect(driver._executionContext.evaluate).toHaveBeenCalledTimes(2);
      expect(driver.defaultSession.setNextProtocolTimeout).toHaveBeenCalledTimes(2);
    });

    it('handles non-fatal evaluation errors cleanly', async () => {
      const element = mockElement({src: 'https://example.com/err.png'});
      driver._executionContext.evaluate.mockRejectedValue(new Error('protocol error'));

      const returnPromise = gatherer.fetchElementsWithSizeInformation(
        driver.asDriver(),
        [element]
      );

      await expect(returnPromise).resolves.toEqual([]);
      expect(element.naturalDimensions).toBeUndefined();
    });

    it('rethrows TARGET_CRASHED errors without issuing further batches', async () => {
      const elements = Array.from({length: 20}, (_, i) =>
        mockElement({src: `https://example.com/crash-${i}.png`})
      );
      const crashErr = new LighthouseError(LighthouseError.errors.TARGET_CRASHED);
      driver._executionContext.evaluate.mockRejectedValue(crashErr);

      await expect(
        gatherer.fetchElementsWithSizeInformation(driver.asDriver(), elements)
      ).rejects.toThrow(crashErr);
      expect(driver._executionContext.evaluate).toHaveBeenCalledTimes(1);
    });

    it('batches >16 unique URLs and stops when deadline is exceeded', async () => {
      const elements = Array.from({length: 20}, (_, i) =>
        mockElement({src: `https://example.com/img-${i}.png`})
      );
      const deadline = Date.now() + 5000;
      driver._executionContext.evaluate.mockImplementation(async (_fn, {args: [urls]}) => {
        timers.advanceTimersByTime(5000);
        return urls.map(() => ({naturalWidth: 100, naturalHeight: 50}));
      });

      const skipped = await gatherer.fetchElementsWithSizeInformation(
        driver.asDriver(),
        elements,
        {deadline}
      );

      expect(driver._executionContext.evaluate).toHaveBeenCalledTimes(1);
      expect(driver._executionContext.evaluate.mock.calls[0][1].args[0]).toHaveLength(16);
      expect(elements[0].naturalDimensions).toEqual({width: 100, height: 50});
      expect(elements[15].naturalDimensions).toEqual({width: 100, height: 50});
      expect(elements[16].naturalDimensions).toBeUndefined();
      expect(skipped).toEqual(elements.slice(16));
    });

    it('resolves load, error, and per-image timeout independently in determineNaturalSizes',
      async () => {
        driver._executionContext.evaluate.mockResolvedValue([]);
        await gatherer.fetchElementsWithSizeInformation(driver.asDriver(), [
          mockElement({src: 'https://example.com/ok.png'}),
        ]);
        const determineNaturalSizes = driver._executionContext.evaluate.mock.calls[0][0];

        /** @type {Array<{listeners: Map<string, Set<Function>>, removedSrc: boolean, src: string, naturalWidth: number, naturalHeight: number}>} */
        const createdImages = [];
        class FakeImage {
          constructor() {
            this.listeners = new Map([['load', new Set()], ['error', new Set()]]);
            this.removedSrc = false;
            this.naturalWidth = 0;
            this.naturalHeight = 0;
            this._src = '';
            createdImages.push(this);
          }
          /** @param {string} type @param {Function} fn */
          addEventListener(type, fn) {
            this.listeners.get(type)?.add(fn);
          }
          /** @param {string} type @param {Function} fn */
          removeEventListener(type, fn) {
            this.listeners.get(type)?.delete(fn);
          }
          /** @param {string} attr */
          removeAttribute(attr) {
            if (attr === 'src') this.removedSrc = true;
          }
          /** @param {string} value */
          set src(value) {
            this._src = value;
            if (value.endsWith('ok.png')) {
              this.naturalWidth = 640;
              this.naturalHeight = 480;
              queueMicrotask(() => {
                for (const fn of this.listeners.get('load') || []) fn();
              });
            } else if (value.endsWith('bad.png')) {
              queueMicrotask(() => {
                for (const fn of this.listeners.get('error') || []) fn();
              });
            }
          }
          get src() {
            return this._src;
          }
        }

        // @ts-expect-error - stubbing browser Image global for unit test
        globalThis.Image = FakeImage;
        const resultPromise = determineNaturalSizes([
          'https://example.com/ok.png',
          'https://example.com/bad.png',
          'https://example.com/slow.png',
        ], 250);

        await Promise.resolve();
        timers.advanceTimersByTime(250);
        const results = await resultPromise;

        expect(results).toEqual([
          {naturalWidth: 640, naturalHeight: 480},
          null,
          null,
        ]);
        // Only timed-out image clears src attribute to abort fetch; load/error do not.
        expect(createdImages[0].removedSrc).toBe(false);
        expect(createdImages[1].removedSrc).toBe(false);
        expect(createdImages[2].removedSrc).toBe(true);
        expect(createdImages[2].listeners.get('load')?.size).toBe(0);
        expect(createdImages[2].listeners.get('error')?.size).toBe(0);
      }
    );
  });

  describe('.collectExtraDetails', () => {
    let gatherer = makeImageElements();
    let driver = createMockDriver().asDriver();

    beforeEach(() => {
      driver = createMockDriver().asDriver();
      gatherer = makeImageElements();
      gatherer.fetchElementsWithSizeInformation = fnAny().mockResolvedValue([]);
    });

    it('logs a warning when elements are skipped due to the time budget', async () => {
      const elements = Array.from({length: 40}, (_, i) =>
        mockElement({src: `https://example.com/${i}.png`, isCss: true})
      );
      gatherer.fetchElementsWithSizeInformation = fnAny().mockResolvedValue(elements.slice(32));

      /** @type {Array<unknown>} */
      const warnings = [];
      /** @param {unknown} evt */
      const saveWarning = evt => warnings.push(evt);
      log.events.on('warning', saveWarning);
      try {
        await gatherer.collectExtraDetails(driver, elements);
      } finally {
        log.events.off('warning', saveWarning);
      }

      expect(gatherer.fetchElementsWithSizeInformation).toHaveBeenCalledTimes(1);
      expect(gatherer.fetchElementsWithSizeInformation).toHaveBeenCalledWith(
        driver, elements, {deadline: expect.any(Number)}
      );
      expect(warnings).toEqual([
        ['ImageElements', 'Reached gathering budget of 5s. Skipped extra details for 8/40'],
      ]);
    });

    it('deduplicates URLs across all elements before batching', async () => {
      const mockDriver = createMockDriver();
      const realGatherer = makeImageElements();
      mockDriver._executionContext.evaluate.mockResolvedValue([
        {naturalWidth: 320, naturalHeight: 240},
        null,
      ]);

      const el1 = mockElement({src: 'https://example.com/ok.png', isCss: true});
      const el2 = mockElement({src: 'https://example.com/broken.png', isCss: true});
      const el3 = mockElement({src: 'https://example.com/ok.png', isCss: true});
      const el4 = mockElement({src: 'https://example.com/broken.png', isCss: true});

      await realGatherer.collectExtraDetails(mockDriver.asDriver(), [el1, el2, el3, el4]);

      expect(mockDriver._executionContext.evaluate).toHaveBeenCalledTimes(1);
      expect(mockDriver._executionContext.evaluate.mock.calls[0][1].args[0])
        .toEqual(['https://example.com/ok.png', 'https://example.com/broken.png']);
      expect(el1.naturalDimensions).toEqual({width: 320, height: 240});
      expect(el2.naturalDimensions).toBeUndefined();
      expect(el3.naturalDimensions).toEqual({width: 320, height: 240});
      expect(el4.naturalDimensions).toBeUndefined();
    });

    it('fetch size information for image with picture, css, or srcset with non-empty src',
      async () => {
        const elements = [
          mockElement({src: 'https://example.com/a.png', isPicture: false, isCss: false, srcset: 'src'}),
          mockElement({src: 'https://example.com/b.png', isPicture: true, isCss: false, srcset: ''}),
          mockElement({src: 'https://example.com/c.png', isPicture: false, isCss: true, srcset: ''}),
          mockElement({src: 'https://example.com/d.png', isPicture: false, isCss: false, srcset: ''}),
          mockElement({src: '', isPicture: false, isCss: false, srcset: 'lazy.png 2x'}),
        ];

        await gatherer.collectExtraDetails(driver, elements);

        expect(gatherer.fetchElementsWithSizeInformation).toHaveBeenCalledTimes(1);
        expect(gatherer.fetchElementsWithSizeInformation).toHaveBeenCalledWith(
          driver,
          [elements[0], elements[1], elements[2]],
          {deadline: expect.any(Number)}
        );
      }
    );
  });

  it('works on real artifacts', async () => {
    const gatherer = new ImageElements();
    const mockContext = createMockContext();
    const elements = [
      mockElement({cssEffectiveRules: {width: '200px', height: '200px', aspectRatio: null}}),
      mockElement({isCss: true, src: ''}),
      mockElement({isInShadowDOM: true}),
    ];
    mockContext.driver._executionContext.evaluate.mockReturnValue(elements);

    const artifact = await gatherer.getArtifact({
      ...mockContext.asContext(),
      dependencies: {DevtoolsLog: devtoolsLog},
    });

    expect(mockContext.driver.defaultSession.sendCommand).not.toHaveBeenCalled();
    expect(artifact).toEqual(elements);
  });
});
