# Code Viewer

An AIC plugin for reading named code snippets with line numbers, syntax colors, search, line wrapping and copy. It colors SQL (T-SQL and other dialects), C and C++, C#, Java, Kotlin, Swift, JavaScript, TypeScript, Python, Ruby, PHP, Lua, Go, Rust, shell, PowerShell, JSON, YAML, XML, HTML, CSS and Markdown. Any other language is shown as plain text.

The plugin stores source in the active AIC work and renders it as inert text.

Build the logic with `node build.mjs` (it writes `dist/logic.js`), then pack with `aic plugin pack`.
