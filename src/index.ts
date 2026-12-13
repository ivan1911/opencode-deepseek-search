import { Plugin } from "@opencode/plugin"
import type { ToolContext } from "@opencode/plugin/promise/tool"

import {
  buildFetchBody,
  clampCount,
  fetchPage,
  formatHits,
  formatPage,
  mapResults,
  normalizeQuery,
  searchHits,
  type CallDeps,
  type SearchHit,
} from "./deepseek.ts"

/**
 * DeepSeek Search & Fetch for OpenCode V2.
 *
 * Registers:
 *  - a websearch provider (`deepseek`) behind the built-in `websearch` tool,
 *  - `deepseek_search`, which can also pass `ori_question` and per-call options,
 *  - `deepseek_fetch`, which turns a URL into Markdown through the Fetch API.
 */

export type Options = {
  /** Results per search, 1..50. Default 8. */
  count?: number
  /** Prefer page content when available, falling back to summary and snippet. Default false. */
  needContent?: boolean
  /** Limit each search result's text to this many Unicode code points. Default 4000. */
  maxContentChars?: number
  /** Limit the unescaped Markdown body to this many Unicode code points. Default 30000. */
  maxFetchChars?: number
  /** Optional IP address that DeepSeek uses to localize results. */
  localization?: string
  /** API key override. Falls back to DEEPSEEK_API_KEY, then the stored DeepSeek credential. */
  apiKey?: string
  /** API origin override, mostly for tests and proxies. Default https://api.deepseek.com */
  baseUrl?: string
}

type CredentialContext = {
  integration: {
    connection: Pick<Plugin.Context["integration"]["connection"], "active" | "resolve">
  }
}

export type SearchInput = {
  query: string
  ori_question?: string
  count?: number
  need_content?: boolean
  localization?: string
}

export type FetchInput = {
  url: string
  max_chars?: number
}

export async function resolveApiKey(ctx: CredentialContext, options: Options): Promise<string> {
  const override = typeof options.apiKey === "string" ? options.apiKey.trim() : undefined
  const configured = override || process.env.DEEPSEEK_API_KEY?.trim()
  if (configured) return configured

  try {
    const connection = await ctx.integration.connection.active("deepseek")
    if (connection) {
      const credential = await ctx.integration.connection.resolve(connection)
      const key = credential?.type === "key" && credential.key.trim()
      if (key) return key
    }
  } catch {
    // fall through to the error below
  }

  throw new Error(
    "DeepSeek: no API key. Set DEEPSEEK_API_KEY, pass the plugin `apiKey` option, or connect DeepSeek in OpenCode.",
  )
}

export default Plugin.define({
  id: "deepseek.search",
  async setup(ctx) {
    const options = ctx.options as Options
    const defaultCount = clampCount(options.count)
    const defaultNeedContent = options.needContent === true
    const maxContentChars = options.maxContentChars
    const localization = options.localization?.trim() || undefined

    const deps = async (signal?: AbortSignal): Promise<CallDeps> => {
      const apiKey = await resolveApiKey(ctx, options)
      return {
        apiKey,
        ...(options.baseUrl ? { baseUrl: options.baseUrl } : {}),
        ...(signal ? { signal } : {}),
      }
    }

    const pickLocalization = (value: unknown) =>
      typeof value === "string" && value.trim() ? value.trim() : localization

    const authorize = async (context: ToolContext, action: "websearch" | "webfetch", resource: string) => {
      context.signal.throwIfAborted()
      await ctx.permission.assert({
        sessionID: context.sessionID,
        agent: context.agent,
        source: { type: "tool", messageID: context.messageID, id: context.id },
        action,
        resources: [resource],
      })
      context.signal.throwIfAborted()
    }

    await ctx.websearch.transform((editor) => {
      editor.add({
        id: "deepseek",
        name: "DeepSeek Search",
        execute: async ({ query }, { signal }) => {
          const hits = await searchHits(
            {
              query,
              count: defaultCount,
              needContent: defaultNeedContent,
              ...(localization ? { localization } : {}),
            },
            await deps(signal),
          )
          return mapResults(hits, { needContent: defaultNeedContent, maxContentChars })
        },
      })
      editor.default.set("deepseek")
    })

    await ctx.tool.transform((editor) => {
      editor.add({
        name: "deepseek_search",
        description: [
          "Search the web through DeepSeek's search API.",
          "DeepSeek query operators are passed through: site:, -site:, -word, \"exact phrase\", -\"phrase\",",
          "lang:en,ru, after:2026-01-01, before:2026-06-01, and `site:a.com OR site:b.com`.",
          "Pass `ori_question` (the user's original question, max 128 chars) when `query` is reduced to keywords —",
          "it improves intent understanding.",
          "Search is billed per request, so a larger `count` costs nothing extra but does cost context;",
          "prefer 5-10 results and `need_content` only when a summary is not enough.",
          "If page content is unavailable, the tool uses the summary or snippet.",
          "The plugin's maxContentChars limit applies separately to each result's text.",
        ].join(" "),
        input: {
          type: "object",
          properties: {
            query: {
              type: "string",
              description: "Search query, 1-128 characters: keywords rather than a request. Operators are passed through.",
            },
            ori_question: {
              type: "string",
              description: "The user's original question that triggered this search, 1-128 characters.",
            },
            count: {
              type: "integer",
              description: "Number of results, 1-50. Defaults to the plugin option.",
              minimum: 1,
              maximum: 50,
            },
            need_content: {
              type: "boolean",
              description: "Override needContent for this call. True requests page content, false uses a summary or snippet.",
            },
            localization: {
              type: "string",
              description: "IP address used to localize results.",
            },
          },
          required: ["query"],
          additionalProperties: false,
        },
        options: { codemode: true, permission: "websearch" },
        execute: async (raw, context) => {
          const input = raw as SearchInput
          const query = normalizeQuery(input.query)
          await authorize(context, "websearch", query)
          const count = clampCount(typeof input.count === "number" ? input.count : defaultCount)
          const needContent = typeof input.need_content === "boolean" ? input.need_content : defaultNeedContent
          const location = pickLocalization(input.localization)
          const oriQuestion =
            typeof input.ori_question === "string" && input.ori_question.trim()
              ? input.ori_question.trim()
              : undefined

          await context.progress?.({ status: "searching", provider: "deepseek", count })

          const hits: SearchHit[] = await searchHits(
            {
              query,
              count,
              needContent,
              ...(oriQuestion ? { oriQuestion } : {}),
              ...(location ? { localization: location } : {}),
            },
            await deps(context.signal),
          )

          return {
            content: hits.length === 0
              ? "No results. Try a shorter query, fewer operators, or drop `site:`."
              : formatHits(hits, { needContent, maxContentChars }),
            metadata: { provider: "deepseek", count: hits.length, needContent },
          }
        },
      })

      editor.add({
        name: "deepseek_fetch",
        description:
          "Fetch one web page through DeepSeek's Fetch API and return it as Markdown. " +
          "Use it for a page found by search when the summary is not enough. " +
          "Returns the title and Markdown body. Only the body counts toward `max_chars`.",
        input: {
          type: "object",
          properties: {
            url: {
              type: "string",
              description: "Absolute HTTP(S) URL with a host and no username or password, at most 8192 characters.",
            },
            max_chars: {
              type: "integer",
              description: "Limit the unescaped body to 500-200000 Unicode code points. Overrides maxFetchChars.",
            },
          },
          required: ["url"],
          additionalProperties: false,
        },
        options: { codemode: true, permission: "webfetch" },
        execute: async (raw, context) => {
          const input = raw as FetchInput
          const { url } = buildFetchBody(input)
          await authorize(context, "webfetch", url)

          await context.progress?.({ status: "fetching", url })

          const page = await fetchPage(
            { url, maxChars: input.max_chars ?? options.maxFetchChars },
            await deps(context.signal),
          )

          return {
            content: formatPage(page, url),
            metadata: { url, title: page.title, chars: page.chars, truncated: page.truncated },
          }
        },
      })
    })
  },
})
