# ARD Conformance Validator

This is a JavaScript port of the Agentic Resource Discovery (ARD) Conformance Testing Tool.

The original Python script is located in the `ards-project/ard-spec` repository:
- **Upstream Repository**: https://github.com/ards-project/ard-spec
- **Source Script**: `conformance/bin/conformance-test`
- **Schema**: `spec/schemas/ard-entry.schema.json` (`$defs/ArdManifest` and `$defs/ArdEntry`)
- **Pinned Commit SHA**: `03063a3c15a16ddf26e9772211b73fec1883590a`
- **Reviewed Upstream Files** (SHA-256 of the upstream content the port was last verified against; maintained by `yarn update:ard-spec --ack-port`, do not edit by hand):
  - `conformance/bin/conformance-test`: `ee37cab8c79f3995c1c9d4b9ddbac9cac95d699c273bed0781333850bf119e91`
  - `spec/ard.md`: `a2e54a04ac6a2093ed4fdefea7c0be1b05cdfa0fbac01d41dd9dabb29c21674a`

## Modifications for Lighthouse:
While the validation rules and test suite maintain 1:1 parity with the reference suite, the following adaptations were made for Lighthouse integration:
- **Structured Error Return:** `ConformanceTester` stores structured objects (`{ element, message }`) in `errors`, `warnings` and `infos` instead of formatted ANSI CLI strings. The `[label]` prefix upstream puts on entry messages is reported as `element` instead.
- **Precompiled Standalone Validator (`schema-validator.js`):** Uses `build/build-ard-schema.js` (`yarn build-ard-schema`) to precompile the `ArdManifest` and `ArdEntry` definitions of `ard-entry.schema.json` into a pure, standalone JavaScript module (`schema-validator.js`) ahead of time using `Ajv2020` and `ajv/dist/standalone`. This eliminates runtime dynamic compilation (`new Function()` / `eval()`), preventing Content Security Policy (CSP) `unsafe-eval` violations when running inside Chrome DevTools frontend, avoiding runtime `fs.readFileSync` calls in browser/bundled contexts, and keeping `Ajv` out of the client bundle.
- **Formats Not Asserted:** Upstream calls `jsonschema.validate` without a format checker, so the schema's `format` keywords (`uri`, `date-time`) are annotations. The validator is built with `validateFormats: false` to match; asserting them would turn manifests upstream accepts into errors.
- **Schema Error Messages:** Ajv reports different messages than Python's `jsonschema`. The first error not nested inside a `oneOf`/`anyOf` branch is reported, with `'x' is a required property` phrasing kept for `required` errors.
- **Non-object Input:** Upstream assumes the manifest root and each entry are JSON objects, and that `identifier` is a string. The port treats a non-object as empty and a non-string identifier as outside the URN convention, so it reports errors instead of throwing. The same holds for other input that crashes upstream, such as an `updatedAt` at the edge of year 1 or 9999 whose UTC offset overflows Python's `datetime`.
- **Lighthouse Logger:** Replaced raw `console.log` with `core/lib/lighthouse-logger.js`.
- **Filter Keys Not Ported:** `validate_filter_keys` and `classify_filter_key` (spec §5.3.1) back upstream's `filter-key` command for registry queries. Like `validate_registry`, they are not part of manifest validation and are not ported.
- **Python Built-ins Replaced:** `a_label` passes ASCII hosts through with the same label checks as Python's `idna` codec, and converts other hosts with the `URL` parser (UTS #46 instead of IDNA 2003). `parse_timestamp` spells out the calendar and range checks upstream leaves to `datetime.fromisoformat`. A list or dict quoted in a message is printed as JSON rather than as Python's `str()` would (`["a"]` instead of `['a']`), and JavaScript cannot tell `1.0` from `1`, so an integral float is reported as an integer.

Publisher resolution (upstream's `resolve_publisher`, spec §5.1) is implemented by the gatherer in `core/gather/gatherers/agentic/ard.js`, and the resulting legacy-location warning by the `ard-schema` audit. `infos` are not surfaced in the audit.

## Updating Conformance Script

`yarn check:ard-spec` (`core/scripts/update-ard-spec.js --check`) compares upstream `main` against what Lighthouse has: the vendored schema must match byte-for-byte, and the hand-ported files must match the **Reviewed Upstream Files** hashes above. It runs weekly in CI (`.github/workflows/cron-weekly.yml`) and during dependency upgrades (`core/scripts/upgrade-deps.sh`). Neither of those can mark upstream changes as handled; only `--ack-port` does.

When it reports changes (the `update-ard-port` agent skill walks through this in detail):
1. Run `yarn update:ard-spec`. This syncs `ard-entry.schema.json` verbatim and prints the upstream `conformance-test` diff. If a hand-ported file changed, it exits 1 **without** bumping the pinned SHA.
2. Port `conformance/bin/conformance-test` changes into `third-party/ard/ard.js` (keep rules, severities and message text 1:1; see modifications above) and update `third-party/ard/ard-test.js`.
3. If `spec/ard.md` changed, check §5.1 (Discovery Mechanisms) against `core/gather/gatherers/agentic/ard.js`.
4. If the schema changed, run `yarn build-ard-schema` to regenerate `schema-validator.js`.
5. Verify: `yarn mocha third-party/ard/ard-test.js core/test/gather/gatherers/agentic/ard-test.js core/test/audits/agentic/ard-schema-test.js` and `yarn smoke ard ardInvalid`.
6. Run `yarn update:ard-spec --ack-port` to record the reviewed hashes and bump the pinned SHA. `yarn check:ard-spec` should now pass.

