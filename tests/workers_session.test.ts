import { test } from "node:test";
import assert from "node:assert/strict";
import { DriverClient } from "../src/workers.ts";
import { SubagentError } from "../src/errors.ts";

function fakeDriver() {
  let created = 0;
  let disposed = 0;
  let failNext = false;
  const prompts: string[] = [];
  const driver: any = {
    name: "fake",
    async create() { created += 1; return { id: created }; },
    async drive(session: any, text: string) {
      if (failNext) { failNext = false; throw new Error("boom"); }
      prompts.push(text);
      return `reply:${session.id}:${prompts.length}`;
    },
    async dispose() { disposed += 1; },
  };
  return {
    driver,
    stats: () => ({ created, disposed, prompts: prompts.length }),
    failOnce: () => { failNext = true; },
  };
}

test("DriverClient 复用同一个长命 session；出错销毁并下次重建", async () => {
  const fake = fakeDriver();
  const client = new DriverClient("fake", { cwd: "/w" }, async () => fake.driver);
  const r1 = await client.chat("", "任务: a");
  const r2 = await client.chat("", "任务: b");
  assert.equal(r1, "reply:1:1");
  assert.equal(r2, "reply:1:2");
  assert.deepEqual(fake.stats(), { created: 1, disposed: 0, prompts: 2 });

  fake.failOnce();
  await assert.rejects(() => client.chat("", "任务: c"), /boom/);
  assert.equal(fake.stats().disposed, 1);
  const r3 = await client.chat("", "任务: d");
  assert.equal(r3, "reply:2:3");
  assert.equal(fake.stats().created, 2);
  await client.close();
  assert.equal(fake.stats().disposed, 2);
  await client.close(); // 幂等不再 dispose
  assert.equal(fake.stats().disposed, 2);
});

test("DriverClient 同一实例并发调用明确拒绝", async () => {
  let release!: () => void;
  const driver: any = {
    name: "fake",
    async create() { return {}; },
    drive: () => new Promise<string>((resolve) => { release = () => resolve("ok"); }),
    async dispose() {},
  };
  const client = new DriverClient("fake", {}, async () => driver);
  const p1 = client.chat("", "a");
  await new Promise((r) => setTimeout(r, 10));
  await assert.rejects(() => client.chat("", "b"), SubagentError);
  release();
  assert.equal(await p1, "ok");
});
