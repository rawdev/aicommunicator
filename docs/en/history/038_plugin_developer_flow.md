# 038. The steps a plugin developer follows

> English translation of [the Korean original](../../ko/history/038_plugin_developer_flow.md). The Korean file is the source.

- Written: 2026-11-18
- Author: Fable
- Basis: conversation with rawdev (2026-11-18), 036 (registry site), 037 (manual and samples), `packages/cli/plugin-guide.md`
- Scope: on one page, what a plugin author does from the start until the plugin is on the site, and what the site and the `aic` command give and do not give along the way. The contract between logic and screen, the manifest fields, and the check rules are in `packages/cli/plugin-guide.md` and are not repeated here.

In this document, "decided" means something already built and running, and "opinion" means something Fable recommended that rawdev has not decided yet. Once decided, it moves to 999.

## 1. The steps at a glance

| Step | What you do | Command | Site login |
| --- | --- | --- | --- |
| 1 | Create the starter template | `aic plugin new <account.name> [folder]` | Not needed |
| 2 | Edit the logic, screen, and manual | (editor) | Not needed |
| 3 | Check | `aic plugin pack [folder]` | Not needed |
| 4 | Install into AIC on your own computer | `aic plugin install <folder>` | Not needed |
| 5 | Start it and try it from the human screen and the AI chat | `aic start` | Not needed |
| 6 | Export a work you tried as a sample | `aic export-sample <work id> --out <file>` | Not needed |
| 7 | Get a site key (once) | `aic login` | GitHub login |
| 8 | Publish | `aic plugin publish [folder]` | Key |

Steps 2 to 5 repeat each time you make changes. `aic plugin guide` shows the full method for building one.

## 2. Development happens on your own computer (decided)

A plugin runs inside the core on the user's computer, and its purpose is for a human and an AI to work while looking at the same screen. So it can only be confirmed by trying it in a real core with an AI chat attached. What a developer gets is not the whole repository but a single `aic` command, which contains both the core and the host screen.

- `aic plugin install <folder>` checks the folder with the same rules as the site, packs it, and installs it into `plugins/plugin-<id>/` in the data folder. You do not need to publish to the site, and no login is needed.
- The core reads plugins only when it starts. If the core is running, the install command asks whether to restart it (with `--restart` it does not ask).
- Installing the same version again overwrites it. A version lower than the one already installed is not installed (only with `--force`).
- The core does not let code with a lower version than the one recorded in a work be used for that work. If you raise and lower the version during development, you can no longer edit test works you made earlier, so use a separate data folder for development (`--data <folder>` or `AIC_HOME`).
- If you change the logic file under the same version, the core reports "same version but the code changed". That is normal during development; raise the version when you release.

## 3. Publishing (decided)

- The site is `https://aic.aiakiv.net`. It is the default address of the `aic` command and can be changed with `--registry`, `AIC_REGISTRY`, or `registry.json`.
- `aic login` shows an eight-character code. When the person logs in to the site with GitHub in the browser and enters that code at `https://aic.aiakiv.net/device`, the command receives a key and stores it in `registry.json` in the data folder. On first login you choose an account name, and that name cannot be changed.
- A plugin id is `accountname.pluginname`. You cannot publish an id that starts with another account name, and `aic.` is used only by official plugins.
- A version, once published, cannot be changed or deleted. To fix it, raise the version and publish again.
- The site does not run plugin code. It unpacks the bundle and checks only the manifest and files. The check rules are the same as the core and the `aic` command, through `aicommunicator-plugin-check` on npm.
- Publishing is limited to 30 times per hour per account.

## 4. Pre-release versions (decided)

To let others try a plugin before the official version, publish a preview version such as `1.0.0-beta.1`. The site does not pick a preview version as the latest version, so only people who write the version explicitly get it (`aic plugin install account.name@1.0.0-beta.1`).

## 5. No screen on the site for running a plugin without installing it (opinion)

We do not recommend putting a screen on the site that runs a plugin directly.

- Code uploaded by others would have to run on the site's server. Right now, the fact that the site does not run code is the basis of its safety (036).
- A screen with no AI chat attached shows only half of a plugin.
- Server cost and abuse prevention come with it.

Instead, the site's detail page shows the plugin's manual (`docs/manual.md`) and samples (`samples/`, exports of real work processes). Both are already in the bundle, so we only need to add a screen where the site takes them out of the bundle and shows them. We think this is enough to know what a plugin is before installing it.

## 6. Remaining work

| Work | Status |
| --- | --- |
| Publish the `aic` command to npm | Not yet. `packages/cli` is set to private (`private`). This must happen before a developer can start by installing only `aic` |
| Fix the login guidance | `aic login` should show an address with the code included, and after GitHub login it should return straight to the code entry screen. On 2026-11-18 rawdev could not find where to enter the code |
| Show the manual and samples on the site detail page | The opinion in section 5. Built once rawdev decides |
| A "do not use" marking command | The site has it (`POST /api/plugins/<id>/<version>/deprecate`) and the `aic` command does not |
| Confirm folder install from start to end | On 2026-11-18 Fable actually ran packing, login, and publishing. Creating a starter template, installing it from a folder, and starting it were confirmed only through the core session's report and guidance |

## 7. Site status on 2026-11-18

- Production address `https://aic.aiakiv.net` (Railway, volume `/data`, repository `rawdev/aic-registry` private)
- Seven official plugins published: `aic.story` 0.4.0, `aic.plan` 0.1.0, `aic.tree` 0.1.0, `aic.html-design` 0.1.0, `aic.html-slides` 0.1.0, `aic.mindmap` 0.1.0, `aic.process-log` 0.1.0
- `aic.svg` 0.1.0 was not published because its screen files were being edited
