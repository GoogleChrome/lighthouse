/**
 * @license
 * Copyright 2021 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import * as td from 'testdouble';

import {createMockSession, createMockDriver} from '../mock-driver.js';
import {flushAllTimersAndMicrotasks, fnAny, timers} from '../../test-utils.js';

const storageMock = {
  clearDataForOrigin: fnAny(),
  clearBrowserCaches: fnAny(),
  getImportantStorageWarning: fnAny(),
};

/** @type {typeof import('../../../gather/driver/prepare.js')} */
let prepare;
/** @type {typeof import('../../../config/constants.js')} */
let constants;

const url = 'https://example.com';
let driverMock = createMockDriver();
let sessionMock = driverMock._session;

describe('driver/prepare', () => {
  before(async () => {
    await td.replaceEsm('../../../gather/driver/storage.js', storageMock);

    // Some imports needs to be done dynamically, so that their dependencies will be mocked.
    // https://github.com/GoogleChrome/lighthouse/blob/main/docs/hacking-tips.md#mocking-modules-with-testdouble
    prepare = await import('../../../gather/driver/prepare.js');
    constants = await import('../../../config/constants.js');
  });

  after(() => {
    td.reset();
  });

  beforeEach(() => {
    driverMock = createMockDriver();
    sessionMock = driverMock._session;
    sessionMock.sendCommand
    .mockResponse('Network.emulateNetworkConditions')
    .mockResponse('Emulation.setCPUThrottlingRate')
    .mockResponse('Network.setBlockedURLs')
    .mockResponse('Network.setExtraHTTPHeaders');
    storageMock.clearDataForOrigin.mockReset();
    storageMock.clearDataForOrigin.mockReturnValue([]);
    storageMock.clearBrowserCaches.mockReset();
    storageMock.clearBrowserCaches.mockReturnValue([]);
    storageMock.getImportantStorageWarning.mockReset();
  });

  afterEach(() => {
    timers.dispose();
  });

  describe('.prepareThrottlingAndNetwork()', () => {
    it('sets throttling appropriately', async () => {
      await prepare.prepareThrottlingAndNetwork(
      driverMock.asDriver(),
      {
        ...constants.defaultSettings,
        throttlingMethod: 'devtools',
        throttling: {
          ...constants.defaultSettings.throttling,
          requestLatencyMs: 100,
          downloadThroughputKbps: 8,
          uploadThroughputKbps: 8,
          cpuSlowdownMultiplier: 2,
        },
      }
      );

      expect(sessionMock.sendCommand.findInvocation('Network.emulateNetworkConditions')).toEqual({
        latency: 100,
        downloadThroughput: 1024,
        uploadThroughput: 1024,
        offline: false,
      });
      expect(sessionMock.sendCommand.findInvocation('Emulation.setCPUThrottlingRate')).toEqual({
        rate: 2,
      });
    });

    it('disables throttling', async () => {
      await prepare.prepareThrottlingAndNetwork(
      driverMock.asDriver(),
      {
        ...constants.defaultSettings,
        throttlingMethod: 'provided',
        throttling: {
          ...constants.defaultSettings.throttling,
          requestLatencyMs: 100,
          downloadThroughputKbps: 8,
          uploadThroughputKbps: 8,
          cpuSlowdownMultiplier: 2,
        },
      }
      );

      expect(sessionMock.sendCommand.findInvocation('Network.emulateNetworkConditions')).toEqual({
        latency: 0,
        downloadThroughput: 0,
        uploadThroughput: 0,
        offline: false,
      });

      // CPU throttling is intentionally not cleared.
      expect(sessionMock.sendCommand.findAllInvocations('Emulation.setCPUThrottlingRate'))
      .toHaveLength(0);
    });

    it('unsets url patterns when empty', async () => {
      await prepare.prepareThrottlingAndNetwork(
      driverMock.asDriver(),
      {
        ...constants.defaultSettings,
        blockedUrlPatterns: null,
      }
      );

      expect(sessionMock.sendCommand.findInvocation('Network.setBlockedURLs')).toEqual({
        urls: [],
      });
      expect(driverMock._targetManager.onTargetAttached).not.toHaveBeenCalled();
    });

    it('blocks url patterns', async () => {
      await prepare.prepareThrottlingAndNetwork(
      driverMock.asDriver(),
      {
        ...constants.defaultSettings,
        blockedUrlPatterns: ['https://a.example.com'],
      }
      );

      expect(sessionMock.sendCommand.findInvocation('Network.setBlockedURLs')).toEqual({
        urls: ['https://a.example.com'],
      });
    });

    it('blocks url patterns in OOPIFs and workers', async () => {
      const iframeSession = createMockSession();
      const workerSession = createMockSession();
      const closedIframeSession = createMockSession();
      iframeSession.sendCommand.mockResponse('Network.setBlockedURLs');
      workerSession.sendCommand.mockResponse('Network.setBlockedURLs');
      closedIframeSession.sendCommand
        .mockResponse('Network.setBlockedURLs', () => Promise.reject(new Error('Target closed')));

      driverMock._targetManager.onTargetAttached.mockImplementation(async (listener) => {
        await listener({
          target: /** @type {any} */ ({type: 'page', targetId: 'MAIN_FRAME'}),
          session: sessionMock.asSession(),
        });
        await listener({
          target: /** @type {any} */ ({type: 'iframe', targetId: 'CLOSED_FRAME'}),
          session: closedIframeSession.asSession(),
        });
        await listener({
          target: /** @type {any} */ ({type: 'iframe', targetId: 'OOPIF_FRAME'}),
          session: iframeSession.asSession(),
        });
        await listener({
          target: /** @type {any} */ ({type: 'worker', targetId: 'WORKER'}),
          session: workerSession.asSession(),
        });
      });

      await prepare.prepareThrottlingAndNetwork(
        driverMock.asDriver(),
        {
          ...constants.defaultSettings,
          blockedUrlPatterns: ['https://a.example.com'],
        }
      );

      for (const session of [sessionMock, iframeSession, workerSession]) {
        expect(session.sendCommand.findAllInvocations('Network.setBlockedURLs')).toEqual([
          {urls: ['https://a.example.com']},
        ]);
      }
    });

    it('sets extraHeaders', async () => {
      await prepare.prepareThrottlingAndNetwork(
      driverMock.asDriver(),
      {...constants.defaultSettings, extraHeaders: {'Cookie': 'monster', 'x-men': 'wolverine'}}
      );

      expect(sessionMock.sendCommand.findInvocation('Network.setExtraHTTPHeaders')).toEqual({
        headers: {
          'Cookie': 'monster',
          'x-men': 'wolverine',
        },
      });
    });
  });

  describe('.prepareTargetForNavigationMode()', () => {
    let requestor = fnAny();

    beforeEach(() => {
      driverMock = createMockDriver();
      sessionMock = driverMock._session;

      sessionMock.sendCommand
      .mockResponse('Network.enable')
      .mockResponse('Network.setUserAgentOverride')
      .mockResponse('Network.emulateNetworkConditions')
      .mockResponse('Network.setBlockedURLs')
      .mockResponse('Emulation.setCPUThrottlingRate')
      .mockResponse('Emulation.setDeviceMetricsOverride')
      .mockResponse('Emulation.setTouchEmulationEnabled')
      .mockResponse('Debugger.enable')
      .mockResponse('Debugger.setSkipAllPauses')
      .mockResponse('Debugger.setAsyncCallStackDepth')
      .mockResponse('Page.enable')
      .mockResponse('Browser.getVersion', {
        protocolVersion: '1.3',
        // This matches the UA in constants for easier snapshotting.
        product: 'Chrome/136.0.0.0',
        revision: '@1bbc3cb89f49c1e317f65ea88795d2a87b4b9a13',
        userAgent:
              'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
              '(KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36',
        jsVersion: '14.2.72',
      });

      requestor = fnAny();
    });

    it('emulates the target device', async () => {
      await prepare.prepareTargetForNavigationMode(driverMock.asDriver(), {
        ...constants.defaultSettings,
        screenEmulation: {
          disabled: false,
          mobile: true,
          deviceScaleFactor: 2,
          width: 200,
          height: 300,
        },
      }, requestor);

      expect(sessionMock.sendCommand.findInvocation('Emulation.setDeviceMetricsOverride')).toEqual({
        mobile: true,
        deviceScaleFactor: 2,
        width: 200,
        height: 300,
      });
    });

    it('cache natives on new document', async () => {
      await prepare.prepareTargetForNavigationMode(driverMock.asDriver(), {
        ...constants.defaultSettings,
      }, requestor);

      expect(driverMock._executionContext.cacheNativesOnNewDocument).toHaveBeenCalled();
    });

    it('install rIC shim on simulated throttling', async () => {
      await prepare.prepareTargetForNavigationMode(driverMock.asDriver(), {
        ...constants.defaultSettings,
        throttlingMethod: 'simulate',
      }, requestor);

      const invocations = driverMock._executionContext.evaluateOnNewDocument.mock.calls;
      if (!invocations.length) expect(invocations).toHaveLength(1);
      const matchingInvocations = invocations.filter(argList =>
      argList[0].toString().includes('requestIdleCallback')
      );
      if (!matchingInvocations.length) expect(invocations).toContain('An item shimming rIC');
    });

    it('not install rIC shim on devtools throttling', async () => {
      await prepare.prepareTargetForNavigationMode(driverMock.asDriver(), {
        ...constants.defaultSettings,
        throttlingMethod: 'devtools',
      }, requestor);

      const invocations = driverMock._executionContext.evaluateOnNewDocument.mock.calls;
      const matchingInvocations = invocations.filter(argList =>
      argList[0].toString().includes('requestIdleCallback')
      );
      expect(matchingInvocations).toHaveLength(0);
    });

    it('handle javascript dialogs automatically', async () => {
      timers.useFakeTimers();

      sessionMock.sendCommand.mockResponse('Page.handleJavaScriptDialog');
      sessionMock.on.mockEvent('Page.javascriptDialogOpening', {type: 'confirm'});

      await prepare.prepareTargetForNavigationMode(driverMock.asDriver(), {
        ...constants.defaultSettings,
      }, requestor);

      await flushAllTimersAndMicrotasks();

      expect(sessionMock.sendCommand).toHaveBeenCalledWith('Page.handleJavaScriptDialog', {
        accept: true,
        promptText: 'Lighthouse prompt response',
      });
    });

    it('clears storage when not disabled', async () => {
      await prepare.prepareTargetForNavigationMode(driverMock.asDriver(), {
        ...constants.defaultSettings,
        disableStorageReset: false,
      }, url);

      expect(storageMock.clearDataForOrigin).toHaveBeenCalled();
      expect(storageMock.clearBrowserCaches).toHaveBeenCalled();
    });

    it('clears storage types specified by user', async () => {
      await prepare.prepareTargetForNavigationMode(driverMock.asDriver(), {
        ...constants.defaultSettings,
        disableStorageReset: false,
        clearStorageTypes: ['cookies', 'cache_storage']},
      url);

      expect(storageMock.clearDataForOrigin).toHaveBeenCalledWith(expect.anything(),
      url,
      ['cookies', 'cache_storage']);
      expect(storageMock.clearBrowserCaches).toHaveBeenCalled();
    });

    it('does not clear storage when globally disabled', async () => {
      await prepare.prepareTargetForNavigationMode(driverMock.asDriver(), {
        ...constants.defaultSettings,
        disableStorageReset: true,
      }, url);

      expect(storageMock.clearDataForOrigin).not.toHaveBeenCalled();
      expect(storageMock.clearBrowserCaches).not.toHaveBeenCalled();
    });

    it('does not clear storage when given a callback requestor', async () => {
      await prepare.prepareTargetForNavigationMode(driverMock.asDriver(), {
        ...constants.defaultSettings,
        disableStorageReset: false,
      }, requestor);

      expect(storageMock.clearDataForOrigin).not.toHaveBeenCalled();
      expect(storageMock.clearBrowserCaches).not.toHaveBeenCalled();
    });

    it('collects storage warnings', async () => {
      storageMock.getImportantStorageWarning.mockResolvedValue('This is a storage warning');
      storageMock.clearDataForOrigin.mockResolvedValue(['This is a clear data warning']);
      storageMock.clearBrowserCaches.mockResolvedValue(['This is a clear cache warning']);
      const {warnings} = await prepare.prepareTargetForNavigationMode(driverMock.asDriver(), {
        ...constants.defaultSettings,
        disableStorageReset: false,
      }, url);

      expect(warnings).toEqual([
        'This is a clear data warning',
        'This is a clear cache warning',
        'This is a storage warning',
      ]);
    });
  });

  describe('.prepareTargetForTimespanMode()', () => {
    beforeEach(() => {
      driverMock = createMockDriver();
      sessionMock = driverMock._session;

      sessionMock.sendCommand
      .mockResponse('Network.enable')
      .mockResponse('Network.setUserAgentOverride')
      .mockResponse('Emulation.setDeviceMetricsOverride')
      .mockResponse('Emulation.setTouchEmulationEnabled')
      .mockResponse('Debugger.enable')
      .mockResponse('Debugger.setSkipAllPauses')
      .mockResponse('Debugger.setAsyncCallStackDepth')
      .mockResponse('Network.emulateNetworkConditions')
      .mockResponse('Emulation.setCPUThrottlingRate')
      .mockResponse('Network.setBlockedURLs')
      .mockResponse('Network.setExtraHTTPHeaders')
      .mockResponse('Browser.getVersion', {
        protocolVersion: '1.3',
        // This matches the UA in constants for easier snapshotting.
        product: 'Chrome/136.0.0.0',
        revision: '@1bbc3cb89f49c1e317f65ea88795d2a87b4b9a13',
        userAgent:
              'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
              '(KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36',
        jsVersion: '14.2.72',
      });
    });

    it('emulates the target device', async () => {
      await prepare.prepareTargetForTimespanMode(driverMock.asDriver(), {
        ...constants.defaultSettings,
        screenEmulation: {
          disabled: false,
          mobile: true,
          deviceScaleFactor: 2,
          width: 200,
          height: 300,
        },
      });

      expect(sessionMock.sendCommand.findInvocation('Emulation.setDeviceMetricsOverride')).toEqual({
        mobile: true,
        deviceScaleFactor: 2,
        width: 200,
        height: 300,
      });
    });

    it('sets throttling', async () => {
      await prepare.prepareTargetForTimespanMode(driverMock.asDriver(), {
        ...constants.defaultSettings,
        throttlingMethod: 'devtools',
      });

      sessionMock.sendCommand.findInvocation('Network.emulateNetworkConditions');
      sessionMock.sendCommand.findInvocation('Emulation.setCPUThrottlingRate');
    });

    it('sets network environment', async () => {
      await prepare.prepareTargetForTimespanMode(driverMock.asDriver(), {
        ...constants.defaultSettings,
        blockedUrlPatterns: ['.jpg'],
        extraHeaders: {Cookie: 'name=wolverine'},
      });

      const blockedInvocation = sessionMock.sendCommand.findInvocation('Network.setBlockedURLs');
      expect(blockedInvocation).toEqual({urls: ['.jpg']});

      const headersInvocation =
        sessionMock.sendCommand.findInvocation('Network.setExtraHTTPHeaders');
      expect(headersInvocation).toEqual({headers: {Cookie: 'name=wolverine'}});
    });
  });

  describe('.enableAsyncStacks()', () => {
    let sessionMock = createMockSession();

    beforeEach(() => {
      sessionMock = createMockSession();

      sessionMock.sendCommand
      .mockResponse('Debugger.enable')
      .mockResponse('Debugger.setSkipAllPauses')
      .mockResponse('Debugger.setAsyncCallStackDepth');
    });

    it('enables async stacks', async () => {
      await prepare.enableAsyncStacks(sessionMock.asSession());

      const invocations = sessionMock.sendCommand.mock.calls;
      const debuggerInvocations = invocations.filter(call => call[0].startsWith('Debugger.'));
      expect(debuggerInvocations.map(argList => argList[0])).toEqual([
        'Debugger.enable',
        'Debugger.setSkipAllPauses',
        'Debugger.setAsyncCallStackDepth',
      ]);
    });

    it('enables async stacks on every main frame navigation', async () => {
      timers.useFakeTimers();

      sessionMock.sendCommand
      .mockResponse('Debugger.enable')
      .mockResponse('Debugger.setSkipAllPauses')
      .mockResponse('Debugger.setAsyncCallStackDepth')
      .mockResponse('Debugger.disable');

      sessionMock.on.mockEvent('Page.frameNavigated', {frame: {}});
      sessionMock.on.mockEvent('Page.frameNavigated', {frame: {parentId: '1'}});
      sessionMock.on.mockEvent('Page.frameNavigated', {frame: {parentId: '2'}});
      sessionMock.on.mockEvent('Page.frameNavigated', {frame: {parentId: '3'}});

      const disableAsyncStacks = await prepare.enableAsyncStacks(sessionMock.asSession());

      await flushAllTimersAndMicrotasks();

      await disableAsyncStacks();

      const invocations = sessionMock.sendCommand.mock.calls;
      const debuggerInvocations = invocations.filter(call => call[0].startsWith('Debugger.'));
      expect(debuggerInvocations.map(argList => argList[0])).toEqual([
        'Debugger.enable',
        'Debugger.setSkipAllPauses',
        'Debugger.setAsyncCallStackDepth',
        'Debugger.enable',
        'Debugger.setSkipAllPauses',
        'Debugger.setAsyncCallStackDepth',
        'Debugger.disable',
      ]);
    });
  });
});
