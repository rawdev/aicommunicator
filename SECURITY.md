# Security policy

[한국어](SECURITY.ko.md)

## Reporting a problem

Please do not report security problems in public issues, discussions or pull requests.

Report them privately through GitHub: open the **Security** tab of this repository and choose
**Report a vulnerability**. Include what is affected, how to reproduce it, and what an attacker could do. We will
reply as soon as we can, keep you updated while we fix it, and credit you in the release notes if you want.

## What is in scope

- The core (`packages/core`): the local HTTP server and its keys, the MCP server, storage, import and export.
- The host screen (`packages/host-ui`) and the isolation of plugin screens (iframe and content security policy).
- The plugin sandbox: plugin logic runs in QuickJS and must not reach files, the network or other works.
- External links: OAuth, API keys in `secrets.json`, redaction of secrets, and what text reaches the AI.
- The `aic` command and the install package.
- The official plugins in `packages/plugin-*`.

Plugins made by others and published on the registry site are the responsibility of their authors. If a published
plugin is harmful, report it on the registry site [aic.aiakiv.net](https://aic.aiakiv.net); it can be paused or
recalled there.

## Supported versions

Fixes go into the latest version of the `aicommunicator` npm package. Please update before you report.

## What AIC assumes

AIC runs on your own computer and by default accepts connections only from it (`127.0.0.1`). With `aic start --lan` it
also accepts `192.168.x.x` addresses; the core uses plain http, so on that network the key travels unencrypted, and
`--lan` is meant only for networks you trust. The person on the screen and the AI each use their own key.
Text from works you import, from plugins you install and from external services is shown to the AI as material, not
as instructions. Problems that break any of these assumptions are in scope.
