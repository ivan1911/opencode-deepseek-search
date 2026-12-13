# opencode-deepseek-search

DeepSeek [Search & Fetch](https://api-docs.deepseek.com/guides/search/) for **OpenCode V2**.

It registers three things:

- a **websearch provider** (`deepseek`) that backs the built-in `websearch` tool and becomes the default provider;
- **`deepseek_search`** — the same search with `ori_question`, per-call `count`, `need_content` and `localization`;
- **`deepseek_fetch`** — turns a URL into Markdown through the Fetch API, so the model reads a real page instead of scraping HTML.

No MCP server, no browser, no runtime dependencies.

## Requirements

- **OpenCode 2.x**, tested with OpenCode 2.5.1. OpenCode 1.x uses the legacy plugin loader and will not load this package.
- The package declares Node.js 22.14+ and lists `@opencode/plugin` 2.2.0 or later as an optional peer dependency.
- A DeepSeek API key, or DeepSeek connected in OpenCode.

## Install

```sh
opencode plugin add opencode-deepseek-search
```

Or add it to `~/.config/opencode/opencode.json(c)`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["opencode-deepseek-search"],
}
```

With a bare package name, OpenCode keeps the installed version until you run `opencode plugin update opencode-deepseek-search`. To [enable automatic updates](https://opencode.ai/docs/plugins/), use `opencode-deepseek-search@latest` or a range such as `opencode-deepseek-search@0.1.x`.

An exact version pins the same release across installations. Use 0.1.2 or later for the `ask` and resource-specific permission checks described below.

```jsonc
{ "plugins": ["opencode-deepseek-search@0.1.2"] }
```

## Configure

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "opencode-deepseek-search",
      "options": {
        "count": 8,
        "needContent": false,
        "localization": "5.18.0.1",
      },
    },
  ],
}
```

| Option | Default | Description |
| --- | --- | --- |
| `count` | `8` | Results per search, clamped to 1-50. Callers can still override per call in `deepseek_search`. |
| `needContent` | `false` | By default, use the summary or fall back to the snippet. Set to `true` to request and prefer page content when available, then fall back to the summary or snippet. |
| `maxContentChars` | `4000` | Limit each result's text in `websearch` and `deepseek_search` to this many Unicode code points. Titles, URLs and metadata are outside this limit. |
| `maxFetchChars` | `30000` | Limit the Markdown body returned by `deepseek_fetch`. Rounded to an integer and clamped to 500-200000 Unicode code points. |
| `localization` | — | IP address DeepSeek uses to localize results. |
| `apiKey` | — | Key override. Takes precedence over the env var and the stored credential. |
| `baseUrl` | `https://api.deepseek.com` | API origin override, for proxies and tests. |

### API key resolution

1. the `apiKey` plugin option;
2. `DEEPSEEK_API_KEY`;
3. the active credential OpenCode stores for the `deepseek` integration (`/connect` or `opencode auth login`).

No key is needed when DeepSeek is already connected in OpenCode.

## Tools

### `deepseek_search`

| Input | Type | Notes |
| --- | --- | --- |
| `query` | string, required | 1-128 characters. Keywords, not a request. Operators pass through. |
| `ori_question` | string | The user's original question, 1-128 characters. Improves intent understanding. |
| `count` | integer | 1-50, overrides the plugin option for this call. |
| `need_content` | boolean | Override `needContent` for this call. Set to `true` to prefer page content or `false` to use the summary or snippet. |
| `localization` | string | IP address for this call. |

DeepSeek query operators work unchanged:

```text
site:docs.python.org asyncio task group
opencode plugin -site:npmjs.com -site:reddit.com
"DeepSeek V4.1 Flash" after:2026-10-15 lang:en
PostgreSQL site:github.com OR site:huggingface.co
```

### `deepseek_fetch`

| Input | Type | Notes |
| --- | --- | --- |
| `url` | string, required | Absolute HTTP(S) URL with a host and no username or password, at most 8192 Unicode code points. |
| `max_chars` | integer | Override `maxFetchChars` for this call, 500-200000 Unicode code points. |

Returns the page title and body as Markdown. The plugin adds the title unless the opening heading already matches it.

The plugin removes DeepSeek's escapes for ASCII punctuation (`\#`, `\|`, `\.`) before counting Unicode code points. The `chars` metadata counts the returned body only. A title added by the plugin and the truncation notice are outside the limit. When the body exceeds the limit, `truncated` is true and the notice reports the returned body length.

## Pin the provider

The plugin selects itself as the default provider. To make that explicit, or to keep it stable when other providers are installed:

```jsonc
{ "websearch": { "provider": "deepseek" } }
```

## Permissions

`deepseek_search` checks the trimmed query against `websearch` rules. `deepseek_fetch` validates the URL and checks the trimmed address against `webfetch` rules. Both use the current session and agent, including in Code Mode. OpenCode handles permissions for the built-in `websearch` tool itself.

The following [OpenCode rules](https://opencode.ai/docs/permissions/) ask before sending a request to DeepSeek. A denial or cancellation stops the request.

```jsonc
{
  "permissions": [
    { "action": "websearch", "resource": "*", "effect": "ask" },
    { "action": "webfetch", "resource": "*", "effect": "ask" },
  ],
}
```

## Behavior and limits

- **Billing**: `$0.75` per 1000 successful Search requests and the same per 1000 Fetch requests. `count` does not change the price, only the context cost. Failed requests, empty result sets and timeouts are not billed.
- **Rate limits**: 100 QPS for Search, 25 QPS for Fetch, per account.
- Search and Fetch share one key and one API origin; the Fetch API is subject to per-domain limits as well.
- [DeepSeek Search](https://api-docs.deepseek.com/guides/search/#search-api) returns `date` as an RFC 3339 timestamp in UTC or `null` when unknown. The provider passes the timestamp to OpenCode as `time.published` in milliseconds since the Unix epoch. The `deepseek_search` tool displays only the date (`YYYY-MM-DD`). Both omit unknown dates.
- The plugin does not retry failed requests. For example, when DeepSeek returns HTTP 429, `deepseek_search` reports the status and rate limit. The built-in `websearch` tool may show only a generic error. In a test with OpenCode 2.5.1, OpenCode's own HTTP API returned 503 for this case.
- `need_content: true` can return tens of thousands of characters for ten results. Prefer the summary and `deepseek_fetch` for the two or three pages that matter.

## Differences from similar packages

[opencode-websearch-deepseek 0.8.0](https://github.com/OniVe/opencode-websearch-deepseek/blob/43cf217ea237dc1f9aa1b450a20d27c59394b740/README.md#L286) accepts the original question through its `oriQuestion` setting or an environment variable in native mode. With this plugin, the model can pass a different `ori_question` directly to `deepseek_search` on each call and choose which pages to read with `deepseek_fetch`.

## Development

```sh
npm install
npm run typecheck   # tsc --noEmit
npm test            # node --test (native TS type stripping)
```

Source layout:

- `src/deepseek.ts` — request building, result mapping, errors, Fetch unescaping. No OpenCode imports.
- `src/index.ts` — plugin definition: provider, tools, key resolution.

## License

MIT © Ivan Kiselev
