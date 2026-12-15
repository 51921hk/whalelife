/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import { test } from "node:test";
import { temporaryDirectory } from "./temporary-directory.ts";
import { Logger } from "../core/logger.ts";
import { startWeb } from "../core/web.ts";
import { configureNetworkProxy } from "../core/network-proxy.ts";

function rawGet(port: number, path: string, cookie: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const request = httpRequest({ host: "127.0.0.1", port, path, method: "GET", headers: { Cookie: cookie } }, response => {
      const chunks: Buffer[] = [];
      response.on("data", chunk => chunks.push(chunk));
      response.on("end", () => resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
    });
    request.on("error", reject);
    request.end();
  });
}

test("the console toggles the outbound proxy, tests the connection and relays the store catalogue", async () => {
  const logger = new Logger(await temporaryDirectory("whale-network-api-"));
  const store = {
    revision: "rev-1",
    settings: { enabled: false, url: "", no_proxy: "" },
    snapshot() { return { revision: this.revision }; },
    networkSettings() { return { revision: this.revision, settings: { ...this.settings } }; },
    async setNetworkSettings(revision: string, next: { enabled: boolean; url: string; no_proxy: string }) {
      assert.equal(revision, this.revision);
      this.revision = "rev-2";
      this.settings = { ...next };
      return this.networkSettings();
    },
  };
  const config = {
    // 端口交给系统分配，避免与其它并行测试文件抢固定端口。
    web: { host: "127.0.0.1", port: 0, password: "test-password" },
    providers: [],
    channels: { web: { persona: "test", permission: "off" } },
    network: { enabled: false },
  };
  const app = await startWeb(config, {
    logger,
    memory: { status: async () => ({ files: 0 }) },
    sessions: { chat: async () => ({}), current: async () => "s1" },
    modelConfig: store,
  }, { list: () => [] });
  const port = (app.server.address() as { port: number }).port;
  const base = "http://127.0.0.1:" + port;
  try {
    const login = await fetch(base + "/api/login", { method: "POST", body: JSON.stringify({ password: "test-password" }) });
    assert.equal(login.status, 200);
    const cookie = login.headers.get("set-cookie")!.split(";")[0];
    // 新 UI 模块必须在 /ui/ 白名单里，否则浏览器 import 会 404 并拖垮整个 views.js。
    const asset = await rawGet(port, "/ui/network-settings.js", cookie);
    assert.equal(asset.status, 200);
    assert.match(asset.body, /networkSettingsContent/);
    const json = async (path: string, body?: unknown) => {
      const response = await fetch(base + path, body === undefined
        ? { headers: { Cookie: cookie } }
        : { method: "POST", headers: { Cookie: cookie, "Content-Type": "application/json" }, body: JSON.stringify(body) });
      return { status: response.status, value: await response.json() as any };
    };
    const initial = await json("/api/network");
    assert.equal(initial.status, 200);
    assert.equal(initial.value.settings.enabled, false);
    assert.equal(initial.value.effective.enabled, false);

    // 开启指向关闭端口的代理：生效来源应立刻变为界面配置。
    const saved = await json("/api/network", { revision: "rev-1", enabled: true, url: "127.0.0.1:9", no_proxy: "127.0.0.1,localhost" });
    assert.equal(saved.status, 200);
    assert.equal(saved.value.effective.enabled, true);
    assert.equal(saved.value.effective.source, "settings");
    assert.equal(saved.value.effective.url, "http://127.0.0.1:9");

    // 测试按钮：代理不可用时应返回失败而不是抛错，且标注为经代理。
    const tested = await json("/api/network/test", {});
    assert.equal(tested.status, 200);
    assert.equal(tested.value.ok, false);
    assert.equal(tested.value.mode, "proxy");
    assert.ok(tested.value.error);

    // 带认证信息的代理地址被拒绝（沿用模型连接的代理限制），整个响应都不出现凭据。
    const rejected = await json("/api/network", { revision: "rev-2", enabled: true, url: "http://fake-user:fake-pass@127.0.0.1:9", no_proxy: "" });
    assert.equal(rejected.status, 400);
    assert.match(String(rejected.value.error), /不可包含凭据/);
    assert.doesNotMatch(JSON.stringify(rejected.value), /fake-user|fake-pass/);
    // 原设置与生效配置保持不变。
    const afterReject = await json("/api/network");
    assert.equal(afterReject.value.revision, "rev-2");
    assert.equal(afterReject.value.settings.url, "127.0.0.1:9");
    assert.equal(afterReject.value.effective.url, "http://127.0.0.1:9");
    assert.doesNotMatch(JSON.stringify(afterReject.value), /fake-user|fake-pass/);

    // 测试按钮使用当前输入（可能尚未保存），并按目标地址实际路线回报。
    const originalFetch = globalThis.fetch;
    const seen: any[] = [];
    globalThis.fetch = (async (target: any, init: any) => {
      if (String(target).startsWith(base)) return originalFetch(target, init);
      seen.push({ target: String(target), dispatcher: init?.dispatcher });
      return new Response(null, { status: 200 });
    }) as typeof fetch;
    try {
      // NO_PROXY 命中 github.com：实际直连。
      const bypassed = await json("/api/network/test", { enabled: true, url: "http://127.0.0.1:9", no_proxy: "github.com" });
      assert.equal(bypassed.status, 200);
      assert.equal(bypassed.value.mode, "direct");
      assert.equal(bypassed.value.proxy, "");
      assert.equal(seen.at(-1).dispatcher, undefined);
      // 未命中：经代理。
      const proxied = await json("/api/network/test", { enabled: true, url: "http://127.0.0.1:9", no_proxy: "" });
      assert.equal(proxied.value.mode, "proxy");
      assert.equal(proxied.value.proxy, "http://127.0.0.1:9");
      assert.notEqual(seen.at(-1).dispatcher, undefined);
      // 候选关闭时按直连测试。
      const off = await json("/api/network/test", { enabled: false, url: "", no_proxy: "" });
      assert.equal(off.value.mode, "direct");
    } finally {
      globalThis.fetch = originalFetch;
    }

    // 商店目录由服务端转发：把上游 fetch 换成固定响应，浏览器端只连本机。
    const original = globalThis.fetch;
    globalThis.fetch = (async () => new Response(JSON.stringify({ official: [], community: [] }),
      { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;
    try {
      // 没带登录 Cookie 时接口 401——所以前端必须用同源凭据请求（credentials: same-origin）。
      const anonymous = await rawGet(port, "/api/market-catalog", "");
      assert.equal(anonymous.status, 401);
      const catalog = await rawGet(port, "/api/market-catalog", cookie);
      assert.equal(catalog.status, 200);
      assert.deepEqual(JSON.parse(catalog.body), { official: [], community: [] });
    } finally {
      globalThis.fetch = original;
    }
  } finally {
    await app.close();
    configureNetworkProxy(undefined, {});
  }
});

test("the settings panel renders the proxy switch, address fields and a connection test", async () => {
  const mod: any = await import(new URL("../core/ui/network-settings.js", import.meta.url).href);
  // 折叠态（含读取中）面板内容为空，只由视图层渲染标题卡。
  assert.equal(mod.networkSettingsContent({ networkSettings: undefined }), "");
  const data = {
    revision: "rev-1",
    settings: { enabled: true, url: "http://127.0.0.1:7890", no_proxy: "127.0.0.1" },
    effective: { enabled: true, source: "settings", url: "http://127.0.0.1:7890", noProxy: ["127.0.0.1"] },
  };
  // 默认折叠：面板内容为空，整块只剩标题栏（由视图层渲染），不出现任何按钮行。
  const collapsed = mod.networkSettingsContent({ networkSettings: { data } });
  assert.equal(collapsed, "");
  const html = mod.networkSettingsContent({
    networkSettings: {
      expanded: true,
      data,
      result: { ok: true, url: "https://github.com", status: 200, ms: 321, mode: "proxy" },
    },
  });
  assert.doesNotMatch(html, />出网代理</);
  assert.match(html, /id="network-proxy-enabled"[^>]*checked/);
  assert.match(html, /id="network-proxy-url"[^>]*value="http:\/\/127\.0\.0\.1:7890"/);
  assert.match(html, /id="network-proxy-no-proxy"/);
  assert.match(html, /data-proxy-save/);
  assert.match(html, /data-proxy-test/);
  // 展开态只保留操作说明，不再显示「当前：环境变量：…」这类状态文本。
  assert.doesNotMatch(html, /当前：/);
  assert.doesNotMatch(html, /环境变量：/);
  assert.match(html, /HTTP 200.*321 ms.*经代理/);
  assert.doesNotMatch(html, /data-proxy-toggle/);
  // 说明里写清影响范围包含未单独设置代理的模型请求。
  assert.match(html, /模型请求/);
  // 关闭态说明默认直连，且不读取环境变量里的代理。
  const off = mod.networkSettingsContent({ networkSettings: { expanded: true,
    data: { ...data, settings: { enabled: false, url: "", no_proxy: "" } } } });
  assert.match(off, /默认关闭/);
  assert.match(off, /不读取环境变量/);
  // 未保存的输入优先显示，测试或保存失败后不会被刷掉。
  const draft = mod.networkSettingsContent({ networkSettings: { expanded: true, data,
    draft: { enabled: true, url: "http://10.0.0.9:8080", no_proxy: "" } } });
  assert.match(draft, /id="network-proxy-url"[^>]*value="http:\/\/10\.0\.0\.9:8080"/);
  assert.doesNotMatch(draft, /id="network-proxy-url"[^>]*value="http:\/\/127\.0\.0\.1:7890"/);
  // 测试结果按目标实际路线显示，并标注「尚未保存」。
  const direct = mod.networkSettingsContent({ networkSettings: { expanded: true, data,
    draft: { enabled: true, url: "http://10.0.0.9:8080", no_proxy: "github.com" },
    result: { ok: true, url: "https://github.com", status: 200, ms: 12, mode: "direct", proxy: "" } } });
  assert.match(direct, /直连/);
  assert.match(direct, /按当前填写，尚未保存/);
  const proxied = mod.networkSettingsContent({ networkSettings: { expanded: true, data,
    result: { ok: true, url: "https://github.com", status: 200, ms: 12, mode: "proxy", proxy: "http://127.0.0.1:7890" } } });
  assert.match(proxied, /经代理 http:\/\/127\.0\.0\.1:7890/);
});
