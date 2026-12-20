import { test } from "node:test";
import assert from "node:assert/strict";
import { TabSupervisor } from "../src/tab_supervisor.ts";
import { defaultConfig } from "../src/config.ts";
import { cfgFor, mkTmp } from "./helpers.ts";

class FakeChat {
  chatCfg: any;
  turns: any[];
  submitted: string[] = [];
  resumed: any[] = [];
  private waiters: Array<(v: any) => void> = [];
  constructor(cfg: any, turns: any[] = []) {
    this.chatCfg = cfg;
    this.turns = turns;
  }
  async waitForTurn(_after?: string | null): Promise<any> {
    if (this.turns.length) return this.turns.shift();
    return new Promise((resolve) => this.waiters.push(resolve));
  }
  async submit(text: string): Promise<void> { this.submitted.push(text); }
  async resume(s: any): Promise<void> { this.resumed.push(s); }
  releaseStopped() {
    // loop.stop() 自己用 Promise.race 解决，不需要释放 waitForTurn
  }
}

function fakePage(url: string) {
  let closed = false;
  return {
    url: () => url,
    isClosed: () => closed,
    close: () => { closed = true; },
  };
}

function waitUntilCond(pred: () => boolean, timeoutMs = 2000): Promise<void> {
  return new Promise((resolve, reject) => {
    const end = Date.now() + timeoutMs;
    const tick = () => {
      if (pred()) return resolve();
      if (Date.now() > end) return reject(new Error("wait timeout"));
      setTimeout(tick, 10);
    };
    tick();
  });
}

function mkCfg(dir: string) {
  const cfg = cfgFor(dir);
  cfg.scheduler = { ...cfg.scheduler, max_rounds: 10, cooldown_min_s: 0, cooldown_max_s: 0 };
  const base = { ...cfg.browser, input_selector: "#inp", assistant_selector: ".ai" };
  cfg.targets = [
    { id: "st", browser: { ...base, page_url_contains: "chat.sensetime.com", input_selector: "#st-in" } },
    { id: "db", browser: { ...base, page_url_contains: "www.doubao.com", input_selector: "#db-in" } },
  ];
  return cfg;
}

function turn(task: string, cid: string, key = "k") {
  return { key, cid, text: `\`\`\`agentjob\ntask = ${task}\nscope = s\n\`\`\`` };
}

test("TabSupervisor：当天只开一个平台能跑；后来开另一个平台自动挂载；关页自动卸载", async () => {
  const dir = mkTmp();
  const cfg = mkCfg(dir);
  const pages: any[] = [fakePage("https://chat.sensetime.com/")];
  const chats = new Map<any, FakeChat>();
  const browser = { contexts: () => [{ pages: () => pages }] };
  const group: any = { browser, pages: [], missingTargets: [], close: async () => undefined };
  const stPage = pages[0];
  const sup = new TabSupervisor({
    config: cfg,
    group,
    execute: async (task) => `结果:${task.task}`,
    makeChat: (page: any, bcfg: any) => {
      const turns = page === stPage ? [turn("ST任务", "cid-st")] : [turn("DB任务", "cid-db")];
      const c = new FakeChat(bcfg, turns);
      chats.set(page, c);
      return c as any;
    },
    pollIntervalMs: 100000,
  });
  let sup2: TabSupervisor | null = null;
  try {
    await sup.start();
    assert.deepEqual(sup.status().map((s) => s.id), ["st"]);
    assert.deepEqual(sup.missingTargets(), ["db"]);
    await waitUntilCond(() => chats.get(stPage)?.submitted.length === 1);
    assert.match(chats.get(stPage)!.submitted[0], /^\[webdeck-result\] page=st agent=default/);
    assert.equal((chats.get(stPage)!.chatCfg as any).input_selector, "#st-in");
    assert.equal(sup.status()[0].cid, "cid-st");

    // 打开第二个平台 tab：自动挂载，不重启已有平台
    const dbPage = fakePage("https://www.doubao.com/chat/1");
    pages.push(dbPage);
    await sup.reconcile();
    assert.deepEqual(sup.status().map((s) => s.id).sort(), ["db", "st"]);
    assert.equal(sup.missingTargets().length, 0);
    await waitUntilCond(() => chats.get(dbPage)?.submitted.length === 1);
    assert.match(chats.get(dbPage)!.submitted[0], /^\[webdeck-result\] page=db agent=default/);
    assert.equal((chats.get(dbPage)!.chatCfg as any).input_selector, "#db-in");
    assert.equal(chats.get(stPage)!.submitted.length, 1, "st 不应被重启/重复回灌");

    // 关掉 st 页：自动卸载；db 仍在
    stPage.close();
    await sup.reconcile();
    assert.deepEqual(sup.status().map((s) => s.id), ["db"]);
    assert.equal(sup.status()[0].running, true);

    // 只留 db 页再重启 supervisor：只挂 db，不因缺 st 报错
    sup.stop();
    const cfg2 = mkCfg(mkTmp());
    sup2 = new TabSupervisor({
      config: cfg2,
      group: { ...group, browser: { contexts: () => [{ pages: () => [dbPage].filter((p) => !p.isClosed()) }] } },
      execute: async (task) => task.task,
      makeChat: () => new FakeChat(cfg2.browser, []),
      pollIntervalMs: 100000,
    });
    await sup2.start();
    assert.deepEqual(sup2.status().map((s) => s.id), ["db"]);
    assert.deepEqual(sup2.missingTargets(), ["st"]);
    await sup2.reconcile();
    assert.deepEqual(sup2.status().map((s) => s.id), ["db"]);
  } finally {
    sup.stop();
    sup2?.stop();
  }
});

test("TabSupervisor：同平台两个会话 tab 独立续接/回灌，但任务执行串行", async () => {
  const dir = mkTmp();
  const cfg = cfgFor(dir);
  cfg.scheduler = { ...cfg.scheduler, max_rounds: 10, cooldown_min_s: 0, cooldown_max_s: 0 };
  const base = { ...cfg.browser, input_selector: "#inp", assistant_selector: ".ai" };
  cfg.targets = [{ id: "st", browser: { ...base, page_url_contains: "chat.sensetime.com" } }];
  const p1 = fakePage("https://chat.sensetime.com/a");
  const p2 = fakePage("https://chat.sensetime.com/b");
  const pages = [p1, p2];
  const browser = { contexts: () => [{ pages: () => pages }] };
  const group: any = { browser, pages: [], missingTargets: [], close: async () => undefined };
  const chats = new Map<any, FakeChat>();
  let active = 0;
  let peak = 0;
  const sup = new TabSupervisor({
    config: cfg,
    group,
    execute: async (task) => {
      active += 1; peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 30));
      active -= 1;
      return `res:${task.task}`;
    },
    makeChat: (page: any, bcfg: any) => {
      const c = new FakeChat(bcfg, [turn(page === p1 ? "会话1任务" : "会话2任务", page === p1 ? "cid-1" : "cid-2")]);
      chats.set(page, c);
      return c as any;
    },
    pollIntervalMs: 100000,
  });
  try {
    await sup.start();
    const ids = sup.status().map((s) => s.id).sort();
    assert.deepEqual(ids, ["st", "st#2"]);
    await waitUntilCond(() => (chats.get(p1)?.submitted.length === 1) && (chats.get(p2)?.submitted.length === 1));
    assert.equal(peak, 1, "同平台两个会话 tab 的任务必须串行");
    const p1Msg = chats.get(p1)!.submitted[0];
    const p2Msg = chats.get(p2)!.submitted[0];
    assert.ok(p1Msg.includes("page=st"));
    assert.ok(p2Msg.includes("page=st#2"));
    assert.ok(p1Msg.includes("res:会话1任务"));
    assert.ok(p2Msg.includes("res:会话2任务"));
    assert.equal(chats.get(p1)!.chatCfg, chats.get(p2)!.chatCfg);
    const statuses = sup.status();
    assert.deepEqual(statuses.map((s) => s.cid).sort(), ["cid-1", "cid-2"]);
  } finally {
    sup.stop();
  }
});

test("TabSupervisor：单 target 暂停/恢复，其他 target 不受影响", async () => {
  const dir = mkTmp();
  const cfg = cfgFor(dir);
  cfg.scheduler = { ...cfg.scheduler, max_rounds: 10, cooldown_min_s: 0, cooldown_max_s: 0 };
  const base = { ...cfg.browser, input_selector: "#inp", assistant_selector: ".ai" };
  cfg.targets = [
    { id: "a", browser: { ...base, page_url_contains: "a.example" } },
    { id: "b", browser: { ...base, page_url_contains: "b.example" } },
  ];
  const pa = fakePage("https://a.example/chat");
  const pb = fakePage("https://b.example/chat");
  const pages = [pa, pb];
  const chats = new Map<string, FakeChat>();
  const sup = new TabSupervisor({
    config: cfg,
    group: { browser: { contexts: () => [{ pages: () => pages }] } } as any,
    execute: async (t) => `res:${t.task}`,
    makeChat: (page: any) => {
      const id = page === pa ? "a" : "b";
      const c = new FakeChat(null, [turn(id.toUpperCase() + "任务", "cid-" + id)]);
      chats.set(id, c);
      return c as any;
    },
    pollIntervalMs: 100000,
  });
  try {
    await sup.start();
    assert.deepEqual(sup.status().map((s) => s.id).sort(), ["a", "b"]);
    sup.pause("a");
    assert.deepEqual(sup.status().map((s) => s.id), ["b"]);
    assert.deepEqual(sup.pausedTargets(), ["a"]);
    await sup.reconcile();
    assert.deepEqual(sup.status().map((s) => s.id), ["b"], "暂停目标不能被 reconcile 自动挂回");
    await waitUntilCond(() => chats.get("b")?.submitted.length === 1);
    sup.resume("a");
    await sup.reconcile();
    assert.deepEqual(sup.status().map((s) => s.id).sort(), ["a", "b"]);
    await waitUntilCond(() => chats.get("a")?.submitted.length === 1);
  } finally {
    sup.stop();
  }
});
