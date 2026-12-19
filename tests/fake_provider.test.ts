import { test } from "node:test";
import assert from "node:assert/strict";
import { startFakeProvider } from "./helpers/fake_provider.ts";

test("fake provider 三协议端点可达且记录命中", async () => {
  const fake = await startFakeProvider();
  try {
    const openai = await fetch(`${fake.base}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "fake-model", messages: [{ role: "user", content: "hi" }] }),
    });
    assert.equal(openai.status, 200);
    const oj: any = await openai.json();
    assert.ok(String(oj.choices?.[0]?.message?.content).includes("FAKE-REPLY"));

    const anthropic = await fetch(`${fake.base}/v1/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": "fake-key" },
      body: JSON.stringify({ model: "fake-model", max_tokens: 64, messages: [{ role: "user", content: "hi" }] }),
    });
    assert.equal(anthropic.status, 200);
    const aj: any = await anthropic.json();
    assert.ok(String(aj.content?.[0]?.text).includes("FAKE-REPLY"));

    const codex = await fetch(`${fake.base}/v1/responses`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "fake-model", input: "hi" }),
    });
    assert.equal(codex.status, 200);
    const text = await codex.text();
    assert.ok(text.includes("response.completed") || text.includes("FAKE-REPLY"));

    const hits = await fake.hits();
    assert.ok((hits.openai || 0) >= 1);
    assert.ok((hits.anthropic || 0) >= 1);
    assert.ok((hits.codex || 0) >= 1);
  } finally {
    fake.kill();
  }
});
