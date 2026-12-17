# Browser MCP bundle (persistent browser tools)

This bundle inserts one `@deepseek-ai/dsh-mcp-client` row (`serverName: browser`) that launches the
MCP server in the sibling `server/` folder of this repository. Tools are exposed to the model as
`mcp__browser__<name>`.

The server lives in `<repo>/server/` — this bundle directory is only the registration entry
(`<repo>/bundle/cordis-browser-mcp/`). Keep the repository layout intact and install the server's
dependencies once per machine (`cd server && pnpm install`, or `npm install`). Do not copy
`node_modules` between machines.

## Tools (23)

`ping`, `browser_status`, `browser_config`, `browser_sessions`, `browser_open`,
`browser_text`, `browser_html`, `browser_snapshot`, `browser_links`, `browser_click`,
`browser_fill`, `browser_select`, `browser_press`, `browser_scroll`, `browser_wait`,
`browser_evaluate`, `browser_screenshot`, `browser_back`, `browser_forward`, `browser_reload`,
`browser_save_state`, `browser_close`, `browser_search`.

Every tool takes an optional `session` argument (defaults to `default`). A session is reused across
calls and keeps its cookies/storage in `<repo>/server/state/<session>.json`.

## How it starts

`cordis.patch.yml` computes every path at load time with DSH `!!js` expressions — no hard-coded
user paths. `command` is `process.execPath` (DSH's own executable with `ELECTRON_RUN_AS_NODE=1`),
and the repository root is derived from `createRequire(baseUrl).resolve('@local/dsh-browser-mcp/icon')`.
After editing the patch, toggle the bundle off/on to recompose, then verify with
`mcp__browser__ping` (check `version`).

## State persistence

Cookies/localStorage are written to disk automatically (debounced after page actions), on
`browser_save_state`, on `browser_close`, and when the server shuts down because the MCP client
closed its stdin (DSH exit or plugin reload). Writes are atomic; a corrupt state file is renamed
`.corrupt-<timestamp>` and ignored.

## Risks and defaults

- `browser_evaluate` executes arbitrary JavaScript in the page. Disable it with `allowEvaluate: false`.
- Only http/https URLs are allowed. Localhost / private networks are blocked by default
  (`allowLocalNetwork: false`), including DNS-resolved private addresses; the check covers every
  in-page request and redirect hop.
- HTTPS certificates are verified by default (`ignoreHTTPSErrors: false`).
- `state/` and `output/` contain private data (cookies, screenshots, captured page text) and are
  excluded from version control.

See the repository README for full configuration, installation steps and the changelog.
