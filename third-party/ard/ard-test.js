/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Unit tests for ARD Schema validation logic.
 * Tests mirror the validation rules from
 * ards-project/ard-spec/conformance/bin/conformance-test (validate_manifest, ARD v0.91).
 */

import {ConformanceTester} from './ard.js';

/**
 * @param {Record<string, any>} overrides
 */
function entry(overrides = {}) {
  return {
    identifier: 'urn:air:google:search:web-search',
    displayName: 'Web Search API',
    type: 'application/mcp-server-card+json',
    url: 'https://example.com/mcp.json',
    representativeQueries: ['search web', 'find articles'],
    ...overrides,
  };
}

/**
 * @param {Array<{message: string}>} list
 * @param {string} text
 */
function has(list, text) {
  return list.some(i => i.message.includes(text));
}

/**
 * @param {...unknown} entries
 */
function manifestOf(...entries) {
  return JSON.stringify({specVersion: '0.9', entries});
}

describe('ARD Schema validation (ported from ard-spec)', () => {
  /** @type {ConformanceTester} */
  let tester;

  beforeEach(() => {
    tester = new ConformanceTester();
  });

  it('fails with Error when manifest is malformed JSON', () => {
    tester.validate_manifest('{ invalid json', 'test');
    expect(has(tester.errors, 'Malformed JSON in manifest')).toEqual(true);
  });

  it('fails with Error when manifest root is not an object', () => {
    tester.validate_manifest(JSON.stringify('just a string'), 'test');
    expect(has(tester.errors, 'ArdManifest validation failed')).toEqual(true);
    expect(has(tester.errors, 'Missing required \'entries\' array')).toEqual(true);

    tester = new ConformanceTester();
    tester.validate_manifest('null', 'test');
    expect(has(tester.errors, 'Missing required \'entries\' array')).toEqual(true);
  });

  it('warns, but does not fail, when specVersion is absent', () => {
    const passed = tester.validate_manifest(JSON.stringify({entries: [entry()]}), 'test');
    expect(passed).toEqual(true);
    expect(tester.errors).toEqual([]);
    expect(tester.warnings).toEqual([{
      element: 'Root',
      message: 'Missing \'specVersion\'. A document published under the Well-Known URI mechanism ' +
        'SHOULD carry the version of the document format (§5.1). The document is conformant ' +
        'without it, and a catalog consumer that requires the member does not accept it.',
    }]);
  });

  it('fails with Error when specVersion is not a string', () => {
    const passed = tester.validate_manifest(
      JSON.stringify({specVersion: 0.9, entries: [entry()]}), 'test');
    expect(passed).toEqual(false);
    expect(tester.errors).toContainEqual({
      element: 'Root',
      message: '\'specVersion\' must be a string (§5.1), not float.',
    });
    expect(tester.warnings).toEqual([]);
  });

  it('accepts specVersion and host, and ignores unrecognized top-level members', () => {
    const manifest = {
      specVersion: '2.0',
      host: {displayName: 'Example'},
      generatedAt: '2026-12-14T00:00:00Z',
      entries: [entry()],
    };
    const passed = tester.validate_manifest(JSON.stringify(manifest), 'test');
    expect(passed).toEqual(true);
    expect(tester.errors).toEqual([]);
    expect(tester.warnings).toEqual([]);
  });

  it('warns, but does not fail, when root contains deprecated collections', () => {
    const manifest = {
      specVersion: '1.0',
      collections: [],
      entries: [entry()],
    };
    const passed = tester.validate_manifest(JSON.stringify(manifest), 'test');
    expect(passed).toEqual(true);
    expect(tester.errors).toEqual([]);
    expect(tester.warnings).toEqual([
      {
        element: 'Root',
        message: 'Found \'collections\' at root. Top-level collections were removed; ARD ' +
          'ignores unrecognized top-level members, so this does not invalidate the manifest, ' +
          'but hierarchies should be modeled inside \'entries\'.',
      },
    ]);
  });

  it('fails with Error when entries is missing or not an array', () => {
    tester.validate_manifest(JSON.stringify({specVersion: '1.0'}), 'test');
    expect(has(tester.errors, 'ArdManifest validation failed: \'entries\' is a required property'))
      .toEqual(true);
    expect(has(tester.errors, 'Missing required \'entries\' array')).toEqual(true);

    tester = new ConformanceTester();
    tester.validate_manifest(JSON.stringify({entries: 'not-an-array'}), 'test');
    expect(has(tester.errors, '\'entries\' must be a JSON array')).toEqual(true);
  });

  it('fails with Error when entry is not a JSON object', () => {
    tester.validate_manifest(JSON.stringify({entries: ['not an object', null]}), 'test');
    expect(tester.errors).toContainEqual({
      element: 'Entry #0',
      message: expect.stringContaining('ArdEntry validation failed'),
    });
    expect(tester.errors).toContainEqual({
      element: 'Entry #1',
      message: 'Missing required \'identifier\'.',
    });
  });

  it('reports wrong-typed members nested deeper than the call stack without throwing', () => {
    const depth = 20_000;
    const deep = '['.repeat(depth) + ']'.repeat(depth);
    for (const member of ['identifier', 'displayName', 'type', 'version']) {
      tester = new ConformanceTester();
      const raw = manifestOf(entry({[member]: 'DEEP'})).replace('"DEEP"', deep);
      expect(tester.validate_manifest(raw, 'test')).toEqual(false);
      expect(has(tester.errors, 'ArdEntry validation failed')).toEqual(true);
    }

    tester = new ConformanceTester();
    const raw = manifestOf(entry({version: 'DEEP'})).replace('"DEEP"', '[[1, {"a": "é"}], null]');
    tester.validate_manifest(raw, 'test');
    expect(tester.errors).toContainEqual({
      element: 'urn:air:google:search:web-search',
      message: '\'version\' [[1, {"a": "\\u00e9"}], null] MUST be a string (§4.6).',
    });
  });

  it('does not assert schema formats, like upstream', () => {
    const passed = tester.validate_manifest(manifestOf(entry({
      url: 'not a uri',
      updatedAt: 'yesterday',
      trustManifests: [{contributor: 'did:web:google', signature: {
        signer: 'did:web:google', profile: 'p', issuedAt: 'last week', jws: 'x',
      }}],
    })), 'test');
    expect(tester.errors).toEqual([]);
    expect(passed).toEqual(true);
  });

  it('validates each entry against ArdEntry and labels the error', () => {
    const manifest = {entries: [entry({identifier: 5})]};
    tester.validate_manifest(JSON.stringify(manifest), 'test');
    expect(tester.errors).toContainEqual({
      element: 'Root',
      message: expect.stringMatching(
        /^ArdManifest validation failed: .* at path 'entries\.0\.identifier'$/),
    });
    expect(tester.errors).toContainEqual({
      element: 'Web Search API',
      message: expect.stringMatching(/^ArdEntry validation failed: .* at path 'identifier'$/),
    });
  });

  it('fails with Error when entry is missing identifier', () => {
    tester.validate_manifest(JSON.stringify({entries: [entry({identifier: undefined})]}), 'test');
    expect(has(tester.errors, 'Missing required \'identifier\'')).toEqual(true);
  });

  // Cases from upstream conformance/tests/test_urn_identifiers.py. The urn:air form is
  // Appendix C's convention, so a departure is reported and the manifest still passes.
  describe('identifier convention urn:air:<publisher>:<name>[:<kind>]', () => {
    for (const identifier of [
      'urn:air:example.com:weather-server',
      'urn:air:example.com:engineering/code-review',
      'urn:air:example.com:engineering/code-review:skill',
      'urn:air:example.com:engineering.code-review:skill',
      'urn:air:example.com:finance/trading/trader',
      'urn:air:agents.example.com:tax_agent',
      'urn:air:example.com:caf%C3%A9',
    ]) {
      it(`accepts ${identifier}`, () => {
        const passed = tester.validate_manifest(manifestOf(entry({identifier})), 'test');
        expect(tester.errors).toEqual([]);
        expect(tester.warnings).toEqual([]);
        expect(passed).toEqual(true);
      });
    }

    for (const identifier of [
      'urn:air:example.com',
      'urn:air:example.com:',
      'urn:air:example.com:finance:trading:trader',
      'urn:air:example.com:code-review::future-value',
      'urn:air:example.com:code review',
      'urn:air:example.com:code-review#skill',
      'urn:air:example.com:code-review?=x',
      'urn:air:exa_mple.com:code-review',
      'urn:ai:example.com:code-review',
      'https://example.com/agents/code-review',
    ]) {
      it(`reports, but does not reject, ${identifier}`, () => {
        const passed = tester.validate_manifest(manifestOf(entry({identifier})), 'test');
        expect(tester.errors).toEqual([]);
        expect(passed).toEqual(true);
        expect(tester.warnings).toEqual([{
          element: 'Web Search API',
          message: `Identifier '${identifier}' does not follow the URN convention ` +
            '\'urn:air:<publisher>:<name>[:<kind>]\' (Appendix C). The entry is conformant; it has ' +
            'no publisher component for the binding of §4.5.1, and a registry incorporating it ' +
            'elsewhere is not required to preserve the identifier.',
        }]);
      });
    }
  });

  it('fails with Error when entry is missing type', () => {
    tester.validate_manifest(JSON.stringify({entries: [entry({type: undefined})]}), 'test');
    expect(has(tester.errors, 'Missing required \'type\'')).toEqual(true);
  });

  describe('displayName', () => {
    it('is informational when the type embeds a name of its own', () => {
      for (const type of ['application/mcp-server-card+json', 'application/ai-catalog+json; v=1']) {
        tester = new ConformanceTester();
        const passed = tester.validate_manifest(
          manifestOf(entry({displayName: undefined, type})), 'test');
        expect(passed).toEqual(true);
        expect(has(tester.warnings, 'displayName')).toEqual(false);
        expect(tester.infos).toContainEqual({
          element: 'urn:air:google:search:web-search',
          message: 'No \'displayName\'. The artifact embeds a name of its own, so a consumer ' +
            'that has the artifact resolves one per §4.2 step 2.',
        });
      }
    });

    it('warns, but does not fail, when the type embeds no name', () => {
      const passed = tester.validate_manifest(
        manifestOf(entry({displayName: undefined, type: 'application/agent-skills+zip'})), 'test');
      expect(passed).toEqual(true);
      expect(tester.warnings).toEqual([{
        element: 'urn:air:google:search:web-search',
        message: 'No \'displayName\', and \'application/agent-skills+zip\' embeds no name of its ' +
          'own. A consumer falls back to the identifier\'s name component (§4.2 step 3).',
      }]);

      tester = new ConformanceTester();
      tester.validate_manifest(manifestOf(entry({displayName: '', type: undefined})), 'test');
      expect(has(tester.warnings, 'No \'displayName\', and \'None\' embeds no name')).toEqual(true);
    });
  });

  describe('media type classification', () => {
    /**
     * @param {unknown} type
     */
    function classify(type) {
      tester = new ConformanceTester();
      tester.validate_manifest(manifestOf(entry({type})), 'test');
      return tester;
    }

    it('accepts standard types, case-insensitively and with parameter whitespace', () => {
      for (const type of [
        'application/ai-catalog+json',
        'APPLICATION/AI-Catalog+JSON',
        'application/agent-skills+json',
        'application/agent-skills+md',
        'application/agent-plugins+zip',
        'application/agent-plugins+gzip',
        'text/markdown; profile="urn:air:agent-skills"',
        'text/markdown;profile="urn:air:agent-skills"',
      ]) {
        const result = classify(type);
        expect(result.warnings).toEqual([]);
        expect(result.infos).toEqual([]);
      }
    });

    it('reports application extension types as info only', () => {
      const result = classify('application/custom-unknown+json');
      expect(result.errors).toEqual([]);
      expect(result.warnings).toEqual([]);
      expect(has(result.infos, 'is a valid application extension media type')).toEqual(true);
    });

    it('warns on non-application types that are not standard', () => {
      const result = classify('text/plain');
      expect(has(result.warnings,
        'is not one of standard discovery types: [\'application/ai-catalog+json\'')).toEqual(true);
    });

    it('warns on the deprecated MCP server media type (ADR-0008)', () => {
      const result = classify('application/mcp-server+json');
      expect(has(result.warnings,
        'was renamed by ADR-0008. Use \'application/mcp-server-card+json\'.')).toEqual(true);
    });

    it('warns when a standard base type has missing or unrecognized parameters', () => {
      expect(has(classify('text/markdown').warnings,
        'missing required parameters: profile="urn:air:agent-skills"')).toEqual(true);
      expect(has(classify('application/ai-catalog+json; v=1').warnings,
        'unrecognized parameters: v')).toEqual(true);
    });

    it('warns on invalid or non-string media types', () => {
      expect(has(classify('not a media type').warnings,
        'is not a valid IANA media type')).toEqual(true);
      expect(has(classify('application/ai-catalog+json; a=1; a=2').warnings,
        'is not a valid IANA media type')).toEqual(true);
      expect(has(classify(5).warnings, 'Media type must be a string; got int.')).toEqual(true);
    });
  });

  it('fails with Error when value-or-reference constraint is violated', () => {
    tester.validate_manifest(JSON.stringify({entries: [entry({data: {foo: 'bar'}})]}), 'test');
    expect(has(tester.errors, 'both \'url\' and \'data\' are provided')).toEqual(true);

    tester = new ConformanceTester();
    tester.validate_manifest(JSON.stringify({entries: [entry({url: undefined})]}), 'test');
    expect(has(tester.errors, 'neither \'url\' nor \'data\' is provided')).toEqual(true);
  });

  it('validates representativeQueries type and size constraints', () => {
    tester.validate_manifest(
      JSON.stringify({entries: [entry({representativeQueries: 'not an array'})]}), 'test');
    expect(has(tester.errors, 'must be an array of strings')).toEqual(true);

    tester = new ConformanceTester();
    tester.validate_manifest(
      JSON.stringify({entries: [entry({representativeQueries: [123, 456]})]}), 'test');
    expect(has(tester.errors, 'is not a string')).toEqual(true);

    tester = new ConformanceTester();
    tester.validate_manifest(
      JSON.stringify({entries: [entry({representativeQueries: ['only one query']})]}), 'test');
    expect(has(tester.warnings, '2 to 5 queries are recommended')).toEqual(true);

    tester = new ConformanceTester();
    tester.validate_manifest(
      JSON.stringify({entries: [entry({representativeQueries: undefined})]}), 'test');
    expect(tester.errors).toEqual([]);
    expect(has(tester.warnings, 'No \'representativeQueries\'')).toEqual(true);
  });

  // Cases from upstream conformance/tests/test_trust_manifests.py.
  describe('trustManifests (§4.5)', () => {
    const IDENTIFIER = 'urn:air:acme.com:server/weather';

    /**
     * @param {Record<string, any>} members
     */
    function run(members) {
      tester = new ConformanceTester();
      const passed = tester.validate_manifest(
        manifestOf(entry({identifier: IDENTIFIER, displayName: 'Weather', ...members})), 'test');
      return {passed, tester};
    }

    it('warns, but does not fail, on the singular trustManifest', () => {
      const {passed, tester} = run({trustManifest: {identity: 'did:web:acme.com'}});
      expect(passed).toEqual(true);
      expect(tester.warnings).toEqual([{
        element: 'Weather',
        message: 'Carries the singular \'trustManifest\'. The term is \'trustManifests\', an array ' +
          'of manifests each carrying \'contributor\' (§4.5). The entry stays structurally valid, ' +
          'and the manifest is not verified.',
      }]);
    });

    it('fails with Error when trustManifests or one of its elements has the wrong type', () => {
      expect(run({trustManifests: {}}).tester.errors).toContainEqual({
        element: 'Weather',
        message: '\'trustManifests\' must be a JSON array (§4.5).',
      });
      expect(run({trustManifests: [{contributor: 'did:web:acme.com'}, 'x']}).tester.errors)
        .toContainEqual({
          element: 'Weather',
          message: '\'trustManifests[1]\' must be a JSON object (§4.5).',
        });
    });

    it('fails with Error when a manifest has no contributor', () => {
      for (const trustManifest of [
        {attestations: [{type: 'SOC2-Type2', uri: 'https://acme.com/a.pdf'}]},
        {contributor: ''},
        {contributor: 5},
      ]) {
        const {passed, tester} = run({trustManifests: [trustManifest]});
        expect(passed).toEqual(false);
        expect(tester.errors).toContainEqual({
          element: 'Weather',
          message: '\'trustManifests[0]\' is missing required \'contributor\' (§4.5.1): its claims ' +
            'are attributed to nobody.',
        });
      }
    });

    it('fails with Error when the signer differs from the contributor', () => {
      const signature = {
        signer: 'did:web:other.example',
        profile: 'https://acme.com/trust/profile',
        issuedAt: '2026-03-15T10:00:00Z',
        jws: 'eyJhbGciOiJFUzI1NiJ9..',
      };
      const {passed, tester} = run({trustManifests: [{contributor: 'did:web:acme.com', signature}]});
      expect(passed).toEqual(false);
      expect(tester.errors).toEqual([{
        element: 'Weather',
        message: '\'trustManifests[0].signature.signer\' is \'did:web:other.example\' and ' +
          '\'contributor\' is \'did:web:acme.com\'. They MUST be equal (§4.5.1).',
      }]);

      const matching = {...signature, signer: 'did:web:acme.com'};
      expect(run({trustManifests: [{contributor: 'did:web:acme.com', signature: matching}]}).passed)
        .toEqual(true);
    });

    it('treats a contributor that denotes the publisher domain as the publisher manifest', () => {
      for (const contributor of [
        'did:web:acme.com',
        'did:web:acme.com%3A8443:trust',
        'spiffe://acme.com/ns/prod/sa/weather',
        'https://acme.com/trust',
        'https://user@ACME.com.:8443/trust',
      ]) {
        const {passed, tester} = run({trustManifests: [{contributor}]});
        expect(passed).toEqual(true);
        expect(tester.infos).toEqual([]);
      }
    });

    it('compares an internationalized contributor host as A-labels', () => {
      const identifier = 'urn:air:xn--bcher-kva.example:server/weather';
      for (const contributor of ['https://bücher.example/trust', 'did:web:BÜCHER.example']) {
        const {passed, tester} = run({identifier, trustManifests: [{contributor}]});
        expect(tester.errors).toEqual([]);
        expect(passed).toEqual(true);
        expect(tester.infos).toEqual([]);
      }

      // Characters the URL parser would treat as delimiters do not denote the publisher.
      for (const contributor of [
        'did:web:user@bücher.example',
        'did:web:bücher.example/evil',
        'https://bücher.example\\evil',
        'did:web:bü\tcher.example',
      ]) {
        const {passed, tester} = run({identifier, trustManifests: [{contributor}]});
        expect(passed).toEqual(true);
        expect(has(tester.infos, 'No publisher manifest')).toEqual(true);
      }
    });

    it('strips a long run of trailing dots from a host without stalling', () => {
      const dots = '.'.repeat(200_000);
      expect(run({trustManifests: [{contributor: `https://acme.com${dots}/trust`}]}).tester.infos)
        .toEqual([]);
      // Dots that are not trailing are the slow case for a `/\.+$/` regex.
      const {passed, tester} = run({trustManifests: [{contributor: `https://${dots}a/trust`}]});
      expect(passed).toEqual(true);
      expect(has(tester.infos, 'No publisher manifest')).toEqual(true);
    });

    it('is informational when no contributor denotes the publisher domain', () => {
      // §4.5.1 compares whole A-labels, so neither a subdomain nor a suffix match aligns.
      for (const contributor of [
        'spiffe://prod.acme.com/ns/prod/sa/weather',
        'spiffe://acme.com.evil.example/ns/prod/sa/weather',
        'did:web:dev.acme.com',
        'https://acme.com@evil.example/trust',
        'mailto:trust@acme.com',
      ]) {
        const {passed, tester} = run({trustManifests: [{contributor}]});
        expect(passed).toEqual(true);
        expect(tester.infos).toEqual([{
          element: 'Weather',
          message: 'No publisher manifest: no \'contributor\' denotes \'acme.com\' (§4.5.1). ' +
            'Third-party claims stand on their own and are treated as unverified; the entry is ' +
            'not rejected for carrying them.',
        }]);
      }
    });

    it('accepts a third-party manifest beside the publisher manifest', () => {
      const {passed, tester} = run({trustManifests: [
        {contributor: 'did:web:assessor.example'},
        {contributor: 'did:web:acme.com'},
      ]});
      expect(passed).toEqual(true);
      expect(tester.infos).toEqual([]);
    });

    it('is informational when the identifier has no publisher component to bind', () => {
      const {passed, tester} = run({
        identifier: 'https://acme.com/agents/weather',
        trustManifests: [{contributor: 'did:web:acme.com'}],
      });
      expect(passed).toEqual(true);
      expect(tester.infos).toEqual([{
        element: 'Weather',
        message: 'The identifier carries no publisher component, so §4.5.1\'s binding has nothing ' +
          'to compare and the entry carries no publisher manifest.',
      }]);
    });
  });

  // Cases from upstream conformance/tests/test_versions.py.
  describe('versions (§4.6)', () => {
    const IDENTIFIER = 'urn:air:versions.test:fixture:agent';

    /**
     * @param {Record<string, any>} members
     */
    const version = (members = {}) => entry({identifier: IDENTIFIER, ...members});

    /**
     * Messages reported against the identifier, which is how upstream labels version checks.
     * @param {...Record<string, any>} entries
     */
    function run(...entries) {
      tester = new ConformanceTester();
      const passed = tester.validate_manifest(manifestOf(...entries), 'test');
      const about = (/** @type {Array<{element: string, message: string}>} */ list) =>
        list.filter(i => i.element === IDENTIFIER).map(i => i.message);
      return {passed, errors: about(tester.errors), warnings: about(tester.warnings)};
    }

    it('is silent for one entry without version and for distinct identifiers', () => {
      expect(run(version())).toEqual({passed: true, errors: [], warnings: []});
      expect(run(version(), version({identifier: 'urn:air:versions.test:fixture:other'})))
        .toEqual({passed: true, errors: [], warnings: []});
    });

    it('is silent when the versions of an identifier can be ordered', () => {
      for (const entries of [
        // Semantic Versioning precedence.
        [version({version: '2.1.0'}), version({version: '2.0.0-rc.1'}),
          version({version: '1.0.0+build.7'})],
        // Not all SemVer, so ordered by updatedAt.
        [version({version: '1.0', updatedAt: '2026-03-15T10:00:00Z'}),
          version({version: '2', updatedAt: '2026-04-15T10:00:00Z'})],
        // Fractional seconds of any length, and instants differing past microseconds.
        [version({version: '1.0', updatedAt: '2026-03-15T10:00:00.5Z'}),
          version({version: '1.1', updatedAt: '2026-03-15T10:00:00.123456789+00:00'})],
        [version({version: '1.0', updatedAt: '2026-03-15T10:00:00.1234567Z'}),
          version({version: '1.1', updatedAt: '2026-03-15T10:00:00.1234568Z'})],
        // Zeros that are not trailing are the slow case for a `/0+$/` regex.
        [version({version: '1.0', updatedAt: '2026-03-15T10:00:00Z'}),
          version({version: '1.1', updatedAt: `2026-03-15T10:00:00.${'0'.repeat(200_000)}1Z`})],
      ]) {
        expect(run(...entries)).toEqual({passed: true, errors: [], warnings: []});
      }
    });

    it('fails with Error when identifier and version are not unique', () => {
      expect(run(version({version: '1.0.0'}),
        version({version: '1.0.0', type: 'application/a2a-agent-card+json'})).errors).toEqual([
        'Version "1.0.0" is listed 2 times. \'identifier\' and \'version\' together MUST be ' +
        'unique within a document (§4.6).',
      ]);

      const versionless = 'Listed 2 times and at least one entry has no \'version\'. An entry ' +
        'without \'version\' MUST be the only entry with its identifier (§4.6).';
      expect(run(version({version: '1.0.0'}), version()).errors).toEqual([versionless]);
      expect(run(version(), version()).errors).toEqual([versionless]);

      // Versions compare as exact strings.
      expect(run(version({version: '1.0', updatedAt: '2026-03-15T10:00:00Z'}),
        version({version: '1.0.0', updatedAt: '2026-04-15T10:00:00Z'})).errors).toEqual([]);
    });

    it('fails with Error when version is not a string', () => {
      expect(run(version({version: null})).errors)
        .toEqual(['\'version\' null MUST be a string (§4.6).']);
      expect(run(version({version: 1}), version({version: '1.0.0'})).errors)
        .toEqual(['\'version\' 1 MUST be a string (§4.6).']);
    });

    it('warns when SemVer and other versions are mixed', () => {
      const {errors, warnings} = run(
        version({version: '2.0.0', updatedAt: '2026-01-15T10:00:00Z'}),
        version({version: 'beta', updatedAt: '2026-02-15T10:00:00Z'}));
      expect(errors).toEqual([]);
      expect(warnings).toEqual([
        'Some versions are Semantic Versioning 2.0.0 strings and some are not, so every version ' +
        'is ordered by \'updatedAt\' instead of precedence (§4.6).',
      ]);
    });

    it('warns when two SemVer versions differ only in build metadata', () => {
      expect(run(version({version: '1.0.0+a'}), version({version: '1.0.0+b'})).warnings).toEqual([
        '2 versions that cannot be ordered: two have equal Semantic Versioning precedence once ' +
        'build metadata is ignored, so a registry cannot tell which is the latest (§4.6).',
      ]);
    });

    it('treats near misses as not Semantic Versioning', () => {
      for (const value of ['01.0.0', '1.0', '1.0.0-', '1.0.0+', 'v1.0.0', '1.0.0\n', '１.0.0']) {
        const {warnings} = run(version({version: value}), version({version: '2.0.0'}));
        expect(warnings[0]).toMatch(/^Some versions are Semantic Versioning 2\.0\.0 strings/);
      }
    });

    it('warns when updatedAt cannot order the versions', () => {
      const noValidUpdatedAt = '2 versions that cannot be ordered: not every version is a ' +
        'Semantic Versioning 2.0.0 string and some entry has no valid \'updatedAt\' with a UTC ' +
        'offset, so a registry cannot tell which is the latest (§4.6).';
      for (const updatedAt of [
        undefined,
        '2026-03-15T10:00:00',
        '2026-03-15',
        'yesterday',
        '20260315T100000Z',
        '2026-W11-7T10:00:00Z',
        '2026-13-15T10:00:00Z',
        '2026-02-29T10:00:00Z',
        '2026-03-15T10:00:00+24:00',
      ]) {
        const {passed, warnings} = run(
          version({version: '1.0', updatedAt: '2026-03-15T10:00:00Z'}),
          version({version: '1.1', updatedAt}));
        // Like upstream, the schema's `format: date-time` is not asserted.
        expect(passed).toEqual(true);
        expect(warnings).toEqual([noValidUpdatedAt]);
      }

      // A number is also a schema error, because `updatedAt` is typed as a string.
      const nonString = run(
        version({version: '1.0', updatedAt: '2026-03-15T10:00:00Z'}),
        version({version: '1.1', updatedAt: 1773568800}));
      expect(nonString.passed).toEqual(false);
      expect(nonString.warnings).toEqual([noValidUpdatedAt]);

      const sameUpdatedAt = '2 versions that cannot be ordered: not every version is a Semantic ' +
        'Versioning 2.0.0 string and two entries have the same \'updatedAt\', so a registry ' +
        'cannot tell which is the latest (§4.6).';
      for (const updatedAt of ['2026-03-15T11:00:00+01:00', '2026-03-15T10:00:00.000Z']) {
        const {warnings} = run(
          version({version: '1.0', updatedAt: '2026-03-15T10:00:00Z'}),
          version({version: '1.1', updatedAt}));
        expect(warnings).toEqual([sameUpdatedAt]);
      }
    });
  });

  it('passes completely when schema is fully conformant with URL or inline data', () => {
    const validManifestUrl = {
      specVersion: '0.9',
      entries: [entry({trustManifests: [{contributor: 'did:web:google'}]})],
    };
    expect(tester.validate_manifest(JSON.stringify(validManifestUrl), 'test')).toEqual(true);
    expect(tester.errors).toEqual([]);
    expect(tester.warnings).toEqual([]);
    expect(tester.infos).toEqual([]);

    tester = new ConformanceTester();
    const validManifestData = {
      specVersion: '0.9',
      entries: [
        entry({
          identifier: 'urn:air:google:tools:math-helper',
          displayName: 'Math Helper',
          type: 'application/agent-card+json',
          url: undefined,
          data: {functions: ['add', 'subtract']},
        }),
      ],
    };
    expect(tester.validate_manifest(JSON.stringify(validManifestData), 'test')).toEqual(true);
    expect(tester.errors).toEqual([]);
  });
});
