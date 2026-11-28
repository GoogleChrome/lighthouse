/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import AnchorElements from '../../../gather/gatherers/anchor-elements.js';
import CrawlableAnchors from '../../../audits/seo/crawlable-anchors.js';
import {LighthouseError} from '../../../lib/lh-error.js';
import {createMockContext} from '../mock-driver.js';

/**
 * @param {Partial<LH.Artifacts.AnchorElement>=} partial
 * @return {LH.Artifacts.AnchorElement}
 */
function mockAnchor(partial = {}) {
  const path = partial.node?.devtoolsNodePath || '1,HTML,1,BODY,1,A';
  return {
    href: '',
    rawHref: '',
    onclick: '',
    role: '',
    name: '',
    text: 'link',
    rel: '',
    target: '',
    id: '',
    attributeNames: [],
    node: {
      lhId: '__nodeid__',
      devtoolsNodePath: path,
      selector: 'body > a',
      nodeLabel: 'link',
      snippet: '<a>link</a>',
      boundingRect: {
        top: 0,
        bottom: 20,
        left: 0,
        right: 100,
        width: 100,
        height: 20,
      },
    },
    ...partial,
  };
}

/**
 * Flushes pending microtasks and I/O turn deterministically without wall-clock timers.
 * @return {Promise<void>}
 */
function flushTurn() {
  return new Promise(resolve => setImmediate(resolve));
}

describe('AnchorElements', () => {
  it('skips DOM domain and listener lookups when there are no anchors', async () => {
    const gatherer = new AnchorElements();
    const mockContext = createMockContext();
    mockContext.driver._executionContext.evaluate.mockResolvedValue([]);

    const artifact = await gatherer.getArtifact(mockContext.asContext());

    expect(artifact).toEqual([]);
    expect(mockContext.driver.defaultSession.sendCommand).not.toHaveBeenCalled();
  });

  it('skips DOM domain and listener lookups when no anchors need listeners', async () => {
    const gatherer = new AnchorElements();
    const mockContext = createMockContext();
    const anchors = [
      mockAnchor({
        href: 'https://example.com/',
        rawHref: 'https://example.com/',
        attributeNames: ['href'],
      }),
      // Empty href attribute still has 'href' in attributeNames.
      mockAnchor({
        href: 'https://example.com/',
        rawHref: '',
        attributeNames: ['href'],
      }),
      mockAnchor({
        href: 'javascript:void(0)',
        rawHref: 'javascript:void(0)',
        attributeNames: ['href'],
      }),
      mockAnchor({
        rawHref: 'mailto:test@example.com',
        attributeNames: ['href'],
      }),
      mockAnchor({
        rawHref: 'file:///tmp/test.html',
        attributeNames: ['href'],
      }),
      mockAnchor({role: 'button', attributeNames: ['role']}),
      mockAnchor({name: 'section-1', attributeNames: ['name']}),
      mockAnchor({id: 'top', attributeNames: ['id']}),
      // Matches crawlable-anchors: `rawHref === '' && id` does not trim `id`.
      mockAnchor({id: ' ', attributeNames: ['id']}),
      mockAnchor({target: '_blank', attributeNames: ['target']}),
      mockAnchor({attributeNames: ['download']}),
      mockAnchor({attributeNames: ['ping']}),
      mockAnchor({rel: 'noopener', attributeNames: ['rel']}),
      mockAnchor({attributeNames: ['hreflang']}),
      mockAnchor({attributeNames: ['type']}),
      mockAnchor({attributeNames: ['referrerpolicy']}),
    ];
    mockContext.driver._executionContext.evaluate.mockResolvedValue(anchors);

    const artifact = await gatherer.getArtifact(mockContext.asContext());

    expect(mockContext.driver.defaultSession.sendCommand).not.toHaveBeenCalled();
    expect(artifact).toEqual(anchors);
    for (const anchor of artifact) {
      expect(anchor.listeners).toBeUndefined();
    }
  });

  it('fetches listeners only for anchors without href/role/name/id/href-associated attrs',
    async () => {
      const gatherer = new AnchorElements();
      const mockContext = createMockContext();

      const withHref = mockAnchor({
        href: 'https://example.com/a',
        rawHref: '/a',
        attributeNames: ['href'],
        node: {...mockAnchor().node, devtoolsNodePath: '1,HTML,1,BODY,1,A'},
      });
      const hreflessHtml = mockAnchor({
        onclick: 'handleClick()',
        attributeNames: ['onclick'],
        node: {...mockAnchor().node, devtoolsNodePath: '1,HTML,1,BODY,2,A'},
      });
      // SVGAElement does not define `name` (left undefined by collectAnchorElements).
      const hreflessSvg = mockAnchor({
        name: undefined,
        attributeNames: ['class'],
        node: {...mockAnchor().node, devtoolsNodePath: '1,HTML,1,BODY,1,SVG,1,A'},
      });
      const missingNode = mockAnchor({
        attributeNames: [],
        node: {...mockAnchor().node, devtoolsNodePath: '1,HTML,1,BODY,3,A'},
      });
      const withRole = mockAnchor({
        role: 'button',
        attributeNames: ['role'],
        node: {...mockAnchor().node, devtoolsNodePath: '1,HTML,1,BODY,4,A'},
      });

      const anchors = [withHref, hreflessHtml, hreflessSvg, missingNode, withRole];
      mockContext.driver._executionContext.evaluate.mockResolvedValue(anchors);

      const pathToListeners = new Map([
        ['1,HTML,1,BODY,2,A', [{type: 'click', useCapture: false}]],
        ['1,HTML,1,BODY,1,SVG,1,A', [{type: 'mousedown', useCapture: false}]],
      ]);
      const nodeIdToPath = new Map();
      let nextNodeId = 1;

      mockContext.driver.defaultSession.sendCommand.mockImplementation(
        async (/** @type {string} */ command, /** @type {any} */ params) => {
          if (command === 'DOM.enable' || command === 'DOM.disable') return {};
          if (command === 'DOM.getDocument') return {root: {nodeId: 0}};
          if (command === 'DOM.pushNodeByPathToFrontend') {
            if (params.path === '1,HTML,1,BODY,3,A') {
              throw new Error('No node with given path found');
            }
            const nodeId = nextNodeId++;
            nodeIdToPath.set(nodeId, params.path);
            return {nodeId};
          }
          if (command === 'DOM.resolveNode') {
            return {object: {objectId: `obj-${nodeIdToPath.get(params.nodeId)}`}};
          }
          if (command === 'DOMDebugger.getEventListeners') {
            const path = params.objectId.replace(/^obj-/, '');
            return {listeners: pathToListeners.get(path) || []};
          }
          throw new Error(`Unexpected command: ${command}`);
        }
      );

      const artifact = await gatherer.getArtifact(mockContext.asContext());

      const sendCommand = mockContext.driver.defaultSession.sendCommand;
      expect(sendCommand).toHaveBeenCalledWith('DOM.enable');
      expect(sendCommand).toHaveBeenCalledWith('DOM.getDocument', {depth: -1, pierce: true});
      expect(sendCommand).toHaveBeenCalledWith('DOM.disable');
      expect(sendCommand.findAllInvocations('DOM.pushNodeByPathToFrontend')).toEqual([
        {path: '1,HTML,1,BODY,2,A'},
        {path: '1,HTML,1,BODY,1,SVG,1,A'},
        {path: '1,HTML,1,BODY,3,A'},
      ]);
      expect(sendCommand.findAllInvocations('DOMDebugger.getEventListeners')).toHaveLength(2);

      // Original order preserved; skipped anchors omit `listeners`.
      expect(artifact).toHaveLength(5);
      expect(artifact[0].listeners).toBeUndefined();
      expect(artifact[1].listeners).toEqual([{type: 'click'}]);
      expect(artifact[2].listeners).toEqual([{type: 'mousedown'}]);
      expect(artifact[3].listeners).toEqual([]);
      expect(artifact[4].listeners).toBeUndefined();
    }
  );

  it('fetches listeners for whitespace role/name, empty id, and SVG xlink:href anchors',
    async () => {
      const gatherer = new AnchorElements();
      const mockContext = createMockContext();

      const whitespaceRole = mockAnchor({
        role: '   ',
        attributeNames: ['role'],
        node: {...mockAnchor().node, devtoolsNodePath: '1,HTML,1,BODY,1,A'},
      });
      const whitespaceName = mockAnchor({
        name: '\t\n ',
        attributeNames: ['name'],
        node: {...mockAnchor().node, devtoolsNodePath: '1,HTML,1,BODY,2,A'},
      });
      const emptyId = mockAnchor({
        id: '',
        attributeNames: ['id'],
        node: {...mockAnchor().node, devtoolsNodePath: '1,HTML,1,BODY,3,A'},
      });
      // SVG `<a xlink:href="...">` has resolved `href` but empty `rawHref` and no `href` attr.
      const svgXlinkHref = mockAnchor({
        href: 'https://example.com/',
        rawHref: '',
        name: undefined,
        attributeNames: ['xlink:href'],
        node: {...mockAnchor().node, devtoolsNodePath: '1,HTML,1,BODY,1,SVG,1,A'},
      });

      mockContext.driver._executionContext.evaluate.mockResolvedValue([
        whitespaceRole,
        whitespaceName,
        emptyId,
        svgXlinkHref,
      ]);

      const nodeIdToPath = new Map();
      let nextNodeId = 1;
      mockContext.driver.defaultSession.sendCommand.mockImplementation(
        async (/** @type {string} */ command, /** @type {any} */ params) => {
          if (command === 'DOM.enable' || command === 'DOM.disable') return {};
          if (command === 'DOM.getDocument') return {root: {nodeId: 0}};
          if (command === 'DOM.pushNodeByPathToFrontend') {
            const nodeId = nextNodeId++;
            nodeIdToPath.set(nodeId, params.path);
            return {nodeId};
          }
          if (command === 'DOM.resolveNode') {
            return {object: {objectId: `obj-${nodeIdToPath.get(params.nodeId)}`}};
          }
          if (command === 'DOMDebugger.getEventListeners') {
            return {listeners: [{type: 'click'}]};
          }
          throw new Error(`Unexpected command: ${command}`);
        }
      );

      const artifact = await gatherer.getArtifact(mockContext.asContext());

      const sendCommand = mockContext.driver.defaultSession.sendCommand;
      expect(sendCommand.findAllInvocations('DOM.pushNodeByPathToFrontend')).toEqual([
        {path: '1,HTML,1,BODY,1,A'},
        {path: '1,HTML,1,BODY,2,A'},
        {path: '1,HTML,1,BODY,3,A'},
        {path: '1,HTML,1,BODY,1,SVG,1,A'},
      ]);
      expect(sendCommand.findAllInvocations('DOMDebugger.getEventListeners')).toHaveLength(4);
      for (const anchor of artifact) {
        expect(anchor.listeners).toEqual([{type: 'click'}]);
      }
    }
  );

  it('produces identical crawlable-anchors results vs populating listeners on every anchor',
    async () => {
      /** @return {LH.Artifacts.AnchorElement[]} */
      function buildMatrix() {
        const specs = [
          {
            label: 'valid-href',
            href: 'https://example.com/page',
            rawHref: '/page',
            attributeNames: ['href'],
          },
          {
            label: 'empty-href-resolved',
            href: 'https://example.com/',
            rawHref: '',
            attributeNames: ['href'],
          },
          {
            label: 'empty-href-unresolved',
            href: '',
            rawHref: '',
            attributeNames: ['href'],
          },
          {
            label: 'js-void',
            href: 'javascript:void(0)',
            rawHref: 'javascript:void(0)',
            attributeNames: ['href'],
          },
          {
            label: 'mailto',
            href: 'mailto:test@example.com',
            rawHref: 'mailto:test@example.com',
            attributeNames: ['href'],
          },
          {
            label: 'file-uri',
            href: 'file:///tmp/test.html',
            rawHref: 'file:///tmp/test.html',
            attributeNames: ['href'],
          },
          {label: 'role', role: 'button', attributeNames: ['role']},
          {
            label: 'role-with-bad-href',
            role: 'button',
            rawHref: 'javascript:void(0)',
            attributeNames: ['role', 'href'],
          },
          {label: 'whitespace-role', role: '   ', attributeNames: ['role']},
          {label: 'name', name: 'section', attributeNames: ['name']},
          {label: 'whitespace-name', name: ' \t', attributeNames: ['name']},
          {label: 'id', id: 'top', attributeNames: ['id']},
          {label: 'empty-id', id: '', attributeNames: ['id']},
          {label: 'whitespace-id', id: ' ', attributeNames: ['id']},
          {label: 'attr-target', target: '_blank', attributeNames: ['target']},
          {label: 'attr-download', attributeNames: ['download']},
          {label: 'attr-ping', attributeNames: ['ping']},
          {label: 'attr-rel', rel: 'noopener', attributeNames: ['rel']},
          {label: 'attr-hreflang', attributeNames: ['hreflang']},
          {label: 'attr-type', attributeNames: ['type']},
          {label: 'attr-referrerpolicy', attributeNames: ['referrerpolicy']},
          {label: 'plain-html', attributeNames: []},
          {label: 'onclick-html', onclick: 'go()', attributeNames: ['onclick']},
          {label: 'plain-svg', name: undefined, attributeNames: []},
          {
            label: 'svg-href',
            href: 'https://example.com/svg',
            rawHref: '/svg',
            name: undefined,
            attributeNames: ['href'],
          },
          {
            label: 'svg-xlink-href',
            href: 'https://example.com/svg',
            rawHref: '',
            name: undefined,
            attributeNames: ['xlink:href'],
          },
        ];

        return specs.map(({label, ...partial}, i) => mockAnchor({
          ...partial,
          node: {
            ...mockAnchor().node,
            devtoolsNodePath: `1,HTML,1,BODY,${i},A`,
            snippet: `<a data-case="${label}">link</a>`,
            nodeLabel: label,
          },
        }));
      }

      const url = {finalDisplayedUrl: 'https://example.com/'};

      for (const simulatedListeners of [[{type: 'click'}], []]) {
        const gatherer = new AnchorElements();
        const mockContext = createMockContext();
        mockContext.driver._executionContext.evaluate.mockResolvedValue(buildMatrix());
        mockContext.driver.defaultSession.sendCommand.mockImplementation(
          async (/** @type {string} */ command, /** @type {any} */ params) => {
            if (command === 'DOM.enable' || command === 'DOM.disable') return {};
            if (command === 'DOM.getDocument') return {root: {nodeId: 0}};
            if (command === 'DOM.pushNodeByPathToFrontend') {
              return {nodeId: Number(params.path.split(',')[4]) + 1};
            }
            if (command === 'DOM.resolveNode') {
              return {object: {objectId: `obj-${params.nodeId}`}};
            }
            if (command === 'DOMDebugger.getEventListeners') {
              return {listeners: simulatedListeners};
            }
            throw new Error(`Unexpected command: ${command}`);
          }
        );

        const gatheredAnchors = await gatherer.getArtifact(mockContext.asContext());
        const allPopulatedAnchors = buildMatrix().map(anchor => ({
          ...anchor,
          listeners: simulatedListeners,
        }));

        const gatheredResult = CrawlableAnchors.audit(
          /** @type {any} */ ({AnchorElements: gatheredAnchors, URL: url})
        );
        const baselineResult = CrawlableAnchors.audit(
          /** @type {any} */ ({AnchorElements: allPopulatedAnchors, URL: url})
        );

        expect(gatheredResult.score).toBe(baselineResult.score);
        expect(gatheredResult.details).toEqual(baselineResult.details);
      }
    }
  );

  it('bounds concurrent CDP listener lookups to 16 in flight', async () => {
    const gatherer = new AnchorElements();
    const mockContext = createMockContext();

    const anchors = Array.from({length: 25}, (_, i) => mockAnchor({
      node: {...mockAnchor().node, devtoolsNodePath: `1,HTML,1,BODY,${i},A`},
    }));
    mockContext.driver._executionContext.evaluate.mockResolvedValue(anchors);

    let inFlight = 0;
    let maxInFlight = 0;
    /** @type {Array<() => void>} */
    const resolvers = [];

    mockContext.driver.defaultSession.sendCommand.mockImplementation(
      async (/** @type {string} */ command, /** @type {any} */ params) => {
        if (command === 'DOM.enable' || command === 'DOM.disable') return {};
        if (command === 'DOM.getDocument') return {root: {nodeId: 0}};
        if (command === 'DOM.pushNodeByPathToFrontend') {
          inFlight++;
          maxInFlight = Math.max(maxInFlight, inFlight);
          await new Promise(resolve => resolvers.push(() => resolve(undefined)));
          return {nodeId: Number(params.path.split(',')[4]) + 1};
        }
        if (command === 'DOM.resolveNode') {
          return {object: {objectId: `obj-${params.nodeId}`}};
        }
        if (command === 'DOMDebugger.getEventListeners') {
          inFlight--;
          return {listeners: [{type: 'click'}]};
        }
        throw new Error(`Unexpected command: ${command}`);
      }
    );

    const artifactPromise = gatherer.getArtifact(mockContext.asContext());

    // First wave starts exactly 16 workers and pauses before starting any of the remaining 9.
    await flushTurn();
    expect(resolvers).toHaveLength(16);
    expect(maxInFlight).toBe(16);

    // Release 4 workers; exactly 4 more should start without exceeding 16 in flight.
    for (let i = 0; i < 4; i++) resolvers.shift()?.();
    await flushTurn();
    expect(resolvers).toHaveLength(16);
    expect(maxInFlight).toBe(16);

    // Release all remaining waves until complete.
    while (resolvers.length > 0) {
      while (resolvers.length > 0) resolvers.shift()?.();
      await flushTurn();
    }

    const artifact = await artifactPromise;

    expect(maxInFlight).toBe(16);
    expect(artifact).toHaveLength(25);
    for (const anchor of artifact) {
      expect(anchor.listeners).toEqual([{type: 'click'}]);
    }
  });

  it('calls DOM.disable in finally after in-flight calls settle and propagates TARGET_CRASHED',
    async () => {
      const gatherer = new AnchorElements();
      const mockContext = createMockContext();

      const anchors = Array.from({length: 20}, (_, i) => mockAnchor({
        node: {...mockAnchor().node, devtoolsNodePath: `1,HTML,1,BODY,${i},A`},
      }));
      mockContext.driver._executionContext.evaluate.mockResolvedValue(anchors);

      const crashErr = new LighthouseError(LighthouseError.errors.TARGET_CRASHED);
      let pushCalls = 0;
      let disableCalled = false;
      let commandsAfterDisable = 0;
      /** @type {Array<{resolve: (v: {nodeId: number}) => void, reject: (err: Error) => void}>} */
      const deferreds = [];

      mockContext.driver.defaultSession.sendCommand.mockImplementation(
        async (/** @type {string} */ command) => {
          if (disableCalled) commandsAfterDisable++;
          if (command === 'DOM.enable') return {};
          if (command === 'DOM.getDocument') return {root: {nodeId: 0}};
          if (command === 'DOM.disable') {
            disableCalled = true;
            return {};
          }
          if (command === 'DOM.pushNodeByPathToFrontend') {
            const nodeId = ++pushCalls;
            return new Promise((resolve, reject) => {
              deferreds.push({
                resolve: () => resolve({nodeId}),
                reject,
              });
            });
          }
          if (command === 'DOM.resolveNode') return {object: {objectId: 'obj'}};
          if (command === 'DOMDebugger.getEventListeners') return {listeners: []};
          throw new Error(`Unexpected command: ${command}`);
        }
      );

      const artifactPromise = gatherer.getArtifact(mockContext.asContext());
      await flushTurn();
      expect(deferreds).toHaveLength(16);

      // Fail worker 0 while workers 1..15 are still in flight.
      deferreds[0].reject(crashErr);
      await flushTurn();
      expect(disableCalled).toBe(false);

      // Settle remaining in-flight workers so Promise.allSettled completes and finally runs.
      for (let i = 1; i < deferreds.length; i++) {
        deferreds[i].resolve({nodeId: i + 1});
      }

      await expect(artifactPromise).rejects.toThrow(crashErr);

      expect(disableCalled).toBe(true);
      // Workers stopped after failure instead of queuing remaining anchors (only initial 16).
      expect(pushCalls).toBe(16);
      // All in-flight workers settled before DOM.disable ran.
      expect(commandsAfterDisable).toBe(0);
    }
  );

  it('handles multiple async worker rejections without unhandledRejection events', async () => {
    const gatherer = new AnchorElements();
    const mockContext = createMockContext();

    const anchors = Array.from({length: 20}, (_, i) => mockAnchor({
      node: {...mockAnchor().node, devtoolsNodePath: `1,HTML,1,BODY,${i},A`},
    }));
    mockContext.driver._executionContext.evaluate.mockResolvedValue(anchors);

    const firstErr = new Error('Target closed');
    const secondErr = new Error('Session detached');
    let pushCalls = 0;
    /** @type {Array<{resolve: () => void, reject: (err: Error) => void}>} */
    const deferreds = [];

    mockContext.driver.defaultSession.sendCommand.mockImplementation(
      async (/** @type {string} */ command) => {
        if (command === 'DOM.enable' || command === 'DOM.disable') return {};
        if (command === 'DOM.getDocument') return {root: {nodeId: 0}};
        if (command === 'DOM.pushNodeByPathToFrontend') {
          const nodeId = ++pushCalls;
          return new Promise((resolve, reject) => {
            deferreds.push({
              resolve: () => resolve({nodeId}),
              reject,
            });
          });
        }
        if (command === 'DOM.resolveNode') return {object: {objectId: 'obj'}};
        if (command === 'DOMDebugger.getEventListeners') return {listeners: []};
        throw new Error(`Unexpected command: ${command}`);
      }
    );

    /** @type {Array<unknown>} */
    const unhandledRejections = [];
    /** @param {unknown} reason */
    const onUnhandledRejection = reason => unhandledRejections.push(reason);
    process.on('unhandledRejection', onUnhandledRejection);

    try {
      const artifactPromise = gatherer.getArtifact(mockContext.asContext());
      await flushTurn();
      expect(deferreds).toHaveLength(16);

      deferreds[0].reject(firstErr);
      deferreds[1].reject(secondErr);
      for (let i = 2; i < deferreds.length; i++) {
        deferreds[i].resolve();
      }

      await expect(artifactPromise).rejects.toThrow(firstErr);
      await flushTurn();

      expect(unhandledRejections).toEqual([]);
      expect(pushCalls).toBe(16);
      expect(mockContext.driver.defaultSession.sendCommand).toHaveBeenCalledWith('DOM.disable');
    } finally {
      process.off('unhandledRejection', onUnhandledRejection);
    }
  });

  it('does not call DOM.getDocument or DOM.disable when DOM.enable throws', async () => {
    const gatherer = new AnchorElements();
    const mockContext = createMockContext();

    mockContext.driver._executionContext.evaluate.mockResolvedValue([mockAnchor()]);
    mockContext.driver.defaultSession.sendCommand
      .mockResponse('DOM.enable', () => Promise.reject(new Error('enable failed')));

    await expect(gatherer.getArtifact(mockContext.asContext())).rejects.toThrow('enable failed');

    const sendCommand = mockContext.driver.defaultSession.sendCommand;
    expect(sendCommand).toHaveBeenCalledTimes(1);
    expect(sendCommand).toHaveBeenCalledWith('DOM.enable');
    expect(sendCommand).not.toHaveBeenCalledWith('DOM.getDocument', expect.anything());
    expect(sendCommand).not.toHaveBeenCalledWith('DOM.disable');
  });

  it('calls DOM.disable in finally when DOM.getDocument throws', async () => {
    const gatherer = new AnchorElements();
    const mockContext = createMockContext();

    mockContext.driver._executionContext.evaluate.mockResolvedValue([mockAnchor()]);
    mockContext.driver.defaultSession.sendCommand
      .mockResponse('DOM.enable')
      .mockResponse('DOM.getDocument', () => Promise.reject(new Error('protocol error')))
      .mockResponse('DOM.disable');

    await expect(gatherer.getArtifact(mockContext.asContext())).rejects.toThrow('protocol error');

    expect(mockContext.driver.defaultSession.sendCommand).toHaveBeenCalledWith('DOM.disable');
  });
});
