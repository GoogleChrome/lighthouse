/**
 * @license
 * Copyright 2019 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import * as emulation from '../../lib/emulation.js';
import * as constants from '../../config/constants.js';
import {createMockSession} from '../gather/mock-driver.js';

describe('emulation', () => {
  describe('emulate', () => {
    let session;

    beforeEach(() => {
      session = createMockSession();
      session.sendCommand
        .mockResponse('Network.setUserAgentOverride')
        .mockResponse('Emulation.setDeviceMetricsOverride')
        .mockResponse('Emulation.setTouchEmulationEnabled')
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

    /**
     * @param {LH.SharedFlagsSettings['formFactor']} formFactor
     * @param {LH.SharedFlagsSettings['screenEmulation']} screenEmulation
     * @param {LH.SharedFlagsSettings['emulatedUserAgent']} emulatedUserAgent
     */
    const getSettings = (formFactor, screenEmulation, emulatedUserAgent) => ({
      formFactor: formFactor,
      screenEmulation,
      emulatedUserAgent: emulatedUserAgent === undefined ? constants.userAgents[formFactor] : false,
    });

    const metrics = constants.screenEmulationMetrics;

    it('default: mobile w/ screenEmulation', async () => {
      await emulation.emulate(session, getSettings('mobile', metrics.mobile));

      const uaArgs = session.sendCommand.findInvocation('Network.setUserAgentOverride');
      expect(uaArgs).toMatchObject({
        userAgent: constants.userAgents.mobile,
        userAgentMetadata: {
          mobile: true,
          platform: 'Android',
        },
      });

      const emulateArgs = session.sendCommand.findInvocation(
        'Emulation.setDeviceMetricsOverride'
      );
      expect(emulateArgs).toMatchObject({mobile: true});
    });

    it('default desktop: w/ desktop screen emu', async () => {
      await emulation.emulate(session, getSettings('desktop', metrics.desktop));

      const uaArgs = session.sendCommand.findInvocation('Network.setUserAgentOverride');
      expect(uaArgs).toMatchObject({
        userAgent: constants.userAgents.desktop,
        userAgentMetadata: {
          mobile: false,
          platform: 'macOS',
        },
      });

      const emulateArgs = session.sendCommand.findInvocation(
        'Emulation.setDeviceMetricsOverride'
      );
      expect(emulateArgs).toMatchObject({
        mobile: metrics.desktop.mobile,
        width: metrics.desktop.width,
        height: metrics.desktop.height,
        deviceScaleFactor: metrics.desktop.deviceScaleFactor,
      });
      expect(emulateArgs).toMatchObject({mobile: false});
    });

    it('mobile but screenEmu disabled (scenarios: on-device or external emu applied)', async () => {
      await emulation.emulate(session, getSettings('mobile', {disabled: true}));
      const uaArgs = session.sendCommand.findInvocation('Network.setUserAgentOverride');
      expect(uaArgs).toMatchObject({userAgent: constants.userAgents.mobile});

      expect(session.sendCommand).not.toHaveBeenCalledWith(
        'Emulation.setDeviceMetricsOverride',
        expect.anything()
      );
    });

    it('desktop but screenEmu disabled (scenario: DevTools  or external emu applied)', async () => {
      await emulation.emulate(session, getSettings('desktop', {disabled: true}));
      const uaArgs = session.sendCommand.findInvocation('Network.setUserAgentOverride');
      expect(uaArgs).toMatchObject({userAgent: constants.userAgents.desktop});

      expect(session.sendCommand).not.toHaveBeenCalledWith(
        'Emulation.setDeviceMetricsOverride',
        expect.anything()
      );
    });

    it('mobile but UA emu disabled', async () => {
      await emulation.emulate(session, getSettings('mobile', metrics.mobile, false));

      expect(session.sendCommand).not.toHaveBeenCalledWith(
        'Network.setUserAgentOverride',
        expect.anything()
      );

      const emulateArgs = session.sendCommand.findInvocation(
        'Emulation.setDeviceMetricsOverride'
      );
      expect(emulateArgs).toMatchObject({
        mobile: metrics.mobile.mobile,
        width: metrics.mobile.width,
        height: metrics.mobile.height,
        deviceScaleFactor: metrics.mobile.deviceScaleFactor,
      });
      expect(emulateArgs).toMatchObject({mobile: true});
    });

    it('desktop but UA emu disabled', async () => {
      await emulation.emulate(session, getSettings('desktop', metrics.desktop, false));

      expect(session.sendCommand).not.toHaveBeenCalledWith(
        'Network.setUserAgentOverride',
        expect.anything()
      );

      const emulateArgs = session.sendCommand.findInvocation(
        'Emulation.setDeviceMetricsOverride'
      );
      expect(emulateArgs).toMatchObject({
        mobile: metrics.desktop.mobile,
        width: metrics.desktop.width,
        height: metrics.desktop.height,
        deviceScaleFactor: metrics.desktop.deviceScaleFactor,
      });
      expect(emulateArgs).toMatchObject({mobile: false});
    });

    it('custom chrome UA', async () => {
      const settings = getSettings('desktop', metrics.desktop, false);
      const chromeTablet = 'Mozilla/5.0 (Linux; Android 4.3; Nexus 7 Build/JSS15Q) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/%s Safari/537.36'; // eslint-disable-line max-len
      settings.emulatedUserAgent = chromeTablet;
      await emulation.emulate(session, settings);

      const uaArgs = session.sendCommand.findInvocation('Network.setUserAgentOverride');
      expect(uaArgs).toMatchObject({
        userAgent: chromeTablet,
        userAgentMetadata: {
          mobile: false,
          // The desktop defaults, since `emulatedUserAgentMetadata` is not set.
          platform: 'macOS',
          architecture: 'x86',
        },
      });
    });


    it('custom non-chrome UA', async () => {
      const settings = getSettings('desktop', metrics.desktop, false);
      const FFdesktopUA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.14; rv:70.0) Gecko/20100101 Firefox/70.0'; // eslint-disable-line max-len
      settings.emulatedUserAgent = FFdesktopUA;
      await emulation.emulate(session, settings);

      const uaArgs = session.sendCommand.findInvocation('Network.setUserAgentOverride');
      expect(uaArgs).toMatchObject({
        userAgent: FFdesktopUA,
        userAgentMetadata: {
          mobile: false,
          platform: 'macOS',
          architecture: 'x86',
        },
      });
    });

    describe('emulatedUserAgentMetadata', () => {
      const brands = [
        {brand: 'Chromium', version: '136'},
        {brand: 'Google Chrome', version: '136'},
      ];

      it('uses the mobile defaults when not set', async () => {
        const settings = getSettings('mobile', metrics.mobile);
        settings.emulatedUserAgentMetadata = null;
        await emulation.emulate(session, settings);

        const uaArgs = session.sendCommand.findInvocation('Network.setUserAgentOverride');
        expect(uaArgs).toEqual({
          userAgent: constants.userAgents.mobile,
          userAgentMetadata: {
            brands,
            fullVersion: '136.0.0.0',
            platform: 'Android',
            platformVersion: '11.0',
            architecture: '',
            model: 'moto g power (2022)',
            mobile: true,
          },
        });
      });

      it('uses the desktop defaults when not set', async () => {
        const settings = getSettings('desktop', metrics.desktop);
        settings.emulatedUserAgentMetadata = null;
        await emulation.emulate(session, settings);

        const uaArgs = session.sendCommand.findInvocation('Network.setUserAgentOverride');
        expect(uaArgs).toEqual({
          userAgent: constants.userAgents.desktop,
          userAgentMetadata: {
            brands,
            fullVersion: '136.0.0.0',
            platform: 'macOS',
            platformVersion: '10.15.7',
            architecture: 'x86',
            model: '',
            mobile: false,
          },
        });
      });

      it('overrides the mobile defaults', async () => {
        const settings = getSettings('mobile', metrics.mobile);
        const pixelUA = 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Mobile Safari/537.36'; // eslint-disable-line max-len
        settings.emulatedUserAgent = pixelUA;
        settings.emulatedUserAgentMetadata = {platformVersion: '13.0.0', model: 'Pixel 7'};
        await emulation.emulate(session, settings);

        const uaArgs = session.sendCommand.findInvocation('Network.setUserAgentOverride');
        expect(uaArgs).toEqual({
          userAgent: pixelUA,
          userAgentMetadata: {
            brands,
            fullVersion: '136.0.0.0',
            platform: 'Android',
            platformVersion: '13.0.0',
            architecture: '',
            model: 'Pixel 7',
            mobile: true,
          },
        });
      });

      it('overrides the desktop defaults', async () => {
        const settings = getSettings('desktop', metrics.desktop);
        const windowsUA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36'; // eslint-disable-line max-len
        settings.emulatedUserAgent = windowsUA;
        settings.emulatedUserAgentMetadata = {platform: 'Windows', platformVersion: '15.0.0'};
        await emulation.emulate(session, settings);

        const uaArgs = session.sendCommand.findInvocation('Network.setUserAgentOverride');
        expect(uaArgs).toEqual({
          userAgent: windowsUA,
          userAgentMetadata: {
            brands,
            fullVersion: '136.0.0.0',
            platform: 'Windows',
            platformVersion: '15.0.0',
            architecture: 'x86',
            model: '',
            mobile: false,
          },
        });
      });

      it('overrides a default with an empty string', async () => {
        const settings = getSettings('mobile', metrics.mobile);
        settings.emulatedUserAgentMetadata = {platform: 'iOS', platformVersion: '17.7', model: ''};
        await emulation.emulate(session, settings);

        const uaArgs = session.sendCommand.findInvocation('Network.setUserAgentOverride');
        expect(uaArgs.userAgentMetadata).toMatchObject({
          platform: 'iOS',
          platformVersion: '17.7',
          architecture: '',
          model: '',
          mobile: true,
        });
      });

      it('sends the UA without metadata when false', async () => {
        const settings = getSettings('mobile', metrics.mobile);
        const iPhoneUA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'; // eslint-disable-line max-len
        settings.emulatedUserAgent = iPhoneUA;
        settings.emulatedUserAgentMetadata = false;
        await emulation.emulate(session, settings);

        const uaArgs = session.sendCommand.findInvocation('Network.setUserAgentOverride');
        expect(uaArgs.userAgent).toEqual(iPhoneUA);
        expect(uaArgs.userAgentMetadata).toBeUndefined();
      });

      it('is not applied when UA emulation is disabled', async () => {
        const settings = getSettings('mobile', metrics.mobile, false);
        settings.emulatedUserAgentMetadata = {platform: 'iOS'};
        await emulation.emulate(session, settings);

        expect(session.sendCommand).not.toHaveBeenCalledWith(
          'Network.setUserAgentOverride',
          expect.anything()
        );
      });
    });
  });

  describe('matchHostUAVersion', () => {
    let session;

    beforeEach(() => {
      session = createMockSession();
      session.sendCommand
        .mockResponse('Browser.getVersion', {
          protocolVersion: '1.3',
          // 169 doesn't match what's in constants... So validate the emulation changes things.
          product: 'Chrome/169.0.0.0',
          revision: '@1bbc3cb89f49c1e317f65ea88795d2a87b4b9a13',
          userAgent:
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
            '(KHTML, like Gecko) Chrome/169.0.0.0 Safari/537.36',
          jsVersion: '14.2.72',
        });
    });

    it('should tweak the UA and return the full version', async () => {
      const ua = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ' +
        'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/103.0.5060.134 Safari/537.36';
      const {tweakedUA, fullVersion} = await emulation.matchHostUAVersion(session, ua);
      expect(tweakedUA).toEqual('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ' +
      'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/169.0.0.0 Safari/537.36');
      expect(fullVersion).toEqual('169.0.0.0');
    });

    it('should do nothing for non-chrome UAs', async () => {
      const ua = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.14; rv:70.0) ' +
        'Gecko/20100101 Firefox/70.0';
      const {tweakedUA} = await emulation.matchHostUAVersion(session, ua);
      expect(tweakedUA).toEqual(ua);
    });
  });
});
