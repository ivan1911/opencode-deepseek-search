import assert from "node:assert/strict"
import { describe, it } from "node:test"

import {
  buildFetchBody,
  buildSearchBody,
  clampCount,
  describeHttpError,
  fetchPage,
  formatHits,
  formatPage,
  httpError,
  mapResults,
  normalizeQuery,
  searchHits,
  toResult,
  unescapeMarkdown,
  MAX_QUERY_LENGTH,
} from "../src/deepseek.ts"

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

describe("clampCount", () => {
  it("clamps to 1..50 and rounds", () => {
    assert.equal(clampCount(0), 1)
    assert.equal(clampCount(-10), 1)
    assert.equal(clampCount(51), 50)
    assert.equal(clampCount(7.6), 8)
  })

  it("falls back for non-numbers", () => {
    assert.equal(clampCount(undefined), 8)
    assert.equal(clampCount("12"), 8)
    assert.equal(clampCount(Number.NaN), 8)
    assert.equal(clampCount(Number.NaN, 3), 3)
  })
})

describe("normalizeQuery", () => {
  it("trims", () => {
    assert.equal(normalizeQuery("  nba scores  "), "nba scores")
  })

  it("rejects empty queries", () => {
    assert.throws(() => normalizeQuery("   "), /query` is empty/)
  })

  it("rejects queries longer than the API limit, counting code points", () => {
    assert.equal(MAX_QUERY_LENGTH, 128)
    assert.throws(() => normalizeQuery("a".repeat(129)), /at most 128/)
    assert.equal(normalizeQuery("🚀".repeat(128)), "🚀".repeat(128))
  })
})

describe("buildSearchBody", () => {
  it("keeps the minimal body", () => {
    assert.deepEqual(buildSearchBody({ query: "postgres 18" }), { query: "postgres 18", count: 8 })
  })

  it("passes every optional field", () => {
    assert.deepEqual(
      buildSearchBody({
        query: "postgres 18",
        count: 3,
        needContent: true,
        oriQuestion: "Что нового в PostgreSQL 18?",
        localization: "5.18.0.1",
      }),
      {
        query: "postgres 18",
        count: 3,
        need_content: true,
        ori_question: "Что нового в PostgreSQL 18?",
        localization: "5.18.0.1",
      },
    )
  })

  it("omits need_content when it is not a boolean", () => {
    assert.equal("need_content" in buildSearchBody({ query: "x", needContent: undefined }), false)
    assert.equal(buildSearchBody({ query: "x", needContent: false }).need_content, false)
  })

  it("truncates ori_question to 128 characters", () => {
    const body = buildSearchBody({ query: "x", oriQuestion: "q".repeat(200) }) as { ori_question: string }
    assert.equal([...body.ori_question].length, MAX_QUERY_LENGTH)
  })

  it("ignores blank optional strings", () => {
    const body = buildSearchBody({ query: "x", oriQuestion: "  ", localization: " " })
    assert.equal("ori_question" in body, false)
    assert.equal("localization" in body, false)
  })
})

describe("buildFetchBody", () => {
  it("trims HTTP(S) URLs without rewriting paths or query parameters", () => {
    for (const url of ["https://example.com/a%2Fb?lang=en&lang=ru&q=a+b%20c", "http://[::1]:8000/@path"]) {
      assert.deepEqual(buildFetchBody({ url: `  ${url}  ` }), { url })
    }
  })

  it("accepts 8192 Unicode characters and rejects 8193", () => {
    const url = "https://example.com/".padEnd(8191, "a") + "🚀"
    assert.deepEqual(buildFetchBody({ url }), { url })
    assert.throws(() => buildFetchBody({ url: url + "a" }), /8192/)
  })

  it("rejects relative and non-http urls", () => {
    assert.throws(() => buildFetchBody({ url: "/a" }), /absolute http\(s\) URL/)
    assert.throws(() => buildFetchBody({ url: "ftp://example.com" }), /absolute http\(s\) URL/)
  })

  it("rejects invalid authorities and credentials before fetch without disclosing the URL", async () => {
    let calls = 0
    const deps = {
      apiKey: "test",
      fetchImpl: async () => {
        calls++
        return jsonResponse({})
      },
    }
    for (const url of [
      "https://",
      "https:///path",
      "https://bad host",
      "http://example.com:invalid",
      "https://private@example.com",
      "https://:private@example.com",
      "https://user:private@example.com",
      "https://user:private@bad host",
    ]) {
      await assert.rejects(fetchPage({ url }, deps), (error: Error) => {
        assert.match(error.message, /DeepSeek fetch/)
        assert.doesNotMatch(error.message, /private/)
        return true
      })
    }
    assert.equal(calls, 0)
  })
})

describe("errors", () => {
  it("explains statuses", () => {
    assert.match(describeHttpError(402), /balance/)
    assert.match(describeHttpError(429), /rate limited/)
    assert.match(describeHttpError(503), /upstream/)
  })

  it("carries status and body", () => {
    const error = httpError(429, "slow down")
    assert.equal(error.status, 429)
    assert.match(error.message, /HTTP 429/)
    assert.match(error.message, /slow down/)
  })
})

describe("unescapeMarkdown", () => {
  it("removes the escapes DeepSeek adds", () => {
    assert.equal(unescapeMarkdown("\\# Title"), "# Title")
    assert.equal(unescapeMarkdown("a \\| b"), "a | b")
    assert.equal(unescapeMarkdown("Search \\/ Fetch"), "Search / Fetch")
  })

  it("keeps code escapes intact", () => {
    assert.equal(unescapeMarkdown("\\d+ digits"), "\\d+ digits")
  })
})

describe("results", () => {
  const hit = {
    title: "PostgreSQL 18",
    url: "https://example.com/pg18",
    summary: "summary text",
    snippet: "snippet text",
    content: "full content",
    date: "2026-09-25T00:00:00+00:00",
  }

  it("prefers the summary by default", () => {
    assert.deepEqual(toResult(hit), {
      url: "https://example.com/pg18",
      title: "PostgreSQL 18",
      content: "summary text",
      time: { published: Date.parse("2026-09-25T00:00:00+00:00") },
    })
  })

  it("uses the page content when needContent is set", () => {
    assert.equal(toResult(hit, { needContent: true }).content, "full content")
  })

  it("falls back to the snippet", () => {
    assert.equal(toResult({ url: "https://x", snippet: "only snippet" }).content, "only snippet")
  })

  it("uses the same fallback order for the provider and the tool", () => {
    for (const [result, needContent, expected] of [
      [hit, false, "summary text"],
      [{ ...hit, content: " " }, true, "summary text"],
      [{ ...hit, content: "", summary: "" }, true, "snippet text"],
      [{ ...hit, summary: "" }, false, "snippet text"],
      [{ ...hit, summary: "", snippet: "" }, false, undefined],
    ] as const) {
      const options = { needContent }
      assert.equal(toResult(result, options).content, expected)
      const lastLine = formatHits([result], options).split("\n").at(-1)
      assert.equal(lastLine, `   ${expected ?? "2026-09-25"}`)
    }
  })

  it("limits each hit independently in both formats without splitting code points", () => {
    const options = { needContent: true, maxContentChars: 15 }
    const results = ["a", "b"].map((letter) => ({
      ...hit,
      summary: "s".repeat(56),
      content: letter.repeat(14) + "🚀more",
    }))
    const expected = ["a".repeat(14) + "🚀", "b".repeat(14) + "🚀"]
    assert.deepEqual(mapResults(results, options).map((r) => r.content), expected)
    const formatted = formatHits(results, options).split("\n\n")
    assert.deepEqual(
      formatted,
      expected.map((text, index) => `${index + 1}. ${hit.title}\n   ${hit.url}\n   2026-09-25\n   ${text}`),
    )
  })

  it("uses the configured or default limit even above 1200 characters", () => {
    for (const [maxContentChars, length, expected] of [[2000, 3000, 2000], [undefined, 4500, 4000]] as const) {
      const result = { ...hit, content: "x".repeat(length) }
      const options = { needContent: true, maxContentChars }
      assert.equal(toResult(result, options).content, "x".repeat(expected))
      assert.equal(formatHits([result], options).split("\n").at(-1), "   " + "x".repeat(expected))
    }
  })

  it("omits published when the date is unparseable", () => {
    assert.deepEqual(toResult({ url: "https://x", date: "not a date" }).time, {})
  })

  it("drops hits without a url", () => {
    assert.deepEqual(mapResults([{ url: "https://x" }, { url: "" } as never]), [
      { url: "https://x", time: {} },
    ])
  })

  it("formats hits for the model", () => {
    const text = formatHits([{ ...hit, site_name: "PostgreSQL", rerank_score: 2.4567, authority: 4 }])
    assert.match(text, /^1\. PostgreSQL 18/)
    assert.match(text, /https:\/\/example\.com\/pg18/)
    assert.match(text, /PostgreSQL · 2026-09-25 · score 2\.46 · authority 4/)
  })
})

describe("searchHits", () => {
  it("does not start Search or Fetch after cancellation", async () => {
    const deps = {
      apiKey: "test",
      signal: AbortSignal.abort(),
      fetchImpl: async () => assert.fail("unexpected HTTP call"),
    }
    await assert.rejects(searchHits({ query: "x" }, deps), { name: "AbortError" })
    await assert.rejects(fetchPage({ url: "https://example.com" }, deps), { name: "AbortError" })
  })

  it("posts the body and returns hits", async () => {
    let captured: { url: string; init: RequestInit } | undefined
    const fetchImpl = (async (url: string, init: RequestInit) => {
      captured = { url, init }
      return jsonResponse({ results: [{ url: "https://a", title: "A" }] })
    }) as unknown as typeof fetch

    const hits = await searchHits(
      { query: "  postgres 18  ", count: 99, needContent: true, oriQuestion: "Что нового?" },
      { apiKey: "sk-test", fetchImpl },
    )

    assert.deepEqual(hits, [{ url: "https://a", title: "A" }])
    assert.equal(captured?.url, "https://api.deepseek.com/v1/tools/search")
    assert.equal(captured?.init.method, "POST")
    const headers = captured?.init.headers as Record<string, string>
    assert.equal(headers.Authorization, "Bearer sk-test")
    assert.equal(headers["Content-Type"], "application/json")
    assert.deepEqual(JSON.parse(String(captured?.init.body)), {
      query: "postgres 18",
      count: 50,
      need_content: true,
      ori_question: "Что нового?",
    })
  })

  it("honours a custom base url", async () => {
    let capturedUrl = ""
    const fetchImpl = (async (url: string) => {
      capturedUrl = url
      return jsonResponse({ results: [] })
    }) as unknown as typeof fetch

    await searchHits({ query: "x" }, { apiKey: "k", baseUrl: "http://127.0.0.1:8080/", fetchImpl })
    assert.equal(capturedUrl, "http://127.0.0.1:8080/v1/tools/search")
  })

  it("redacts a key echoed by an upstream error from both the message and body", async () => {
    const apiKey = "test-secret"
    const fetchImpl = async () => new Response(`Bearer ${apiKey}: invalid key ${apiKey}`, { status: 401 })
    await assert.rejects(searchHits({ query: "x" }, { apiKey, fetchImpl }), (error: Error & { body: string }) => {
      assert.match(error.message, /HTTP 401/)
      assert.doesNotMatch(error.message, /test-secret/)
      assert.equal(error.body, "Bearer [redacted]: invalid key [redacted]")
      return true
    })
  })

  it("throws a readable error on failure", async () => {
    const fetchImpl = (async () => new Response("nope", { status: 402 })) as unknown as typeof fetch
    await assert.rejects(() => searchHits({ query: "x" }, { apiKey: "k", fetchImpl }), (error: Error) => {
      assert.match(error.message, /insufficient balance/)
      assert.equal((error as { status?: number }).status, 402)
      return true
    })
  })
})

describe("fetchPage", () => {
  const url = "https://example.com"
  const load = (content: string, maxChars?: number, title?: string) =>
    fetchPage({ url, maxChars }, { apiKey: "k", fetchImpl: async () => jsonResponse({ title, content }) })

  it("unescapes Markdown before counting characters and checking the title", async () => {
    const raw = "\\# Example\n\nBody \\| more"
    const expected = "# Example\n\nBody | more"
    const fetchImpl = (async (url: string, init: RequestInit) => {
      assert.equal(url, "https://api.deepseek.com/v1/tools/fetch")
      assert.deepEqual(JSON.parse(String(init.body)), { url: "https://example.com" })
      return jsonResponse({ title: "Example", content: raw })
    }) as unknown as typeof fetch

    const page = await fetchPage({ url: "https://example.com" }, { apiKey: "k", fetchImpl })
    assert.equal(page.title, "Example")
    assert.equal(page.content, expected)
    assert.equal(page.truncated, false)
    assert.equal(page.chars, expected.length)

    assert.equal(formatPage(page, url), expected)
  })

  it("counts the unescaped body in code points, excluding added headings and notices", async () => {
    const body = "a".repeat(499) + "🚀"
    const exact = await load(body, 500, "Title")
    assert.equal(exact.chars, 500)
    assert.equal(exact.truncated, false)
    assert.equal(formatPage(exact, url), `# Title\n\n${body}`)

    const longer = await load(body + "b", 500, "Title")
    assert.equal(longer.chars, 500)
    assert.equal(longer.truncated, true)
    assert.equal(formatPage(longer, url), `# Title\n\n${body}\n\n[truncated at 500 chars]`)
  })

  it("rounds and clamps the body limit and reports the applied value", async () => {
    for (const [limit, expected] of [[undefined, 30000], [0, 500], [600.7, 601], [200001, 200000]] as const) {
      const body = "x".repeat(expected)
      const page = await load(body + "y", limit)
      assert.equal(page.content, body)
      assert.equal(page.chars, expected)
      assert.equal(formatPage(page, url), `${body}\n\n[truncated at ${expected} chars]`)
    }
  })

  it("retains a distinct first section and suppresses only a matching title", async () => {
    const section = "## Introduction\n\nBody"
    assert.equal(formatPage(await load(section, 500, "Article"), url), `# Article\n\n${section}`)
    const matching = "\n##   Article  ##\r\nBody"
    assert.equal(formatPage(await load(matching, 500, " Article "), url), matching)
    const underlined = "Article\n=======\nBody"
    assert.equal(formatPage(await load(underlined, 500, "Article"), url), underlined)
    assert.equal(formatPage(await load(section), url), section)
  })

  it("gives a readable message for empty pages even when a title is present", async () => {
    const page = await load("", 500, "Title")
    assert.equal(formatPage(page, url), `Fetched ${url} but the page produced no usable content.`)
  })
})
