/**
 * @license
 * Copyright 2019 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import SourceMaps from '../../../gather/gatherers/source-maps.js';
import {createMockContext} from '../mock-driver.js';

const mapJson = JSON.stringify({
  version: 3,
  file: 'out.js',
  sourceRoot: '',
  sources: ['foo.js', 'bar.js'],
  names: ['src', 'maps', 'are', 'fun'],
  mappings: 'AAgBC,SAAQ,CAAEA',
});

describe('SourceMaps gatherer', () => {
  /**
   * `script` mocks the `sourceMapURL` and `url` seen from the protocol.
   * `map` mocks the (JSON) of the source maps that `Runtime.evaluate` returns.
   * `resolvedSourceMapUrl` is used to assert that the SourceMaps gatherer is using the expected
   *                        url to fetch the source map.
   * `fetchError` mocks an error that happens in the page. Only fetch error message make sense.
   * @param {Array<{script: Partial<LH.Artifacts.Script> & {name: string, sourceMapURL: string}, map?: string|null, status?: number, resolvedSourceMapUrl?: string, fetchError?: string}>} mapsAndScripts
   * @return {Promise<LH.Artifacts['SourceMaps']>}
   */
  async function runSourceMaps(mapsAndScripts) {
    // pre-condition: should only define map or fetchError, not both.
    for (const {map, fetchError} of mapsAndScripts) {
      if (map && fetchError) {
        throw new Error('should only define map or fetchError, not both.');
      }
    }

    const mockContext = createMockContext();
    const driver = mockContext.driver;

    /** @type {LH.Artifacts.Script[]} */
    const Scripts = [];

    for (const mapAndScript of mapsAndScripts) {
      const {
        script,
        map,
        status = null,
        resolvedSourceMapUrl,
        fetchError,
      } = mapAndScript;

      Scripts.push(/** @type {LH.Artifacts.Script} */ (script));

      if (script.sourceMapURL.startsWith('data:')) {
        // Only the source maps that need to be fetched use the `fetchMock` code path.
        continue;
      }

      driver.fetcher.fetchResource.mockImplementationOnce(async (sourceMapUrl) => {
        // Check that the source map url was resolved correctly.
        if (resolvedSourceMapUrl) {
          expect(sourceMapUrl).toBe(resolvedSourceMapUrl);
        }

        if (fetchError) {
          throw new Error(fetchError);
        }

        return {content: map ?? null, status};
      });
    }

    const sourceMaps = new SourceMaps();
    return sourceMaps.getArtifact({
      ...mockContext.asContext(),
      dependencies: {Scripts},
    });
  }

  /** @param {string} data */
  function makeJsonDataUrl(data) {
    return 'data:application/json;charset=utf-8;base64,' + Buffer.from(data).toString('base64');
  }

  it('ignores script with no source map url', async () => {
    const artifact = await runSourceMaps([
      {
        script: {
          name: 'http://www.example.com/script.js',
          sourceMapURL: '',
        },
        map: null,
      },
    ]);
    expect(artifact).toEqual([]);
  });

  it('fetches map for script with source map url', async () => {
    const mapsAndEvents = [
      {
        script: {
          name: 'http://www.example.com/bundle.js',
          sourceMapURL: 'http://www.example.com/bundle.js.map',
        },
        map: mapJson,
        resolvedSourceMapUrl: 'http://www.example.com/bundle.js.map',
      },
    ];
    const artifact = await runSourceMaps(mapsAndEvents);
    expect(artifact).toEqual([
      {
        scriptUrl: mapsAndEvents[0].script.name,
        sourceMapUrl: mapsAndEvents[0].script.sourceMapURL,
        map: JSON.parse(mapsAndEvents[0].map),
      },
    ]);
  });

  it('fetches map for script with relative source map url', async () => {
    const mapsAndEvents = [
      {
        script: {
          name: 'http://www.example.com/path/bundle.js',
          sourceMapURL: 'bundle.js.map',
        },
        map: mapJson,
        resolvedSourceMapUrl: 'http://www.example.com/path/bundle.js.map',
      },
      {
        script: {
          name: 'http://www.example.com/path/bundle.js',
          sourceMapURL: '../bundle.js.map',
        },
        map: mapJson,
        resolvedSourceMapUrl: 'http://www.example.com/bundle.js.map',
      },
      {
        script: {
          name: 'http://www.example.com/path/bundle.js',
          sourceMapURL: 'http://www.example-2.com/path/bundle.js',
        },
        map: mapJson,
        resolvedSourceMapUrl: 'http://www.example-2.com/path/bundle.js',
      },
    ];
    const artifacts = await runSourceMaps(mapsAndEvents);
    expect(artifacts).toEqual([
      {
        scriptUrl: mapsAndEvents[0].script.name,
        sourceMapUrl: 'http://www.example.com/path/bundle.js.map',
        map: JSON.parse(mapsAndEvents[0].map),
      },
      {
        scriptUrl: mapsAndEvents[1].script.name,
        sourceMapUrl: 'http://www.example.com/bundle.js.map',
        map: JSON.parse(mapsAndEvents[1].map),
      },
      {
        scriptUrl: mapsAndEvents[2].script.name,
        sourceMapUrl: mapsAndEvents[2].script.sourceMapURL,
        map: JSON.parse(mapsAndEvents[2].map),
      },
    ]);
  });

  it('throws an error message when fetching map returns bad status code', async () => {
    const mapsAndEvents = [
      {
        script: {
          name: 'http://www.example.com/bundle.js',
          sourceMapURL: 'http://www.example.com/bundle.js.map',
        },
        status: 404,
        map: null,
      },
    ];
    const artifact = await runSourceMaps(mapsAndEvents);
    expect(artifact).toEqual([
      {
        scriptUrl: mapsAndEvents[0].script.name,
        sourceMapUrl: mapsAndEvents[0].script.sourceMapURL,
        errorMessage: 'Error: Failed fetching source map (404)',
        map: undefined,
      },
    ]);
  });

  it('generates an error message when fetching map fails', async () => {
    const mapsAndEvents = [
      {
        script: {
          name: 'http://www.example.com/bundle.js',
          sourceMapURL: 'http://www.example.com/bundle.js.map',
        },
        fetchError: 'Failed fetching source map',
      },
    ];
    const artifact = await runSourceMaps(mapsAndEvents);
    expect(artifact).toEqual([
      {
        scriptUrl: mapsAndEvents[0].script.name,
        sourceMapUrl: mapsAndEvents[0].script.sourceMapURL,
        errorMessage: 'Error: Failed fetching source map',
        map: undefined,
      },
    ]);
  });

  it('generates an error message when map url cannot be resolved', async () => {
    const mapsAndEvents = [
      {
        script: {
          name: 'http://www.example.com/bundle.js',
          sourceMapURL: 'http://',
        },
      },
    ];
    const artifact = await runSourceMaps(mapsAndEvents);
    expect(artifact).toEqual([
      {
        scriptUrl: mapsAndEvents[0].script.name,
        sourceMapUrl: undefined,
        errorMessage: 'Could not resolve map url: http://',
        map: undefined,
      },
    ]);
  });

  it('deduplicates fetches for scripts sharing the same resolved source map url', async () => {
    const mockContext = createMockContext();
    const driver = mockContext.driver;

    driver.fetcher.fetchResource.mockImplementation(async (sourceMapUrl) => {
      expect(sourceMapUrl).toBe('http://www.example.com/bundle.js.map');
      return {content: mapJson, status: 200};
    });

    const Scripts = /** @type {LH.Artifacts.Script[]} */ ([
      {
        scriptId: '1',
        name: 'http://www.example.com/bundle.js',
        sourceMapURL: 'bundle.js.map',
      },
      {
        scriptId: '2',
        name: 'http://www.example.com/bundle.js',
        sourceMapURL: 'http://www.example.com/bundle.js.map',
      },
    ]);

    const sourceMaps = new SourceMaps();
    const artifact = await sourceMaps.getArtifact({
      ...mockContext.asContext(),
      dependencies: {Scripts},
    });

    expect(driver.fetcher.fetchResource).toHaveBeenCalledTimes(1);
    expect(artifact).toEqual([
      {
        scriptId: '1',
        scriptUrl: 'http://www.example.com/bundle.js',
        sourceMapUrl: 'http://www.example.com/bundle.js.map',
        map: JSON.parse(mapJson),
      },
      {
        scriptId: '2',
        scriptUrl: 'http://www.example.com/bundle.js',
        sourceMapUrl: 'http://www.example.com/bundle.js.map',
        map: JSON.parse(mapJson),
      },
    ]);
  });

  it('parses map from a base64 data url', async () => {
    const mapsAndEvents = [
      {
        script: {
          name: 'http://www.example.com/bundle.js',
          sourceMapURL: makeJsonDataUrl(mapJson),
        },
      },
    ];
    const artifact = await runSourceMaps(mapsAndEvents);
    expect(artifact).toEqual([
      {
        scriptUrl: mapsAndEvents[0].script.name,
        sourceMapUrl: undefined,
        map: JSON.parse(mapJson),
      },
    ]);
  });

  it('parses map from a data url that is not base64 encoded', async () => {
    const mapsAndEvents = [
      {
        script: {
          name: 'http://www.example.com/bundle-1.js',
          sourceMapURL: 'data:application/json;charset=utf-8,' + encodeURIComponent(mapJson),
        },
      },
      {
        // Not percent-encoded at all, and the JSON itself contains commas.
        script: {
          name: 'http://www.example.com/bundle-2.js',
          sourceMapURL: 'data:application/json,' + mapJson,
        },
      },
    ];
    const artifact = await runSourceMaps(mapsAndEvents);
    expect(artifact).toEqual([
      {
        scriptUrl: mapsAndEvents[0].script.name,
        sourceMapUrl: undefined,
        map: JSON.parse(mapJson),
      },
      {
        scriptUrl: mapsAndEvents[1].script.name,
        sourceMapUrl: undefined,
        map: JSON.parse(mapJson),
      },
    ]);
  });

  it('generates an error message when a data url has no data', async () => {
    const mapsAndEvents = [
      {
        script: {
          name: 'http://www.example.com/bundle.js',
          sourceMapURL: 'data:application/json;base64',
        },
      },
    ];
    const artifact = await runSourceMaps(mapsAndEvents);
    expect(artifact).toEqual([
      {
        scriptUrl: mapsAndEvents[0].script.name,
        sourceMapUrl: undefined,
        errorMessage: 'Error: Map data URL has no data',
      },
    ]);
  });

  it('accepts index maps', async () => {
    const sectionMap = JSON.parse(mapJson);
    const indexMapJson = JSON.stringify({
      version: 3,
      sources: [],
      sections: [
        {offset: {line: 0, column: 0}, map: sectionMap},
        {offset: {line: 1, column: 0}, url: 'http://www.example.com/other.js.map'},
        {offset: {line: 2, column: 0}, map: sectionMap},
      ],
    });
    const mapsAndEvents = [
      {
        script: {
          name: 'http://www.example.com/bundle.js',
          sourceMapURL: 'http://www.example.com/bundle.js.map',
        },
        map: indexMapJson,
      },
      {
        script: {
          name: 'http://www.example.com/bundle-2.js',
          sourceMapURL: makeJsonDataUrl(indexMapJson),
        },
      },
    ];
    const expectedMap = {
      version: 3,
      sources: [],
      sections: [
        {offset: {line: 0, column: 0}, map: sectionMap},
        {offset: {line: 2, column: 0}, map: sectionMap},
      ],
    };
    const artifact = await runSourceMaps(mapsAndEvents);
    expect(artifact).toEqual([
      {
        scriptUrl: mapsAndEvents[0].script.name,
        sourceMapUrl: mapsAndEvents[0].script.sourceMapURL,
        map: expectedMap,
      },
      {
        scriptUrl: mapsAndEvents[1].script.name,
        sourceMapUrl: undefined,
        map: expectedMap,
      },
    ]);
  });

  it('accepts index maps without a top-level `sources`', async () => {
    const sectionMap = JSON.parse(mapJson);
    const mapsAndEvents = [
      {
        script: {
          name: 'http://www.example.com/bundle.js',
          sourceMapURL: 'http://www.example.com/bundle.js.map',
        },
        map: JSON.stringify({
          version: 3,
          file: 'bundle.js',
          sections: [
            null,
            {offset: {line: 0, column: 0}, map: sectionMap},
            {offset: {line: 3, column: 20}, map: sectionMap},
          ],
        }),
      },
    ];
    const artifact = await runSourceMaps(mapsAndEvents);
    expect(artifact).toEqual([
      {
        scriptUrl: mapsAndEvents[0].script.name,
        sourceMapUrl: mapsAndEvents[0].script.sourceMapURL,
        map: {
          version: 3,
          file: 'bundle.js',
          sections: [
            {offset: {line: 0, column: 0}, map: sectionMap},
            {offset: {line: 3, column: 20}, map: sectionMap},
          ],
        },
      },
    ]);
  });

  it('generates an error message when an index map section is invalid', async () => {
    const sectionMap = JSON.parse(mapJson);
    const invalidSections = [
      {offset: {line: 0, column: 0}, map: {version: 3}},
      {offset: {line: 0, column: 0}, map: {version: 3, sources: [], mappings: null}},
      {map: sectionMap},
      {offset: null, map: sectionMap},
      {offset: {line: 0}, map: sectionMap},
      {offset: {line: '0', column: 0}, map: sectionMap},
    ];
    const mapsAndEvents = invalidSections.map((section, i) => ({
      script: {
        name: `http://www.example.com/bundle-${i}.js`,
        sourceMapURL: `http://www.example.com/bundle-${i}.js.map`,
      },
      map: JSON.stringify({version: 3, sections: [section]}),
    }));
    const artifact = await runSourceMaps(mapsAndEvents);
    expect(artifact).toEqual(mapsAndEvents.map(({script}) => ({
      scriptUrl: script.name,
      sourceMapUrl: script.sourceMapURL,
      errorMessage: 'Error: Map has an invalid section',
      map: undefined,
    })));
  });

  it('generates an error message when `sections` is not a list', async () => {
    const mapsAndEvents = [null, {}, 'sections'].map((sections, i) => ({
      script: {
        name: `http://www.example.com/bundle-${i}.js`,
        sourceMapURL: `http://www.example.com/bundle-${i}.js.map`,
      },
      // A regular map otherwise, so only `sections` can make it invalid.
      map: JSON.stringify({...JSON.parse(mapJson), sections}),
    }));
    const artifact = await runSourceMaps(mapsAndEvents);
    expect(artifact).toEqual(mapsAndEvents.map(({script}) => ({
      scriptUrl: script.name,
      sourceMapUrl: script.sourceMapURL,
      errorMessage: 'Error: Map has no `sections` list',
      map: undefined,
    })));
  });

  it('generates an error message when map has no sources', async () => {
    const mapsAndEvents = [
      {
        script: {
          name: 'http://www.example.com/bundle.js',
          sourceMapURL: 'http://www.example.com/bundle.js.map',
        },
        map: JSON.stringify({version: 3, mappings: 'AAAA'}),
      },
    ];
    const artifact = await runSourceMaps(mapsAndEvents);
    expect(artifact).toEqual([
      {
        scriptUrl: mapsAndEvents[0].script.name,
        sourceMapUrl: mapsAndEvents[0].script.sourceMapURL,
        errorMessage: 'Error: Map has no `sources` list',
        map: undefined,
      },
    ]);
  });

  it('generates an error message when map has no mappings or sections', async () => {
    const mapsAndEvents = [
      {
        script: {
          name: 'http://www.example.com/bundle.js',
          sourceMapURL: 'http://www.example.com/bundle.js.map',
        },
        map: JSON.stringify({version: 3, sources: []}),
      },
    ];
    const artifact = await runSourceMaps(mapsAndEvents);
    expect(artifact).toEqual([
      {
        scriptUrl: mapsAndEvents[0].script.name,
        sourceMapUrl: mapsAndEvents[0].script.sourceMapURL,
        errorMessage: 'Error: Map has no `mappings` field',
        map: undefined,
      },
    ]);
  });

  it('generates an error message when parsing map fails', async () => {
    const mapsAndEvents = [
      {
        script: {
          name: 'http://www.example.com/bundle.js',
          sourceMapURL: 'http://www.example.com/bundle.js.map',
        },
        map: '{{}',
      },
      {
        script: {
          name: 'http://www.example.com/bundle-2.js',
          sourceMapURL: makeJsonDataUrl('{};'),
        },
      },
    ];
    const artifact = await runSourceMaps(mapsAndEvents);
    expect(artifact).toEqual([
      {
        scriptUrl: mapsAndEvents[0].script.name,
        sourceMapUrl: mapsAndEvents[0].script.sourceMapURL,
        // This message was changed in Node 20, check for old and new versions.
        // eslint-disable-next-line max-len
        errorMessage: expect.stringMatching(/(Expected property name|Unexpected token).*at position 1/),
        map: undefined,
      },
      {
        scriptUrl: mapsAndEvents[1].script.name,
        sourceMapUrl: undefined,
        // This message was changed in Node 20, check for old and new versions.
        // eslint-disable-next-line max-len
        errorMessage: expect.stringMatching(/(Unexpected non-whitespace|Unexpected token).*at position 2/),
        map: undefined,
      },
    ]);
  });
});
