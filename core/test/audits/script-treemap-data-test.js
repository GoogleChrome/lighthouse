/**
 * @license
 * Copyright 2020 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import ScriptTreemapData_ from '../../audits/script-treemap-data.js';
import {createTestTrace} from '../create-test-trace.js';
import {
  loadSourceMapAndUsageFixture,
  loadSourceMapFixture,
  makeParamsOptional,
} from '../test-utils.js';

const ScriptTreemapData = {
  audit: makeParamsOptional(ScriptTreemapData_.audit),
};

const ROOT_FRAME = 'ROOT_FRAME';
const MAIN_ISOLATE = '12345';

/**
 * @param {string} url
 * @param {number} resourceSize
 * @param {LH.Crdp.Network.ResourceType} resourceType
 */
function generateRecord(url, resourceSize, resourceType) {
  return {
    url,
    resourceSize,
    transferSize: Math.round(resourceSize * 0.6),
    resourceType,
    frameId: ROOT_FRAME,
  };
}

/**
 * @param {{
 *   frameUrl: string,
 *   networkRecords: Array<import('../network-records-to-devtools-log.js').NetworkRequestInput>,
 *   scripts: Array<{
 *     scriptId: string,
 *     url: string,
 *     content?: string,
 *     sourceMapUrl?: string,
 *     frame?: string,
 *     isolate?: string,
 *   }>,
 *   childFrames?: Array<{frame: string}>,
 * }} options
 * @return {LH.Trace}
 */
function createTraceWithScripts({frameUrl, networkRecords, scripts, childFrames}) {
  const trace = createTestTrace({
    frameUrl,
    networkRecords,
    childFrames,
    traceEnd: 5000,
  });

  let ts = 1000_000;
  for (const script of scripts) {
    const isolate = script.isolate ?? MAIN_ISOLATE;
    const frame = script.frame ?? ROOT_FRAME;
    trace.traceEvents.push(/** @type {any} */ ({
      cat: 'disabled-by-default-devtools.target-rundown',
      name: 'ScriptCompiled',
      ph: 'I',
      pid: 1111,
      tid: 222,
      ts: ts++,
      args: {
        data: {
          isolate,
          scriptId: script.scriptId,
          frame,
        },
      },
    }));
    trace.traceEvents.push(/** @type {any} */ ({
      cat: 'disabled-by-default-devtools.v8-source-rundown',
      name: 'ScriptCatchup',
      ph: 'X',
      pid: 1111,
      tid: 222,
      ts: ts++,
      dur: 1,
      args: {
        data: {
          isolate,
          scriptId: script.scriptId,
          url: script.url,
          ...(script.sourceMapUrl ? {sourceMapUrl: script.sourceMapUrl} : {}),
        },
      },
    }));
    if (script.content !== undefined) {
      trace.traceEvents.push(/** @type {any} */ ({
        cat: 'disabled-by-default-devtools.v8-source-rundown-sources',
        name: 'ScriptCatchup',
        ph: 'X',
        pid: 1111,
        tid: 222,
        ts: ts++,
        dur: 1,
        args: {
          data: {
            isolate,
            scriptId: script.scriptId,
            length: script.content.length,
            sourceText: script.content,
          },
        },
      }));
    }
  }

  return trace;
}

describe('ScriptTreemapData audit', () => {
  describe('squoosh fixture', () => {
    /** @type {LH.Audit.Details.TreemapData} */
    let treemapData;
    before(async () => {
      const context = {computedCache: new Map(), settings: {}};
      const {map, content, usage} = loadSourceMapAndUsageFixture('squoosh');
      expect(map.sourceRoot).not.toBeTruthy();
      const mainUrl = 'https://squoosh.app/';
      const scriptUrl = 'https://squoosh.app/main-app.js';
      const noMapUrl = 'https://sqoosh.app/no-map-or-usage.js';
      const noMapContent = '// hi';
      const networkRecords = [
        generateRecord(mainUrl, 1000, 'Document'),
        generateRecord(scriptUrl, content.length, 'Script'),
        generateRecord(noMapUrl, noMapContent.length, 'Script'),
      ];

      const trace = createTraceWithScripts({
        frameUrl: mainUrl,
        networkRecords,
        scripts: [
          {
            scriptId: 'squoosh',
            url: scriptUrl,
            content,
            sourceMapUrl: `${scriptUrl}.map`,
          },
          {
            scriptId: '1',
            url: noMapUrl,
            content: noMapContent,
          },
        ],
      });

      const artifacts = {
        Trace: trace,
        JsUsage: {[usage.scriptId]: usage},
        SourceMaps: [{scriptId: 'squoosh', scriptUrl, sourceMapUrl: `${scriptUrl}.map`, map}],
        HostDPR: 1,
      };
      const results = await ScriptTreemapData.audit(artifacts, context);
      if (!results.details || results.details.type !== 'treemap-data') {
        throw new Error('should not happen.');
      }

      treemapData = results.details;
    });

    it('has nodes', () => {
      expect(treemapData.nodes.find((s) => s.name === 'https://sqoosh.app/no-map-or-usage.js')).
toMatchInlineSnapshot(`
Object {
  "encodedBytes": 3,
  "name": "https://sqoosh.app/no-map-or-usage.js",
  "resourceBytes": 5,
}
`);

      const bundleNode = treemapData.nodes.find(s => s.name === 'https://squoosh.app/main-app.js');
      // @ts-expect-error
      const unmapped = bundleNode.children.find(m => m.name === '(unmapped)');
      expect(unmapped).toMatchInlineSnapshot(`
Object {
  "name": "(unmapped)",
  "resourceBytes": 10061,
  "unusedBytes": 3760,
}
`);

      expect(treemapData.nodes).toMatchSnapshot();
    });
  });

  describe('coursehero fixture', () => {
    /** @type {LH.Audit.Details.TreemapData} */
    let treemapData;
    before(async () => {
      const context = {computedCache: new Map(), settings: {}};
      const {map, content} = loadSourceMapFixture('coursehero-bundle-1');
      expect(map.sourceRoot).toBeTruthy();
      const mainUrl = 'https://courshero.com/';
      const scriptUrl1 = 'https://courshero.com/script1.js';
      const scriptUrl2 = 'https://courshero.com/script2.js';
      const networkRecords = [
        generateRecord(mainUrl, 1000, 'Document'),
        generateRecord(scriptUrl1, content.length, 'Script'),
        generateRecord(scriptUrl2, content.length, 'Script'),
      ];

      const trace = createTraceWithScripts({
        frameUrl: mainUrl,
        networkRecords,
        scripts: [
          {scriptId: '1', url: scriptUrl1, content, sourceMapUrl: `${scriptUrl1}.map`},
          {scriptId: '2', url: scriptUrl2, content, sourceMapUrl: `${scriptUrl2}.map`},
        ],
      });

      const artifacts = {
        Trace: trace,
        // Audit should still work even without usage data.
        JsUsage: {},
        SourceMaps: [
          {scriptId: '1', scriptUrl: scriptUrl1, sourceMapUrl: `${scriptUrl1}.map`, map},
          {scriptId: '2', scriptUrl: scriptUrl2, sourceMapUrl: `${scriptUrl2}.map`, map},
        ],
        HostDPR: 1,
      };
      const results = await ScriptTreemapData.audit(artifacts, context);
      if (!results.details || results.details.type !== 'treemap-data') {
        throw new Error('should not happen.');
      }

      treemapData = results.details;
    });

    it('has nodes', () => {
      expect(treemapData.nodes).toMatchSnapshot();
    });

    it('finds duplicates', () => {
      // @ts-ignore all these children exist.
      const leafNode = treemapData.nodes[0].
        children[0].
        children[0].
        children[0].
        children[0].
        children[0].duplicatedNormalizedModuleName;
      expect(leafNode).toBe('coursehero:///Control/assets/js/vendor/jquery.typeahead.js');
    });
  });

  it('deduplicates non-inline scripts that share the same network record', async () => {
    const context = {computedCache: new Map(), settings: {}};
    const {map, content} = loadSourceMapAndUsageFixture('squoosh');
    const mainUrl = 'https://example.com/';
    const scriptUrl = 'https://example.com/script.js';
    const networkRecords = [
      generateRecord(mainUrl, 100, 'Document'),
      generateRecord(scriptUrl, content.length, 'Script'),
    ];

    const trace = createTraceWithScripts({
      frameUrl: mainUrl,
      networkRecords,
      scripts: [
        {scriptId: '1', url: scriptUrl, content, sourceMapUrl: `${scriptUrl}.map`},
        {scriptId: '2', url: scriptUrl, content, sourceMapUrl: `${scriptUrl}.map`},
        {scriptId: '3', url: mainUrl, content: 'inline1()'},
        {scriptId: '4', url: mainUrl, content: 'inline2()'},
      ],
    });

    const artifacts = {
      Trace: trace,
      JsUsage: {},
      SourceMaps: [
        {scriptId: '1', scriptUrl, sourceMapUrl: `${scriptUrl}.map`, map},
        {scriptId: '2', scriptUrl, sourceMapUrl: `${scriptUrl}.map`, map},
      ],
      HostDPR: 1,
    };

    const results = await ScriptTreemapData.audit(artifacts, context);
    if (!results.details || results.details.type !== 'treemap-data') {
      throw new Error('should not happen.');
    }

    expect(results.details.nodes).toHaveLength(2);
    expect(results.details.nodes[0]).toMatchObject({
      name: scriptUrl,
      resourceBytes: 83748,
    });
    expect(results.details.nodes[1].children).toHaveLength(2);

    /**
     * @param {LH.Treemap.Node} node
     * @return {string[]}
     */
    function collectDuplicatedModules(node) {
      /** @type {string[]} */
      const dupes = [];
      if (node.duplicatedNormalizedModuleName) dupes.push(node.duplicatedNormalizedModuleName);
      for (const child of node.children || []) {
        dupes.push(...collectDuplicatedModules(child));
      }
      return dupes;
    }
    expect(collectDuplicatedModules(results.details.nodes[0])).toEqual([]);
  });

  it('does not apply main-isolate JsUsage to colliding scriptIds in another isolate', async () => {
    const context = {computedCache: new Map(), settings: {}};
    const mainUrl = 'https://example.com/';
    const mainScriptUrl = 'https://example.com/main.js';
    const oopifScriptUrl = 'https://other.example.com/iframe.js';
    const mainContent = 'console.log("main");';
    const oopifContent = 'console.log("oopif script with different length");';

    const trace = createTraceWithScripts({
      frameUrl: mainUrl,
      networkRecords: [
        generateRecord(mainUrl, 100, 'Document'),
        generateRecord(mainScriptUrl, mainContent.length, 'Script'),
        generateRecord(oopifScriptUrl, oopifContent.length, 'Script'),
      ],
      childFrames: [{frame: 'OOPIF_FRAME'}],
      scripts: [
        {
          scriptId: '1',
          url: mainScriptUrl,
          content: mainContent,
          frame: ROOT_FRAME,
          isolate: MAIN_ISOLATE,
        },
        {
          scriptId: '1',
          url: oopifScriptUrl,
          content: oopifContent,
          frame: 'OOPIF_FRAME',
          isolate: '99999',
        },
      ],
    });

    const artifacts = {
      Trace: trace,
      JsUsage: {
        '1': {
          scriptId: '1',
          functions: [{
            functionName: '',
            isBlockCoverage: true,
            ranges: [{startOffset: 0, endOffset: mainContent.length, count: 0}],
          }],
        },
      },
      SourceMaps: [],
      HostDPR: 1,
    };

    const results = await ScriptTreemapData.audit(artifacts, context);
    if (!results.details || results.details.type !== 'treemap-data') {
      throw new Error('should not happen.');
    }

    const mainNode = results.details.nodes.find(n => n.name === mainScriptUrl);
    const oopifNode = results.details.nodes.find(n => n.name === oopifScriptUrl);
    expect(mainNode?.unusedBytes).toBe(mainContent.length);
    expect(oopifNode?.unusedBytes).toBeUndefined();
  });

  it('matches OOPIF JsUsage entries keyed by frameId:scriptId', async () => {
    const context = {computedCache: new Map(), settings: {}};
    const mainUrl = 'https://example.com/';
    const mainScriptUrl = 'https://example.com/main.js';
    const oopifScriptUrl = 'https://other.example.com/iframe.js';
    const mainContent = 'console.log("main");';
    const oopifContent = 'console.log("oopif script with different length");';

    const trace = createTraceWithScripts({
      frameUrl: mainUrl,
      networkRecords: [
        generateRecord(mainUrl, 100, 'Document'),
        generateRecord(mainScriptUrl, mainContent.length, 'Script'),
        generateRecord(oopifScriptUrl, oopifContent.length, 'Script'),
      ],
      childFrames: [{frame: 'OOPIF_FRAME'}],
      scripts: [
        {
          scriptId: '1',
          url: mainScriptUrl,
          content: mainContent,
          frame: ROOT_FRAME,
          isolate: MAIN_ISOLATE,
        },
        {
          scriptId: '1',
          url: oopifScriptUrl,
          content: oopifContent,
          frame: 'OOPIF_FRAME',
          isolate: '99999',
        },
      ],
    });

    const artifacts = {
      Trace: trace,
      JsUsage: {
        '1': {
          scriptId: '1',
          functions: [{
            functionName: '',
            isBlockCoverage: true,
            ranges: [{startOffset: 0, endOffset: mainContent.length, count: 0}],
          }],
        },
        'OOPIF_FRAME:1': {
          scriptId: 'OOPIF_FRAME:1',
          functions: [{
            functionName: '',
            isBlockCoverage: true,
            ranges: [
              {startOffset: 0, endOffset: oopifContent.length, count: 1},
              {startOffset: 10, endOffset: 30, count: 0},
            ],
          }],
        },
      },
      SourceMaps: [],
      HostDPR: 1,
    };

    const results = await ScriptTreemapData.audit(artifacts, context);
    if (!results.details || results.details.type !== 'treemap-data') {
      throw new Error('should not happen.');
    }

    const mainNode = results.details.nodes.find(n => n.name === mainScriptUrl);
    const oopifNode = results.details.nodes.find(n => n.name === oopifScriptUrl);
    expect(mainNode?.unusedBytes).toBe(mainContent.length);
    expect(oopifNode?.unusedBytes).toBe(20);
  });
});
