import assert from "node:assert/strict"
import { afterEach, beforeEach, describe, it } from "node:test"
import { Integration } from "@opencode/plugin"

import { resolveApiKey } from "../src/index.ts"

const stored = { type: "credential", id: "test", label: "Test", method: "key" } as const
const missingKey = /no API key.*DEEPSEEK_API_KEY.*apiKey.*connect DeepSeek/

describe("resolveApiKey", () => {
  const original = process.env.DEEPSEEK_API_KEY

  beforeEach(() => {
    delete process.env.DEEPSEEK_API_KEY
  })

  afterEach(() => {
    if (original === undefined) delete process.env.DEEPSEEK_API_KEY
    else process.env.DEEPSEEK_API_KEY = original
  })

  it("uses the option before the environment and skips storage for both", async () => {
    const connection = {
      active: async () => assert.fail("unexpected connection lookup"),
      resolve: async () => assert.fail("unexpected credential lookup"),
    }
    const ctx = { integration: { connection } }
    process.env.DEEPSEEK_API_KEY = " fake-env "
    assert.equal(await resolveApiKey(ctx, { apiKey: " fake-option " }), "fake-option")
    assert.equal(await resolveApiKey(ctx, { apiKey: " " }), "fake-env")
  })

  it("resolves the active DeepSeek connection when higher-priority keys are blank", async () => {
    process.env.DEEPSEEK_API_KEY = " "
    const connection = {
      active: async (id: string) => {
        assert.equal(id, "deepseek")
        return stored
      },
      resolve: async (input: unknown) => {
        assert.equal(input, stored)
        return { type: "key", key: "fake-stored" } as const
      },
    }
    assert.equal(await resolveApiKey({ integration: { connection } }, { apiKey: "" }), "fake-stored")
  })

  it("explains how to connect when no active connection exists", async () => {
    const connection = { active: async () => undefined, resolve: async () => undefined }
    await assert.rejects(resolveApiKey({ integration: { connection } }, {}), missingKey)
  })

  it("rejects unavailable, non-key and blank credentials without exposing storage errors", async () => {
    const active = async () => stored
    for (const resolve of [
      async () => undefined,
      async () => ({ type: "external", methodID: Integration.MethodID.make("test") } as const),
      async () => ({ type: "key", key: " " } as const),
      async () => {
        throw new Error("storage failed with fake-secret")
      },
    ]) {
      const ctx = { integration: { connection: { active, resolve } } }
      await assert.rejects(resolveApiKey(ctx, {}), (error: Error) => {
        assert.match(error.message, missingKey)
        assert.doesNotMatch(error.message, /fake-secret/)
        return true
      })
    }
  })
})
