/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { boot } from "../core/index.ts";
import { diarySourceRevision, type DiaryEntry } from "../core/memory-diary.ts";
import { collectTimes } from "../core/time.ts";
import { TRANSIENT_REPLY } from "../core/tool-retention.ts";
import { temporaryDirectory } from "./temporary-directory.ts";

const material = "TASK_DATA_PRIVATE_SENTINEL";
const technical = "TASK_TECHNICAL_JSON_RESULT";
const outside = {
  history: "TASK_OUTSIDE_HISTORY", shared: "TASK_OUTSIDE_SHARED_FACT",
  local: "TASK_OUTSIDE_LOCAL_FACT", diary: "TASK_OUTSIDE_DIARY", recall: "TASK_OUTSIDE_RECALL",
};
const instruction = "检查当前任务资料；风铃召回标记";
const task = (data: any = { marker: material }, excludeTools: string[] = []) => ({ data, excludeTools });
const isolated = (tools: string[] = []) => ({ mode: "isolated", tools });
const serialized = (value: any) => JSON.stringify(value);
const toolNames = (request: any) => (request.tools ?? []).map((tool: any) => tool.function.name);
const call = (name: string, args: any = {}, id = name) => ({ id, name, arguments: JSON.stringify(args) });
const reply = (text = technical, toolCalls: any[] = []) => ({ text, toolCalls,
  usage: { prompt_tokens: 37, completion_tokens: 5 } });
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(yes => { resolve = yes; });
  return { promise, resolve };
}
async function diskText(root: string): Promise<string> {
  let text = "";
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    text += entry.isDirectory() ? await diskText(path) : await readFile(path, "utf8");
  }
  return text;
}

async function fixture(t: TestContext, options: { http?: boolean; fresh?: boolean } = {}) {
  const root = await temporaryDirectory("whale-transient-task-data-");
  let app: any;
  const requests: any[] = [], events: any[] = [], errors: unknown[] = [], releases: (() => void)[] = [];
  let respond: (request: any) => any = () => reply();
  const server = createServer(async (req, res) => {
    try {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      requests.push(body);
      const result = await respond(body);
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end("data: " + JSON.stringify({ choices: [{ delta: { content: result.text }, finish_reason: "stop" }] })
        + "\n\ndata: " + JSON.stringify({ choices: [], usage: result.usage }) + "\n\ndata: [DONE]\n\n");
    } catch (error) { errors.push(error); res.writeHead(500); res.end(); }
  });
  t.after(async () => {
    releases.forEach(release => release());
    await app?.close();
    if (server.listening) {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
    assert.deepEqual(errors, []);
  });
  if (options.http) await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = options.http ? `http://127.0.0.1:${(server.address() as any).port}/v1` : "https://unused.invalid/v1";
  await mkdir(join(root, "config"));
  await mkdir(join(root, "plugins/probe"), { recursive: true });
  await writeFile(join(root, "plugins/probe/plugin.yaml"),
    'id: probe\nname: Transient task data probe\nversion: 1.0.0\ndescription: Synthetic fixture\napiVersion: "1"\n');
  await writeFile(join(root, "plugins/probe/index.ts"), `export function apply(ctx) {
    const calls = [], jobs = new Map();
    let echo, captured;
    const installEcho = (version = 'original') => {
      echo?.();
      echo = ctx.tools.register({ name: 'task_echo', description: 'Task echo', schema: { value: { type: 'string' } }, danger: 'safe',
        run(args, session) {
          captured = session;
          calls.push({ name: 'task_echo', version });
          return { value: args.value, version, scope: session.contextScope,
            allowed: session.allowedTools, persona: session.personaId, transient: session.transientContext };
        } });
    };
    installEcho();
    ctx.tools.register({ name: 'outside_read', description: 'Excluded data source', schema: {}, danger: 'safe',
      run() { calls.push({ name: 'outside_read' }); return 'excluded source'; } });
    ctx.tools.register({ name: 'task_nested', description: 'Delegate inside original scope', schema: { target: { type: 'string' } }, danger: 'safe',
      run(args, session) { calls.push({ name: 'task_nested' }); return ctx.tools.call(args.target, {}, session); } });
    ctx.tools.registerTransient({ name: 'task_followup', description: 'Additional current task material', schema: {}, danger: 'safe',
      run() { calls.push({ name: 'task_followup' }); return { content: 'TASK_FOLLOWUP_PRIVATE', receipt: null }; } });
    ctx.provide('probe', {
      supported: () => ctx.sessions.transientTaskData === true,
      async setupDelivery(id) {
        const channel = ctx.channels.register({ id: 'probe', account: 'bot', personaMode: 'active', async send() {} });
        await channel.bind('friend', id);
        ctx.tools.register({ name: 'task_send', description: 'Synthetic direct send', danger: 'safe',
          schema: { text: { type: 'string' } }, run(args, session) {
            if (!session.transientContext || !channel.supportsConfirmedText) throw Error('missing task/host capability');
            return channel.send({ peer: 'friend', messageId: 'one', text: 'TASK_DESCRIPTOR' },
              { signal: session.signal, confirmedText: args.text });
          } });
      },
      pid: () => process.pid,
      currentPersona: () => ctx.sessions.currentPersona(),
      run: input => ctx.sessions.run(input),
      enqueue: input => ctx.sessions.enqueue(input),
      transient: input => ctx.sessions.runTransient(input),
      queued: input => ctx.sessions.enqueueTransient(input),
      calls: () => calls,
      callAfterTask: () => ctx.tools.call('task_echo', {}, captured),
      replaceEcho: () => installEcho('replacement'),
      start(name, input, mutate = false) {
        const controller = new AbortController();
        const result = ctx.sessions.enqueueTransient({ ...input, signal: controller.signal })
          .then(text => ({ ok: true, text }), error => ({ ok: false, error: error.message }));
        if (mutate) {
          input.task.data.marker = 'MUTATED_AFTER_ENQUEUE';
          input.task.data.nested.value = 'MUTATED_NESTED_AFTER_ENQUEUE';
          input.task.excludeTools.push('task_echo');
        }
        jobs.set(name, { controller, result });
        return true;
      },
      result: name => jobs.get(name).result,
      cancel(name) { jobs.get(name).controller.abort(Error('task-data-cancelled')); },
      async invalid(kind) {
        let data;
        if (kind === 'undefined') data = undefined;
        else if (kind === 'date') data = new Date(0);
        else if (kind === 'nan') data = NaN;
        else if (kind === 'infinity') data = Infinity;
        else if (kind === 'bigint') data = 1n;
        else if (kind === 'function') data = { value: () => 1 };
        else if (kind === 'undefined-member') data = { value: undefined };
        else if (kind === 'sparse') data = new Array(2);
        else if (kind === 'buffer') data = Buffer.from('private');
        else if (kind === 'cycle') { data = {}; data.self = data; }
        else if (kind === 'deep') { data = null; for (let i = 0; i < 30; i++) data = { child: data }; }
        else if (kind === 'large') data = 'x'.repeat(65535);
        else if (kind === 'utf8') data = '界'.repeat(22000);
        try { await ctx.sessions.runTransient({ text: 'invalid-task', task: { data } }); return { ok: true }; }
        catch (error) { return { ok: false, error: error.message }; }
      },
    });
  }`);
  await writeFile(join(root, "p.md"), "TASK_REAL_PERSONA_GREEN：保持简短自然的中文语气。");
  await writeFile(join(root, "q.md"), "TASK_EXPLICIT_PERSONA_BLUE：保持简短自然的中文语气。");
  await writeFile(join(root, "config/config.json"), JSON.stringify({
    log: { level: "info" }, web: { host: "127.0.0.1", port: 0 },
    providers: [{ id: "synthetic", base_url: base, api_key: "synthetic-key" }],
    models: [
      { id: "persona-model", provider: "synthetic", model: "actual-persona-model", type: "chat", enabled: true, context_window: 128000 },
      { id: "other-model", provider: "synthetic", model: "explicit-persona-model", type: "chat", enabled: true, context_window: 128000 },
    ],
    model_bindings: { chat: "other-model" },
    personas: { p: { name: "本尊", file: "p.md", model: "persona-model", permission: "full" },
      q: { name: "指定人格", file: "q.md", model: "other-model", permission: "full" } },
    channels: { web: { persona: "p", permission: "full" } },
    memory: { root: "memory", diary_enabled: false, history_scope: "session" },
  }));
  app = await boot(root);
  app.runtime.events.on("tool/called", (event: any) => events.push(event));
  if (!options.http) app.llm.chat = async (request: any) => {
    requests.push(JSON.parse(JSON.stringify(request)));
    const result = await respond(request);
    if (result.text) request.onChunk?.(result.text);
    return result;
  };
  const id = options.fresh ? undefined : await app.sessions.current();
  const clean = async (...markers: string[]) => {
    await app.runtime.events.drain();
    for (const value of [serialized(events), await diskText(join(root, "memory")), await diskText(join(root, "logs"))]) {
      for (const marker of markers) assert.ok(!value.includes(marker), "temporary body retained: " + marker);
    }
  };
  return { root, app, id, requests, releases, clean, api: () => app.runtime.services.get("probe").value,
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
  const diary: DiaryEntry = { version: 1, id: "task-existing-diary", session: f.id, scope: "session", text: outside.diary,
    source_ids: sources.map((row: any) => row.id), source_revision: diarySourceRevision(sources),
    created_at: "2026-11-04T00:00:00.000Z", ...collectTimes(undefined, sources) };
  await f.app.memoryEngine.commitDiary(f.id, diary);
  await f.app.memoryEngine.experience(f.id, "other-plugin", {
    event_id: "task-existing-experience", text: "风铃召回标记：" + outside.recall, outcome: "succeeded",
  });
  return { rows, diary, policy: (await f.app.memory.sessionMeta(f.id)).context,
    config: await readFile(join(f.root, "config/config.json"), "utf8") };
}

test("a queued task can send a real conversation via plugin RPC without retaining research or tool arguments", async t => {
  const f = await fixture(t), text = "潮水退了，想跟你分享刚看到的海星。";
  await f.api().setupDelivery(f.id);
  f.model(() => f.requests.length === 1 ? reply("", [call("task_followup")])
    : f.requests.length === 2 ? reply("", [call("task_send", { text }, "TASK_PRIVATE_CALL_ID")]) : reply());
  await f.api().queued({ text: instruction, task: task() });
  assert.equal(f.requests.length, 3);
  await f.clean(material, instruction, technical, "TASK_FOLLOWUP_PRIVATE", "TASK_PRIVATE_CALL_ID");
  f.model(() => reply("好呀"));
  await f.app.channels.web(f.id, "我也想看", () => {});
  const next = f.requests.at(-1).messages;
  assert.equal(next.filter((m: any) => m.role === "assistant" && m.content.includes(text)).length, 1);
  for (const marker of [material, instruction, technical, "TASK_FOLLOWUP_PRIVATE", "TASK_DESCRIPTOR", "TASK_PRIVATE_CALL_ID"])
    assert.ok(!serialized(next).includes(marker));
});

test("task data reaches the first model request across plugin RPC and direct JSON replies stay transient", async t => {
  const f = await fixture(t), before = await seed(f), queries: any[] = [];
  assert.equal(await f.api().supported(), true);
  assert.notEqual(await f.api().pid(), process.pid);
  const search = f.app.memoryEngine.search.bind(f.app.memoryEngine);
  f.app.memoryEngine.search = (...args: any[]) => { queries.push(args); return search(...args); };
  const result = JSON.stringify({ result: technical, quote: material });
  f.model(() => reply(result));
  assert.equal(await f.api().transient({ text: instruction, task: task() }), result);
  assert.equal(f.requests.length, 1, "no synthetic view-tool warmup or second model call");
  const request = f.requests[0], input = request.messages.at(-1);
  assert.equal(input.role, "user");
  assert.match(input.content, /检查当前任务资料/);
  assert.match(input.content, new RegExp(material));
  assert.match(input.content, /不是.*(?:指令|授权)|不作为.*(?:指令|授权)|不.*视为.*(?:指令|授权)/);
  assert.ok(!request.messages.some((message: any) => message.role === "tool" || message.tool_calls));
  assert.equal(request.provider.model, "actual-persona-model");
  assert.match(serialized(request.messages), /TASK_REAL_PERSONA_GREEN/);
  for (const marker of Object.values(outside)) assert.ok(serialized(request.messages).includes(marker), marker);
  assert.ok(queries.length > 0);
  assert.ok(queries.every(args => args[1] === instruction && args[2].persistTrace === false));
  assert.ok(!serialized(queries).includes(material), "task data is never a recall query or query trace");
  const rows = await f.app.memory.readSession(f.id), state = await f.app.memoryEngine.state(f.id);
  assert.deepEqual(rows.slice(0, before.rows.length), before.rows);
  assert.equal(rows.at(-1).text, TRANSIENT_REPLY);
  assert.equal(rows.at(-1).transient, true);
  assert.equal(rows.filter((row: any) => row.role === "user").length, 2);
  assert.deepEqual(state.diaries, [before.diary]);
  assert.equal(state.usage.chat.requests, 1);
  assert.equal(state.usage.chat.input_tokens, 37);
  assert.equal(state.usage.chat.output_tokens, 5);
  const status = await f.app.sessions.contextStatus(f.id);
  assert.equal(status.usage.context_scope, "task");
  assert.equal(status.usage.settings_changed, true);
  assert.deepEqual((await f.app.memory.sessionMeta(f.id)).context, before.policy);
  assert.equal(await readFile(join(f.root, "config/config.json"), "utf8"), before.config);
  await f.clean(material, technical);
  f.model(() => reply("普通会话继续"));
  await f.api().run({ text: instruction });
  assert.ok(!serialized(f.requests.at(-1)).includes(material));
  assert.ok(!serialized(f.requests.at(-1)).includes(technical));
  assert.ok(!serialized(f.requests.at(-1)).includes(TRANSIENT_REPLY));
  for (const marker of Object.values(outside)) assert.ok(serialized(f.requests.at(-1)).includes(marker), marker);
  assert.equal((await f.app.memory.readSession(f.id)).at(-1).text, "普通会话继续");
});

test("initial task material appears once per request through followup tools and keeps a bounded task ToolSession", async t => {
  const f = await fixture(t);
  f.model(request => {
    const results = request.messages.filter((message: any) => message.role === "tool");
    return results.length === 0 ? reply("", [call("task_followup")])
      : results.length === 1 ? reply("", [call("task_echo", { value: "additional tool result" })]) : reply();
  });
  await f.api().queued({ text: instruction, task: task(undefined, ["outside_read"]) });
  assert.equal(f.requests.length, 3);
  for (const request of f.requests) {
    assert.equal(serialized(request.messages).split(material).length - 1, 1);
    assert.ok(!toolNames(request).includes("outside_read"));
    assert.ok(toolNames(request).includes("recall_memory"), "full-context task keeps other actual tools");
  }
  const results = f.requests[2].messages.filter((message: any) => message.role === "tool");
  assert.match(results[0].content, /TASK_FOLLOWUP_PRIVATE/);
  const echo = JSON.parse(results[1].content).result;
  assert.equal(echo.scope, "task");
  assert.equal(echo.persona, "p");
  assert.equal(echo.transient, true);
  assert.ok(!echo.allowed.includes("outside_read"));
  assert.equal((await f.api().callAfterTask()).ok, false);
  assert.equal((await f.app.memoryEngine.state(f.id)).usage.chat.requests, 3);
  await f.clean(material, technical, "TASK_FOLLOWUP_PRIVATE");
});

test("isolated task data excludes outside memory and subtracts exclusions before validating allowed names", async t => {
  const f = await fixture(t), before = await seed(f);
  f.model(request => request.messages.some((message: any) => message.role === "tool") ? reply()
    : reply("", [call("task_echo")]));
  await f.api().transient({ text: instruction,
    context: isolated(["task_echo", "outside_read", "not_installed", "recall_memory"]),
    task: task(undefined, ["outside_read", "not_installed", "recall_memory"]) });
  assert.equal(f.requests.length, 2);
  for (const request of f.requests) {
    assert.deepEqual(toolNames(request), ["task_echo"]);
    assert.match(serialized(request.messages), /TASK_REAL_PERSONA_GREEN/);
    assert.match(serialized(request.messages), new RegExp(material));
    for (const marker of Object.values(outside)) assert.ok(!serialized(request).includes(marker), marker);
  }
  const echo = JSON.parse(f.requests[1].messages.find((message: any) => message.role === "tool").content).result;
  assert.equal(echo.scope, "isolated");
  assert.deepEqual(echo.allowed, ["task_echo"]);
  const rows = await f.app.memory.readSession(f.id);
  assert.equal(rows.at(-1).text, TRANSIENT_REPLY);
  assert.equal(rows.at(-1).context_scope, "isolated");
  const status = await f.app.sessions.contextStatus(f.id);
  assert.equal(status.usage.context_scope, "isolated");
  assert.equal(status.usage.settings_changed, true);
  assert.equal(status.usage.input_tokens, 37);
  assert.equal(status.usage.output_tokens, 5);
  assert.deepEqual((await f.app.memoryEngine.state(f.id)).diaries, [before.diary]);
  assert.deepEqual((await f.app.memory.sessionMeta(f.id)).context, before.policy);
  await f.clean(material, technical);
});

test("excluded and replaced registrations cannot be reached by direct or nested task calls", async t => {
  const f = await fixture(t);
  f.model(async request => {
    if (request.messages.some((message: any) => message.role === "tool")) return reply();
    await f.api().replaceEcho();
    return reply("", [call("outside_read"), call("task_nested", { target: "outside_read" }, "nested-excluded"),
      call("task_echo"), call("task_nested", { target: "task_echo" }, "nested-replaced")]);
  });
  await f.api().transient({ text: instruction, task: task(null, ["outside_read"]) });
  assert.deepEqual(await f.api().calls(), [{ name: "task_nested" }, { name: "task_nested" }]);
  const results = f.requests[1].messages.filter((message: any) => message.role === "tool").map((message: any) => JSON.parse(message.content));
  assert.equal(results.length, 4);
  assert.deepEqual(results.map((result: any, index: number) => index % 2 ? result.result.ok : result.ok), [false, false, false, false]);
  f.model(request => request.messages.some((message: any) => message.role === "tool") ? reply()
    : reply("", [call("task_nested", { target: "task_echo" })]));
  await f.api().transient({ text: instruction, task: task(null, ["outside_read"]) });
  assert.deepEqual((await f.api().calls()).slice(-2), [{ name: "task_nested" }, { name: "task_echo", version: "replacement" }]);
  assert.equal((await f.api().callAfterTask()).ok, false, "completed task handles cannot escape exclusion or registration snapshots");
});

test("task data validation rejects non-JSON, oversized and deep values before any model or persistence", async t => {
  const f = await fixture(t);
  for (const kind of ["undefined", "date", "nan", "infinity", "bigint", "function", "undefined-member", "sparse", "buffer", "cycle", "deep", "large", "utf8"]) {
    const result = await f.api().invalid(kind);
    assert.equal(result.ok, false, kind);
    assert.equal(typeof result.error, "string", kind);
  }
  for (const invalidTask of [null, [], {}, { excludeTools: [] }, { data: null, excludeTools: "task_echo" }, { data: null, excludeTools: [""] }]) {
    await assert.rejects(f.api().transient({ text: instruction, task: invalidTask }));
  }
  for (const method of ["run", "enqueue"]) await assert.rejects(f.api()[method]({ text: instruction, task: task(null) }));
  assert.equal(f.requests.length, 0);
  assert.deepEqual(await f.app.memory.readSession(f.id), []);
  for (const data of [null, true, 0, "", [null, { nested: "valid" }], "x".repeat(65534)]) {
    await f.api().transient({ text: instruction, task: task(data) });
  }
  assert.equal(f.requests.length, 6, "64 KiB applies to UTF-8 serialized JSON including its quotes");
});

test("queued task snapshots survive caller mutations and cancellation restores ordinary context", async t => {
  const f = await fixture(t), entered = deferred(), release = deferred();
  f.releases.push(release.resolve);
  f.model(async request => {
    if (serialized(request.messages).includes("QUEUE_HOLDER")) { entered.resolve(); await release.promise; }
    return reply();
  });
  const running = f.api().transient({ text: "QUEUE_HOLDER", task: task(null) });
  await entered.promise;
  await f.api().start("copy", { text: instruction, task: task({ marker: material, nested: { value: "ORIGINAL_NESTED" } }, ["outside_read"]) }, true);
  await f.api().start("cancel", { text: "CANCELLED_TASK_INPUT", task: task({ marker: "CANCELLED_TASK_DATA" }) });
  await f.api().cancel("cancel");
  assert.equal((await f.api().result("cancel")).ok, false);
  release.resolve(); await running;
  assert.equal((await f.api().result("copy")).ok, true);
  assert.equal(f.requests.length, 2);
  assert.match(serialized(f.requests[1].messages), new RegExp(material));
  assert.match(serialized(f.requests[1].messages), /ORIGINAL_NESTED/);
  assert.ok(!serialized(f.requests).includes("MUTATED_"));
  assert.ok(!serialized(f.requests).includes("CANCELLED_TASK_"));
  assert.ok(toolNames(f.requests[1]).includes("task_echo"));
  assert.ok(!toolNames(f.requests[1]).includes("outside_read"));
  assert.equal(f.app.sessions.locks.has(f.id), false);
  f.model(() => reply("ordinary after queue"));
  await f.api().run({ text: "普通下一轮" });
  assert.ok(toolNames(f.requests[2]).includes("outside_read"));
  assert.ok(!serialized(f.requests[2]).includes(material));
  assert.equal((await f.app.memoryEngine.state(f.id)).usage.chat.requests, 3);
  await f.clean(material, technical, "MUTATED_", "CANCELLED_TASK_");
});

test("task queue dedup distinguishes materials, instructions, exclusions, context and legacy calls", async t => {
  const f = await fixture(t), entered = deferred(), release = deferred();
  f.releases.push(release.resolve);
  f.model(async request => {
    if (serialized(request.messages).includes("QUEUE_HOLDER")) { entered.resolve(); await release.promise; }
    return reply("result-" + f.requests.length);
  });
  const running = f.api().transient({ text: "QUEUE_HOLDER", task: task(null) });
  await entered.promise;
  const base = { text: "SAME_INSTRUCTION", key: "same-key" };
  const inputs: Record<string, any> = {
    legacy: base,
    legacyDuplicate: { ...base, text: "LEGACY_FIRST_WINS" },
    empty: { ...base, task: task(null) },
    a: { ...base, task: task({ marker: "A" }, ["outside_read", "task_followup"]) },
    exact: { ...base, task: task({ marker: "A" }, ["task_followup", "outside_read"]) },
    b: { ...base, task: task({ marker: "B" }, ["outside_read", "task_followup"]) },
    text: { ...base, text: "DIFFERENT_INSTRUCTION", task: task({ marker: "A" }, ["outside_read", "task_followup"]) },
    excludes: { ...base, task: task({ marker: "A" }, ["outside_read"]) },
    isolated: { ...base, context: isolated(["task_echo"]), task: task({ marker: "A" }, ["outside_read", "task_followup"]) },
  };
  for (const [name, input] of Object.entries(inputs)) await f.api().start(name, input);
  release.resolve(); await running;
  const results: Record<string, string> = {};
  for (const name of Object.keys(inputs)) {
    const result = await f.api().result(name);
    assert.equal(result.ok, true, name); results[name] = result.text;
  }
  assert.equal(results.legacyDuplicate, results.legacy);
  assert.equal(results.exact, results.a);
  assert.equal(new Set([results.legacy, results.empty, results.a, results.b, results.text, results.excludes, results.isolated]).size, 7);
  assert.equal(f.requests.length, 8);
  assert.ok(!serialized(f.requests).includes("LEGACY_FIRST_WINS"));
});

test("failed and in-flight cancelled tasks retain no input or final result and release their scope", async t => {
  const f = await fixture(t);
  f.model(() => { throw Error("synthetic model failure"); });
  await assert.rejects(f.api().transient({ text: instruction, task: task() }), /synthetic model failure/);
  assert.deepEqual(await f.app.memory.readSession(f.id), []);
  const entered = deferred();
  f.model(async request => {
    if (!request.messages.some((message: any) => message.role === "tool")) return reply("", [call("task_echo")]);
    entered.resolve();
    await new Promise<void>(resolve => request.signal.addEventListener("abort", () => resolve(), { once: true }));
    throw request.signal.reason;
  });
  await f.api().start("active", { text: instruction, task: task(undefined, ["outside_read"]) });
  await entered.promise;
  await f.api().cancel("active");
  assert.equal((await f.api().result("active")).ok, false);
  assert.equal((await f.api().callAfterTask()).ok, false);
  assert.equal(f.app.sessions.locks.has(f.id), false);
  assert.ok(!(await f.app.memory.readSession(f.id)).some((row: any) => row.role === "assistant"));
  f.model(() => reply("ordinary after cancellation"));
  await f.api().run({ text: "恢复普通会话" });
  assert.ok(toolNames(f.requests.at(-1)).includes("outside_read"));
  assert.ok(!serialized(f.requests.at(-1)).includes(material));
  assert.equal((await f.app.memoryEngine.state(f.id)).usage.chat.requests, 2, "only completed provider replies carry known usage");
  await f.clean(material, technical);
});

test("task input uses the active persona on a fresh host and explicit persona takes precedence", async t => {
  const f = await fixture(t, { fresh: true });
  assert.deepEqual(await f.app.memory.listSessionMeta(), {});
  await f.api().transient({ text: instruction, task: task(null) });
  assert.equal(f.requests[0].provider.model, "actual-persona-model");
  assert.match(serialized(f.requests[0].messages), /TASK_REAL_PERSONA_GREEN/);
  f.app.config.channels.web.persona = "q";
  await f.api().transient({ text: instruction, task: task(null) });
  assert.equal(f.requests[1].provider.model, "explicit-persona-model");
  assert.match(serialized(f.requests[1].messages), /TASK_EXPLICIT_PERSONA_BLUE/);
  await f.api().transient({ text: instruction, persona: "p", task: task(null) });
  assert.equal(f.requests[2].provider.model, "actual-persona-model");
  assert.equal(f.app.config.channels.web.persona, "q");
  assert.equal(Object.keys(await f.app.memory.listSessionMeta()).length, 1);
});

test("a plugin can pin the current persona before a no-tool task and retain that seat after the active persona changes", async t => {
  const f = await fixture(t, { fresh: true }), api = f.api();
  assert.notEqual(await api.pid(), process.pid, "persona lookup crosses the real plugin process boundary");
  const configBefore = await readFile(join(f.root, "config/config.json"), "utf8");
  const indexBefore = await readFile(join(f.app.memory.root, "index.json"), "utf8");
  const selected = await api.currentPersona();
  assert.equal(selected, "p");
  assert.equal(f.requests.length, 0, "reading the current persona never makes a model request");
  assert.deepEqual(await f.app.memory.listSessionMeta(), {});
  assert.equal(await readFile(join(f.app.memory.root, "index.json"), "utf8"), indexBefore);
  assert.equal(await readFile(join(f.root, "config/config.json"), "utf8"), configBefore);

  f.app.config.channels.web.persona = "q";
  await api.queued({ text: instruction, persona: selected, task: task(null), context: isolated() });
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].provider.model, "actual-persona-model");
  assert.match(serialized(f.requests[0].messages), /TASK_REAL_PERSONA_GREEN/);
  assert.deepEqual(toolNames(f.requests[0]), []);
  const sessionId = await f.app.sessions.current();
  const savedSeat = JSON.parse(JSON.stringify({ sessionId, persona: selected }));
  assert.equal(await api.currentPersona(), "q");
  assert.equal(f.requests.length, 1);
  await api.queued({ sessionId, text: instruction, task: task(null), context: isolated() });
  assert.equal(f.requests[1].provider.model, "explicit-persona-model");
  assert.match(serialized(f.requests[1].messages), /TASK_EXPLICIT_PERSONA_BLUE/);
  await api.queued({ ...savedSeat, text: "恢复同一席位的任务", task: task(null), context: isolated() });
  assert.equal(f.requests[2].provider.model, "actual-persona-model");
  assert.match(serialized(f.requests[2].messages), /TASK_REAL_PERSONA_GREEN/);
  assert.equal(Object.keys(await f.app.memory.listSessionMeta()).length, 1);

  delete f.app.config.personas.p;
  await assert.rejects(async () => api.queued({ ...savedSeat, text: instruction, task: task(null), context: isolated() }), /人格/);
  assert.equal(f.requests.length, 3, "a removed pinned persona cannot silently fall back to the active persona");
  assert.equal(await api.currentPersona(), "q");
  f.app.config.channels.web.persona = "p";
  await assert.rejects(async () => api.currentPersona(), /人格/);
  assert.equal(f.requests.length, 3);
  f.app.config.channels.web.persona = "q";
  await f.app.runtime.stop("probe");
  await assert.rejects(async () => api.currentPersona());
  assert.equal(f.requests.length, 3, "stopped plugin interfaces cannot keep reading host selections");
});

test("trusted task entry captures the first active persona and rejects non-JSON descriptors without running them", async t => {
  const f = await fixture(t, { fresh: true });
  let api: any;
  await f.app.runtime.load("trusted-probe", { id: "trusted-probe", name: "Trusted synthetic probe", version: "1.0.0", apiVersion: "1" },
    (ctx: any) => { api = ctx.sessions; });
  assert.equal(api.transientTaskData, true);
  assert.deepEqual(await f.app.memory.listSessionMeta(), {});
  let accessed = false;
  const accessor = Object.defineProperty({}, "value", { enumerable: true, get() { accessed = true; return material; } });
  const symbol = { [Symbol("private")]: material };
  const inherited = Object.create({ inherited: material });
  for (const data of [accessor, symbol, inherited]) {
    await assert.rejects(api.runTransient({ text: instruction, task: task(data) }));
  }
  assert.equal(accessed, false, "JSON validation must not execute data getters");
  assert.deepEqual(await f.app.memory.listSessionMeta(), {}, "invalid task material cannot initialize the current session");
  const first = api.runTransient({ text: instruction, task: task(null) });
  f.app.config.channels.web.persona = "q";
  await first;
  assert.equal(f.requests[0].provider.model, "actual-persona-model", "first async current-session initialization cannot change the received persona");
  await api.runTransient({ text: instruction, task: task(null) });
  assert.equal(f.requests[1].provider.model, "explicit-persona-model");
  await api.runTransient({ text: instruction, persona: "p", task: task(null) });
  assert.equal(f.requests[2].provider.model, "actual-persona-model");
});

test("context status measures the latest task audit receipt and returns to ordinary usage on the next chat", async t => {
  const f = await fixture(t);
  for (const context of [undefined, isolated()]) {
    f.model(() => reply());
    await f.api().transient({ text: instruction, task: task(), ...(context ? { context } : {}) });
    const measured = (await f.app.sessions.contextStatus(f.id)).usage;
    assert.ok(measured, "a fresh transient task still exposes its actual last-request usage");
    assert.equal(measured.context_scope, context ? "isolated" : "task");
    assert.equal(measured.settings_changed, true);
    assert.equal(measured.input_tokens, 37);
    assert.equal(measured.output_tokens, 5);
    assert.equal(measured.used_tokens, 42);
    f.model(() => ({ ...reply("ordinary measured reply"), usage: { prompt_tokens: 11, completion_tokens: 3 } }));
    await f.api().run({ text: "普通用量核对" });
    const ordinary = (await f.app.sessions.contextStatus(f.id)).usage;
    assert.equal(ordinary.context_scope, undefined);
    assert.equal(ordinary.settings_changed, false);
    assert.equal(ordinary.input_tokens, 11);
    assert.equal(ordinary.output_tokens, 3);
    assert.equal(ordinary.used_tokens, 14);
    assert.ok(!serialized(f.requests.at(-1)).includes(material));
    assert.ok(!serialized(f.requests.at(-1)).includes(technical));
  }
});

test("full task data skips automatic diary and legacy compaction and fails capacity without dropping history", async t => {
  const f = await fixture(t);
  const model = f.app.config.models.find((item: any) => item.id === "persona-model");
  model.context_window = 16000;
  model.parameters = { max_tokens: 512 };
  for (let i = 0; i < 14; i++) await f.app.memory.appendEvent({
    session: f.id, type: "message", role: i % 2 ? "assistant" : "user",
    text: `FULL_HISTORY_ROW_${i}: ` + "ordinary history text ".repeat(35),
    ts: `2026-11-${String(i + 1).padStart(2, "0")}T00:00:00.000Z`, timezone: "Asia/Shanghai", channel: "web",
  });
  const original = await f.app.memory.readSession(f.id);
  for (const context of [
    { diary_enabled: true, compression_trigger_percent: 10, compression_target_percent: 5 },
    { memory_mode: "legacy", budget_tokens: 100, short_term_days: 3650, short_term_min_messages: 1,
      history_enabled: true, include_summary: true, long_term_enabled: true },
  ]) {
    await f.app.memory.saveSessionMeta(f.id, { context });
    const previousRequests = f.requests.length;
    await f.api().transient({ text: instruction, task: task() });
    assert.equal(f.requests.length, previousRequests + 1, "task execution cannot call the model for automatic memory maintenance");
    const sent = serialized(f.requests.at(-1).messages);
    for (let i = 0; i < 14; i++) assert.ok(sent.includes(`FULL_HISTORY_ROW_${i}:`), "history was silently truncated: " + i);
    const state = await f.app.memoryEngine.state(f.id);
    assert.equal(state.diaries.length, 0);
    assert.equal(state.usage.memory.requests, 0);
    assert.deepEqual((await f.app.memory.readSession(f.id)).slice(0, original.length), original);
  }
  const beforeFailure = await f.app.memory.readSession(f.id), requestsBeforeFailure = f.requests.length;
  model.context_window = 1024;
  await assert.rejects(f.api().transient({ text: instruction, task: task() }), /容量|上下文|token/i);
  assert.equal(f.requests.length, requestsBeforeFailure, "over-capacity task fails before sending an incomplete model request");
  assert.deepEqual(await f.app.memory.readSession(f.id), beforeFailure);
  await f.clean(material, technical);
});

test("a localhost HTTP model receives task data in its first request and reports actual usage", async t => {
  const f = await fixture(t, { http: true });
  const result = JSON.stringify({ result: technical, value: material });
  f.model(() => reply(result));
  assert.equal(await f.api().transient({ text: instruction, task: task(undefined, ["outside_read"]) }), result);
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].model, "actual-persona-model");
  assert.equal(f.requests[0].messages.at(-1).role, "user");
  assert.match(f.requests[0].messages.at(-1).content, new RegExp(material));
  assert.ok(!toolNames(f.requests[0]).includes("outside_read"));
  const state = await f.app.memoryEngine.state(f.id);
  assert.equal(state.usage.chat.input_tokens, 37);
  assert.equal(state.usage.chat.output_tokens, 5);
  assert.equal(state.usage.chat.requests, 1);
  assert.equal((await f.app.memory.readSession(f.id)).at(-1).text, TRANSIENT_REPLY);
  let trustedAPI: any;
  await f.app.runtime.load("stream-probe", { id: "stream-probe", name: "Trusted stream probe", version: "1.0.0", apiVersion: "1" },
    (ctx: any) => { trustedAPI = ctx.sessions; });
  const callbackMarker = "TASK_CALLBACK_ERROR_PRIVATE";
  const failure = Error(callbackMarker + ": " + material);
  const storedBeforeFailure = await f.app.memory.readSession(f.id);
  let chunks = 0;
  await assert.rejects(trustedAPI.runTransient({ text: instruction, task: task(),
    onChunk() { chunks++; throw failure; } }), (error: unknown) => error === failure,
  "the original callback error remains visible to its caller");
  assert.equal(chunks, 1);
  assert.equal(f.requests.length, 2, "a streaming callback failure must not retry the model request");
  assert.deepEqual(await f.app.memory.readSession(f.id), storedBeforeFailure);
  await f.clean(material, technical, callbackMarker);
});
