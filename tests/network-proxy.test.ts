/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { boot } from "../core/index.ts";
import { bypassProxy, configureNetworkProxy, dispatcherFor, networkFetch, normalizeProxyURL, parseNoProxy, redactProxyURL, summary, testProxyConnection, validateNetworkProxy } from "../core/network-proxy.ts";
import { temporaryDirectory } from "./temporary-directory.ts";

test("proxy addresses normalise to http proxies and reject unsupported forms", () => {
  assert.equal(normalizeProxyURL("192.168.2.12:7890"), "http://192.168.2.12:7890");
  assert.equal(normalizeProxyURL("  http://127.0.0.1:7890/ "), "http://127.0.0.1:7890");
  assert.equal(normalizeProxyURL("http://user:pw@10.0.0.1:8080"), "http://user:pw@10.0.0.1:8080");
  assert.equal(normalizeProxyURL("socks5://127.0.0.1:7890"), "");
  assert.equal(normalizeProxyURL("https://127.0.0.1:7890"), "");
  assert.equal(normalizeProxyURL("http://127.0.0.1:7890/path"), "");
  assert.equal(normalizeProxyURL(""), "");
  assert.equal(normalizeProxyURL(undefined), "");
  assert.equal(normalizeProxyURL("http://" + "a".repeat(600)), "");
});

test("NO_PROXY rules match hosts, domain suffixes and optional ports", () => {
  assert.deepEqual(parseNoProxy(" 127.0.0.1, .Example.com ,, "), ["127.0.0.1", ".example.com"]);
  const rules = parseNoProxy("127.0.0.1,.example.com,intranet:8080");
  assert.equal(bypassProxy("127.0.0.1", "9270", rules), true);
  assert.equal(bypassProxy("localhost", "9270", rules), true);
  assert.equal(bypassProxy("api.example.com", "443", rules), true);
  assert.equal(bypassProxy("example.com", "443", rules), true);
  assert.equal(bypassProxy("notexample.com", "443", rules), false);
  assert.equal(bypassProxy("intranet", "8080", rules), true);
  assert.equal(bypassProxy("intranet", "9090", rules), false);
  assert.equal(bypassProxy("github.com", "443", parseNoProxy("*")), true);
  // 回环地址始终直连，即使规则为空。
  assert.equal(bypassProxy("127.0.0.1", "80", []), true);
  assert.equal(bypassProxy("::1", "80", []), true);
});

test("the proxy stays off by default and falls back to environment variables", () => {
  try {
    assert.equal(configureNetworkProxy(undefined, {}).enabled, false);
    assert.equal(summary().enabled, false);
    assert.equal(dispatcherFor("https://github.com"), undefined);
    const fromEnv = configureNetworkProxy({ enabled: false, url: "http://ignored:1" }, { HTTPS_PROXY: "http://10.0.0.1:8080", NO_PROXY: "localhost" });
    assert.equal(fromEnv.enabled, true);
    assert.equal(fromEnv.source, "env");
    assert.equal(fromEnv.url, "http://10.0.0.1:8080");
    assert.deepEqual(fromEnv.noProxy, ["localhost"]);
  } finally {
    configureNetworkProxy(undefined, {});
  }
});

test("interface settings win over the environment and honour their own NO_PROXY", () => {
  try {
    const active = configureNetworkProxy(
      { enabled: true, url: "10.1.1.1:3128", no_proxy: "127.0.0.1,corp.example.com" },
      { HTTPS_PROXY: "http://10.0.0.1:8080", NO_PROXY: "localhost" },
    );
    assert.equal(active.enabled, true);
    assert.equal(active.source, "settings");
    assert.equal(active.url, "http://10.1.1.1:3128");
    assert.deepEqual(active.noProxy, ["127.0.0.1", "corp.example.com"]);
    assert.notEqual(dispatcherFor("https://github.com"), undefined);
    assert.equal(dispatcherFor("https://api.corp.example.com"), undefined);
    assert.equal(dispatcherFor("http://127.0.0.1:9270"), undefined);
    // 关闭后立即回到直连。
    assert.equal(configureNetworkProxy({ enabled: false }, {}).enabled, false);
    assert.equal(dispatcherFor("https://github.com"), undefined);
  } finally {
    configureNetworkProxy(undefined, {});
  }
});

test("a refused connection is reported instead of thrown", async () => {
  try {
    const result = await testProxyConnection("http://127.0.0.1:9", 3_000);
    assert.equal(result.ok, false);
    assert.equal(result.mode, "direct");
    assert.ok(result.ms >= 0);
    assert.ok(result.error);
  } finally {
    configureNetworkProxy(undefined, {});
  }
});

test("networkFetch stays a plain request when no proxy is configured", async () => {
  try {
    await assert.rejects(networkFetch("http://127.0.0.1:9/"));
  } finally {
    configureNetworkProxy(undefined, {});
  }
});

test("credentialed proxy addresses are shown without their username or password", async () => {
  try {
    assert.equal(redactProxyURL("http://127.0.0.1:7890"), "http://127.0.0.1:7890");
    assert.equal(redactProxyURL("http://fake-user:pw123@10.0.0.1:8080"), "http://***@10.0.0.1:8080");
    const active = configureNetworkProxy({ enabled: true, url: "http://fake-user:pw123@10.0.0.1:8080" }, {});
    assert.equal(active.enabled, true);
    assert.equal(active.url, "http://***@10.0.0.1:8080");
    assert.doesNotMatch(JSON.stringify(active), /fake-user|fake-pass/);
    assert.doesNotMatch(JSON.stringify(summary()), /fake-user|fake-pass/);
    const fromEnv = configureNetworkProxy({ enabled: false }, { HTTPS_PROXY: "http://fake-user:pw123@10.0.0.1:8080" });
    assert.equal(fromEnv.enabled, true);
    assert.doesNotMatch(JSON.stringify(fromEnv), /fake-user|fake-pass/);
    // 连接测试的返回值也不回显凭据。
    const tested = await testProxyConnection("https://github.com", 50);
    assert.doesNotMatch(JSON.stringify(tested), /fake-user|fake-pass/);
  } finally {
    configureNetworkProxy(undefined, {});
  }
});

test("a proxy address that cannot build a ProxyAgent leaves the previous connection intact", () => {
  try {
    const active = configureNetworkProxy({ enabled: true, url: "http://10.0.0.1:8080" }, {});
    assert.equal(active.enabled, true);
    assert.throws(() => configureNetworkProxy({ enabled: true, url: "http://fake-user:pw%zz@10.0.0.1:8080" }, {}));
    // 旧设置与旧分发器仍在，原连接还能继续用。
    assert.deepEqual(summary(), active);
    assert.notEqual(dispatcherFor("https://github.com"), undefined);
  } finally {
    configureNetworkProxy(undefined, {});
  }
});

test("validateNetworkProxy 只试建，不切换当前代理", () => {
  try {
    configureNetworkProxy({ enabled: true, url: "http://10.0.0.1:8080" }, {});
    assert.throws(() => validateNetworkProxy({ enabled: true, url: "http://fake-user:pw%zz@10.0.0.1:8080" }, {}));
    assert.equal(summary().url, "http://10.0.0.1:8080");
    validateNetworkProxy({ enabled: true, url: "http://10.0.0.2:8080" }, {});
    assert.equal(summary().url, "http://10.0.0.1:8080");
  } finally {
    configureNetworkProxy(undefined, {});
  }
});

test("启动时遇到无法创建的代理配置仍能启动并按直连运行", async (t) => {
  const root = await temporaryDirectory("whale-network-boot-");
  await mkdir(join(root, "config"), { recursive: true });
  await writeFile(join(root, "config/config.json"), JSON.stringify({
    web: { host: "127.0.0.1", port: 0, password: "test" }, log: { level: "error" },
    providers: [{ id: "relay", name: "Relay", protocol: "openai-compatible", enabled: true,
      base_url: "http://127.0.0.1:9/v1", api_key: "", timeout_seconds: 5 }],
    models: [{ id: "chat-one", model: "example-chat", provider: "relay", type: "chat", name: "One",
      enabled: true, parameters: {}, context_window: 32000 }],
    model_bindings: { chat: "chat-one" }, memory: { root: "memory" },
    personas: { fish: { name: "Test persona", file: "memory/personas/fish.md", model: "chat-one", permission: "off" } },
    channels: { web: { persona: "fish", permission: "off" } },
    network: { enabled: true, url: "http://fake-user:pw%zz@127.0.0.1:9" },
  }));
  const app = await boot(root);
  try {
    assert.equal(summary().enabled, false);
    assert.equal(dispatcherFor("https://github.com"), undefined);
  } finally {
    await app.close();
    configureNetworkProxy(undefined, {});
  }
});

