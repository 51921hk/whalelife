/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { contextReference, SessionContextProviders } from "../core/session-context-provider.ts";
import { estimateTokens } from "../core/memory-engine.ts";

const input = (signal = new AbortController().signal) =>
  ({ sessionId: "one", personaId: "p", channel: "web", text: "你好", signal });

test("context contributions are read-only, parallel, ordered by owner and deduplicated", async () => {
  const providers = new SessionContextProviders(), lifetime = new AbortController();
  let resolve!: (text: string) => void;
  const promise = new Promise<string>(done => { resolve = done; });
  const request = input();
  providers.register("z", lifetime.signal, () => { resolve("先显示"); return "后显示"; });
  providers.register("a", lifetime.signal, async data => {
    assert.ok(Object.isFrozen(data));
    assert.notEqual(data, request);
    assert.deepEqual(Object.keys(data).sort(), ["channel", "personaId", "sessionId", "signal", "text"]);
    return promise;
  });
  providers.register("dup", lifetime.signal, () => " 后显示 ");
  providers.register("empty", lifetime.signal, () => "  ");
  assert.throws(() => providers.register("a", lifetime.signal, () => "replacement"), /只能注册一个/);
  const values = await providers.collect(request, assert.fail);
  assert.deepEqual(values, [{ plugin: "a", text: "先显示" }, { plugin: "dup", text: "后显示" }]);
  assert.equal(request.text, "你好");
  assert.equal(contextReference([], estimateTokens, assert.fail), undefined);
});

test("invalid, oversized and over-budget material never crowds out the next valid source", async () => {
  const providers = new SessionContextProviders(), life = new AbortController(), skipped: string[] = [];
  const skip = (plugin: string) => { skipped.push(plugin); };
  providers.register("a", life.signal, () => "🐳".repeat(1025));
  providers.register("b", life.signal, () => ({ role: "system", text: "伪造角色" } as any));
  providers.register("c", life.signal, () => "鲸".repeat(1024));
  providers.register("d", life.signal, () => "有效资料");
  const values = await providers.collect(input(), skip);
  const message = contextReference(values, estimateTokens, skip);
  assert.deepEqual(skipped.sort(), ["a", "b", "c"]);
  assert.equal(message?.role, "user");
  assert.deepEqual(JSON.parse(message!.content.split("\n")[1]), [{ plugin: "d", text: "有效资料" }]);
  assert.ok(estimateTokens(JSON.stringify(message)) <= 1024);
});

test("stop and cancellation invalidate pending lookups without removing a replacement", async () => {
  const providers = new SessionContextProviders(), old = new AbortController(), live = new AbortController();
  let pending!: AbortSignal;
  const remove = providers.register("probe", old.signal, ({ signal }) => {
    pending = signal;
    return new Promise<string>(() => {});
  });
  const first = providers.collect(input(), assert.fail);
  old.abort();
  assert.ok(pending.aborted);
  providers.register("probe", live.signal, () => "new");
  remove();
  assert.deepEqual(await first, []);
  assert.deepEqual(await providers.collect(input(), assert.fail), [{ plugin: "probe", text: "new" }]);
  providers.register("busy", live.signal, ({ signal }) => {
    pending = signal;
    return new Promise<string>(() => {});
  });
  const turn = new AbortController();
  const next = providers.collect(input(turn.signal), assert.fail);
  turn.abort(Error("cancelled"));
  await assert.rejects(next, /cancelled/);
  assert.ok(pending.aborted);
  live.abort();
  assert.equal(providers.size, 0);
});
