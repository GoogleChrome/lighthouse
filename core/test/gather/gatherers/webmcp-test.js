/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import {setTimeout} from 'timers/promises';

import WebMCP from '../../../gather/gatherers/webmcp.js';
import {createMockContext} from '../mock-driver.js';

describe('WebMCP Gatherer', () => {
  it('collects tools from events', async () => {
    const gatherer = new WebMCP();
    const mockContext = createMockContext();
    mockContext.driver._executionContext.evaluate.mockResolvedValue(true);

    const eventData = {
      tools: [
        {
          name: 'new_tool',
          description: 'A new tool',
          inputSchema: {type: 'object'},
          frameId: 'F1',
        },
      ],
    };

    mockContext.driver.defaultSession.on
      .mockEvent('WebMCP.toolsAdded', eventData);

    mockContext.driver.defaultSession.sendCommand
      .mockResponse('WebMCP.enable')
      .mockResponse('WebMCP.disable');

    await gatherer.startInstrumentation(mockContext.asContext());
    await setTimeout(0);
    await gatherer.stopInstrumentation(mockContext.asContext());

    const artifact = await gatherer.getArtifact(mockContext.asContext());

    // Should have 1 tool from event
    expect(artifact.tools.length).toEqual(1);
    expect(artifact.tools[0].name).toEqual('new_tool');
    expect(artifact.isSupported).toEqual(true);
  });

  it('removes duplicates', async () => {
    const gatherer = new WebMCP();
    const mockContext = createMockContext();
    mockContext.driver._executionContext.evaluate.mockResolvedValue(true);

    const eventData1 = {
      tools: [
        {
          name: 'tool1',
          description: 'First tool',
          inputSchema: {type: 'object'},
          frameId: 'F1',
        },
      ],
    };

    const eventData2 = {
      tools: [
        {
          name: 'tool1',
          description: 'Duplicate tool',
          inputSchema: {type: 'object'},
          frameId: 'F1',
        },
      ],
    };

    mockContext.driver.defaultSession.on
      .mockEvent('WebMCP.toolsAdded', eventData1)
      .mockEvent('WebMCP.toolsAdded', eventData2);

    mockContext.driver.defaultSession.sendCommand
      .mockResponse('WebMCP.enable')
      .mockResponse('WebMCP.disable');

    await gatherer.startInstrumentation(mockContext.asContext());
    await setTimeout(0);
    await gatherer.stopInstrumentation(mockContext.asContext());

    const artifact = await gatherer.getArtifact(mockContext.asContext());

    // Should only have 1 tool because of deduplication
    expect(artifact.tools.length).toEqual(1);
    expect(artifact.tools[0].name).toEqual('tool1');
    expect(artifact.tools[0].description).toEqual('Duplicate tool');
  });

  it('removes tools on toolsRemoved event', async () => {
    const gatherer = new WebMCP();
    const mockContext = createMockContext();
    mockContext.driver._executionContext.evaluate.mockResolvedValue(true);

    const addEventData = {
      tools: [
        {
          name: 'tool_to_remove',
          description: 'A tool to be removed',
          inputSchema: {type: 'object'},
          frameId: 'F1',
        },
      ],
    };

    const removeEventData = {
      tools: [
        {
          name: 'tool_to_remove',
          description: 'A tool to be removed',
          inputSchema: {type: 'object'},
          frameId: 'F1',
        },
      ],
    };

    mockContext.driver.defaultSession.on
      .mockEvent('WebMCP.toolsAdded', addEventData)
      .mockEvent('WebMCP.toolsRemoved', removeEventData);

    mockContext.driver.defaultSession.sendCommand
      .mockResponse('WebMCP.enable')
      .mockResponse('WebMCP.disable');

    await gatherer.startInstrumentation(mockContext.asContext());
    await setTimeout(0);
    await gatherer.stopInstrumentation(mockContext.asContext());

    const artifact = await gatherer.getArtifact(mockContext.asContext());

    // Should be empty
    expect(artifact.tools.length).toEqual(0);
  });

  it('keeps tools with the same name but different toolIds', async () => {
    const gatherer = new WebMCP();
    const mockContext = createMockContext();
    mockContext.driver._executionContext.evaluate.mockResolvedValue(true);

    mockContext.driver.defaultSession.on
      .mockEvent('WebMCP.toolsAdded', {
        tools: [
          {toolId: 'T1', name: 'search', description: 'Top frame', frameId: 'F1'},
          {toolId: 'T2', name: 'search', description: 'Child frame', frameId: 'F2'},
        ],
      });
    mockContext.driver.defaultSession.sendCommand
      .mockResponse('WebMCP.enable')
      .mockResponse('WebMCP.disable');

    await gatherer.startInstrumentation(mockContext.asContext());
    await setTimeout(0);
    await gatherer.stopInstrumentation(mockContext.asContext());

    const artifact = await gatherer.getArtifact(mockContext.asContext());
    expect(artifact.tools.map(t => t.frameId)).toEqual(['F1', 'F2']);
  });

  it('collapses repeated toolsAdded events for the same toolId', async () => {
    const gatherer = new WebMCP();
    const mockContext = createMockContext();
    mockContext.driver._executionContext.evaluate.mockResolvedValue(true);

    const tool = {toolId: 'T1', name: 'search', description: 'Search', frameId: 'F1'};
    mockContext.driver.defaultSession.on
      .mockEvent('WebMCP.toolsAdded', {tools: [tool]})
      .mockEvent('WebMCP.toolsAdded', {tools: [{...tool, description: 'Replayed'}]});
    mockContext.driver.defaultSession.sendCommand
      .mockResponse('WebMCP.enable')
      .mockResponse('WebMCP.disable');

    await gatherer.startInstrumentation(mockContext.asContext());
    await setTimeout(0);
    await gatherer.stopInstrumentation(mockContext.asContext());

    const artifact = await gatherer.getArtifact(mockContext.asContext());
    expect(artifact.tools.map(t => t.description)).toEqual(['Replayed']);
  });

  it('removes only the tool matching the removed toolId', async () => {
    const gatherer = new WebMCP();
    const mockContext = createMockContext();
    mockContext.driver._executionContext.evaluate.mockResolvedValue(true);

    mockContext.driver.defaultSession.on
      .mockEvent('WebMCP.toolsAdded', {
        tools: [
          {toolId: 'T1', name: 'search', description: 'Top frame', frameId: 'F1'},
          {toolId: 'T2', name: 'search', description: 'Child frame', frameId: 'F2'},
        ],
      })
      .mockEvent('WebMCP.toolsRemoved', {
        tools: [{toolId: 'T2', name: 'search', frameId: 'F2'}],
      });
    mockContext.driver.defaultSession.sendCommand
      .mockResponse('WebMCP.enable')
      .mockResponse('WebMCP.disable');

    await gatherer.startInstrumentation(mockContext.asContext());
    await setTimeout(0);
    await gatherer.stopInstrumentation(mockContext.asContext());

    const artifact = await gatherer.getArtifact(mockContext.asContext());
    expect(artifact.tools.map(t => t.toolId)).toEqual(['T1']);
  });

  it('returns isSupported false when WebMCP.enable fails', async () => {
    const gatherer = new WebMCP();
    const mockContext = createMockContext();
    mockContext.driver._executionContext.evaluate.mockResolvedValue(true);
    mockContext.driver.defaultSession.sendCommand.mockResponse(
      'WebMCP.enable',
      () => Promise.reject(new Error('\'WebMCP.enable\' wasn\'t found'))
    );

    await gatherer.startInstrumentation(mockContext.asContext());
    const artifact = await gatherer.getArtifact(mockContext.asContext());
    expect(artifact.isSupported).toEqual(false);
    expect(artifact.tools.length).toEqual(0);
  });

  it('returns isSupported false when modelContext is not found', async () => {
    const gatherer = new WebMCP();
    const mockContext = createMockContext();
    mockContext.driver._executionContext.evaluate.mockResolvedValue(false);
    mockContext.driver.defaultSession.sendCommand.mockResponse('WebMCP.enable');

    await gatherer.startInstrumentation(mockContext.asContext());
    const artifact = await gatherer.getArtifact(mockContext.asContext());
    expect(artifact.isSupported).toEqual(false);
    expect(artifact.tools.length).toEqual(0);
  });

  it('returns isSupported true when only window.toolManager is defined', async () => {
    const gatherer = new WebMCP();
    const mockContext = createMockContext();
    mockContext.driver._executionContext.evaluate.mockImplementation(fn => fn());
    mockContext.driver.defaultSession.sendCommand.mockResponse('WebMCP.enable');

    const hadWindow = 'window' in globalThis;
    const hadDocument = 'document' in globalThis;
    const prevWindow = globalThis.window;
    const prevDocument = globalThis.document;
    /** @type {any} */ (globalThis).window = {toolManager: {}};
    /** @type {any} */ (globalThis).document = {};
    try {
      await gatherer.startInstrumentation(mockContext.asContext());
      const artifact = await gatherer.getArtifact(mockContext.asContext());
      expect(artifact.isSupported).toEqual(true);
    } finally {
      if (hadWindow) {
        globalThis.window = prevWindow;
      } else {
        delete (/** @type {any} */ (globalThis)).window;
      }
      if (hadDocument) {
        globalThis.document = prevDocument;
      } else {
        delete (/** @type {any} */ (globalThis)).document;
      }
    }
  });

  it('returns empty array when no tools are registered', async () => {
    const gatherer = new WebMCP();
    const mockContext = createMockContext();
    mockContext.driver._executionContext.evaluate.mockResolvedValue(true);

    mockContext.driver.defaultSession.sendCommand
      .mockResponse('WebMCP.enable')
      .mockResponse('WebMCP.disable');

    await gatherer.startInstrumentation(mockContext.asContext());
    await gatherer.stopInstrumentation(mockContext.asContext());

    const artifact = await gatherer.getArtifact(mockContext.asContext());

    expect(artifact.tools.length).toEqual(0);
  });

  it('resolves backendNodeId to nodeDetails', async () => {
    const gatherer = new WebMCP();
    const mockContext = createMockContext();
    mockContext.driver._executionContext.evaluate.mockResolvedValue(true);

    const eventData = {
      tools: [
        {
          name: 'declarative_tool',
          description: 'A tool with node',
          inputSchema: {type: 'object'},
          frameId: 'F1',
          backendNodeId: 42,
        },
      ],
    };

    mockContext.driver.defaultSession.on
      .mockEvent('WebMCP.toolsAdded', eventData);

    mockContext.driver.defaultSession.sendCommand
      .mockResponse('WebMCP.enable')
      .mockResponse('DOM.resolveNode', {object: {objectId: 'remote-obj-1'}})
      .mockResponse('WebMCP.disable');

    mockContext.driver._executionContext.evaluateOnObject
      .mockResolvedValue({snippet: '<form></form>', selector: 'form'});

    await gatherer.startInstrumentation(mockContext.asContext());
    await setTimeout(0);
    await gatherer.stopInstrumentation(mockContext.asContext());

    const artifact = await gatherer.getArtifact(mockContext.asContext());

    expect(artifact.tools.length).toEqual(1);
    expect(artifact.tools[0].name).toEqual('declarative_tool');
    expect(artifact.tools[0].nodeDetails).toEqual({snippet: '<form></form>', selector: 'form'});
  });

  it('collects tools in snapshot mode without instrumentation', async () => {
    const gatherer = new WebMCP();
    const mockContext = createMockContext();
    mockContext.gatherMode = 'snapshot';
    mockContext.driver._executionContext.evaluate.mockResolvedValue(true);

    mockContext.driver.defaultSession.on.mockEvent('WebMCP.toolsAdded', {
      tools: [
        {
          name: 'existing_tool',
          description: 'A tool registered before the snapshot',
          inputSchema: {type: 'object'},
          frameId: 'F1',
        },
      ],
    });

    mockContext.driver.defaultSession.sendCommand
      // Yield so the mocked event fires while WebMCP is enabled.
      .mockResponse('WebMCP.enable', () => setTimeout(0))
      .mockResponse('WebMCP.disable');

    const artifact = await gatherer.getArtifact(mockContext.asContext());

    expect(artifact.isSupported).toEqual(true);
    expect(artifact.tools.map(tool => tool.name)).toEqual(['existing_tool']);
    expect(mockContext.driver.defaultSession.sendCommand).toHaveBeenCalledWith('WebMCP.disable');
  });
});
