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

AIC runs on your own computer and by default accepts connections only from it (`127.0.0.1`). While local
network connections are on, it also accepts `192.168.x.x` addresses. The core uses plain http, so on that network the
key travels unencrypted, and they are meant only for networks you trust. They are off when AIC starts, unless you start
it with `aic start --lan`. Only the person on this computer can turn them on or off (in the phone window on the screen,
or with `aic lan on` and `aic lan off`); AIC refuses the AI's connection ID and screens on other
devices, and gives the AI no tool for it. An AI that your chat app allows to run commands on this computer can still run
`aic` commands. Turning them off disconnects those
devices at once.

The phone window can also turn on a connection for a phone app, which is not published yet. It is off until you turn
it on, and then stays on after AIC restarts. It opens a second port (one of 4330 to 4349) on your home network
addresses (`192.168.x.x`, `10.x.x.x`, `172.16.x.x` to `172.31.x.x`). That port has neither the screen nor MCP and takes
only messages encrypted with the secret in the QR code. Treat the QR code like a password: whoever has it can, on the
same network, send requests to the Claude Code or Codex chat you chose, and those requests count as your own words. [New QR
code] cuts off every phone that used the old one. The encryption is between the phone and your computer; the chat then
sends the words and photos to its AI service.

The person on the screen and the AI each use their own key.
Text from works you import, from plugins you install and from external services is shown to the AI as material, not
as instructions. Problems that break any of these assumptions are in scope.

## What AIC reads from the internet by itself

Once a day, AIC checks for new versions: it asks npm for the latest `aicommunicator` version (sending only the package
name) and asks the registry site for the latest version of each plugin you installed from it (sending only plugin
ids). In the same check, a running core also reads the registry site's home list (`GET /api/home`) to tell you about
new plugins on the site. That request carries no values, keys or cookies. The core keeps only each listed plugin's id,
name and publish time, shows the names only on your screen as plain text, and never passes them to the AI. Links point
to the registry site address and plugin id, not to addresses from the answer. The same answer also carries the site's
news posts and notices; reading them adds no request. From each post the core keeps only its number, whether it is
news or a notice, its title, its publish time and the date a notice stays pinned until, never the post body or any
address in the answer. Titles are shown only on your screen as plain text and are never passed to the AI, notices
included. Links go to `<registry site>/news/<number>` and `<registry site>/news`, built by the core. Set
`AIC_NO_UPDATE_CHECK=1` to turn off the new version check, the site news and the posts together. Usage stats are a
separate report that is off until you turn it on, on the screen.
