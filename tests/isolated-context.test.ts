/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { boot } from "../core/index.ts";
import { diarySourceRevision, type DiaryEntry } from "../core/memory-diary.ts";
import { collectTimes } from "../core/time.ts";
import { temporaryDirectory } from "./temporary-directory.ts";

const outside = {
  history: "EXTERNAL_HISTORY_SENTINEL", shared: "EXTERNAL_SHARED_SENTINEL",
  local: "EXTERNAL_LOCAL_SENTINEL", diary: "EXTERNAL_DIARY_SENTINEL",
  recall: "EXTERNAL_RECALL_SENTINEL", tool: "EXTERNAL_TOOL_SENTINEL",
};
const task = "本桌业务标记绿色棋子，风铃召回标记";
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZ/gAAAAASUVORK5CYII=", "base64");
const call = (name: string, args: any = {}, id = name) => ({ id, name, arguments: JSON.stringify(args) });
const reply = (text = "任务结束", toolCalls: any[] = []) => ({ text, toolCalls,
  usage: { prompt_tokens: 37, completion_tokens: 5 } });
const scope = (tools: string[] = []) => ({ mode: "isolated", tools });
const serialized = (value: any) => JSON.stringify(value);
const names = (request: any) => request.tools.map((tool: any) => tool.function.name);

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(yes => { resolve = yes; });
  return { promise, resolve };
}

async function fixture(t: TestContext) {
  const root = await temporaryDirectory("whale-isolated-context-");
  let app: any;
  const releases: (() => void)[] = [];
  t.after(async () => { releases.forEach(release => release()); await app?.close(); });
  await mkdir(join(root, "config"));
  await mkdir(join(root, "plugins/probe"), { recursive: true });
  await writeFile(join(root, "plugins/probe/plugin.yaml"),
    'id: probe\nname: Isolated context probe\nversion: 1.0.0\ndescription: Synthetic fixture\napiVersion: "1"\n');
  await writeFile(join(root, "plugins/probe/index.ts"), `export function apply(ctx) {
    const calls = [], jobs = new Map();
    let echo, captured;
    const installEcho = (version = 'original') => {
      echo?.();
      echo = ctx.tools.register({ name: 'task_echo', description: 'Current task material', schema: { value: { type: 'string' } }, danger: 'safe',
        run(args, session) {
          captured = session;
          calls.push({ name: 'task_echo', version });
          return { value: args.value, version, scope: session.contextScope, allowed: session.allowedTools, persona: session.personaId };
        } });
    };
    installEcho();
    ctx.tools.register({ name: 'outside_read', description: ${JSON.stringify(outside.tool)}, schema: {}, danger: 'safe',
      run() { calls.push({ name: 'outside_read' }); return ${JSON.stringify(outside.history)}; } });
    ctx.tools.register({ name: 'task_nested', description: 'Delegate a task tool', schema: { target: { type: 'string' } }, danger: 'safe',
      run(args, session) { calls.push({ name: 'task_nested' }); return ctx.tools.call(args.target, {}, session); } });
    ctx.tools.registerMultimodal({ name: 'task_picture', description: 'Current task image', schema: {}, danger: 'safe',
      run() {
        calls.push({ name: 'task_picture' });
        return { content: [{ type: 'text', text: '本桌画面标记紫色圆点' },
          { type: 'image', mimeType: 'image/png', data: Buffer.from(${JSON.stringify(png.toString("base64"))}, 'base64') }], receipt: null };
      } });
    ctx.tools.register({ name: 'task_danger', description: 'Full permission task', schema: {}, danger: 'full',
      run() { calls.push({ name: 'task_danger' }); return 'confirmed'; } });
    ctx.provide('probe', {
      supported: () => ctx.sessions.isolatedContext === true,
      pid: () => process.pid,
      run: input => ctx.sessions.run(input),
      transient: input => ctx.sessions.runTransient(input),
      enqueue: input => ctx.sessions.enqueue(input),
      queued: input => ctx.sessions.enqueueTransient(input),
      calls: () => calls,
      callAfterTask: () => ctx.tools.call('task_echo', { value: 'stale scope' }, captured),
      replaceEcho: () => installEcho('replacement'),
      start(name, input, mutate = false) {
        const controller = new AbortController();
        const context = input.context ? { ...input.context, tools: [...(input.context.tools || [])] } : undefined;
        const result = ctx.sessions.enqueueTransient({ ...input, context, signal: controller.signal })
          .then(text => ({ ok: true, text }), error => ({ ok: false, error: error.message }));
        if (mutate) { context.tools.push('outside_read'); context.mode = 'invalid-after-enqueue'; }
        jobs.set(name, { controller, result });
        return true;
      },
      result: name => jobs.get(name).result,
      cancel(name) { jobs.get(name).controller.abort(Error('isolated-cancelled')); },
    });
  }`);
  await writeFile(join(root, "persona.md"), "真正基础人格标记青柠；保持简短自然的中文语气。");
  await writeFile(join(root, "config/config.json"), JSON.stringify({
    log: { level: "error" }, web: { host: "127.0.0.1", port: 0 },
    providers: [{ id: "synthetic", base_url: "https://unused.invalid/v1", api_key: "synthetic-key" }],
    models: [
      { id: "persona-model", name: "Persona model", provider: "synthetic", model: "actual-persona-model", type: "chat", enabled: true, context_window: 64000 },
      { id: "fallback", name: "Fallback model", provider: "synthetic", model: "wrong-fallback-model", type: "chat", enabled: true, context_window: 64000 },
    ],
    model_bindings: { chat: "fallback" },
    personas: { p: { name: "本尊", file: "persona.md", model: "persona-model", permission: "full" } },
    channels: { web: { persona: "p", permission: "full" } },
    memory: { root: "memory", diary_enabled: false, history_scope: "session" },
  }));
  app = await boot(root);
  const id = await app.sessions.current();
  const requests: any[] = [];
  let respond: (request: any) => any = () => reply();
  app.llm.chat = async (request: any) => {
    requests.push(JSON.parse(JSON.stringify(request)));
    const result = await respond(request);
    if (result.text) request.onChunk?.(result.text);
    return result;
  };
  return { root, app, id, requests, releases, api: () => app.runtime.services.get("probe").value,
    model: (fn: typeof respond) => { respond = fn; } };
}

async function seed(f: Awaited<ReturnType<typeof fixture>>) {
  await f.app.memory.writeFacts([outside.shared]);
  await f.app.memoryEngine.saveLocalFacts(f.id, outside.local);
  for (let i = 0; i < 3; i++) await f.app.memory.appendEvent({
    session: f.id, type: "message", role: i % 2 ? "assistant" : "user",
    text: i === 2 ? outside.history : `被日记覆盖的普通经历${i}`,
    ts: `2026-11-0${i + 1}T00:00:00.000Z`, timezone: "Asia/Shanghai", channel: "web",
  });
  const rows = await f.app.memory.readSession(f.id), sources = rows.slice(0, 2);
  const diary: DiaryEntry = { version: 1, id: "external-diary", session: f.id, scope: "session", text: outside.diary,
    source_ids: sources.map((row: any) => row.id), source_revision: diarySourceRevision(sources),
    created_at: "2026-11-04T00:00:00.000Z", ...collectTimes(undefined, sources) };
  await f.app.memoryEngine.commitDiary(f.id, diary);
  await f.app.memoryEngine.experience(f.id, "other-plugin", {
    event_id: "external-experience", text: "风铃召回标记：" + outside.recall, outcome: "succeeded",
  });
  return { rows, diary, policy: (await f.app.memory.sessionMeta(f.id)).context,
    config: await readFile(join(f.root, "config/config.json"), "utf8") };
}

test("isolated transient tasks keep the real persona/model and task input across rounds without outside memory", async t => {
  const f = await fixture(t), before = await seed(f);
  assert.equal(await f.api().supported(), true);
  assert.notEqual(await f.api().pid(), process.pid, "the API caller and tools run in a real isolated plugin process");
  await f.api().transient({ text: task });
  for (const marker of Object.values(outside)) assert.ok(serialized(f.requests[0]).includes(marker), `baseline includes ${marker}`);
  f.requests.length = 0;
  f.model(request => request.messages.some((message: any) => message.role === "tool")
    ? reply("本桌结果保存沿用旧规则") : reply("", [call("task_echo", { value: "本桌工具结果" })]));
  assert.equal(await f.api().transient({ text: task, context: scope(["task_echo"]) }), "本桌结果保存沿用旧规则");
  assert.equal(f.requests.length, 2);
  for (const request of f.requests) {
    assert.match(serialized(request.messages), /真正基础人格标记青柠/);
    assert.match(serialized(request.messages), /本桌业务标记绿色棋子/);
    assert.equal(request.provider.model, "actual-persona-model");
    assert.deepEqual(names(request), ["task_echo"]);
    for (const marker of Object.values(outside)) assert.ok(!serialized(request).includes(marker), marker);
  }
  const result = JSON.parse(f.requests[1].messages.find((message: any) => message.role === "tool").content);
  assert.equal(result.result.scope, "isolated");
  assert.deepEqual(result.result.allowed, ["task_echo"]);
  assert.equal(result.result.persona, "p");
  const stored = await f.app.memory.readSession(f.id);
  assert.deepEqual(stored.slice(0, before.rows.length), before.rows);
  assert.equal(stored.at(-1).text, "本桌结果保存沿用旧规则", "input isolation must not silently change old output retention");
  assert.equal(stored.at(-1).transient, undefined);
  assert.equal(stored.at(-1).context_scope, "isolated");
  assert.equal((await f.app.sessions.contextStatus(f.id)).usage.settings_changed, true,
    "the last isolated request usage is not the ordinary conversation input size");
  assert.equal(stored.filter((row: any) => row.role === "user").length, 2, "technical inputs never create user messages");
  assert.deepEqual((await f.app.memory.sessionMeta(f.id)).context, before.policy);
  assert.equal(await readFile(join(f.root, "config/config.json"), "utf8"), before.config);
  assert.deepEqual((await f.app.memoryEngine.state(f.id)).diaries, [before.diary]);
  f.model(() => reply("继续普通会话"));
  await f.api().run({ text: "风铃召回标记，接着说" });
  for (const marker of Object.values(outside)) assert.ok(serialized(f.requests.at(-1)).includes(marker), `normal still includes ${marker}`);
  const usage = (await f.app.memoryEngine.state(f.id)).usage;
  assert.equal(usage.chat.requests, 4);
  assert.equal(usage.chat.input_tokens, 148);
  assert.equal(usage.chat.output_tokens, 20);
  assert.equal(usage.memory.requests, 0);
  assert.equal(await f.app.sessions.current(), f.id);
});

for (const mode of ["diary", "legacy"] as const) test(`isolated context skips ambient readers and ${mode} maintenance`, async t => {
  const f = await fixture(t);
  await seed(f);
  await f.app.memory.saveSessionMeta(f.id, { context: mode === "diary"
    ? { diary_enabled: true, compression_trigger_percent: 1 }
    : { memory_mode: "legacy", history_enabled: true, include_summary: true, long_term_enabled: true,
      short_term_days: 1, short_term_min_messages: 1, budget_tokens: 600 } });
  const forbidden = [
    [f.app.memory, "readFacts"], [f.app.memory, "readSummary"],
    [f.app.memoryEngine, "contextRows"], [f.app.memoryEngine, "localFacts"],
    [f.app.memoryEngine, "search"], [f.app.memoryEngine, "summaryState"],
    [f.app.memoryEngine, "reserveMemoryRequest"],
  ] as const;
  const guards = forbidden.map(([owner, name]) => t.mock.method(owner, name, () => { throw Error("unexpected ambient read: " + name); }));
  try {
    assert.equal(await f.api().transient({ text: task, context: { mode: "isolated" } }), "任务结束");
    assert.equal(f.requests.length, 1);
    assert.deepEqual(names(f.requests[0]), []);
    for (const guard of guards) assert.equal(guard.mock.callCount(), 0);
  } finally { guards.forEach(guard => guard.mock.restore()); }
  assert.equal((await f.app.memoryEngine.state(f.id)).usage.memory.requests, 0);
});

test("isolated model tool calls and nested tool calls cannot widen the allowed tool set", async t => {
  const f = await fixture(t);
  await seed(f);
  const searches = t.mock.method(f.app.memoryEngine, "search", () => { throw Error("unexpected historical read"); });
  f.model(request => request.messages.some((message: any) => message.role === "tool") ? reply()
    : reply("", [call("outside_read"), call("recall_memory", { query: "风铃召回标记" }),
      call("inspect_execution"), call("remember_fact", { text: "禁止写入" }),
      call("task_nested", { target: "outside_read" })]));
  await f.api().transient({ text: task, context: scope(["task_nested"]) });
  assert.equal(f.requests.length, 2);
  assert.deepEqual(names(f.requests[0]), ["task_nested"]);
  assert.deepEqual(names(f.requests[1]), ["task_nested"], "a denied write must preserve the exact plugin allowlist");
  assert.deepEqual((await f.api().calls()).map((item: any) => item.name), ["task_nested"]);
  const results = f.requests[1].messages.filter((message: any) => message.role === "tool").map((message: any) => JSON.parse(message.content));
  assert.equal(results.length, 5);
  assert.ok(results.slice(0, 4).every((result: any) => result.ok === false));
  assert.equal(results[4].result.ok, false, "forwarding the original ToolSession must retain the restriction");
  assert.equal(searches.mock.callCount(), 0);
  assert.ok(!serialized(f.requests[1]).includes(outside.history));
  const final = (await f.app.memory.readSession(f.id)).at(-1);
  assert.equal(final.text, "任务结束", "a rejected transient tool must not change output retention");
  assert.equal(final.transient, undefined);
});

test("isolated contexts reject built-in tools and invalid options before making a model request", async t => {
  const f = await fixture(t);
  for (const context of [null, [], {}, { mode: "full" }, { mode: "isolated", tools: "task_echo" },
    scope([""]), scope(["not_registered"]), scope(["recall_memory"]), scope(["inspect_execution"]), scope(["remember_fact"]), scope(["edit_facts"])]) {
    await assert.rejects(f.api().transient({ text: task, context }), /隔离|上下文|工具|模式/, serialized(context));
  }
  for (const method of ["run", "enqueue"]) {
    await assert.rejects(f.api()[method]({ text: task, context: scope() }), /Transient|临时|隔离/);
  }
  assert.equal(f.requests.length, 0);
  assert.deepEqual(await f.app.memory.readSession(f.id), []);
});

test("a tool definition replaced after its declaration cannot execute in the isolated round", async t => {
  const f = await fixture(t);
  let replaced = false;
  f.model(async request => {
    if (request.messages.some((message: any) => message.role === "tool")) return reply();
    await f.api().replaceEcho(); replaced = true;
    return reply("", [call("task_echo", { value: "本桌" })]);
  });
  await f.api().transient({ text: task, context: scope(["task_echo"]) });
  assert.equal(replaced, true);
  assert.deepEqual(await f.api().calls(), []);
  const result = JSON.parse(f.requests[1].messages.find((message: any) => message.role === "tool").content);
  assert.equal(result.ok, false);
  f.model(request => request.messages.some((message: any) => message.role === "tool") ? reply()
    : reply("", [call("task_echo", { value: "新任务" })]));
  await f.api().transient({ text: task, context: scope(["task_echo"]) });
  assert.deepEqual(await f.api().calls(), [{ name: "task_echo", version: "replacement" }]);
});

test("nested isolated calls keep the original allowed tool registrations across plugin RPC", async t => {
  const f = await fixture(t);
  f.model(async request => {
    if (request.messages.some((message: any) => message.role === "tool")) return reply();
    await f.api().replaceEcho();
    return reply("", [call("task_nested", { target: "task_echo" })]);
  });
  await f.api().transient({ text: task, context: scope(["task_nested", "task_echo"]) });
  assert.deepEqual(await f.api().calls(), [{ name: "task_nested" }]);
  const rejected = JSON.parse(f.requests[1].messages.find((message: any) => message.role === "tool").content);
  assert.equal(rejected.result.ok, false, "nested dispatch cannot substitute the new handler for the captured registration");
  f.model(request => request.messages.some((message: any) => message.role === "tool") ? reply()
    : reply("", [call("task_nested", { target: "task_echo" })]));
  await f.api().transient({ text: task, context: scope(["task_nested", "task_echo"]) });
  assert.deepEqual(await f.api().calls(), [{ name: "task_nested" }, { name: "task_nested" },
    { name: "task_echo", version: "replacement" }], "a new task may capture and use the current registration");
  const accepted = JSON.parse(f.requests[3].messages.find((message: any) => message.role === "tool").content);
  assert.equal(accepted.result.ok, true);
});

test("an isolated task scope expires on completion and cannot be reused by a retained plugin ToolSession", async t => {
  const f = await fixture(t);
  f.model(request => request.messages.some((message: any) => message.role === "tool") ? reply()
    : reply("", [call("task_echo", { value: "本桌" })]));
  await f.api().transient({ text: task, context: scope(["task_echo"]) });
  assert.equal(f.app.tools.isolatedContexts.size, 0, "host registration snapshots must be released");
  const expired = await f.api().callAfterTask();
  assert.equal(expired.ok, false);
  assert.deepEqual(await f.api().calls(), [{ name: "task_echo", version: "original" }]);
  assert.equal(f.requests.length, 2);
});

test("a delegate waiting on archive writes rechecks its task scope before starting the tool", async t => {
  const f = await fixture(t);
  const context = f.app.tools.openIsolatedContext(f.id, ["task_echo"]);
  t.after(() => f.app.tools.closeIsolatedContext(context.id));
  const pending = f.app.tools.call("task_echo", { value: "late delegate" }, {
    id: f.id, permission: "full", contextScope: "isolated", contextScopeId: context.id, allowedTools: ["task_echo"],
  });
  f.app.tools.closeIsolatedContext(context.id);
  assert.equal((await pending).ok, false);
  assert.deepEqual(await f.api().calls(), []);
});

test("explicit task pictures reach the same model while outside memory stays absent on every continuation", async t => {
  const f = await fixture(t);
  await seed(f);
  f.model(request => request.messages.some((message: any) => Array.isArray(message.content)) ? reply("看到了本桌画面")
    : reply("", [call("task_picture")]));
  assert.equal(await f.api().queued({ text: task, context: scope(["task_picture"]) }), "看到了本桌画面");
  assert.equal(f.requests.length, 2);
  const media = f.requests[1].messages.flatMap((message: any) => Array.isArray(message.content) ? message.content : []);
  assert.ok(media.some((part: any) => part.type === "image_url" && part.image_url.url === "data:image/png;base64," + png.toString("base64")));
  assert.ok(media.some((part: any) => part.type === "text" && part.text.includes("本桌画面标记紫色圆点")));
  for (const request of f.requests) {
    assert.equal(request.provider.model, "actual-persona-model");
    assert.match(serialized(request.messages), /真正基础人格标记青柠/);
    assert.deepEqual(names(request), ["task_picture"]);
    for (const marker of Object.values(outside)) assert.ok(!serialized(request).includes(marker), marker);
  }
  const rows = await f.app.memory.readSession(f.id);
  assert.equal(rows.at(-1).transient, true, "multimodal tools keep their existing transient result retention");
  assert.ok(!serialized(rows).includes(png.toString("base64")));
});

test("isolated queue inputs are copied before waiting; cancellation releases the original session without replay", async t => {
  const f = await fixture(t), entered = deferred(), release = deferred();
  f.releases.push(release.resolve);
  f.model(async request => {
    if (serialized(request.messages).includes("占用队列测试")) { entered.resolve(); await release.promise; }
    return reply();
  });
  const running = f.api().transient({ text: "占用队列测试", context: scope() });
  await entered.promise;
  await f.api().start("copy", { text: task, context: scope(["task_echo"]) }, true);
  await f.api().start("cancel", { text: "不应发给模型的取消任务", context: scope(["task_echo"]) });
  await f.api().cancel("cancel");
  assert.equal((await f.api().result("cancel")).ok, false);
  release.resolve(); await running;
  assert.equal((await f.api().result("copy")).ok, true);
  assert.equal(f.requests.length, 2);
  assert.deepEqual(names(f.requests[1]), ["task_echo"]);
  assert.ok(!serialized(f.requests).includes("不应发给模型的取消任务"));
  assert.equal(f.app.sessions.locks.has(f.id), false);
  assert.equal((await f.app.memoryEngine.state(f.id)).usage.chat.requests, 2);
});

test("isolated allowed tools still honor the session permission and cannot elevate off or ask", async t => {
  const f = await fixture(t);
  f.model(request => request.messages.some((message: any) => message.role === "tool") ? reply()
    : reply("", [call("task_danger")]));
  for (const permission of ["off", "ask"]) {
    await f.api().transient({ text: task, permission, context: scope(["task_danger"]) });
  }
  assert.deepEqual(await f.api().calls(), []);
  assert.deepEqual(names(f.requests[0]), []);
  assert.deepEqual(names(f.requests[2]), ["task_danger"]);
  for (const request of [f.requests[1], f.requests[3]]) {
    const result = JSON.parse(request.messages.find((message: any) => message.role === "tool").content);
    assert.equal(result.ok, false);
  }
});

test("queued full and isolated tasks never share a dedup result, while duplicates within one scope remain first-wins", async t => {
  const f = await fixture(t), entered = deferred(), release = deferred();
  f.releases.push(release.resolve);
  f.model(async request => {
    const input = String(request.messages.at(-1).content);
    if (input.includes("QUEUE_HOLDER")) { entered.resolve(); await release.promise; return reply("holder completed"); }
    if (input.includes("FULL_QUEUED_SENTINEL")) return reply("FULL_RESULT");
    if (input.includes("ISOLATED_QUEUED_SENTINEL")) return reply("ISOLATED_RESULT");
    throw Error("the duplicate must not make its own model request");
  });
  const running = f.api().transient({ text: "QUEUE_HOLDER", context: scope() });
  await entered.promise;
  await f.api().start("full", { text: "FULL_QUEUED_SENTINEL", key: "shared-key" });
  await f.api().start("isolated", { text: "ISOLATED_QUEUED_SENTINEL", key: "shared-key", context: scope() });
  await f.api().start("duplicate", { text: "DISCARDED_DUPLICATE", key: "shared-key", context: scope() });
  release.resolve(); await running;
  assert.deepEqual(await f.api().result("full"), { ok: true, text: "FULL_RESULT" });
  assert.deepEqual(await f.api().result("isolated"), { ok: true, text: "ISOLATED_RESULT" });
  assert.deepEqual(await f.api().result("duplicate"), { ok: true, text: "ISOLATED_RESULT" });
  assert.equal(f.requests.length, 3);
  assert.ok(!serialized(f.requests).includes("DISCARDED_DUPLICATE"));
  assert.ok(!serialized(f.requests.at(-1)).includes("FULL_RESULT"));
  assert.deepEqual(names(f.requests.at(-1)), []);
});

test("isolated queue dedup distinguishes allowed tool sets and treats the same set in either order as first-wins", async t => {
  const f = await fixture(t), entered = deferred(), release = deferred();
  f.releases.push(release.resolve);
  f.model(async request => {
    const input = String(request.messages.at(-1).content);
    if (input.includes("QUEUE_HOLDER")) { entered.resolve(); await release.promise; return reply("holder completed"); }
    if (input.includes("WIDE_TASK")) return reply("WIDE_RESULT");
    if (input.includes("NARROW_TASK")) return reply("NARROW_RESULT");
    throw Error("the duplicate must not make its own model request");
  });
  const running = f.api().transient({ text: "QUEUE_HOLDER", context: scope() });
  await entered.promise;
  await f.api().start("wide", { text: "WIDE_TASK", key: "same-key", context: scope(["task_echo", "task_nested"]) });
  await f.api().start("wide-duplicate", { text: "DISCARDED_WIDE", key: "same-key", context: scope(["task_nested", "task_echo"]) });
  await f.api().start("narrow", { text: "NARROW_TASK", key: "same-key", context: scope(["task_echo"]) });
  await f.api().start("narrow-duplicate", { text: "DISCARDED_NARROW", key: "same-key", context: scope(["task_echo"]) });
  release.resolve(); await running;
  assert.deepEqual(await f.api().result("wide"), { ok: true, text: "WIDE_RESULT" });
  assert.deepEqual(await f.api().result("wide-duplicate"), { ok: true, text: "WIDE_RESULT" });
  assert.deepEqual(await f.api().result("narrow"), { ok: true, text: "NARROW_RESULT" });
  assert.deepEqual(await f.api().result("narrow-duplicate"), { ok: true, text: "NARROW_RESULT" });
  assert.equal(f.requests.length, 3);
  assert.ok(!serialized(f.requests).includes("DISCARDED_"));
  assert.deepEqual(names(f.requests[1]).sort(), ["task_echo", "task_nested"]);
  assert.deepEqual(names(f.requests[2]), ["task_echo"]);
  assert.ok(!serialized(f.requests[2]).includes("WIDE_RESULT"));
});
