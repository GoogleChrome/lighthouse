# Lighthouse Configuration

The Lighthouse config object is the primary method of customizing Lighthouse to suit your use case. Using a custom config, you can limit the audits to run, add additional loads of the page under special conditions, add your own custom checks, tweak the scoring, and more.

Read more about the [architecture of Lighthouse](./architecture.md).

## Usage

You can specify a custom config file when using Lighthouse through the CLI or consuming the npm module yourself.

**custom-config.js file**
```js
export default {
  extends: 'lighthouse:default',
  settings: {
    onlyAudits: [
      'speed-index',
      'interactive',
    ],
  },
};
```

**Use config file via CLI**
```sh
lighthouse --config-path=path/to/custom-config.js https://example.com
```

**Use config file via Node**
```js
import lighthouse from 'lighthouse';
import config from './path/to/custom-config.js';
await lighthouse('https://example.com/', {port: 9222}, config);
```

## Properties

| Name | Type | |
| - | - | - |
| extends | <code>string&#124;undefined</code> |
| settings | <code>Object&#124;undefined</code> |
| artifacts | <code>Object[]</code> |
| audits | <code>(string&#124;Object)[]</code> |
| categories | <code>Object&#124;undefined</code> |
| groups | <code>Object&#124;undefined</code> |
| plugins | <code>string[]</code> | Includes plugins and their audits. Refer to the [plugin documentation](./plugins.md) for details.|
| locales | <code>Object&#124;undefined</code> | Provides custom or overridden locale translations. |

### `extends: "lighthouse:default"|undefined`

The `extends` property controls if your configuration should inherit from the default Lighthouse configuration. [Learn more.](#config-extension)

#### Example
```js
{
  extends: 'lighthouse:default',
}
```

### `settings: Object|undefined`

The settings property controls various aspects of running Lighthouse such as CPU/network throttling and which audits should run.

#### Example
```js
{
  settings: {
    onlyCategories: ['performance'],
    onlyAudits: ['works-offline'],
  }
}
```

#### Options
For full list see [our config settings typedef](https://github.com/GoogleChrome/lighthouse/blob/575e29b8b6634bfb280bc820efea6795f3dd9017/types/externs.d.ts#L141-L186).

| Name | Type | Description |
| -- | -- | -- |
| onlyCategories | `string[]` | Includes only the specified categories in the final report. Additive with `onlyAudits` and reduces the time to audit a page. |
| onlyAudits | `string[]` | Includes only the specified audits in the final report. Additive with `onlyCategories` and reduces the time to audit a page. |
| skipAudits | `string[]` | Excludes the specified audits from the final report. Takes priority over `onlyCategories`, not usable in conjunction with `onlyAudits`, and reduces the time to audit a page. |

### `artifacts: Object[]`

The list of artifacts to collect on a single Lighthouse run. This property is required and on extension will be merged with the existing set of artifacts by `id` (new `id`s are appended and matching `id`s override the default entry).

```js
{
  artifacts: [
    {id: 'Accessibility', gatherer: 'accessibility'},
    {id: 'AnchorElements', gatherer: 'anchor-elements'},
  ]
}
```

| Name | Type | Description |
| -- | -- | -- |
| id | `string` | Unique identifier for this artifact. This is how the artifact is referenced in audits. |
| gatherer | <code>string&#124;Gatherer&#124;Object</code> | Gatherer used to produce this artifact (a path string, a `Gatherer` class or instance, or an object with `path`, `implementation`, or `instance`). Does not need to be unique within the `artifacts` list. |
| alwaysGather | `boolean` (optional) | If `true`, the artifact will always be collected (provided it supports the gather mode) even if no active audit requires it. |

#### Replacing a default gatherer

To replace a default gatherer when extending `lighthouse:default`, declare an entry in `artifacts` with the same `id` as the default entry in [`default-config.js`](https://github.com/GoogleChrome/lighthouse/blob/main/core/config/default-config.js):

```js
import {Gatherer} from 'lighthouse';

class CustomAccessibility extends Gatherer {
  meta = {
    supportedModes: ['navigation'],
  };

  getArtifact(passContext) {
    // Collect and return a custom Accessibility artifact matching the shape
    // expected by the built-in accessibility audits.
  }
}

/** @type {import('lighthouse').Config} */
const config = {
  extends: 'lighthouse:default',
  artifacts: [
    {id: 'Accessibility', gatherer: CustomAccessibility},
  ],
};

export default config;
```

When overriding a default gatherer, `gatherer` must be a `Gatherer` subclass (as shown above) or a module path string (see the [custom audit recipe](./recipes/custom-audit/custom-config.js)).

### `audits: (string|Object)[]`

The audits property controls which audits to run and include with your Lighthouse report. See [more examples](#more-examples) to see how to add custom audits to your config.

#### Example
```js
{
  audits: [
    'first-contentful-paint',
    'byte-efficiency/unminified-css',
  ]
}
```

#### Audit options

To configure an audit, use an object with its `path` and an `options` object instead of a path string. For example, this config changes the number of screenshot thumbnails while keeping the other default audits:

```js
export default {
  extends: 'lighthouse:default',
  audits: [
    {path: 'screenshot-thumbnails', options: {numberOfThumbnails: 10}},
  ],
};
```

When extending a config, options for entries with the same `path` are merged. The audit receives these values through `context.options`, overriding its `defaultOptions`. Supported options depend on the audit; check its implementation for the options it reads.

### `categories: Object|undefined`

The categories property controls how to score and organize the audit results in the report. Each category defined in the config will have an entry in the `categories` property of Lighthouse's output. The category output contains the child audit results along with an overall score for the category.

**Note:** many modules consuming Lighthouse have no need to group or score all the audit results; in these cases, it's fine to omit a categories section.

#### Example
```js
{
  categories: {
    performance: {
      title: 'Performance',
      description: 'This category judges your performance',
      auditRefs: [
        {id: 'first-contentful-paint', weight: 3, group: 'metrics'},
        {id: 'interactive', weight: 5, group: 'metrics'},
      ],
    }
  }
}
```

#### Options
| Name | Type | Description |
| -- | -- | -- |
| title | `string` | The display name of the category. |
| description | `string` | The displayed description of the category. |
| supportedModes | `string[]` (optional, [user flows](./user-flows.md)) | The modes supported by the category. Category will support all modes if this is not provided. |
| auditRefs | `Object[]` | The audits to include in the category. |
| auditRefs[$i].id | `string` | The ID of the audit to include. |
| auditRefs[$i].weight | `number` | The weight of the audit in the scoring of the category. |
| auditRefs[$i].group | `string` (optional) | The ID of the [display group](#groups-objectundefined) of the audit. |

### `groups: Object|undefined`

The groups property controls how to visually group audits within a category. For example, this is what enables the grouped rendering of metrics and accessibility audits in the report.

**Note: The report-renderer has display logic that's hardcoded to specific audit group names. Adding arbitrary groups without additional rendering logic may not perform as expected.**

#### Example
```js
{
  categories: {
    performance: {
      auditRefs: [
        {id: 'my-performance-metric', weight: 2, group: 'metrics'},
      ],
    }
  },
  groups: {
    'metrics': {
      title: 'Metrics',
      description: 'These metrics encapsulate your web app\'s performance across a number of dimensions.'
    },
  }
}
```

### `locales: Object|undefined`

The `locales` property provides custom translations for custom audits, categories, and groups (or overrides for built-in Lighthouse translations). Strings authored with `i18n.createIcuMessageFn(fileId, UIStrings)` are looked up by `<fileId> | <key>`.

#### Example
```js
import {i18n} from 'lighthouse';

const UIStrings = {
  categoryTitle: 'My Custom Category',
};
const str_ = i18n.createIcuMessageFn('custom-config.js', UIStrings);

export default {
  extends: 'lighthouse:default',
  categories: {
    custom: {
      title: str_(UIStrings.categoryTitle),
      auditRefs: [{id: 'my-custom-audit', weight: 1}],
    },
  },
  locales: {
    es: {
      'custom-config.js | categoryTitle': {
        message: 'Mi categoría personalizada',
      },
      'my-custom-audit.js | title': {
        message: 'Título de mi auditoría',
      },
    },
  },
};
```

## Config Extension

The stock Lighthouse configurations can be extended if you only need to make small tweaks, such as adding an audit or skipping an audit, but wish to still run most of what Lighthouse offers. When adding the `extends: 'lighthouse:default'` property to your config, the artifacts, audits, groups, and categories will be automatically included, allowing you modify settings or add additional audits and artifacts.

Please note that the `extends` property only supports extension of `lighthouse:default`. Other internal configs found in the [core/config](https://github.com/GoogleChrome/lighthouse/tree/main/core/config) directory can be used by importing the config object from file reference, or by using the [`--preset`](https://github.com/GoogleChrome/lighthouse#cli-options) CLI flag.

See [more examples below](#more-examples) to view different types of extensions in action.

**Config extension is the recommended way to run custom Lighthouse**. If there's a use case that extension doesn't currently solve, we'd love to [hear from you](https://github.com/GoogleChrome/lighthouse/issues/new)!

## More Examples

The best examples are the ones Lighthouse uses itself! There are several reference configuration files that are maintained as part of Lighthouse.

* [core/config/default-config.js](https://github.com/GoogleChrome/lighthouse/blob/main/core/config/default-config.js)
* [core/config/lr-desktop-config.js](https://github.com/GoogleChrome/lighthouse/blob/main/core/config/lr-desktop-config.js)
* [core/config/lr-mobile-config.js](https://github.com/GoogleChrome/lighthouse/blob/main/core/config/lr-mobile-config.js)
* [core/config/perf-config.js](https://github.com/GoogleChrome/lighthouse/blob/main/core/config/perf-config.js)
* [docs/recipes/custom-audit/custom-config.js](https://github.com/GoogleChrome/lighthouse/blob/main/docs/recipes/custom-audit/custom-config.js)
* [pwmetrics](https://github.com/paulirish/pwmetrics/blob/v4.1.1/lib/perf-config.ts)
