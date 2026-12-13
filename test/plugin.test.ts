import assert from "node:assert/strict"
import { it, type TestContext } from "node:test"
import plugin, { type Options } from "../src/index.ts"

type Permission = { sessionID: string; agent: string; action: string; resources: string[] }
type Tool = {
  name: string
  execute(input: object, context: object): Promise<{ content: string; metadata?: Record<string, unknown> }>
}

async function setup(t: TestContext, options: Options = {}, authorize = async (_: Permission) => {}) {
  const calls: { path: string; body: Record<string, unknown> }[] = []
  const permissions: Permission[] = []
  const progress: unknown[] = []
  const tools = new Map<string, Tool>()
  const controller = new AbortController()
  const context = {
    sessionID: "session",
    agent: "agent",
    messageID: "message",
    id: "call",
    signal: controller.signal,
    progress: async (event: unknown) => {
      progress.push(event)
    },
  }
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    const path = new URL(url).pathname
    calls.push({ path, body })
    if (path === "/v1/tools/fetch") {
      return Response.json({ title: "Article", content: "a".repeat(499) + "🚀b" })
    }
    const hit = { url: "https://example.com", summary: "summary", content: "full body" }
    return Response.json({ results: body.query === "empty" ? [] : [hit] })
  })

  // Only the registration and permission surfaces used by this plugin are needed.
  await plugin.setup({
    options: { apiKey: "test-only", ...options },
    permission: {
      async assert(request: Permission) {
        permissions.push(request)
        await authorize(request)
      },
    },
    websearch: { transform() {} },
    tool: {
      transform(register: (editor: object) => void) {
        register({ add: (tool: Tool) => tools.set(tool.name, tool) })
      },
    },
  } as unknown as Parameters<typeof plugin.setup>[0])

  return {
    calls,
    permissions,
    progress,
    controller,
    search: (input: object) => tools.get("deepseek_search")!.execute(input, context),
    fetch: (input: object) => tools.get("deepseek_fetch")!.execute(input, context),
  }
}

const cases = [
  { tool: "search", action: "websearch", input: { query: "  case " }, resource: "case", field: "query" },
  {
    tool: "fetch",
    action: "webfetch",
    input: { url: " https://example.com/a%20b?q=2 " },
    resource: "https://example.com/a%20b?q=2",
    field: "url",
  },
] as const

for (const { tool, action, input, resource, field } of cases) {
  it(`checks the exact ${action} resource before progress or network activity`, async (t) => {
    let approve!: () => void
    const pending = new Promise<void>((resolve) => {
      approve = resolve
    })
    const host = await setup(t, {}, () => pending)
    const result = host[tool](input)
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(host.calls.length, 0)
    assert.equal(host.progress.length, 0)
    assert.equal(host.permissions.length, 1)
    const request = host.permissions[0]!
    assert.equal(request.sessionID, "session")
    assert.equal(request.agent, "agent")
    assert.equal(request.action, action)
    assert.deepEqual(request.resources, [resource])
    approve()
    await result
    assert.equal(host.calls.length, 1)
    assert.equal(host.calls[0]!.body[field], resource)
    assert.equal(host.progress.length, 1)
  })

  it(`does not send ${action} on rejection or cancellation`, async (t) => {
    const host = await setup(t, {}, async () => {
      throw new Error("denied")
    })
    await assert.rejects(host[tool](input), /denied/)
    host.controller.abort()
    await assert.rejects(host[tool](input), { name: "AbortError" })
    assert.deepEqual(host.calls, [])
    assert.deepEqual(host.progress, [])
  })

  it(`ignores late approval when ${action} is cancelled during the prompt`, async (t) => {
    const host = await setup(t, {}, async () => {
      host.controller.abort()
    })
    await assert.rejects(host[tool](input), { name: "AbortError" })
    assert.equal(host.permissions.length, 1)
    assert.deepEqual(host.calls, [])
    assert.deepEqual(host.progress, [])
  })
}

it("validates before sending sensitive input to permission prompts or progress", async (t) => {
  const host = await setup(t)
  for (const url of ["https://", "https://user:private@example.com", "file:///page"]) {
    await assert.rejects(host.fetch({ url }), (error: Error) => !error.message.includes("private"))
  }
  for (const query of ["   ", "a".repeat(129)]) await assert.rejects(host.search({ query }))
  assert.deepEqual([host.permissions, host.progress, host.calls], [[], [], []])
})

for (const needContent of [true, false]) {
  it(`honours per-call need_content=${needContent} in the request and visible text`, async (t) => {
    const host = await setup(t, { needContent: !needContent, maxContentChars: 4 })
    const input = { query: "test", count: 2, ori_question: "why?", localization: "127.0.0.1" }
    const result = await host.search({ ...input, need_content: needContent })
    assert.deepEqual(host.calls[0]?.body, { ...input, need_content: needContent })
    assert.equal(result.metadata?.needContent, needContent)
    assert.equal(result.content.trim().split("\n").at(-1)?.trim(), needContent ? "full" : "summ")
    assert.match((await host.search({ query: "empty" })).content, /No results/)
    assert.equal(host.calls[1]?.body.need_content, !needContent)
  })
}

it("reports the exact body size and truncation in Fetch output", async (t) => {
  const host = await setup(t, { maxFetchChars: 501 })
  const url = "https://example.com"
  const whole = await host.fetch({ url })
  assert.equal(whole.metadata?.chars, 501)
  assert.equal(whole.metadata?.truncated, false)
  const limited = await host.fetch({ url, max_chars: 500 })
  assert.match(limited.content, /^# Article\n\na{499}🚀\s+\[truncated at 500 chars\]$/)
  assert.equal(limited.metadata?.chars, 500)
  assert.equal(limited.metadata?.truncated, true)
})
