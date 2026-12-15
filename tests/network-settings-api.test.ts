/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { temporaryDirectory } from "./temporary-directory.ts";
import { boot } from "../core/index.ts";
import { Logger } from "../core/logger.ts";
import { startWeb } from "../core/web.ts";
import { configureNetworkProxy, dispatcherFor } from "../core/network-proxy.ts";
import { configureDownloadSources, downloadCandidates } from "../core/download-sources.ts";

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

    // 密码含无效百分号编码：地址能解析但建不出 ProxyAgent，必须 400 且原设置不变。
    const rejected = await json("/api/network", { revision: "rev-2", enabled: true, url: "http://fake-user:pw%zz@127.0.0.1:9", no_proxy: "" });
    assert.equal(rejected.status, 400);
    assert.doesNotMatch(JSON.stringify(rejected.value), /fake-user|pw%zz/);
    const afterReject = await json("/api/network");
    assert.equal(afterReject.value.revision, "rev-2");
    assert.equal(afterReject.value.settings.url, "127.0.0.1:9");
    assert.equal(afterReject.value.effective.url, "http://127.0.0.1:9");

    // 带认证信息的地址可以保存，但生效摘要与测试结果都不回显凭据。
    const credentialed = await json("/api/network", { revision: "rev-2", enabled: true, url: "http://fake-user:fake-pass@127.0.0.1:9", no_proxy: "" });
    assert.equal(credentialed.status, 200);
    assert.doesNotMatch(JSON.stringify(credentialed.value), /fake-user|fake-pass/);
    assert.equal(credentialed.value.effective.url, "http://***@127.0.0.1:9");
    const testedCredentialed = await json("/api/network/test", {});
    assert.doesNotMatch(JSON.stringify(testedCredentialed.value), /fake-user|fake-pass/);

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
    configureDownloadSources({ download_mode: "github" });
  }
});

test("下载源独立保存并即时生效，兼容旧代理设置，错误或过期提交不改动当前配置", async t => {
  const root = await temporaryDirectory("whale-download-settings-");
  const file = join(root, "config/config.json");
  const release = new URL("https://github.com/author/sample/releases/download/v1.0.0/sample.wlpkg.gz");
  const candidates = () => downloadCandidates(release).map(url => url.href);
  const proxy = "http://fake-user:fake-pass@127.0.0.1:9";
  let app: any;
  t.after(async () => {
    await app?.close();
    configureNetworkProxy(undefined, {});
    configureDownloadSources({ download_mode: "github" });
  });
  await mkdir(join(root, "config"));
  await writeFile(file, JSON.stringify({
    web: { host: "127.0.0.1", port: 0, open_browser_on_start: false }, log: { level: "error" },
    providers: [{ id: "test", base_url: "https://unused.invalid/v1", api_key: "" }],
    models: [{ id: "chat", name: "Test", provider: "test", model: "test", type: "chat", enabled: true, context_window: 32000 }],
    model_bindings: { chat: "chat" }, memory: { root: "memory" },
    personas: { test: { name: "Test", file: "memory/test.md", permission: "off" } },
    channels: { web: { persona: "test", permission: "off" } },
    network: { enabled: false, url: proxy, no_proxy: ".example.net", other: "kept" },
  }));
  app = await boot(root);
  const base = "http://127.0.0.1:" + app.web.server.address().port;
  const login = await fetch(base + "/api/login", { method: "POST", body: "{}" });
  const cookie = login.headers.get("set-cookie")!.split(";")[0];
  const network = async (body?: unknown, status = 200) => {
    const response = await fetch(base + "/api/network", {
      method: body ? "POST" : "GET", headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const result = await response.json();
    assert.equal(response.status, status);
    assert.doesNotMatch(JSON.stringify(result), /fake-user|fake-pass/);
    return result;
  };
  const first = await network();
  assert.equal(first.settings.download_mode, "multi");
  assert.equal(first.settings.enabled, false);
  assert.equal(first.settings.url, "http://***@127.0.0.1:9");
  const defaults = ["https://gh-proxy.org/" + release.href, "https://ghfast.top/" + release.href, release.href];
  assert.deepEqual(candidates(), defaults);
  const legacy = await network({ revision: first.revision, download_mode: "auto" });
  assert.deepEqual(candidates(), [release.href, defaults[0]]);
  const multi = await network({ revision: legacy.revision, download_mode: "multi" });
  assert.deepEqual(candidates(), defaults);
  const mode = await network({ revision: multi.revision, download_mode: "mirror" });
  assert.equal(mode.settings.enabled, false);
  assert.equal(candidates()[1], release.href);
  const enabled = await network({ revision: mode.revision, enabled: true, url: first.settings.url, no_proxy: ".example.net" });
  assert.equal(enabled.settings.download_mode, "mirror");
  const dispatcher = dispatcherFor(release);
  assert.ok(dispatcher);
  const custom = await network({ revision: enabled.revision, download_mode: "custom", mirror_url: "https://mirror.example.com/{url}" });
  assert.equal(dispatcherFor(release), dispatcher);
  assert.deepEqual(candidates(), ["https://mirror.example.com/" + release.href, release.href]);
  const stored = JSON.parse(await readFile(file, "utf8")).network;
  assert.deepEqual(stored, { enabled: true, url: proxy, no_proxy: ".example.net", other: "kept",
    download_mode: "custom", mirror_url: "https://mirror.example.com/{url}" });
  await network({ revision: first.revision, download_mode: "auto" }, 409);
  for (const input of [{ download_mode: "unknown" }, { mirror_url: "" }, { mirror_url: "http://mirror.example.com" },
    { mirror_url: "https://fake-user:fake-pass@mirror.example.com" }])
    await network({ revision: custom.revision, enabled: false, ...input }, 400);
  assert.equal((await network()).revision, custom.revision);
  assert.equal(dispatcherFor(release), dispatcher);
  assert.equal(candidates()[0], "https://mirror.example.com/" + release.href);
  const github = await network({ revision: custom.revision, download_mode: "github" });
  assert.deepEqual(candidates(), [release.href]);
  assert.equal(github.settings.mirror_url, stored.mirror_url);
  await network({ revision: github.revision, download_mode: "custom", mirror_url: "https://mirror.example.com/files/" });
  await app.close();
  configureDownloadSources({ download_mode: "auto" });
  app = await boot(root);
  assert.deepEqual(candidates(), ["https://mirror.example.com/files" + release.pathname, release.href]);
  await app.close();
  const disk = JSON.parse(await readFile(file, "utf8"));
  const before = disk.network;
  disk.network = { download_mode: "auto" };
  await writeFile(file, JSON.stringify(disk));
  app = await boot(root);
  assert.deepEqual(candidates(), [release.href, defaults[0]]);
  const snapshot = app.modelConfig.networkSettings();
  await app.modelConfig.setNetworkSettings(snapshot.revision, snapshot.settings);
  assert.equal(JSON.parse(await readFile(file, "utf8")).network.download_mode, "auto");
  await app.close();
  disk.network = before;
  disk.network.mirror_url = "https://fake-user:fake-pass@mirror.example.com";
  await writeFile(file, JSON.stringify(disk));
  app = await boot(root);
  assert.deepEqual(candidates(), [release.href]);
  assert.equal(app.modelConfig.networkSettings().settings.mirror_url, "");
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
  assert.match(html, /<option value="multi" selected/);
  assert.match(html, /gh-proxy\.org.*ghfast\.top.*GitHub/);
  assert.match(html, /<option value="auto">GitHub 优先/);
  assert.match(html, /<option value="github"/);
  assert.match(html, /<option value="mirror"/);
  assert.match(html, /id="network-mirror-url"[^>]*hidden/);
  const custom = mod.networkSettingsContent({ networkSettings: {
    expanded: true, data: { settings: { enabled: false, download_mode: "custom", mirror_url: "https://mirror.example.com/{url}" } },
  } });
  assert.match(custom, /<option value="custom" selected/);
  assert.doesNotMatch(custom, /ghfast\.top/);
  assert.doesNotMatch(custom, /id="network-download-mode"[^>]*disabled/);
  assert.match(custom, /id="network-mirror-url"[^>]*value="https:\/\/mirror.example.com\/\{url\}"/);
  assert.doesNotMatch(custom, /id="network-mirror-url"[^>]*(?:hidden|disabled)/);
  assert.match(custom, /公开下载路径.*摘要校验.*模型请求和凭据/);
  assert.match(html, /data-proxy-save/);
  assert.match(html, /data-proxy-test/);
  // 展开态只保留操作说明，不再显示「当前：环境变量：…」这类状态文本。
  assert.doesNotMatch(html, /当前：/);
  assert.doesNotMatch(html, /环境变量：/);
  assert.match(html, /HTTP 200.*321 ms.*经代理/);
  assert.doesNotMatch(html, /data-proxy-toggle/);
});
