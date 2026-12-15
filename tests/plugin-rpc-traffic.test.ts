/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { MessageChannel } from "node:worker_threads";
import { PluginRPC } from "../core/plugin-rpc.ts";

type Packet = Record<string, any>;

function pair(t: TestContext) {
  const faults: Error[] = [], packets: Packet[] = [];
  let host: PluginRPC, plugin: PluginRPC;
  const options = { timeout: 2000, onFault(error: Error) { faults.push(error); } };
  const relay = (to: PluginRPC, packet: Packet) => {
    // Bound even a regression that otherwise starves timers with microtasks.
    if (packets.length === 2000) {
      faults.push(Error("unbounded RPC exchange"));
      host.close(); plugin.close();
      return;
    }
    packets.push(packet);
    queueMicrotask(() => to.receive(packet));
  };
  host = new PluginRPC({ ...options, side: "host", transport: { send: p => relay(plugin, p) } });
  plugin = new PluginRPC({ ...options, side: "plugin", transport: { send: p => relay(host, p) } });
  t.after(() => { host.close(); plugin.close(); assert.deepEqual(faults, []); });
  return { host, plugin, packets, mirrors: () => packets.filter(p => p.type === "mirrors") };
}

test("fulfilled and rejected service fields settle without feeding back into synchronization", async t => {
  const { host, plugin, packets } = pair(t);
  // A class with a getter also exercises unconditional mirror publication.
  class Service {
    ready = Promise.resolve("ready");
    get state() { return { ready: this.ready }; }
    nested = [Promise.reject(Error("failed"))];
  }
  const service = new Service();
  plugin.publish(service);
  const remote = host.decode(plugin.encode(service));
  assert.equal(remote.ready, remote.state.ready);
  await assert.rejects(remote.nested[0], /failed/);
  assert.equal(await remote.ready, "ready");
  await tick();
  assert.ok(packets.length < 50);
  const count = packets.length;
  await tick();
  assert.equal(packets.length, count);
  assert.equal((host as any).pending.size, 0);
  assert.equal((plugin as any).promises.size, 0);
});

test("a service may finish initialization by resolving its ready field to itself", async t => {
  const { host, plugin, packets } = pair(t);
  const service: any = { state: "loading" };
  service.ready = Promise.resolve().then(() => {
    service.state = "active";
    return service;
  });
  plugin.publish(service);
  const remote = host.decode(plugin.encode(service));
  assert.equal(await remote.ready, remote);
  assert.equal(remote.state, "active");
  await tick();
  assert.equal(await remote.ready, remote);
  assert.ok(packets.length < 10);
  assert.equal((host as any).pending.size, 0);
  assert.equal((plugin as any).promises.size, 0);
});

test("replacing a ready field sends the final state before its new promise settles", async t => {
  const { host, plugin, packets } = pair(t);
  for (const computed of [false, true]) {
    const service: any = {
      state: "ready",
      restart() {
        this.state = "loading";
        this.ready = tick().then(() => { this.state = "loaded"; return this; });
      },
    };
    if (computed) Object.defineProperty(service, "label", { enumerable: true, get: () => service.state });
    plugin.publish(service);
    const remote = host.decode(plugin.encode(service));
    plugin.flush();
    await remote.restart();
    assert.equal(remote.state, "loading");
    assert.equal(await remote.ready, remote);
    assert.equal(remote.state, "loaded");
    if (computed) assert.equal(remote.label, "loaded");
    await tick();
    const before = packets.length;
    await tick();
    assert.equal(packets.length, before);
  }
});

test("a field resolving to another service updates its snapshot even when the change is later reverted", async t => {
  const { host, plugin } = pair(t);
  const first = { row: { index: 1 } };
  const other: any = {
    restart() {
      this.ready = tick().then(() => { first.row.index = 2; return first.row; });
    },
  };
  plugin.publish(first);
  plugin.publish(other);
  const held = host.decode(plugin.encode(first)).row;
  const remote = host.decode(plugin.encode(other));
  plugin.flush();
  await remote.restart();
  assert.equal(await remote.ready, held);
  assert.equal(held.index, 2);
  first.row.index = 1;
  plugin.flush();
  await tick();
  assert.equal(held.index, 1);
});

test("a computed field returning a fresh promise on every read cannot keep the transport busy", async t => {
  const { host, plugin, packets } = pair(t);
  class Service { get ready() { return Promise.resolve("ready"); } }
  const service = new Service();
  plugin.publish(service);
  const remote = host.decode(plugin.encode(service));
  assert.equal(await remote.ready, "ready");
  await tick();
  assert.equal(await remote.ready, "ready");
  const count = packets.length;
  assert.ok(count < 20);
  await tick();
  assert.equal(packets.length, count);
});

test("unchanged public data stays local while sync, async and failed methods publish changes before return", async t => {
  const { host, plugin, mirrors } = pair(t);
  const service = {
    rows: Array.from({ length: 100 }, (_, id) => ({ id })),
    noop() {}, async idle() {}, read() { return this.rows[0]; }, async readLater() { return this.rows[0]; },
    set(id: number) { this.rows[0].id = id; },
    async update() { await tick(); this.set(101); },
    async fail() { await tick(); this.set(102); throw Error("failed after update"); },
  };
  plugin.publish(service);
  plugin.publish({ unrelated: true });
  const remote = host.decode(plugin.encode(service));
  plugin.flush();
  await tick();
  const held = remote.rows[0];
  const baseline = mirrors().length;
  for (let i = 0; i < 100; i++) { await remote.noop(); await remote.idle(); }
  for (let i = 0; i < 5; i++) {
    assert.equal(await remote.read(), held);
    assert.equal(await remote.readLater(), held);
  }
  assert.equal(mirrors().length, baseline);
  await remote.set(100);
  assert.equal(held.id, 100);
  await remote.update();
  assert.equal(held.id, 101);
  await assert.rejects(remote.fail(), /failed after update/);
  assert.equal(held.id, 102);
  assert.equal(mirrors().length, baseline + 3);
  for (const packet of mirrors().slice(baseline)) assert.equal(packet.values.length, 1);
});

test("mirror comparisons handle identity, sharing, cycles, sparse arrays and out-of-band changes", async t => {
  const { host, plugin, mirrors } = pair(t);
  const first = { n: 1 };
  const state: any = { one: first, two: first, list: [], remove: true };
  state.self = state;
  plugin.publish(state);
  const remote = host.decode(plugin.encode(state));
  plugin.flush();
  await tick();
  assert.equal(remote.one, remote.two);
  assert.equal(remote.self, remote);
  state.two = { n: 1 };
  state.list.length = 4;
  delete state.remove;
  plugin.flush();
  await tick();
  assert.notEqual(remote.one, remote.two);
  assert.equal(remote.list.length, 4);
  assert.equal("remove" in remote, false);
  first.n = 9;
  host.decode(plugin.encode(first));
  assert.equal(remote.one.n, 9);
  first.n = 1;
  plugin.flush();
  await tick();
  assert.equal(remote.one.n, 1);
  assert.equal(mirrors().length, 3);
});

test("an arriving reply between the empty queue check and wait cannot miss the wakeup", t => {
  const { port1, port2 } = new MessageChannel();
  const wake = new Int32Array(new SharedArrayBuffer(4));
  let id = "", time = 0, sent = 0;
  t.mock.method(performance, "now", () => time);
  const peer = new PluginRPC({ side: "plugin", port: port2, wake, timeout: 2000,
    onFault: assert.fail, transport: { send(packet) {
      if (packet.type === "request") id = packet.id;
      if (packet.type !== "pulse") return;
      sent++;
      port1.postMessage({ type: "reply", id, sync: true, ok: true, value: { kind: "scalar", value: 42 } });
      Atomics.add(wake, 0, 1);
      Atomics.notify(wake, 0);
    } },
  });
  t.after(() => { peer.close(); port1.close(); port2.close(); });
  const original = Atomics.wait;
  const waits: number[] = [];
  t.mock.method(Atomics, "wait", (_array: Int32Array, _index: number, count: number, ms: number) => {
    waits.push(ms);
    assert.equal(original(wake, 0, count, 0), "not-equal");
    return "not-equal";
  });
  time = 500;
  assert.equal((peer as any).sync("get", "service", { key: "value" }), 42);
  assert.deepEqual(waits, [500]);
  assert.equal(peer.pulse(), 500);
  assert.equal(sent, 1, "returning to the worker timer must not double-send");
});

test("sync waits use the next shared heartbeat or the call deadline instead of polling", t => {
  const { port1, port2 } = new MessageChannel();
  const wake = new Int32Array(new SharedArrayBuffer(4));
  const waits: number[] = [], pulses: number[] = [], faults: Error[] = [];
  let time = 0;
  t.mock.method(performance, "now", () => time);
  const peer = new PluginRPC({ side: "plugin", port: port2, wake, timeout: 470, heartbeatIntervalMs: 200,
    onFault: e => faults.push(e), transport: { send(packet) { if (packet.type === "pulse") pulses.push(time); } },
  });
  t.after(() => { peer.close(); port1.close(); port2.close(); });
  t.mock.method(Atomics, "wait", (_array: Int32Array, _index: number, _count: number, ms: number) => {
    assert.ok(waits.length < 5);
    waits.push(ms); time += ms;
    return "timed-out";
  });
  time = 50;
  assert.throws(() => (peer as any).sync("get", "service", { key: "value" }), /插件接口等待超时/);
  assert.deepEqual(waits, [150, 200, 120]);
  assert.deepEqual(pulses, [200, 400]);
  assert.equal(faults.length, 1);
});
