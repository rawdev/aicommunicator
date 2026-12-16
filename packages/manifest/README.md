# aicommunicator-plugin-check

Code that checks the rules for the manifest and the package file (`.tgz`) of AIC (aicommunicator) plugins. The AIC core, the `aic` command, and the plugin registry site all use this one npm package, so the three accept or reject the same plugin by the same rules.

- It depends on no other package and uses only built-in Node modules (`node:crypto`, `node:zlib`). It runs on Node 22.13 or later.
- It does not run plugin code. It only looks at the text of the manifest, the names and sizes of files in the package file, and the text of the manual and sample files.
- The design is in `docs/en/history/036_plugin_registry_design.md` of the aicommunicator repository, and the manual and samples are in `docs/en/history/037_plugin_manual_design.md`.

```bash
npm install aicommunicator-plugin-check
```

```js
import { readBundle, checkBundleForRegistry, BundleError } from 'aicommunicator-plugin-check';

try {
  const bundle = readBundle(buffer); // Buffer of the .tgz
  const problem = checkBundleForRegistry(bundle);
  if (problem) console.log(problem.code, problem.message);
} catch (e) {
  if (e instanceof BundleError) console.log(e.code, e.message);
}
```

## Exports

| Name | What it does |
| --- | --- |
| `PROTOCOL_VERSION` | The plugin contract version of the core. Now `"0.1"` |
| `checkManifest(manifest)` | The manifest check the core uses. Returns the reason as text when something is wrong, and `null` when it is fine |
| `checkForRegistry(manifest)` | On top of `checkManifest`, checks the fields needed to upload to the site (`protocol`, `license`, `title`, `about`) |
| `checkBundleForRegistry(bundle)` | Checks `checkForRegistry` and the `LICENSE` file. Returns `{ code, message }` (code is `bad_manifest` or `bad_bundle`) when there is a problem, and `null` when there is none |
| `readBundle(buffer)` | Unpacks a `.tgz`, checks the rules (allowed files, 20MB, 200 files, paths outside the package, links, manual and samples), and returns `{ manifest, files, sha256, size }`. Throws `BundleError` when something is wrong |
| `BundleError` | `code` is one of `too_large`, `bad_bundle`, `bad_manifest` |
| `packBundle(files)` | Makes a `.tgz` from a list of files. The same input gives the same bytes |
| `compareVersions(a, b)` | semver order. -1, 0, 1 |
| `satisfies(version, range)` | Four kinds of range: `1.2.3`, `^1.2.3`, `~1.2.3`, `>=1.2.3`. The meaning is the same as in npm |
| `protocolAccepts(range, core?)` | Whether the `protocol` of a manifest accepts the contract version of the core |
| `aicAccepts(required, aic)` | Whether the AIC version `aic` meets `requires.aic` of a manifest (the lowest AIC version the plugin needs). Minimum only, with no upper bound. `false` if either is not semver |
| `stateId(plugins)`, `canonicalState(plugins)`, `checkState(plugins)` | Computes the state id of a plugin setup and checks the shape of the list |
| `isPluginId`, `idOwner`, `isVersion`, `isPrerelease`, `isRange`, `isProtocolRange`, `isStateId` | Shape checks |
| `bundleFileName`, `bundlePathAllowed`, `sha256Hex` | The package file name, whether a path may go into a package, sha256 |
| `BUNDLE_MAX_BYTES`, `BUNDLE_MAX_FILES`, `MAX_DEPENDENCIES`, `STATE_MAX_PLUGINS`, `RESERVED_IDS` | Limits and ids that cannot be used |
| `checkMessageTable(data)` | Checks the bytes of a message table file (`aic-link-messages/1`) of an external connection. Returns `{ ok: true, table }` when it is fine, and `{ ok: false, problems }` when it is not |
| `renderMessage(table, id, values)` | Turns a message id registered in the table and its values into text. For an unregistered id, wrong values, or a malformed id, it makes no text and returns the reason (`unknown_id`, `bad_values`, `malformed_id`) |
| `isMessageId`, `MESSAGE_TABLE_FORMAT`, `MESSAGE_TABLE_MAX_BYTES`, `MESSAGE_TABLE_MAX_MESSAGES`, `MESSAGE_TEXT_MAX` | Shape check and limits of the message table |
| `docsProblem(manifest, files)` | Checks that the files that `manual` (the manual) and `samples` of the manifest point to exist, and that their limits and shapes are right. `readBundle` calls it too |
| `bundleNotices(manifest)` | Things it only reports without rejecting. Now one line each when there is no manual or no icon |
| `checkSample(value)`, `parseSample(data)`, `parseManual(data)` | Shape check of a sample file (`aic-sample/1`), and character limit and UTF-8 checks of sample and manual files |
| `sampleNarrative(sample, { installed?, self? })`, `samplePluginLines`, `missingPlugins` | Turns a sample into text in order, per revision: what the person said, what the AI did, and the screen changes. Reports plugins that are not installed |
| `SAMPLE_FORMAT`, `MANUAL_MAX_CHARS`, `SAMPLE_MAX_CHARS`, `MAX_SAMPLES`, `SAMPLE_WHO` | The name of the sample format, the manual limit of 50,000 characters, 200,000 characters per sample, five samples, and how participants are written in the file ("Person", "AI", "Core", with a number such as "Person 2" when there are several of the same kind; older files that wrote "사람" and "코어" are still accepted) |

## Versions

When the check rules change, the version of this package goes up, and the registry site follows that version. While the version starts with 0, a change in the middle number means the rules changed in an incompatible way.

## License

MIT
