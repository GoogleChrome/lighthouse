/**
 * @license
 * Copyright 2021 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import * as jestMock from 'jest-mock';

import ImageElements from '../../../gather/gatherers/image-elements.js';
import log from '../../../lib/lighthouse-logger.js';
import {LighthouseError} from '../../../lib/lh-error.js';
import {createMockContext, createMockDriver, createMockSession} from
  '../mock-driver.js';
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
  jestMock.spyOn(gatherer, 'fetchSourceRules');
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

    it('uses natural dimensions from cache without evaluating', async () => {
      const element = mockElement({src: 'https://example.com/cached.png'});
      gatherer._naturalSizeCache.set(element.src, {
        naturalWidth: 300,
        naturalHeight: 150,
      });

      const skipped = await gatherer.fetchElementsWithSizeInformation(driver.asDriver(), [element]);

      expect(skipped).toEqual([]);
      expect(driver._executionContext.evaluate).not.toHaveBeenCalled();
      expect(element.naturalDimensions).toEqual({width: 300, height: 150});
    });

    it('deduplicates URLs, skips empty src, and handles partial failures in one batch',
      async () => {
        const elA1 = mockElement({src: 'https://example.com/a.png'});
        const elA2 = mockElement({src: 'https://example.com/a.png'});
        const elB = mockElement({src: 'https://example.com/broken.png'});
        const elEmpty = mockElement({src: ''});
        const elCached = mockElement({src: 'https://example.com/cached.png'});
        gatherer._naturalSizeCache.set(elCached.src, {naturalWidth: 50, naturalHeight: 60});

        driver._executionContext.evaluate.mockResolvedValue([
          {naturalWidth: 400, naturalHeight: 300},
          null,
        ]);

        const skipped = await gatherer.fetchElementsWithSizeInformation(
          driver.asDriver(),
          [elA1, elA2, elB, elEmpty, elCached]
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
        expect(elCached.naturalDimensions).toEqual({width: 50, height: 60});
        expect(gatherer._naturalSizeCache.get('https://example.com/a.png')).toEqual({
          naturalWidth: 400,
          naturalHeight: 300,
        });
        expect(gatherer._naturalSizeCache.has('https://example.com/broken.png')).toBe(false);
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

    it('skips previously attempted URLs without retrying while still serving cached URLs',
      async () => {
        const attemptedUrls = new Set(['https://example.com/failed.png']);
        gatherer._naturalSizeCache.set('https://example.com/ok.png', {
          naturalWidth: 120,
          naturalHeight: 80,
        });
        attemptedUrls.add('https://example.com/ok.png');

        const elFailed = mockElement({src: 'https://example.com/failed.png'});
        const elOk = mockElement({src: 'https://example.com/ok.png'});

        await gatherer.fetchElementsWithSizeInformation(
          driver.asDriver(),
          [elFailed, elOk],
          {attemptedUrls}
        );

        expect(driver._executionContext.evaluate).not.toHaveBeenCalled();
        expect(elFailed.naturalDimensions).toBeUndefined();
        expect(elOk.naturalDimensions).toEqual({width: 120, height: 80});
      }
    );

    it('handles non-fatal evaluation errors cleanly and marks URLs attempted', async () => {
      const element = mockElement({src: 'https://example.com/err.png'});
      const attemptedUrls = new Set();
      driver._executionContext.evaluate.mockRejectedValue(new Error('protocol error'));

      const returnPromise = gatherer.fetchElementsWithSizeInformation(
        driver.asDriver(),
        [element],
        {attemptedUrls}
      );

      await expect(returnPromise).resolves.toEqual([]);
      expect(element.naturalDimensions).toBeUndefined();
      expect(attemptedUrls.has('https://example.com/err.png')).toBe(true);
    });

    it('leaves attemptedUrls untouched on PROTOCOL_TIMEOUT so URLs can be retried', async () => {
      const element = mockElement({src: 'https://example.com/timed-out.png'});
      const attemptedUrls = new Set();
      const timeoutErr = new LighthouseError(LighthouseError.errors.PROTOCOL_TIMEOUT, {
        protocolMethod: 'Runtime.evaluate',
      });
      driver._executionContext.evaluate.mockRejectedValue(timeoutErr);

      const skipped = await gatherer.fetchElementsWithSizeInformation(
        driver.asDriver(),
        [element],
        {attemptedUrls}
      );

      expect(skipped).toEqual([]);
      expect(element.naturalDimensions).toBeUndefined();
      expect(attemptedUrls.size).toBe(0);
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

    it('batches >16 unique URLs and stops when budget is exceeded', async () => {
      const elements = Array.from({length: 20}, (_, i) =>
        mockElement({src: `https://example.com/img-${i}.png`})
      );
      let budgetExceeded = false;
      driver._executionContext.evaluate.mockImplementation(async (_fn, {args: [urls]}) => {
        budgetExceeded = true;
        return urls.map(() => ({naturalWidth: 100, naturalHeight: 50}));
      });

      const skipped = await gatherer.fetchElementsWithSizeInformation(
        driver.asDriver(),
        elements,
        {isBudgetExceeded: () => budgetExceeded}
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

  describe('.fetchSourceRules', () => {
    before(() => timers.useFakeTimers());
    after(() => timers.dispose());

    let gatherer = makeImageElements();
    let session = createMockSession();

    beforeEach(() => {
      gatherer = makeImageElements();
      session = createMockSession();
    });

    it('handles no node found error', async () => {
      session.sendCommand.mockImplementationOnce(() => {
        throw Error('No node found');
      });

      const returnPromise = gatherer.fetchSourceRules(
        session.asSession(),
        '1,HTML,1,BODY,1,IMG',
        mockElement()
      );
      await expect(returnPromise).resolves.not.toThrow();
    });

    it('gets sizes from inline style', async () => {
      session.sendCommand
        .mockResponse('DOM.pushNodeByPathToFrontend', {nodeId: 1})
        .mockResponse('CSS.getMatchedStylesForNode', {inlineStyle: {cssProperties: [
          {name: 'width', value: '200px'},
          {name: 'height', value: '200px'},
          {name: 'aspect-ratio', value: '1 / 1'},
        ]}});

      const element = mockElement();
      await gatherer.fetchSourceRules(session.asSession(), element.node.devtoolsNodePath, element);

      expect(element).toEqual(mockElement({
        cssEffectiveRules: {
          width: '200px',
          height: '200px',
          aspectRatio: '1 / 1',
        },
      }));
    });

    it('gets sizes from attributes', async () => {
      session.sendCommand
        .mockResponse('DOM.pushNodeByPathToFrontend', {nodeId: 1})
        .mockResponse('CSS.getMatchedStylesForNode', {attributesStyle: {cssProperties: [
          {name: 'width', value: '200px'},
          {name: 'height', value: '200px'},
        ]}});

      const element = mockElement();
      await gatherer.fetchSourceRules(session.asSession(), element.node.devtoolsNodePath, element);

      expect(element).toEqual(mockElement({
        cssEffectiveRules: {
          width: '200px',
          height: '200px',
          aspectRatio: null,
        },
      }));
    });

    it('gets sizes from matching CSS rules', async () => {
      session.sendCommand
        .mockResponse('DOM.pushNodeByPathToFrontend', {nodeId: 1})
        .mockResponse('CSS.getMatchedStylesForNode', {matchedCSSRules: [
          {
            rule: {
              selectorList: {selectors: [{text: 'img'}]},
              style: {cssProperties: [
                {name: 'width', value: '200px'},
                {name: 'height', value: '200px'},
              ]},
            },
            matchingSelectors: [0],
          },
          {
            rule: {
              selectorList: {selectors: [{text: '.classy'}]},
              style: {cssProperties: [
                {name: 'aspect-ratio', value: '1 / 1'},
              ]},
            },
            matchingSelectors: [0],
          },
        ]});

      const element = mockElement();
      await gatherer.fetchSourceRules(session.asSession(), element.node.devtoolsNodePath, element);

      expect(element).toEqual(mockElement({
        cssEffectiveRules: {
          width: '200px',
          height: '200px',
          aspectRatio: '1 / 1',
        },
      }));
    });
  });

  describe('.collectExtraDetails', () => {
    before(() => timers.useFakeTimers());
    after(() => timers.dispose());

    let gatherer = makeImageElements();
    let driver = createMockDriver().asDriver();

    beforeEach(() => {
      driver = createMockDriver().asDriver();
      gatherer = makeImageElements();
      gatherer.fetchSourceRules = fnAny();
      gatherer.fetchElementsWithSizeInformation = fnAny().mockResolvedValue([]);
    });

    it('respects the overall time budget for source rules and logs a warning', async () => {
      const elements = [
        mockElement({isInShadowDOM: false, isCss: false}),
        mockElement({isInShadowDOM: false, isCss: false}),
        mockElement({isInShadowDOM: false, isCss: false}),
      ];
      gatherer.fetchSourceRules = fnAny().mockImplementation(async () => {
        timers.advanceTimersByTime(6000);
      });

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

      expect(gatherer.fetchSourceRules).toHaveBeenCalledTimes(1);
      expect(warnings).toEqual([
        ['ImageElements', 'Reached gathering budget of 5s. Skipped extra details for 2/3'],
      ]);
    });

    it('pipelines fetchSourceRules with bounded concurrency and preserves priority order',
      async () => {
        const elements = Array.from({length: 8}, (_, i) =>
          mockElement({
            src: `https://example.com/${i}.png`,
            node: {
              ...mockElement().node,
              devtoolsNodePath: `path-${i}`,
            },
          })
        );

        let inFlight = 0;
        let maxInFlight = 0;
        /** @type {string[]} */
        const startedOrder = [];
        /** @type {Array<() => void>} */
        const resolvers = [];

        gatherer.fetchSourceRules = fnAny().mockImplementation((_session, path) => {
          startedOrder.push(path);
          inFlight++;
          maxInFlight = Math.max(maxInFlight, inFlight);
          return new Promise(resolve => {
            resolvers.push(() => {
              inFlight--;
              resolve(undefined);
            });
          });
        });

        const promise = gatherer.collectExtraDetails(driver, elements);

        // First 4 elements should be in flight concurrently.
        expect(maxInFlight).toBe(4);
        expect(startedOrder).toEqual(['path-0', 'path-1', 'path-2', 'path-3']);

        // Finish 2 elements, verify 2 more start in priority order.
        resolvers.shift()?.();
        resolvers.shift()?.();
        await Promise.resolve();
        await Promise.resolve();
        expect(startedOrder).toHaveLength(6);
        expect(startedOrder.slice(4)).toEqual(['path-4', 'path-5']);

        // Exceed budget before releasing remaining in-flight workers so last 2 are skipped.
        timers.advanceTimersByTime(5000);
        while (resolvers.length) resolvers.shift()?.();

        await promise;
        expect(gatherer.fetchSourceRules).toHaveBeenCalledTimes(6);
        expect(maxInFlight).toBe(4);
      }
    );

    it('propagates async and multi-worker fetchSourceRules rejections without starting more work',
      async () => {
        const elements = Array.from({length: 10}, () => mockElement());
        const firstError = new Error('Target closed');
        const secondError = new Error('Session detached');
        /** @type {Array<{resolve: () => void, reject: (err: Error) => void}>} */
        const deferreds = [];
        const fetchSourceRulesMock = fnAny().mockImplementation(() => {
          return new Promise((resolve, reject) => {
            deferreds.push({resolve: () => resolve(undefined), reject});
          });
        });
        gatherer.fetchSourceRules = fetchSourceRulesMock;

        const promise = gatherer.collectExtraDetails(driver, elements);

        expect(fetchSourceRulesMock).toHaveBeenCalledTimes(4);
        deferreds[0].reject(firstError);
        deferreds[1].reject(secondError);
        deferreds[2].resolve();
        deferreds[3].resolve();

        await expect(promise).rejects.toThrow(firstError);
        // No queued elements (5th..10th) should start after workers fail.
        expect(fetchSourceRulesMock).toHaveBeenCalledTimes(4);
      }
    );

    it('processes priority-ordered chunks so top images get rules before later chunks run',
      async () => {
        const chunk1Images = Array.from({length: 16}, (_, i) =>
          mockElement({
            src: `https://example.com/hero-${i}.png`,
            node: {...mockElement().node, devtoolsNodePath: `hero-${i}`},
          })
        );
        const chunk2CssImages = Array.from({length: 4}, (_, i) =>
          mockElement({
            src: `https://example.com/thumb-${i}.png`,
            isCss: true,
          })
        );
        const chunk2InFlowImage = mockElement({
          src: 'https://example.com/tail.png',
          node: {...mockElement().node, devtoolsNodePath: 'tail-0'},
        });

        gatherer.fetchElementsWithSizeInformation = fnAny().mockImplementation(async () => {
          timers.advanceTimersByTime(6000);
          return [];
        });

        await gatherer.collectExtraDetails(
          driver,
          [...chunk1Images, ...chunk2CssImages, chunk2InFlowImage]
        );

        // Chunk 1 got all 16 source rules before chunk 2's natural sizes tripped the budget.
        expect(gatherer.fetchSourceRules).toHaveBeenCalledTimes(16);
        expect(gatherer.fetchElementsWithSizeInformation).toHaveBeenCalledTimes(1);
        expect(gatherer.fetchElementsWithSizeInformation).toHaveBeenCalledWith(
          driver,
          chunk2CssImages,
          expect.objectContaining({
            isBudgetExceeded: expect.any(Function),
            deadline: expect.any(Number),
            attemptedUrls: expect.any(Set),
          })
        );
      }
    );

    it('does not retry failed natural-size URLs across chunks', async () => {
      const mockDriver = createMockDriver();
      const realGatherer = makeImageElements();
      realGatherer.fetchSourceRules = fnAny();
      mockDriver._executionContext.evaluate.mockResolvedValue([null]);

      const chunk1 = [
        mockElement({src: 'https://example.com/broken.png', isCss: true}),
        ...Array.from({length: 15}, (_, i) =>
          mockElement({src: `https://example.com/inflow-${i}.png`})
        ),
      ];
      const chunk2 = [
        mockElement({src: 'https://example.com/broken.png', isCss: true}),
      ];

      await realGatherer.collectExtraDetails(mockDriver.asDriver(), [...chunk1, ...chunk2]);

      expect(mockDriver._executionContext.evaluate).toHaveBeenCalledTimes(1);
      expect(mockDriver._executionContext.evaluate.mock.calls[0][1].args[0]).toEqual([
        'https://example.com/broken.png',
      ]);
    });

    it('retries URLs in later chunks after PROTOCOL_TIMEOUT but not after completed null results',
      async () => {
        const mockDriver = createMockDriver();
        const realGatherer = makeImageElements();
        realGatherer.fetchSourceRules = fnAny();

        const timeoutErr = new LighthouseError(LighthouseError.errors.PROTOCOL_TIMEOUT, {
          protocolMethod: 'Runtime.evaluate',
        });
        mockDriver._executionContext.evaluate
          .mockRejectedValueOnce(timeoutErr)
          .mockResolvedValueOnce([{naturalWidth: 320, naturalHeight: 240}, null]);

        const elChunk1Ok = mockElement({src: 'https://example.com/ok.png', isCss: true});
        const elChunk1Broken = mockElement({src: 'https://example.com/broken.png', isCss: true});
        const chunk1 = [
          elChunk1Ok,
          elChunk1Broken,
          ...Array.from({length: 14}, (_, i) =>
            mockElement({src: `https://example.com/c1-inflow-${i}.png`})
          ),
        ];

        const elChunk2Ok = mockElement({src: 'https://example.com/ok.png', isCss: true});
        const elChunk2Broken = mockElement({src: 'https://example.com/broken.png', isCss: true});
        const chunk2 = [
          elChunk2Ok,
          elChunk2Broken,
          ...Array.from({length: 14}, (_, i) =>
            mockElement({src: `https://example.com/c2-inflow-${i}.png`})
          ),
        ];

        const elChunk3Ok = mockElement({src: 'https://example.com/ok.png', isCss: true});
        const elChunk3Broken = mockElement({src: 'https://example.com/broken.png', isCss: true});
        const chunk3 = [elChunk3Ok, elChunk3Broken];

        await realGatherer.collectExtraDetails(
          mockDriver.asDriver(),
          [...chunk1, ...chunk2, ...chunk3]
        );

        // Chunk 1 timed out (not marked attempted); chunk 2 retried both URLs and completed;
        // chunk 3 served ok.png from cache and skipped broken.png as already attempted.
        expect(mockDriver._executionContext.evaluate).toHaveBeenCalledTimes(2);
        expect(mockDriver._executionContext.evaluate.mock.calls[0][1].args[0]).toEqual([
          'https://example.com/ok.png',
          'https://example.com/broken.png',
        ]);
        expect(mockDriver._executionContext.evaluate.mock.calls[1][1].args[0]).toEqual([
          'https://example.com/ok.png',
          'https://example.com/broken.png',
        ]);
        expect(elChunk1Ok.naturalDimensions).toBeUndefined();
        expect(elChunk1Broken.naturalDimensions).toBeUndefined();
        expect(elChunk2Ok.naturalDimensions).toEqual({width: 320, height: 240});
        expect(elChunk2Broken.naturalDimensions).toBeUndefined();
        expect(elChunk3Ok.naturalDimensions).toEqual({width: 320, height: 240});
        expect(elChunk3Broken.naturalDimensions).toBeUndefined();
      }
    );

    it('fetch source rules to determine sizing for non-shadow DOM/non-CSS images', async () => {
      const elements = [
        mockElement({isInShadowDOM: false, isCss: false}),
        mockElement({isInShadowDOM: true, isCss: false}),
        mockElement({isInShadowDOM: false, isCss: true}),
      ];

      await gatherer.collectExtraDetails(driver, elements);

      expect(gatherer.fetchSourceRules).toHaveBeenCalledTimes(1);
    });

    it('deprioritizes source rules for fixed, absolute, and 0x0 images behind in-flow images',
      async () => {
        const baseNode = mockElement().node;
        const fixedEl = mockElement({
          srcset: 'hero.png 2x',
          computedStyles: {position: 'fixed', objectFit: '', imageRendering: ''},
          node: {...baseNode, devtoolsNodePath: 'fixed'},
        });
        const absoluteEl = mockElement({
          computedStyles: {position: 'absolute', objectFit: '', imageRendering: ''},
          node: {...baseNode, devtoolsNodePath: 'absolute'},
        });
        const zeroEl = mockElement({
          node: {
            ...baseNode,
            devtoolsNodePath: 'zero',
            boundingRect: {...baseNode.boundingRect, width: 0, height: 0},
          },
        });
        const staticEl = mockElement({
          computedStyles: {position: 'static', objectFit: '', imageRendering: ''},
          node: {...baseNode, devtoolsNodePath: 'static'},
        });
        const relativeEl = mockElement({
          computedStyles: {position: 'relative', objectFit: '', imageRendering: ''},
          node: {...baseNode, devtoolsNodePath: 'relative'},
        });
        // Non-zero in one dimension stays primary (matches unsized-images.js).
        const oneDimZeroEl = mockElement({
          node: {
            ...baseNode,
            devtoolsNodePath: '100x0',
            boundingRect: {...baseNode.boundingRect, width: 100, height: 0},
          },
        });

        /** @type {string[]} */
        const sourceRuleOrder = [];
        gatherer.fetchSourceRules = fnAny().mockImplementation(async (_session, path) => {
          sourceRuleOrder.push(path);
        });

        await gatherer.collectExtraDetails(driver, [
          fixedEl,
          absoluteEl,
          zeroEl,
          staticEl,
          relativeEl,
          oneDimZeroEl,
        ]);

        // All 6 still get CSS rules when within budget, with in-flow / non-0x0 images first.
        expect(sourceRuleOrder).toEqual([
          'static',
          'relative',
          '100x0',
          'fixed',
          'absolute',
          'zero',
        ]);
        // fixedEl still receives natural size lookup in primary priority order.
        expect(gatherer.fetchElementsWithSizeInformation).toHaveBeenCalledTimes(1);
        expect(gatherer.fetchElementsWithSizeInformation).toHaveBeenCalledWith(
          driver,
          [fixedEl],
          expect.any(Object)
        );
      }
    );

    it('drops deprioritized source rules first when the 5s budget is hit', async () => {
      const baseNode = mockElement().node;
      const fixedEl = mockElement({
        computedStyles: {position: 'fixed', objectFit: '', imageRendering: ''},
        node: {...baseNode, devtoolsNodePath: 'fixed'},
      });
      const inFlowEl = mockElement({
        computedStyles: {position: 'static', objectFit: '', imageRendering: ''},
        node: {...baseNode, devtoolsNodePath: 'in-flow'},
      });

      /** @type {string[]} */
      const fetched = [];
      gatherer.fetchSourceRules = fnAny().mockImplementation(async (_session, path) => {
        fetched.push(path);
        timers.advanceTimersByTime(6000);
      });

      await gatherer.collectExtraDetails(driver, [fixedEl, inFlowEl]);

      expect(fetched).toEqual(['in-flow']);
    });

    it('fetch multiple source rules for non-shadow DOM/non-CSS images', async () => {
      const elements = [
        mockElement({isInShadowDOM: false, isCss: false}),
        mockElement({isInShadowDOM: false, isCss: false}),
      ];

      await gatherer.collectExtraDetails(driver, elements);

      expect(gatherer.fetchSourceRules).toHaveBeenCalledTimes(2);
    });

    it('skips source rules when width and height attributes are explicitly set', async () => {
      const elements = [
        mockElement({
          isInShadowDOM: false,
          isCss: false,
          attributeWidth: '200',
          attributeHeight: '100',
        }),
        mockElement({
          isInShadowDOM: false,
          isCss: false,
          attributeWidth: '200',
          attributeHeight: '',
        }),
      ];

      await gatherer.collectExtraDetails(driver, elements);

      expect(gatherer.fetchSourceRules).toHaveBeenCalledTimes(1);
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
          expect.objectContaining({
            isBudgetExceeded: expect.any(Function),
            deadline: expect.any(Number),
            attemptedUrls: expect.any(Set),
          })
        );
      }
    );

    it('skips source rules if budget was already exceeded during size fetching', async () => {
      const elements = [
        mockElement({src: 'https://example.com/a.png', isPicture: true}),
        mockElement({src: 'https://example.com/b.png'}),
      ];
      gatherer.fetchElementsWithSizeInformation = fnAny().mockImplementation(async () => {
        timers.advanceTimersByTime(6000);
        return [];
      });

      await gatherer.collectExtraDetails(driver, elements);

      expect(gatherer.fetchSourceRules).not.toHaveBeenCalled();
    });
  });

  it('works on real artifacts', async () => {
    const gatherer = new ImageElements();
    const mockContext = createMockContext();
    mockContext.driver.defaultSession.sendCommand
      .mockResponse('DOM.enable')
      .mockResponse('CSS.enable')
      .mockResponse('DOM.getDocument')
      .mockResponse('DOM.pushNodeByPathToFrontend', {nodeId: 1})
      .mockResponse('CSS.getMatchedStylesForNode', {attributesStyle: {cssProperties: [
        {name: 'width', value: '200px'},
        {name: 'height', value: '200px'},
      ]}})
      .mockResponse('CSS.disable')
      .mockResponse('DOM.disable');
    mockContext.driver._executionContext.evaluate.mockReturnValue([mockElement()]);

    const artifact = await gatherer.getArtifact({
      ...mockContext.asContext(),
      dependencies: {DevtoolsLog: devtoolsLog},
    });

    expect(artifact).toEqual([
      mockElement({
        cssEffectiveRules: {
          width: '200px',
          height: '200px',
          aspectRatio: null,
        },
      }),
    ]);
  });

  it('disables DOM and CSS domains and clears cache when collectExtraDetails throws', async () => {
    const gatherer = new ImageElements();
    gatherer._naturalSizeCache.set('https://example.com/a.png', {
      naturalWidth: 10,
      naturalHeight: 10,
    });
    const mockContext = createMockContext();
    mockContext.driver.defaultSession.sendCommand
      .mockResponse('DOM.enable')
      .mockResponse('CSS.enable')
      .mockResponse('DOM.getDocument')
      .mockResponse('CSS.disable')
      .mockResponse('DOM.disable');
    mockContext.driver._executionContext.evaluate.mockReturnValue([mockElement()]);
    gatherer.collectExtraDetails = fnAny().mockRejectedValue(new Error('boom'));

    await expect(gatherer.getArtifact({
      ...mockContext.asContext(),
      dependencies: {DevtoolsLog: devtoolsLog},
    })).rejects.toThrow('boom');

    expect(mockContext.driver.defaultSession.sendCommand).toHaveBeenCalledWith('CSS.disable');
    expect(mockContext.driver.defaultSession.sendCommand).toHaveBeenCalledWith('DOM.disable');
    expect(gatherer._naturalSizeCache.size).toBe(0);
  });

  it('skips DOM and CSS domain enable when no images need source rules', async () => {
    const gatherer = new ImageElements();
    const mockContext = createMockContext();
    const elements = [
      mockElement({attributeWidth: '200', attributeHeight: '200'}),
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

  describe('html attribute sized check', () => {
    it('fails if it is empty', () => {
      expect(ImageElements.doesHtmlAttrProvideExplicitSize('')).toEqual(false);
    });

    it('handles non-numeric edgecases', () => {
      expect(ImageElements.doesHtmlAttrProvideExplicitSize('zero')).toEqual(false);
      expect(ImageElements.doesHtmlAttrProvideExplicitSize('1002$')).toEqual(true); // interpretted as 1002
      expect(ImageElements.doesHtmlAttrProvideExplicitSize('s-5')).toEqual(false);
      expect(ImageElements.doesHtmlAttrProvideExplicitSize('3,000')).toEqual(true); // interpretted as 3
      expect(ImageElements.doesHtmlAttrProvideExplicitSize('100.0')).toEqual(true); // interpretted as 100
      expect(ImageElements.doesHtmlAttrProvideExplicitSize('2/3')).toEqual(true); // interpretted as 2
      expect(ImageElements.doesHtmlAttrProvideExplicitSize('-2020')).toEqual(false);
      expect(ImageElements.doesHtmlAttrProvideExplicitSize('+2020')).toEqual(false); // see doesHtmlAttrProvideExplicitSize comments about positive-sign
      expect(ImageElements.doesHtmlAttrProvideExplicitSize('100%')).toEqual(false);
      expect(ImageElements.doesHtmlAttrProvideExplicitSize('50% ')).toEqual(false);
    });

    it('passes on zero input', () => {
      expect(ImageElements.doesHtmlAttrProvideExplicitSize('0')).toEqual(true);
    });

    it('passes on non-zero non-negative integer input', () => {
      expect(ImageElements.doesHtmlAttrProvideExplicitSize('1')).toEqual(true);
      expect(ImageElements.doesHtmlAttrProvideExplicitSize('250')).toEqual(true);
      expect(ImageElements.doesHtmlAttrProvideExplicitSize('4000000')).toEqual(true);
    });
  });
});
