/**
 * @license
 * Copyright 2021 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @typedef CollectPhaseArtifactOptions
 * @property {import('./driver.js').Driver} driver
 * @property {LH.Puppeteer.Page} page
 * @property {Array<LH.Config.AnyArtifactDefn>} artifactDefinitions
 * @property {ArtifactState} artifactState
 * @property {LH.BaseArtifacts} baseArtifacts
 * @property {LH.Gatherer.GatherPhase} phase
 * @property {LH.Gatherer.GatherMode} gatherMode
 * @property {Map<string, LH.ArbitraryEqualityMap>} computedCache
 * @property {LH.Config.Settings} settings
 * @property {LH.Config.ResolvedConfig['audits']=} audits
 */

/** @typedef {Record<string, Promise<any>>} IntermediateArtifacts */

/** @typedef {Record<CollectPhaseArtifactOptions['phase'], IntermediateArtifacts>} ArtifactState */

/** @typedef {LH.Gatherer.Context<LH.Gatherer.DependencyKey>['dependencies']} Dependencies */

import log from '../lib/lighthouse-logger.js';
import {LighthouseError} from '../lib/lh-error.js';
import {Sentry} from '../lib/sentry.js';
import {isPageHung, killHungPage} from './driver/wait-for-condition.js';

/**
 * @param {unknown} err
 * @return {boolean}
 */
function isPossiblePageHangError(err) {
  if (!(err instanceof Error)) return false;
  return (err instanceof LighthouseError && err.code === 'PROTOCOL_TIMEOUT') ||
    ('protocolError' in err && err.protocolError === 'Execution was terminated');
}

/**
 *
 * @param {{id: string}} dependency
 * @param {Error} error
 */
function createDependencyError(dependency, error) {
  const err = new Error(`Dependency "${dependency.id}" failed with exception: ${error.message}`);
  // @ts-expect-error - We already reported the original error to Sentry, don't do it again.
  err.expected = true;
  return err;
}

/** @return {ArtifactState} */
function getEmptyArtifactState() {
  return {
    startInstrumentation: {},
    startSensitiveInstrumentation: {},
    stopSensitiveInstrumentation: {},
    stopInstrumentation: {},
    getArtifact: {},
  };
}


// We make this an explicit record instead of array, so it's easily type checked.
/** @type {Record<CollectPhaseArtifactOptions['phase'], CollectPhaseArtifactOptions['phase'] | undefined>} */
const phaseToPriorPhase = {
  startInstrumentation: undefined,
  startSensitiveInstrumentation: 'startInstrumentation',
  stopSensitiveInstrumentation: 'startSensitiveInstrumentation',
  stopInstrumentation: 'stopSensitiveInstrumentation',
  getArtifact: 'stopInstrumentation',
};

/**
 * Finds the audits that require an artifact, so its gatherer can skip work no audit will read.
 * Returns undefined when the gatherer must do all of its work: no audit list was given, the
 * artifact is always gathered, the artifacts are being saved for a later run or another artifact
 * depends on this one.
 *
 * @param {LH.Config.AnyArtifactDefn} artifactDefn
 * @param {CollectPhaseArtifactOptions} options
 * @return {string[]|undefined}
 */
function getAuditIdsForArtifact(artifactDefn, options) {
  const {audits, artifactDefinitions, settings} = options;
  if (!audits) return undefined;

  // An artifact that is always gathered keeps its full output, whichever audits are in the run.
  if (artifactDefn.alwaysGather) return undefined;

  // Artifacts saved with `-G` can be audited later with different filters.
  if (settings.gatherMode) return undefined;

  const isDependency = artifactDefinitions.some(defn => {
    return Object.values(defn.dependencies || {}).some(dep => dep.id === artifactDefn.id);
  });
  if (isDependency) return undefined;

  return audits
    .map(audit => audit.implementation.meta)
    .filter(meta => {
      /** @type {string[]} */
      const artifactIds = [...meta.requiredArtifacts, ...(meta.__internalOptionalArtifacts || [])];
      return artifactIds.includes(artifactDefn.id);
    })
    .map(meta => meta.id);
}

/**
 * Runs the gatherer methods for a particular navigation phase (startInstrumentation/getArtifact/etc).
 * All gatherer method return values are stored on the artifact state object, organized by phase.
 * This method collects required dependencies, runs the applicable gatherer methods, and saves the
 * result on the artifact state object that was passed as part of `options`.
 *
 * @param {CollectPhaseArtifactOptions} options
 */
async function collectPhaseArtifacts(options) {
  const {
    driver,
    page,
    artifactDefinitions,
    artifactState,
    baseArtifacts,
    phase,
    gatherMode,
    computedCache,
    settings,
  } = options;
  const priorPhase = phaseToPriorPhase[phase];
  const priorPhaseArtifacts = (priorPhase && artifactState[priorPhase]) || {};
  const isFinalPhase = phase === 'getArtifact';
  /** @type {LighthouseError | undefined} */
  let fatalGatherError;
  let hasReportedFatalGatherError = false;

  for (const artifactDefn of artifactDefinitions) {
    log.verbose(`artifacts:${phase}`, artifactDefn.id);
    const gatherer = artifactDefn.gatherer.instance;
    const auditIds = getAuditIdsForArtifact(artifactDefn, options);

    const priorArtifactPromise = priorPhaseArtifacts[artifactDefn.id] || Promise.resolve();
    const artifactPromise = priorArtifactPromise.then(async () => {
      if (fatalGatherError) {
        throw fatalGatherError;
      }

      const dependencies = isFinalPhase
        ? await collectArtifactDependencies(artifactDefn, artifactState.getArtifact)
        : /** @type {Dependencies} */ ({});

      const status = {
        msg: `Getting artifact: ${artifactDefn.id}`,
        id: `lh:gather:getArtifact:${artifactDefn.id}`,
      };
      if (isFinalPhase) {
        log.time(status);
      }

      try {
        return await gatherer[phase]({
          gatherMode,
          driver,
          page,
          baseArtifacts,
          dependencies,
          computedCache,
          settings,
          __internalAuditIds: auditIds,
        });
      } catch (err) {
        if (isFinalPhase && !fatalGatherError) {
          if (err instanceof LighthouseError && err.code === 'TARGET_CRASHED') {
            fatalGatherError = err;
            baseArtifacts.LighthouseRunWarnings.push(fatalGatherError.friendlyMessage);
            throw fatalGatherError;
          }

          if (isPossiblePageHangError(err)) {
            log.warn(artifactDefn.id, 'Gatherer timed out. Checking if page is hung...');
            try {
              if (await isPageHung(driver.defaultSession)) {
                log.warn(artifactDefn.id, 'Page appears to be hung, killing JavaScript...');
                killHungPage(driver.defaultSession);
                fatalGatherError = new LighthouseError(
                  LighthouseError.errors.PAGE_HUNG,
                  undefined,
                  {cause: err}
                );
                baseArtifacts.LighthouseRunWarnings.push(fatalGatherError.friendlyMessage);
                throw fatalGatherError;
              }
            } catch (hangCheckErr) {
              if (hangCheckErr instanceof LighthouseError &&
                  (hangCheckErr.code === 'PAGE_HUNG' || hangCheckErr.code === 'TARGET_CRASHED')) {
                if (!fatalGatherError) {
                  fatalGatherError = hangCheckErr;
                  baseArtifacts.LighthouseRunWarnings.push(fatalGatherError.friendlyMessage);
                }
                throw fatalGatherError;
              }
              throw hangCheckErr;
            }
          }
        }
        throw err;
      } finally {
        if (isFinalPhase) {
          log.timeEnd(status);
        }
      }
    });

    await artifactPromise.catch((err) => {
      if (err === fatalGatherError) {
        if (hasReportedFatalGatherError) return;
        hasReportedFatalGatherError = true;
      }
      Sentry.captureException(err, {
        tags: {gatherer: artifactDefn.id, phase},
        level: 'error',
      });
      log.error(artifactDefn.id, err.message);
    });
    artifactState[phase][artifactDefn.id] = artifactPromise;
  }
}

/**
 * @param {LH.Config.AnyArtifactDefn} artifact
 * @param {Record<string, LH.Gatherer.PhaseResult>} artifactsById
 * @return {Promise<Dependencies>}
 */
async function collectArtifactDependencies(artifact, artifactsById) {
  if (!artifact.dependencies) return /** @type {Dependencies} */ ({});

  const dependencyPromises = Object.entries(artifact.dependencies).map(
    async ([dependencyName, dependency]) => {
      const dependencyArtifact = artifactsById[dependency.id];
      if (dependencyArtifact === undefined) throw new Error(`"${dependency.id}" did not run`);
      if (dependencyArtifact instanceof Error) {
        throw createDependencyError(dependency, dependencyArtifact);
      }

      const dependencyPromise = Promise.resolve()
        .then(() => dependencyArtifact)
        .catch(err => Promise.reject(createDependencyError(dependency, err)));

      return [dependencyName, await dependencyPromise];
    }
  );

  return Object.fromEntries(await Promise.all(dependencyPromises));
}

/**
 * Awaits the result of artifact, catching errors to set the artifact to an error instead.
 *
 * @param {ArtifactState} artifactState
 * @return {Promise<Partial<LH.GathererArtifacts>>}
 */
async function awaitArtifacts(artifactState) {
  /** @type {IntermediateArtifacts} */
  const artifacts = {};

  for (const [id, promise] of Object.entries(artifactState.getArtifact)) {
    const artifact = await promise.catch(err => err);
    if (artifact !== undefined) artifacts[id] = artifact;
  }

  return artifacts;
}

export {
  getEmptyArtifactState,
  awaitArtifacts,
  collectPhaseArtifacts,
  collectArtifactDependencies,
};
