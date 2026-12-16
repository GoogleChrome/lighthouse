/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview JavaScript port of the manifest validation in the ARD conformance test
 * (`conformance/bin/conformance-test`, ARD v0.91). See README.md for the pinned upstream commit
 * and the Lighthouse-specific adaptations.
 */

import log from '../../core/lib/lighthouse-logger.js';
import {ArdManifest as validateArdManifest, ArdEntry as validateArdEntry} from './schema-validator.js';

const ARD_VERSION = '0.91 (03063a3)';

// urn:air:<publisher>:<name>[:<kind>], AI Catalog's grammar (ADR-0011). Colons separate only the three components;
// the name and kind are RFC 8141 NSS characters other than ":", so a name may carry "/" or "." for its own structure.
const URN_COMPONENT = "(?:[a-zA-Z0-9._~!$&'()*+,;=@/-]|%[0-9a-fA-F]{2})+";
const URN_REGEX = new RegExp(
    "^urn:air:(?<publisher>[a-zA-Z0-9.-]+):(?<name>" + URN_COMPONENT + ")(?::(?<kind>" + URN_COMPONENT + "))?$"
);

// Semantic Versioning 2.0.0 (semver.org), used to decide whether versions of one
// identifier can be ordered by precedence (§4.6). ASCII digits only, whole string.
const SEMVER_NUMERIC = "(?:0|[1-9][0-9]*)";
const SEMVER_PRERELEASE_ID = "(?:0|[1-9][0-9]*|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*)";
const SEMVER_REGEX = new RegExp(
    `^${SEMVER_NUMERIC}\\.${SEMVER_NUMERIC}\\.${SEMVER_NUMERIC}` +
    `(?:-${SEMVER_PRERELEASE_ID}(?:\\.${SEMVER_PRERELEASE_ID})*)?` +
    "(?:\\+[0-9a-zA-Z-]+(?:\\.[0-9a-zA-Z-]+)*)?$"
);

// RFC 3339 §5.6 date-time, which needs a UTC offset (§4.6).
const RFC3339_REGEX =
    /^([0-9]{4})-([0-9]{2})-([0-9]{2})[Tt]([0-9]{2}):([0-9]{2}):([0-9]{2})(?:\.([0-9]+))?([Zz]|[+-][0-9]{2}:[0-9]{2})$/;

// RFC 6838 restricted-name for type/subtype plus RFC 9110 parameters.
const RESTRICTED_NAME = '[0-9A-Za-z][0-9A-Za-z!#$&^_.+\\-]{0,126}';
const TOKEN = "[!#$%&'*+\\-.^_`|~0-9A-Za-z]+";
const QUOTED_STRING = '"(?:[\\t !#-\\[\\]-~]|\\\\[\\t !-~])*"';
const MEDIA_TYPE_REGEX = new RegExp(
    `^(?<type>${RESTRICTED_NAME})/(?<subtype>${RESTRICTED_NAME})` +
    `(?<parameters>(?:[ \\t]*;[ \\t]*${TOKEN}[ \\t]*=[ \\t]*(?:${TOKEN}|${QUOTED_STRING}))*)$`
);
const MEDIA_TYPE_PARAMETER_REGEX = new RegExp(
    `[ \\t]*;[ \\t]*(?<name>${TOKEN})[ \\t]*=[ \\t]*` +
    `(?<value>${TOKEN}|${QUOTED_STRING})`,
    'g'
);

/**
 * @typedef {[string, Array<[string, string]>]} ParsedMediaType
 */

/**
 * @param {string} media_type
 * @return {ParsedMediaType|null}
 */
function parse_media_type(media_type) {
    const match = MEDIA_TYPE_REGEX.exec(media_type);
    if (!match?.groups) {
        return null;
    }

    const base_media_type =
        `${match.groups.type.toLowerCase()}/${match.groups.subtype.toLowerCase()}`;
    /** @type {Array<[string, string]>} */
    const parameters = [...match.groups.parameters.matchAll(MEDIA_TYPE_PARAMETER_REGEX)]
        .map(parameter => /** @type {[string, string]} */ ([
            /** @type {Record<string, string>} */ (parameter.groups).name.toLowerCase(),
            /** @type {Record<string, string>} */ (parameter.groups).value,
        ]))
        // Python sorts (name, value) tuples by code point.
        .sort((a, b) => {
            if (a[0] !== b[0]) return a[0] < b[0] ? -1 : 1;
            if (a[1] !== b[1]) return a[1] < b[1] ? -1 : 1;
            return 0;
        });
    const parameter_names = parameters.map(([name]) => name);
    if (parameter_names.length !== new Set(parameter_names).size) {
        return null;
    }
    return [base_media_type, parameters];
}

/** @param {ParsedMediaType} parsed */
const mediaTypeKey = parsed => JSON.stringify(parsed);

const STANDARD_MEDIA_TYPES = [
    "application/ai-catalog+json",
    "application/agent-card+json",
    "application/a2a-agent-card+json",
    "application/mcp-server-card+json",
    "application/agent-skills+json",
    "application/agent-skills+md",
    "application/agent-skills+zip",
    "application/agent-skills+gzip",
    'text/markdown; profile="urn:air:agent-skills"',
    "application/agent-plugins+zip",
    "application/agent-plugins+gzip",
    "application/ai-registry",
    "application/ai-registry+json",
];
const STANDARD_MEDIA_TYPES_PARSED = STANDARD_MEDIA_TYPES.map(media_type =>
    /** @type {ParsedMediaType} */ (parse_media_type(media_type)));
const STANDARD_MEDIA_TYPE_KEYS = new Set(STANDARD_MEDIA_TYPES_PARSED.map(mediaTypeKey));
const STANDARD_BASE_MEDIA_TYPES = new Set(STANDARD_MEDIA_TYPES_PARSED.map(([base]) => base));
/** @type {Map<string, Map<string, string>>} */
const STANDARD_PARAMETERS_BY_BASE = new Map(STANDARD_MEDIA_TYPES_PARSED.map(
    ([base, parameters]) => [base, new Map(parameters)]));
/** @type {Record<string, string>} */
const DEPRECATED_MEDIA_TYPES = {
    "application/mcp-server+json": "application/mcp-server-card+json",
};
// Types whose artifact embeds its own human-readable name, so step 2 of ARD's
// resolution order (§4.2) can name an entry that omits displayName. For any other
// type a consumer falls through to step 3, the name component of the identifier,
// so an absent displayName there is more likely to leave the resource with no
// human-readable name at all. The split is ARD's own severity heuristic; an entry
// without displayName is conformant either way.
const SELF_DESCRIBING_MEDIA_TYPES = new Set([
    "application/ai-catalog+json",
    "application/agent-card+json",
    "application/a2a-agent-card+json",
    "application/mcp-server-card+json",
    "application/agent-skills+json",
    "application/ai-registry+json",
]);

/**
 * Python's `repr()` of the list of standard media types, to keep messages identical to upstream.
 */
const STANDARD_MEDIA_TYPES_REPR = `[${STANDARD_MEDIA_TYPES.map(t => `'${t}'`).join(', ')}]`;

/**
 * Name of the Python type a JSON value would parse to, for messages matching upstream.
 * @param {unknown} value
 * @return {string}
 */
function python_type_name(value) {
    if (value === null) return 'NoneType';
    if (Array.isArray(value)) return 'list';
    if (typeof value === 'boolean') return 'bool';
    if (typeof value === 'number') return Number.isInteger(value) ? 'int' : 'float';
    if (typeof value === 'object') return 'dict';
    return typeof value;
}

/**
 * Python's `str()` of a JSON value, for messages matching upstream. Lists and dicts are
 * printed as JSON, which is close to Python's `repr` and safe at any nesting depth.
 * @param {unknown} value
 * @return {string}
 */
function python_str(value) {
    if (value === undefined || value === null) return 'None';
    if (typeof value === 'boolean') return value ? 'True' : 'False';
    if (typeof value === 'object') return python_json_dumps(value);
    return String(value);
}

/**
 * Python's `json.dumps()` of a JSON value: ", " and ": " separators, non-ASCII escaped.
 * Walks the value with an explicit stack, because a manifest can nest it deeper than the call stack.
 * @param {unknown} value
 * @return {string}
 */
function python_json_dumps(value) {
    const dump_scalar = (/** @type {unknown} */ scalar) => JSON.stringify(scalar)
        .replace(/[\u007f-\uffff]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
    let out = '';
    /** @type {Array<{text: string}|{value: unknown}>} */
    const pending = [{value}];
    for (let item = pending.pop(); item; item = pending.pop()) {
        if ('text' in item) {
            out += item.text;
        } else if (Array.isArray(item.value)) {
            out += '[';
            pending.push({text: ']'});
            for (let i = item.value.length - 1; i >= 0; i--) {
                pending.push({value: item.value[i]});
                if (i > 0) pending.push({text: ', '});
            }
        } else if (is_object(item.value)) {
            out += '{';
            pending.push({text: '}'});
            const members = Object.entries(item.value);
            for (let i = members.length - 1; i >= 0; i--) {
                pending.push({value: members[i][1]});
                pending.push({text: `${i > 0 ? ', ' : ''}${dump_scalar(members[i][0])}: `});
            }
        } else {
            out += dump_scalar(item.value);
        }
    }
    return out;
}

/**
 * Python's `str.rstrip(char)`. A `/x+$/` regex takes quadratic time on a long run of `x`
 * that is not at the end, and these strings come from the manifest.
 * @param {string} text
 * @param {string} char
 * @return {string}
 */
function rstrip(text, char) {
    let end = text.length;
    while (end > 0 && text[end - 1] === char) end--;
    return text.slice(0, end);
}

/**
 * A host as lowercase ASCII A-labels, or null when it cannot be converted (§4.5.1).
 * @param {string} host
 * @return {string|null}
 */
function a_label(host) {
    if (!host) {
        return null;
    }
    host = rstrip(host, '.');
    if (/^[\x00-\x7f]*$/.test(host)) {
        // Python's idna codec passes an ASCII name through, rejecting empty or over-long labels.
        const labels = host.split('.');
        const last = /** @type {string} */ (labels.pop());
        if (last.length > 63 || labels.some(label => label.length === 0 || label.length > 63)) {
            return null;
        }
        return host.toLowerCase();
    }
    // Upstream uses Python's idna codec (IDNA 2003); the URL parser (UTS #46) is the closest equivalent.
    // Any other ASCII character survives Python's conversion and so can never equal a publisher,
    // whereas the URL parser would read it as a delimiter.
    if (/[^a-zA-Z0-9.\-\u0080-\uffff]/.test(host)) {
        return null;
    }
    try {
        return new URL(`http://${host}`).hostname.toLowerCase();
    } catch {
        return null;
    }
}

/**
 * Does a contributor URI denote exactly this publisher domain (§4.5.1)?
 *
 * The authority is taken from the URI's own form: did:web encodes it as the method
 * specific identifier's first component, every other scheme carries it as the host
 * of an authority component. A subdomain does not align, so the comparison is
 * equality of A-labels and never a suffix test.
 * @param {string} contributor
 * @param {string} publisher
 * @return {boolean}
 */
function denotes_domain(contributor, publisher) {
    const target = a_label(publisher);
    if (target === null) {
        return false;
    }
    let host;
    if (contributor.startsWith("did:web:")) {
        host = contributor.slice("did:web:".length).split("#")[0].split("?")[0].split(":")[0];
        // did:web percent-encodes a port's colon, and the host is the part before it.
        host = host.split("%3A")[0].split("%3a")[0];
    } else if (contributor.includes("://")) {
        const authority = contributor.slice(contributor.indexOf("://") + 3)
            .split("/")[0].split("?")[0].split("#")[0];
        host = authority.slice(authority.lastIndexOf("@") + 1);
        host = host.startsWith("[") ? host.split("]")[0].replace(/^\[+/, '') : host.split(":")[0];
    } else {
        return false;
    }
    return a_label(host) === target;
}

/**
 * Parse an RFC 3339 date-time with a UTC offset (§4.6) into a comparable key, or return null.
 *
 * Upstream leaves the calendar and range checks to Python's `datetime.fromisoformat`,
 * so they are spelled out here. Like Python, an offset only has to stay under 24 hours.
 * @param {unknown} value
 * @return {string|null}
 */
function parse_timestamp(value) {
    if (typeof value !== 'string') {
        return null;
    }
    const match = RFC3339_REGEX.exec(value);
    if (match === null) {
        return null;
    }
    const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number);
    const fraction = match[7];
    const offset = /^[Zz]$/.test(match[8]) ? "+00:00" : match[8];
    const offset_minutes = Number(offset.slice(1, 3)) * 60 + Number(offset.slice(4, 6));
    const leap_year = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const days_in_month = [31, leap_year ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
    if (year < 1 || month < 1 || month > 12 || day < 1 || day > days_in_month ||
        hour > 23 || minute > 59 || second > 59 || offset_minutes >= 24 * 60) {
        return null;
    }
    const date = new Date(0);
    date.setUTCFullYear(year, month - 1, day);
    date.setUTCHours(hour, minute, second);
    const sign = offset.startsWith("-") ? -1 : 1;
    const seconds = date.getTime() / 1000 - sign * offset_minutes * 60;
    // The fraction is kept as its digits, without trailing zeros, so instants
    // that differ past the microsecond stay distinct.
    return `${seconds}.${rstrip(fraction || "", '0')}`;
}

/**
 * @param {unknown} media_type
 * @return {['warning'|'info', string]|null}
 */
function classify_media_type(media_type) {
    if (typeof media_type !== 'string') {
        return [
            "warning",
            `Media type must be a string; got ${python_type_name(media_type)}.`,
        ];
    }

    const parsed_media_type = parse_media_type(media_type);
    if (parsed_media_type === null) {
        return [
            "warning",
            `Media type '${media_type}' is not a valid IANA media type. ` +
            "Expected 'type/subtype' with optional parameters.",
        ];
    }

    const [base_media_type, parameters] = parsed_media_type;
    if (STANDARD_MEDIA_TYPE_KEYS.has(mediaTypeKey(parsed_media_type))) {
        return null;
    }

    const replacement = DEPRECATED_MEDIA_TYPES[base_media_type];
    if (replacement !== undefined) {
        return [
            "warning",
            `Media type '${media_type}' was renamed by ADR-0008. ` +
            `Use '${replacement}'.`,
        ];
    }

    const expected_parameters = STANDARD_PARAMETERS_BY_BASE.get(base_media_type);
    if (STANDARD_BASE_MEDIA_TYPES.has(base_media_type) && expected_parameters) {
        const actual_parameters = new Map(parameters);
        const missing_parameters = [...expected_parameters]
            .filter(([name, value]) => actual_parameters.get(name) !== value)
            .map(([name, value]) => `${name}=${value}`);
        const unrecognized_parameters = parameters
            .filter(([name, value]) => expected_parameters.get(name) !== value)
            .map(([name]) => name);
        const differences = [];
        if (missing_parameters.length) {
            differences.push(
                "missing required parameters: " + missing_parameters.join(", ")
            );
        }
        if (unrecognized_parameters.length) {
            differences.push(
                "unrecognized parameters: " + unrecognized_parameters.join(", ")
            );
        }
        return [
            "warning",
            `Media type '${media_type}' is based on standard discovery type ` +
            `'${base_media_type}' but has ` +
            `${differences.join('; ')}.`,
        ];
    }

    if (base_media_type.startsWith("application/")) {
        return [
            "info",
            `Media type '${media_type}' is a valid application extension media type. ` +
            "ARD permits extension types without core registration.",
        ];
    }

    return [
        "warning",
        `Media type '${media_type}' is not one of standard discovery types: ` +
        `${STANDARD_MEDIA_TYPES_REPR}.`,
    ];
}

/**
 * @param {unknown} value
 * @return {value is Record<string, any>}
 */
function is_object(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Errors reported inside a oneOf/anyOf branch or a `not` are restated by the combinator itself.
const COMBINATOR_BRANCH_REGEX = /\/(?:oneOf|anyOf)\/\d+(?:\/|$)|\/not(?:\/|$)/;

/**
 * Formats the most relevant Ajv error as `<message> at path '<path>'`.
 * @param {Array<any>|null|undefined} errors
 * @return {string}
 */
function format_schema_error(errors) {
    const e = errors?.find(err => !COMBINATOR_BRANCH_REGEX.test(err.schemaPath)) || errors?.[0];
    const propertyPath = e?.instancePath ? e.instancePath.replace(/^\//, '').replace(/\//g, '.') : 'root';
    let msg = e?.message || 'unknown schema error';
    if (e?.keyword === 'required') {
        msg = `'${e.params.missingProperty}' is a required property`;
    }
    return `${msg} at path '${propertyPath}'`;
}

/**
 * @typedef {{
 *   element: string,
 *   message: string,
 * }} ValidationError
 */

class ConformanceTester {
    constructor() {
        /** @type {ValidationError[]} */
        this.errors = [];
        /** @type {ValidationError[]} */
        this.warnings = [];
        /** @type {ValidationError[]} */
        this.infos = [];
    }

    /**
     * @param {string} message
     * @param {string} [element='Root']
     */
    add_error(message, element = 'Root') {
        this.errors.push({element, message});
        log.verbose('ARD', `Validation Error [${element}]: ${message}`);
    }

    /**
     * @param {string} message
     * @param {string} [element='Root']
     */
    add_warning(message, element = 'Root') {
        this.warnings.push({element, message});
        log.verbose('ARD', `Validation Warning [${element}]: ${message}`);
    }

    /**
     * @param {string} message
     * @param {string} [element='Root']
     */
    add_info(message, element = 'Root') {
        this.infos.push({element, message});
        log.verbose('ARD', `Validation Info [${element}]: ${message}`);
    }

    /**
     * Validate the manifest as an ArdManifest, then every entry as an ArdEntry.
     * @param {any} manifest_data
     */
    run_json_schema_validation(manifest_data) {
        let ok = true;
        try {
            if (validateArdManifest(manifest_data)) {
                log.verbose('ARD', 'Manifest validates against ArdManifest.');
            } else {
                const errors = /** @type {any} */ (validateArdManifest).errors;
                this.add_error(`ArdManifest validation failed: ${format_schema_error(errors)}`, 'Root');
                ok = false;
            }
        } catch (e) {
            this.add_warning(`Failed to run JSON Schema validator: ${e}`, 'Root');
            return true;
        }

        const entries = is_object(manifest_data) ? manifest_data["entries"] : undefined;
        if (Array.isArray(entries)) {
            let bad = 0;
            entries.forEach((entry, idx) => {
                const label = is_object(entry) ?
                    python_str(entry["displayName"] || entry["identifier"] || `Entry #${idx}`) :
                    `Entry #${idx}`;
                if (!validateArdEntry(entry)) {
                    const errors = /** @type {any} */ (validateArdEntry).errors;
                    this.add_error(`ArdEntry validation failed: ${format_schema_error(errors)}`, label);
                    bad += 1;
                    ok = false;
                }
            });
            if (!bad) {
                log.verbose('ARD', `All ${entries.length} entries validate against ArdEntry.`);
            }
        }
        return ok;
    }

    /**
     * @param {string} raw_content
     * @param {string} source_label
     */
    validate_manifest(raw_content, source_label) {
        log.verbose('ARD', `Validating Manifest: ${source_label}`);

        // 1. Basic JSON Parsing
        let data;
        try {
            data = JSON.parse(raw_content);
            log.verbose('ARD', 'Manifest parsed successfully as valid JSON.');
        } catch (e) {
            this.add_error(`Malformed JSON in manifest: ${e}`, 'Root');
            return false;
        }

        // 2. Strict JSON Schema Validation
        this.run_json_schema_validation(data);

        // 3. Custom Semantic and Protocol-Specific Validation
        log.verbose('ARD', 'Running custom semantic checks...');

        // Upstream assumes a JSON object here; treat anything else as an empty root so the
        // schema error above is accompanied by the missing 'entries' error instead of a crash.
        const root = is_object(data) ? data : {};

        // The manifest is an application/ai-catalog+json document (§5.1): 'entries' is
        // required, 'specVersion' is SHOULD and 'host' is optional. Every other top-level
        // member is transport-defined and ignored, so its presence is noted, never an error.
        const extra_roots = Object.keys(root).filter(k => !["specVersion", "entries", "host"].includes(k));
        if (extra_roots.length) {
            log.verbose('ARD', `Top-level members ignored by ARD (transport-defined): ${extra_roots.sort().join(', ')}.`);
        }

        const spec_version = root["specVersion"];
        if (spec_version === undefined || spec_version === null) {
            this.add_warning(
                "Missing 'specVersion'. A document published under the Well-Known URI mechanism SHOULD carry the " +
                "version of the document format (§5.1). The document is conformant without it, and a catalog " +
                "consumer that requires the member does not accept it.", 'Root');
        } else if (typeof spec_version !== 'string') {
            this.add_error(`'specVersion' must be a string (§5.1), not ${python_type_name(spec_version)}.`, 'Root');
        }

        const entries = root["entries"];
        if (entries === undefined || entries === null) {
            this.add_error("Missing required 'entries' array.", 'Root');
            return false;
        } else if (!Array.isArray(entries)) {
            this.add_error("'entries' must be a JSON array.", 'Root');
            return false;
        }

        log.verbose('ARD', `Found ${entries.length} entries to validate.`);
        entries.forEach((raw_entry, idx) => {
            // Upstream assumes each entry is a JSON object; treat anything else as empty.
            const entry = is_object(raw_entry) ? raw_entry : {};
            const label = python_str(entry["displayName"] || entry["identifier"] || `Entry #${idx}`);

            // Required properties
            const ident = entry["identifier"];
            if (!ident) {
                this.add_error("Missing required 'identifier'.", label);
            } else {
                // URN pattern checks. Upstream assumes a string; anything else cannot follow the convention.
                const match = typeof ident === 'string' ? URN_REGEX.exec(ident) : null;
                if (!match) {
                    this.add_warning(`Identifier '${python_str(ident)}' does not follow the URN convention 'urn:air:<publisher>:<name>[:<kind>]' (Appendix C). The entry is conformant; it has no publisher component for the binding of §4.5.1, and a registry incorporating it elsewhere is not required to preserve the identifier.`, label);
                } else {
                    const groups = /** @type {Record<string, string|undefined>} */ (match.groups);
                    const kind = groups.kind ? `, Kind: '${groups.kind}'` : "";
                    log.verbose('ARD', `[${label}] Valid URN format. Publisher: '${groups.publisher}', Name: '${groups.name}'${kind}.`);
                }
            }

            const disp_name = entry["displayName"];
            if (!disp_name) {
                const entry_type = entry["type"];
                const base_type = typeof entry_type === 'string' ? entry_type.split(";")[0].trim() : null;
                if (base_type !== null && SELF_DESCRIBING_MEDIA_TYPES.has(base_type)) {
                    this.add_info(
                        "No 'displayName'. The artifact embeds a name of its own, so a " +
                        "consumer that has the artifact resolves one per §4.2 step 2.", label);
                } else {
                    this.add_warning(
                        `No 'displayName', and '${base_type || python_str(entry_type)}' embeds no name of ` +
                        "its own. A consumer falls back to the identifier's name component (§4.2 step 3).", label);
                }
            }

            const media_type = entry["type"];
            if (!media_type) {
                this.add_error("Missing required 'type' (mediaType).", label);
            } else {
                const diagnostic = classify_media_type(media_type);
                if (diagnostic !== null) {
                    const [severity, message] = diagnostic;
                    if (severity === "info") {
                        this.add_info(message, label);
                    } else {
                        this.add_warning(message, label);
                    }
                }
            }

            // Strict Value-or-Reference checks
            const has_url = "url" in entry;
            const has_data = "data" in entry;
            if (has_url && has_data) {
                this.add_error("Constraint violation: both 'url' and 'data' are provided. MUST provide exactly one.", label);
            } else if (!has_url && !has_data) {
                this.add_error("Constraint violation: neither 'url' nor 'data' is provided. MUST provide exactly one.", label);
            }

            // Custom constraints for representativeQueries (§4.2, §D.2)
            const queries = entry["representativeQueries"];
            if (queries === undefined || queries === null) {
                this.add_warning("No 'representativeQueries'. The semantic index is built from this term, so the entry will not be found by search — it is a valid catalog entry but not a discoverable ARD entry.", label);
            } else if (!Array.isArray(queries)) {
                this.add_error("'representativeQueries' must be an array of strings.", label);
            } else {
                if (queries.length < 2 || queries.length > 5) {
                    this.add_warning(`'representativeQueries' array has size ${queries.length}. 2 to 5 queries are recommended for vector index embedding.`, label);
                }
                for (const q of queries) {
                    if (typeof q !== 'string') {
                        this.add_error(`Query '${python_str(q)}' is not a string.`, label);
                    }
                }
            }

            // Progressive trust checks (§4.5)
            if ("trustManifest" in entry) {
                this.add_warning(
                    "Carries the singular 'trustManifest'. The term is 'trustManifests', an array " +
                    "of manifests each carrying 'contributor' (§4.5). The entry stays structurally valid, and " +
                    "the manifest is not verified.", label);
            }
            const manifests = entry["trustManifests"];
            if (manifests !== undefined && manifests !== null) {
                if (!Array.isArray(manifests)) {
                    this.add_error("'trustManifests' must be a JSON array (§4.5).", label);
                } else {
                    const publisher = (typeof ident === 'string' && URN_REGEX.exec(ident)?.groups?.publisher) || null;
                    const publisher_manifests = [];
                    for (const [position, manifest] of manifests.entries()) {
                        if (!is_object(manifest)) {
                            this.add_error(`'trustManifests[${position}]' must be a JSON object (§4.5).`, label);
                            continue;
                        }
                        const contributor = manifest["contributor"];
                        if (typeof contributor !== 'string' || !contributor) {
                            this.add_error(
                                `'trustManifests[${position}]' is missing required 'contributor' ` +
                                "(§4.5.1): its claims are attributed to nobody.", label);
                            continue;
                        }
                        const signer = is_object(manifest["signature"]) ? manifest["signature"]["signer"] : null;
                        if (signer !== undefined && signer !== null && signer !== contributor) {
                            this.add_error(
                                `'trustManifests[${position}].signature.signer' is '${python_str(signer)}' and ` +
                                `'contributor' is '${contributor}'. They MUST be equal (§4.5.1).`, label);
                        }
                        if (publisher && denotes_domain(contributor, publisher)) {
                            publisher_manifests.push(contributor);
                        }
                    }
                    if (publisher && manifests.length && !publisher_manifests.length) {
                        this.add_info(
                            `No publisher manifest: no 'contributor' denotes '${publisher}' (§4.5.1). ` +
                            "Third-party claims stand on their own and are treated as unverified; the entry is " +
                            "not rejected for carrying them.", label);
                    } else if (publisher_manifests.length) {
                        log.verbose('ARD', `[${label}] Publisher manifest: '${publisher_manifests[0]}' denotes '${publisher}'.`);
                    } else if (manifests.length && !publisher) {
                        this.add_info(
                            "The identifier carries no publisher component, so §4.5.1's binding has " +
                            "nothing to compare and the entry carries no publisher manifest.", label);
                    }
                }
            }
        });

        this.check_versions(entries);

        // Top-level deprecated property check
        if ("collections" in root) {
            this.add_warning("Found 'collections' at root. Top-level collections were removed; ARD ignores unrecognized top-level members, so this does not invalidate the manifest, but hierarchies should be modeled inside 'entries'.", 'Root');
        }

        return this.errors.length === 0;
    }

    /**
     * Check version uniqueness and ordering across a manifest's entries (§4.6).
     * @param {Array<unknown>} entries
     */
    check_versions(entries) {
        /** @type {Map<string, Array<Record<string, any>>>} */
        const by_identifier = new Map();
        for (const entry of entries) {
            if (is_object(entry) && typeof entry["identifier"] === 'string') {
                const group = by_identifier.get(entry["identifier"]) || [];
                group.push(entry);
                by_identifier.set(entry["identifier"], group);
            }
        }

        for (const [ident, group] of by_identifier) {
            const invalid = group.filter(entry => "version" in entry && typeof entry["version"] !== 'string');
            for (const entry of invalid) {
                this.add_error(`'version' ${python_json_dumps(entry["version"])} MUST be a string (§4.6).`, ident);
            }
            if (group.length < 2) {
                continue;
            }
            if (group.some(entry => !("version" in entry))) {
                this.add_error(`Listed ${group.length} times and at least one entry has no 'version'. An entry without 'version' MUST be the only entry with its identifier (§4.6).`, ident);
                continue;
            }
            if (invalid.length) {
                continue;
            }
            /** @type {Map<string, number>} */
            const counts = new Map();
            for (const entry of group) {
                counts.set(entry["version"], (counts.get(entry["version"]) || 0) + 1);
            }
            const duplicates = [...counts].filter(([, count]) => count > 1).map(([version]) => version).sort();
            for (const version of duplicates) {
                this.add_error(`Version ${python_json_dumps(version)} is listed ${counts.get(version)} times. 'identifier' and 'version' together MUST be unique within a document (§4.6).`, ident);
            }
            if (duplicates.length) {
                continue;
            }
            const semver = group.every(entry => SEMVER_REGEX.test(entry["version"]));
            if (semver) {
                // Precedence ignores build metadata (SemVer §10), so 1.0.0+a and 1.0.0+b tie.
                const keys = group.map(entry => entry["version"].split("+")[0]);
                if (new Set(keys).size === keys.length) {
                    log.verbose('ARD', `[${ident}] ${group.length} versions, ordered by Semantic Versioning precedence (§4.6).`);
                } else {
                    this.add_warning(`${group.length} versions that cannot be ordered: two have equal Semantic Versioning precedence once build metadata is ignored, so a registry cannot tell which is the latest (§4.6).`, ident);
                }
                continue;
            }
            if (group.some(entry => SEMVER_REGEX.test(entry["version"]))) {
                this.add_warning("Some versions are Semantic Versioning 2.0.0 strings and some are not, so every version is ordered by 'updatedAt' instead of precedence (§4.6).", ident);
            }
            const times = group.map(entry => parse_timestamp(entry["updatedAt"]));
            if (times.includes(null)) {
                this.add_warning(`${group.length} versions that cannot be ordered: not every version is a Semantic Versioning 2.0.0 string and some entry has no valid 'updatedAt' with a UTC offset, so a registry cannot tell which is the latest (§4.6).`, ident);
            } else if (new Set(times).size !== times.length) {
                this.add_warning(`${group.length} versions that cannot be ordered: not every version is a Semantic Versioning 2.0.0 string and two entries have the same 'updatedAt', so a registry cannot tell which is the latest (§4.6).`, ident);
            } else {
                log.verbose('ARD', `[${ident}] ${group.length} versions, not all Semantic Versioning strings, so ordered by 'updatedAt' (§4.6).`);
            }
        }
    }
}

export { ARD_VERSION, ConformanceTester, classify_media_type };
