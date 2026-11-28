/**
 * @license
 * Copyright 2021 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import * as helpers from '../../gather/runner-helpers.js';
import BaseGatherer from '../../gather/base-gatherer.js';
import log from '../../lib/lighthouse-logger.js';
import {Sentry} from '../../lib/sentry.js';
import {defaultSettings} from '../../config/constants.js';
import {createDecomposedPromise, fnAny, makePromiseInspectable} from '../test-utils.js';
import {createMockDriver, createMockGathererInstance, createMockBaseArtifacts} from './mock-driver.js';

describe('collectArtifactDependencies', () => {
  /** @type {LH.Config.AnyArtifactDefn} */
  let artifact;
  /** @type {Record<string, any>} */
  let artifactStateById;

  beforeEach(() => {
    class GathererWithDependency extends BaseGatherer {
      meta = {...new BaseGatherer().meta, dependencies: {ImageElements: Symbol('')}};
    }

    artifact = {
      id: 'Artifact',
      gatherer: {instance: new GathererWithDependency()},
      dependencies: {ImageElements: {id: 'Dependency'}},
    };
    artifactStateById = {
      Dependency: [],
    };
  });

  it('should handle no dependencies', async () => {
    artifact.dependencies = undefined;
    const result = await helpers.collectArtifactDependencies(artifact, artifactStateById);
    expect(result).toEqual({});
  });

  it('should handle empty dependencies', async () => {
    // @ts-expect-error - this isn't valid given our set of types, but plugins might do this.
    artifact.dependencies = {};
    const result = await helpers.collectArtifactDependencies(artifact, artifactStateById);
    expect(result).toEqual({});
  });

  it('should handle successful dependencies', async () => {
    const result = await helpers.collectArtifactDependencies(artifact, artifactStateById);
    expect(result).toEqual({ImageElements: []});
  });

  it('should handle successful promise dependencies', async () => {
    artifactStateById.Dependency = Promise.resolve([]);
    const result = await helpers.collectArtifactDependencies(artifact, artifactStateById);
    expect(result).toEqual({ImageElements: []});
  });

  it('should handle falsy dependencies', async () => {
    artifactStateById.Dependency = null;
    const result = await helpers.collectArtifactDependencies(artifact, artifactStateById);
    expect(result).toEqual({ImageElements: null});
  });

  it('should handle missing dependencies', async () => {
    artifactStateById.Dependency = undefined;
    const result = helpers.collectArtifactDependencies(artifact, artifactStateById);
    await expect(result).rejects.toMatchObject({message: expect.stringContaining('did not run')});
  });

  it('should handle errored dependencies', async () => {
    artifactStateById.Dependency = Promise.reject(new Error('DEP_FAILURE'));
    const result = helpers.collectArtifactDependencies(artifact, artifactStateById);
    await expect(result).rejects.toMatchObject({
      message: expect.stringContaining('"Dependency" failed with exception: DEP_FAILURE'),
    });
  });
});

describe('collectPhaseArtifacts', () => {
  /** @type {import('../../gather/runner-helpers').ArtifactState} */
  let artifactState = {
    startInstrumentation: {},
    startSensitiveInstrumentation: {},
    stopSensitiveInstrumentation: {},
    stopInstrumentation: {},
    getArtifact: {},
  };

  /** @type {ReturnType<ReturnType<typeof createMockDriver>['asDriver']>} */
  let driver;
  /** @type {LH.Puppeteer.Page} */
  let page;
  /** @type {ReturnType<typeof createMockDriver>} */
  let mockDriver;
  /** @type {LH.BaseArtifacts} */
  let baseArtifacts;

  function createGathererSet() {
    const timespan = createMockGathererInstance({supportedModes: ['timespan', 'navigation']});
    timespan.getArtifact.mockResolvedValue({type: 'timespan'});
    const snapshot = createMockGathererInstance({supportedModes: ['snapshot', 'navigation']});
    snapshot.getArtifact.mockResolvedValue({type: 'snapshot'});
    const navigation = createMockGathererInstance({supportedModes: ['navigation']});
    navigation.getArtifact.mockResolvedValue({type: 'navigation'});

    return {
      artifactDefinitions: [
        {id: 'Timespan', gatherer: {instance: timespan.asGatherer()}},
        {id: 'Snapshot', gatherer: {instance: snapshot.asGatherer()}},
        {id: 'Navigation', gatherer: {instance: navigation.asGatherer()}},
      ],
      gatherers: {timespan, snapshot, navigation},
    };
  }

  beforeEach(() => {
    mockDriver = createMockDriver();
    page = mockDriver._page.asPage();
    driver = mockDriver.asDriver();
    artifactState = {
      startInstrumentation: {},
      startSensitiveInstrumentation: {},
      stopSensitiveInstrumentation: {},
      stopInstrumentation: {},
      getArtifact: {},
    };
    baseArtifacts = createMockBaseArtifacts();
  });

  for (const phase_ of Object.keys(artifactState)) {
    const phase = /** @type {keyof typeof artifactState} */ (phase_);
    for (const gatherMode of ['navigation', 'timespan', 'snapshot']) {
      it(`should run the ${phase} phase of gatherers in ${gatherMode} mode`, async () => {
        const {artifactDefinitions, gatherers} = createGathererSet();
        await helpers.collectPhaseArtifacts({
          driver,
          page,
          artifactDefinitions,
          artifactState,
          phase,
          baseArtifacts,
          gatherMode: /** @type {any} */ (gatherMode),
          computedCache: new Map(),
          settings: defaultSettings,
        });
        expect(artifactState[phase]).toEqual({
          Timespan: expect.any(Promise),
          Snapshot: expect.any(Promise),
          Navigation: expect.any(Promise),
        });
        expect(gatherers.navigation[phase]).toHaveBeenCalled();
        expect(gatherers.timespan[phase]).toHaveBeenCalled();
        expect(gatherers.snapshot[phase]).toHaveBeenCalled();
      });
    }
  }

  it('should gather the artifacts', async () => {
    const {artifactDefinitions} = createGathererSet();
    await helpers.collectPhaseArtifacts({
      driver,
      page,
      artifactDefinitions,
      artifactState,
      gatherMode: 'navigation',
      phase: 'getArtifact',
      baseArtifacts,
      computedCache: new Map(),
      settings: defaultSettings,
    });
    expect(await artifactState.getArtifact.Snapshot).toEqual({type: 'snapshot'});
    expect(await artifactState.getArtifact.Timespan).toEqual({type: 'timespan'});
    expect(await artifactState.getArtifact.Navigation).toEqual({type: 'navigation'});
  });

  it('should pass dependencies to gatherers', async () => {
    const {artifactDefinitions: artifacts_, gatherers} = createGathererSet();
    const gatherer =
      /** @type {{instance: LH.Gatherer.GathererInstance}} */
      (artifacts_[1].gatherer);
    const imageElementsGatherer =
      /** @type {{instance: LH.Gatherer.GathererInstance<'ImageElements'>}} */
      (artifacts_[1].gatherer);
    const artifactDefinitions = [
      {id: 'Dependency', gatherer},
      {
        id: 'Snapshot',
        gatherer: imageElementsGatherer,
        dependencies: {ImageElements: {id: 'Dependency'}},
      },
    ];

    await helpers.collectPhaseArtifacts({
      driver,
      page,
      artifactDefinitions,
      artifactState,
      gatherMode: 'navigation',
      phase: 'getArtifact',
      baseArtifacts,
      computedCache: new Map(),
      settings: defaultSettings,
    });
    expect(artifactState.getArtifact).toEqual({
      Dependency: expect.any(Promise),
      Snapshot: expect.any(Promise),
    });

    // Ensure neither threw an exception
    await artifactState.getArtifact.Dependency;
    await artifactState.getArtifact.Snapshot;

    expect(gatherers.snapshot.getArtifact).toHaveBeenCalledTimes(2);

    const receivedDependencies = gatherers.snapshot.getArtifact.mock.calls[1][0].dependencies;
    expect(receivedDependencies).toEqual({
      ImageElements: {type: 'snapshot'},
    });
  });

  it('should combine the previous promises', async () => {
    artifactState.stopInstrumentation = {
      Timespan: Promise.reject(new Error('stopInstrumentation rejection')),
    };

    const {artifactDefinitions, gatherers} = createGathererSet();
    await helpers.collectPhaseArtifacts({
      driver,
      page,
      artifactDefinitions,
      artifactState,
      gatherMode: 'navigation',
      phase: 'getArtifact',
      baseArtifacts,
      computedCache: new Map(),
      settings: defaultSettings,
    });
    expect(artifactState.getArtifact).toEqual({
      Snapshot: expect.any(Promise),
      Timespan: expect.any(Promise),
      Navigation: expect.any(Promise),
    });

    // Ensure the others didn't reject.
    await artifactState.getArtifact.Snapshot;
    await artifactState.getArtifact.Navigation;

    await expect(artifactState.getArtifact.Timespan).rejects.toMatchObject({
      message: 'stopInstrumentation rejection',
    });
    expect(gatherers.timespan.getArtifact).not.toHaveBeenCalled();
  });

  describe('parallel getArtifact execution', () => {
    it('overlaps __internalCanRunInParallel gatherers with safe core gatherers', async () => {
      const parallelDeferred = createDecomposedPromise();
      const imageDone = createDecomposedPromise();
      /** @type {string[]} */
      const events = [];

      const parallelGatherer = createMockGathererInstance({
        supportedModes: ['navigation'],
        __internalCanRunInParallel: true,
      });
      parallelGatherer.getArtifact.mockImplementation(async () => {
        events.push('robots:start');
        const value = await parallelDeferred.promise;
        events.push('robots:end');
        return value;
      });

      const a11yGatherer = createMockGathererInstance({
        supportedModes: ['navigation'],
      });
      a11yGatherer.getArtifact.mockImplementation(async () => {
        events.push('a11y:start');
        events.push('a11y:end');
        return 'a11y-value';
      });

      const imageGatherer = createMockGathererInstance({
        supportedModes: ['navigation'],
      });
      imageGatherer.getArtifact.mockImplementation(async () => {
        events.push('images:start');
        events.push('images:end');
        imageDone.resolve();
        return 'images-value';
      });

      const collectPromise = makePromiseInspectable(helpers.collectPhaseArtifacts({
        driver,
        page,
        artifactDefinitions: [
          {
            id: 'RobotsTxt',
            gatherer: {instance: parallelGatherer.asGatherer(), path: 'seo/robots-txt'},
          },
          {
            id: 'Accessibility',
            gatherer: {instance: a11yGatherer.asGatherer(), path: 'accessibility'},
          },
          {
            id: 'ImageElements',
            gatherer: {instance: imageGatherer.asGatherer(), path: 'image-elements'},
          },
        ],
        artifactState,
        gatherMode: 'navigation',
        phase: 'getArtifact',
        baseArtifacts,
        computedCache: new Map(),
        settings: defaultSettings,
      }));

      await imageDone.promise;
      await Promise.resolve();
      await Promise.resolve();
      expect(events).toEqual([
        'robots:start',
        'a11y:start',
        'a11y:end',
        'images:start',
        'images:end',
      ]);
      // collectPhaseArtifacts must wait for pending parallel gatherers before returning.
      expect(collectPromise.isDone()).toBe(false);

      parallelDeferred.resolve('robots-value');
      await collectPromise;

      expect(events).toEqual([
        'robots:start',
        'a11y:start',
        'a11y:end',
        'images:start',
        'images:end',
        'robots:end',
      ]);
      expect(await artifactState.getArtifact.RobotsTxt).toEqual('robots-value');
      expect(await artifactState.getArtifact.Accessibility).toEqual('a11y-value');
      expect(await artifactState.getArtifact.ImageElements).toEqual('images-value');
    });

    it('resolves parallel dependencies for both parallel and serial dependents', async () => {
      const robotsDeferred = createDecomposedPromise();
      const ardDeferred = createDecomposedPromise();
      const serialStarted = createDecomposedPromise();
      /** @type {string[]} */
      const events = [];

      const robotsGatherer = createMockGathererInstance({
        supportedModes: ['navigation'],
        __internalCanRunInParallel: true,
      });
      robotsGatherer.getArtifact.mockImplementation(async () => {
        events.push('robots:start');
        const value = await robotsDeferred.promise;
        events.push('robots:end');
        return value;
      });

      const ardGatherer = createMockGathererInstance({
        supportedModes: ['navigation'],
        __internalCanRunInParallel: true,
      });
      ardGatherer.getArtifact.mockImplementation(async (/** @type {any} */ context) => {
        events.push(`ard:start:${context.dependencies.RobotsTxt}`);
        const value = await ardDeferred.promise;
        events.push('ard:end');
        return value;
      });

      const serialGatherer = createMockGathererInstance({
        supportedModes: ['navigation'],
      });
      serialGatherer.getArtifact.mockImplementation(async () => {
        events.push('serial:start');
        serialStarted.resolve();
        events.push('serial:end');
        return 'a11y';
      });

      const dependentSerialGatherer = createMockGathererInstance({
        supportedModes: ['navigation'],
      });
      dependentSerialGatherer.getArtifact.mockImplementation(async (/** @type {any} */ context) => {
        events.push(`dependent-serial:${context.dependencies.SourceMaps}`);
        return 'stylesheets';
      });

      const collectPromise = makePromiseInspectable(helpers.collectPhaseArtifacts({
        driver,
        page,
        artifactDefinitions: [
          {
            id: 'RobotsTxt',
            gatherer: {instance: robotsGatherer.asGatherer(), path: 'seo/robots-txt'},
          },
          {
            id: 'AgentResourceDiscovery',
            gatherer: {
              instance: /** @type {any} */ (ardGatherer.asGatherer()),
              path: 'agentic/ard',
            },
            dependencies: {RobotsTxt: {id: 'RobotsTxt'}},
          },
          {
            id: 'Accessibility',
            gatherer: {instance: serialGatherer.asGatherer(), path: 'accessibility'},
          },
          {
            id: 'Stylesheets',
            gatherer: {
              instance: /** @type {any} */ (dependentSerialGatherer.asGatherer()),
              path: 'stylesheets',
            },
            dependencies: {SourceMaps: {id: 'AgentResourceDiscovery'}},
          },
        ],
        artifactState,
        gatherMode: 'navigation',
        phase: 'getArtifact',
        baseArtifacts,
        computedCache: new Map(),
        settings: defaultSettings,
      }));

      // Unrelated safe serial gatherer runs immediately while RobotsTxt & ARD are pending.
      await serialStarted.promise;
      await Promise.resolve();
      await Promise.resolve();
      expect(events).toEqual(['robots:start', 'serial:start', 'serial:end']);
      expect(ardGatherer.getArtifact).not.toHaveBeenCalled();
      expect(dependentSerialGatherer.getArtifact).not.toHaveBeenCalled();

      // Resolving RobotsTxt unblocks ARD, while dependent still waits for ARD.
      robotsDeferred.resolve('robots-data');
      await new Promise(resolve => setImmediate(resolve));
      expect(events).toEqual([
        'robots:start',
        'serial:start',
        'serial:end',
        'robots:end',
        'ard:start:robots-data',
      ]);
      expect(dependentSerialGatherer.getArtifact).not.toHaveBeenCalled();

      // Resolving ARD unblocks dependent.
      ardDeferred.resolve('ard-data');
      await collectPromise;

      expect(events).toEqual([
        'robots:start',
        'serial:start',
        'serial:end',
        'robots:end',
        'ard:start:robots-data',
        'ard:end',
        'dependent-serial:ard-data',
      ]);
      expect(await artifactState.getArtifact.AgentResourceDiscovery).toEqual('ard-data');
      expect(await artifactState.getArtifact.Stylesheets).toEqual('stylesheets');
    });

    for (const barrier of [
      {label: 'Inputs', id: 'Inputs', path: 'inputs'},
      {label: 'TraceElements', id: 'TraceElements', path: 'trace-elements'},
      {label: 'FullPageScreenshot', id: 'FullPageScreenshot', path: 'full-page-screenshot'},
      {label: 'BFCacheFailures', id: 'BFCacheFailures', path: 'bf-cache-failures'},
      {label: 'CustomGatherer', id: 'CustomGatherer', path: undefined},
      {
        label: 'custom gatherer overriding Accessibility via path',
        id: 'Accessibility',
        path: './custom.js',
      },
      {
        label: 'custom inline gatherer overriding ImageElements',
        id: 'ImageElements',
        path: undefined,
      },
    ]) {
      it(`drains pending parallel gatherers before starting ${barrier.label}`, async () => {
        const parallelDeferred = createDecomposedPromise();
        const safeDone = createDecomposedPromise();
        /** @type {string[]} */
        const events = [];

        const parallelGatherer = createMockGathererInstance({
          supportedModes: ['navigation'],
          __internalCanRunInParallel: true,
        });
        parallelGatherer.getArtifact.mockImplementation(async () => {
          events.push('parallel:start');
          await parallelDeferred.promise;
          events.push('parallel:end');
          return 'parallel';
        });

        const safeGatherer = createMockGathererInstance({
          supportedModes: ['navigation'],
        });
        safeGatherer.getArtifact.mockImplementation(async () => {
          events.push('viewport');
          safeDone.resolve();
          return 'viewport';
        });

        const barrierGatherer = createMockGathererInstance({
          supportedModes: ['navigation'],
        });
        barrierGatherer.getArtifact.mockImplementation(async () => {
          events.push(`barrier:${barrier.id}`);
          return 'barrier-result';
        });

        const barrierGathererDefn = barrier.path === undefined ?
          {instance: barrierGatherer.asGatherer()} :
          {instance: barrierGatherer.asGatherer(), path: barrier.path};

        const collectPromise = helpers.collectPhaseArtifacts({
          driver,
          page,
          artifactDefinitions: [
            {
              id: 'RobotsTxt',
              gatherer: {instance: parallelGatherer.asGatherer(), path: 'seo/robots-txt'},
            },
            {
              id: 'ViewportDimensions',
              gatherer: {instance: safeGatherer.asGatherer(), path: 'viewport-dimensions'},
            },
            {id: barrier.id, gatherer: barrierGathererDefn},
          ],
          artifactState,
          gatherMode: 'navigation',
          phase: 'getArtifact',
          baseArtifacts,
          computedCache: new Map(),
          settings: defaultSettings,
        });

        await safeDone.promise;
        await new Promise(resolve => setImmediate(resolve));
        expect(events).toEqual(['parallel:start', 'viewport']);
        expect(barrierGatherer.getArtifact).not.toHaveBeenCalled();

        parallelDeferred.resolve();
        await collectPromise;

        expect(events).toEqual([
          'parallel:start',
          'viewport',
          'parallel:end',
          `barrier:${barrier.id}`,
        ]);
        expect(await artifactState.getArtifact[barrier.id]).toEqual('barrier-result');
      });
    }

    it('supports a second wave of parallel gatherers after a barrier flush', async () => {
      const wave1Deferred = createDecomposedPromise();
      const wave2Deferred = createDecomposedPromise();
      const wave2SafeDone = createDecomposedPromise();
      /** @type {string[]} */
      const events = [];

      const wave1Gatherer = createMockGathererInstance({
        supportedModes: ['navigation'],
        __internalCanRunInParallel: true,
      });
      wave1Gatherer.getArtifact.mockImplementation(async () => {
        events.push('wave1:start');
        await wave1Deferred.promise;
        events.push('wave1:end');
        return 'w1';
      });

      const barrierGatherer = createMockGathererInstance({
        supportedModes: ['navigation'],
      });
      barrierGatherer.getArtifact.mockImplementation(async () => {
        events.push('barrier');
        return 'barrier';
      });

      const wave2Gatherer = createMockGathererInstance({
        supportedModes: ['navigation'],
        __internalCanRunInParallel: true,
      });
      wave2Gatherer.getArtifact.mockImplementation(async () => {
        events.push('wave2:start');
        await wave2Deferred.promise;
        events.push('wave2:end');
        return 'w2';
      });

      const safeAfterWave2 = createMockGathererInstance({
        supportedModes: ['navigation'],
      });
      safeAfterWave2.getArtifact.mockImplementation(async () => {
        events.push('viewport');
        wave2SafeDone.resolve();
        return 'vp';
      });

      const collectPromise = makePromiseInspectable(helpers.collectPhaseArtifacts({
        driver,
        page,
        artifactDefinitions: [
          {
            id: 'RobotsTxt',
            gatherer: {instance: wave1Gatherer.asGatherer(), path: 'seo/robots-txt'},
          },
          {id: 'CustomBarrier', gatherer: {instance: barrierGatherer.asGatherer()}},
          {
            id: 'LlmsTxt',
            gatherer: {instance: wave2Gatherer.asGatherer(), path: 'agentic/llms-txt'},
          },
          {
            id: 'ViewportDimensions',
            gatherer: {instance: safeAfterWave2.asGatherer(), path: 'viewport-dimensions'},
          },
        ],
        artifactState,
        gatherMode: 'navigation',
        phase: 'getArtifact',
        baseArtifacts,
        computedCache: new Map(),
        settings: defaultSettings,
      }));

      await new Promise(resolve => setImmediate(resolve));
      expect(events).toEqual(['wave1:start']);
      expect(barrierGatherer.getArtifact).not.toHaveBeenCalled();

      wave1Deferred.resolve();
      await wave2SafeDone.promise;
      await Promise.resolve();
      await Promise.resolve();
      expect(events).toEqual(['wave1:start', 'wave1:end', 'barrier', 'wave2:start', 'viewport']);
      expect(collectPromise.isDone()).toBe(false);

      wave2Deferred.resolve();
      await collectPromise;

      expect(events).toEqual([
        'wave1:start',
        'wave1:end',
        'barrier',
        'wave2:start',
        'viewport',
        'wave2:end',
      ]);
      expect(await artifactState.getArtifact.RobotsTxt).toEqual('w1');
      expect(await artifactState.getArtifact.LlmsTxt).toEqual('w2');
    });

    it('handles parallel rejections without blocking siblings or barriers', async () => {
      const originalCaptureException = Sentry.captureException;
      const originalLogError = log.error;
      const captureExceptionMock = fnAny();
      const logErrorMock = fnAny();
      Sentry.captureException = captureExceptionMock;
      log.error = logErrorMock;

      try {
        const failingDeferred = createDecomposedPromise();
        const siblingStarted = createDecomposedPromise();
        const parallelError = new Error('network boom');

        const failingParallel = createMockGathererInstance({
          supportedModes: ['navigation'],
          __internalCanRunInParallel: true,
        });
        failingParallel.getArtifact.mockImplementation(() => failingDeferred.promise);

        const siblingSerial = createMockGathererInstance({
          supportedModes: ['navigation'],
        });
        siblingSerial.getArtifact.mockImplementation(async () => {
          siblingStarted.resolve();
          return 'sibling-ok';
        });

        const dependentGatherer = createMockGathererInstance({
          supportedModes: ['navigation'],
        });
        dependentGatherer.getArtifact.mockResolvedValue('should-not-run');

        const barrierGatherer = createMockGathererInstance({
          supportedModes: ['navigation'],
        });
        barrierGatherer.getArtifact.mockResolvedValue('barrier-ok');

        const collectPromise = helpers.collectPhaseArtifacts({
          driver,
          page,
          artifactDefinitions: [
            {
              id: 'RobotsTxt',
              gatherer: {instance: failingParallel.asGatherer(), path: 'seo/robots-txt'},
            },
            {
              id: 'Accessibility',
              gatherer: {instance: siblingSerial.asGatherer(), path: 'accessibility'},
            },
            {
              id: 'Stylesheets',
              gatherer: {
                instance: /** @type {any} */ (dependentGatherer.asGatherer()),
                path: 'stylesheets',
              },
              dependencies: {RobotsTxt: {id: 'RobotsTxt'}},
            },
            {
              id: 'FullPageScreenshot',
              gatherer: {instance: barrierGatherer.asGatherer(), path: 'full-page-screenshot'},
            },
          ],
          artifactState,
          gatherMode: 'navigation',
          phase: 'getArtifact',
          baseArtifacts,
          computedCache: new Map(),
          settings: defaultSettings,
        });

        await siblingStarted.promise;
        failingDeferred.reject(parallelError);
        await collectPromise;

        expect(captureExceptionMock).toHaveBeenCalledWith(parallelError, {
          tags: {gatherer: 'RobotsTxt', phase: 'getArtifact'},
          level: 'error',
        });
        expect(logErrorMock).toHaveBeenCalledWith('RobotsTxt', 'network boom');
        await expect(artifactState.getArtifact.RobotsTxt).rejects.toThrow('network boom');
        expect(await artifactState.getArtifact.Accessibility).toEqual('sibling-ok');
        expect(dependentGatherer.getArtifact).not.toHaveBeenCalled();
        await expect(artifactState.getArtifact.Stylesheets).rejects.toThrow(
          'Dependency "RobotsTxt" failed with exception: network boom'
        );
        expect(await artifactState.getArtifact.FullPageScreenshot).toEqual('barrier-ok');
      } finally {
        Sentry.captureException = originalCaptureException;
        log.error = originalLogError;
      }
    });

    it('propagates prior-phase failure from a parallel gatherer to its dependent', async () => {
      const priorDeferred = createDecomposedPromise();
      artifactState.stopInstrumentation = {
        RobotsTxt: priorDeferred.promise,
      };
      priorDeferred.reject(new Error('stopInstrumentation boom'));

      const robotsGatherer = createMockGathererInstance({
        supportedModes: ['navigation'],
        __internalCanRunInParallel: true,
      });
      const ardGatherer = createMockGathererInstance({
        supportedModes: ['navigation'],
        __internalCanRunInParallel: true,
      });
      const a11yGatherer = createMockGathererInstance({
        supportedModes: ['navigation'],
      });
      a11yGatherer.getArtifact.mockResolvedValue('a11y-ok');

      /** @type {unknown[]} */
      const unhandled = [];
      /** @param {unknown} reason */
      const onUnhandled = reason => unhandled.push(reason);
      process.on('unhandledRejection', onUnhandled);

      try {
        await helpers.collectPhaseArtifacts({
          driver,
          page,
          artifactDefinitions: [
            {
              id: 'RobotsTxt',
              gatherer: {instance: robotsGatherer.asGatherer(), path: 'seo/robots-txt'},
            },
            {
              id: 'AgentResourceDiscovery',
              gatherer: {
                instance: /** @type {any} */ (ardGatherer.asGatherer()),
                path: 'agentic/ard',
              },
              dependencies: {RobotsTxt: {id: 'RobotsTxt'}},
            },
            {
              id: 'Accessibility',
              gatherer: {instance: a11yGatherer.asGatherer(), path: 'accessibility'},
            },
          ],
          artifactState,
          gatherMode: 'navigation',
          phase: 'getArtifact',
          baseArtifacts,
          computedCache: new Map(),
          settings: defaultSettings,
        });

        expect(robotsGatherer.getArtifact).not.toHaveBeenCalled();
        expect(ardGatherer.getArtifact).not.toHaveBeenCalled();
        await expect(artifactState.getArtifact.RobotsTxt).rejects.toThrow(
          'stopInstrumentation boom'
        );
        await expect(artifactState.getArtifact.AgentResourceDiscovery).rejects.toThrow(
          'Dependency "RobotsTxt" failed with exception: stopInstrumentation boom'
        );
        expect(await artifactState.getArtifact.Accessibility).toEqual('a11y-ok');
        await new Promise(resolve => setImmediate(resolve));
        expect(unhandled).toEqual([]);
      } finally {
        process.off('unhandledRejection', onUnhandled);
      }
    });

    for (const phase of /** @type {const} */ ([
      'startInstrumentation',
      'startSensitiveInstrumentation',
      'stopSensitiveInstrumentation',
      'stopInstrumentation',
    ])) {
      it(`runs ${phase} serially even when __internalCanRunInParallel is true`, async () => {
        const firstDeferred = createDecomposedPromise();
        /** @type {string[]} */
        const events = [];

        const firstGatherer = createMockGathererInstance({
          supportedModes: ['navigation'],
          __internalCanRunInParallel: true,
        });
        firstGatherer[phase].mockImplementation(async () => {
          events.push('first:start');
          await firstDeferred.promise;
          events.push('first:end');
        });

        const secondGatherer = createMockGathererInstance({
          supportedModes: ['navigation'],
        });
        secondGatherer[phase].mockImplementation(async () => {
          events.push('second');
        });

        const collectPromise = helpers.collectPhaseArtifacts({
          driver,
          page,
          artifactDefinitions: [
            {
              id: 'RobotsTxt',
              gatherer: {instance: firstGatherer.asGatherer(), path: 'seo/robots-txt'},
            },
            {
              id: 'Accessibility',
              gatherer: {instance: secondGatherer.asGatherer(), path: 'accessibility'},
            },
          ],
          artifactState,
          gatherMode: 'navigation',
          phase,
          baseArtifacts,
          computedCache: new Map(),
          settings: defaultSettings,
        });

        await new Promise(resolve => setImmediate(resolve));
        expect(events).toEqual(['first:start']);
        expect(secondGatherer[phase]).not.toHaveBeenCalled();

        firstDeferred.resolve();
        await collectPromise;
        expect(events).toEqual(['first:start', 'first:end', 'second']);
      });
    }
  });
});
