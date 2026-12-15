/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
// 控制台「网络代理」设置：默认关闭；开启后主干所有出网请求统一走代理。
// 整张卡片默认折叠，点标题栏即可展开，避免设置页出现多余的按钮行。
import { api, escapeHTML as e } from "./api.js";

const endpoint = "/api/network";
const testEndpoint = "/api/network/test";
const panelSelector = "[data-network-proxy]";

function savedSettings(data) {
  return data?.settings ?? { enabled: false, url: "", no_proxy: "" };
}
function sameSettings(a, b) {
  return a.enabled === b.enabled && a.url === b.url && a.no_proxy === b.no_proxy;
}
function readDraft(panel) {
  return {
    enabled: panel.querySelector("#network-proxy-enabled")?.checked === true,
    url: panel.querySelector("#network-proxy-url")?.value?.trim() ?? "",
    no_proxy: panel.querySelector("#network-proxy-no-proxy")?.value?.trim() ?? "",
  };
}
function routeText(result) {
  if (result.mode !== "proxy") return "直连";
  return "经代理" + (result.proxy ? " " + e(result.proxy) : "");
}

export function networkSettingsContent(app) {
  const ui = app.networkSettings;
  if (!ui || ui.expanded !== true) return "";
  if (ui.error && !ui.data) return `<div class="pref-row"><div class="pref-info">
    <div class="pref-description">${e(ui.error)} <button type="button" class="btn link small" data-proxy-retry>重试</button></div></div></div>`;
  if (!ui.data) return `<div class="pref-row"><div class="pref-info"><div class="pref-description">读取中…</div></div></div>`;
  const data = ui.data;
  const saved = savedSettings(data);
  // 未保存的编辑优先显示，避免保存失败或测试后把输入刷掉。
  const settings = ui.draft ?? saved;
  const unsaved = ui.draft ? !sameSettings(ui.draft, saved) : false;
  const busy = ui.saving || ui.testing;
  const help = settings.enabled
    ? "开启后，插件商店、检查更新、插件下载，以及未单独设置代理的模型请求都会经代理出网；地址留空则使用环境变量 HTTPS_PROXY / HTTP_PROXY。"
    : "默认关闭：主干出网保持直连，不读取环境变量里的代理。";
  const result = ui.result
    ? (ui.result.ok
        ? `连接正常：${e(ui.result.url)} 返回 HTTP ${ui.result.status}，用时 ${ui.result.ms} ms（${routeText(ui.result)}）${unsaved ? "（按当前填写，尚未保存）" : ""}`
        : `连接失败：${e(ui.result.error || "未知错误")}，用时 ${ui.result.ms} ms（${routeText(ui.result)}）${unsaved ? "（按当前填写，尚未保存）" : ""}`)
    : "";
  return `<div class="pref-row"><div class="pref-info">
      <small class="pref-description" id="network-proxy-help">${e(help)}</small></div>
    <div class="pref-action"><input class="pref-toggle" id="network-proxy-enabled" type="checkbox" role="switch" aria-label="出网代理" aria-describedby="network-proxy-help"
      ${settings.enabled ? "checked" : ""} ${busy ? "disabled" : ""}></div></div>
  <div class="pref-detail pref-editor">
    <label class="pref-label" for="network-proxy-url">代理地址</label>
    <input class="pref-input" id="network-proxy-url" type="text" spellcheck="false" autocomplete="off"
      placeholder="http://127.0.0.1:7890（留空使用环境变量）" value="${e(settings.url)}" ${busy ? "disabled" : ""}>
    <label class="pref-label" for="network-proxy-no-proxy">不走代理的地址</label>
    <input class="pref-input" id="network-proxy-no-proxy" type="text" spellcheck="false" autocomplete="off"
      placeholder="127.0.0.1,localhost" value="${e(settings.no_proxy)}" ${busy ? "disabled" : ""}>
    <div class="pref-inline-actions">
      <button type="button" class="btn small primary" data-proxy-save ${busy ? "disabled" : ""}>保存</button>
      <button type="button" class="btn small" data-proxy-test ${busy ? "disabled" : ""}>测试连接 github.com</button>
    </div>
    ${result ? `<div class="pref-description" data-proxy-result>${result}</div>` : ""}
    ${ui.error && ui.data ? `<div class="pref-description" data-proxy-error>${e(ui.error)}</div>` : ""}
  </div>`;
}

function sectionOf(panel) {
  return panel?.closest("section") ?? null;
}

function applyExpanded(app) {
  const panel = app.content.querySelector(panelSelector);
  const ui = app.networkSettings;
  if (!panel || !ui) return;
  const section = sectionOf(panel);
  const header = section?.querySelector(".panel-header");
  const body = panel.closest(".panel-body");
  const expanded = ui.expanded === true;
  if (header) header.setAttribute("aria-expanded", String(expanded));
  if (body) body.hidden = !expanded;
  if (section) section.classList.toggle("is-expanded", expanded);
}

async function load(app) {
  const ui = app.networkSettings;
  if (!ui || ui.reading || ui.saving) return;
  ui.reading = true;
  try {
    ui.data = await api(endpoint);
    ui.error = "";
  } catch (error) {
    if (error.status === 401) return app.requireLogin();
    ui.error = error.message;
  } finally {
    delete ui.reading;
  }
  paint(app);
}

function paint(app) {
  const panel = app.content.querySelector(panelSelector);
  if (!panel) return;
  panel.innerHTML = networkSettingsContent(app);
  bind(app);
  applyExpanded(app);
}

function bind(app) {
  const panel = app.content.querySelector(panelSelector);
  if (!panel) return;
  const ui = app.networkSettings;
  panel.querySelector("[data-proxy-retry]")?.addEventListener("click", () => load(app));
  panel.querySelector("[data-proxy-save]")?.addEventListener("click", async () => {
    if (ui.saving) return;
    const draft = readDraft(panel);
    ui.draft = draft;
    ui.saving = true;
    ui.result = undefined;
    paint(app);
    try {
      const saved = await api(endpoint, { revision: ui.data.revision, ...draft });
      ui.data = saved;
      delete ui.draft;
      ui.error = "";
      app.toast("网络代理设置已保存");
    } catch (error) {
      ui.error = error.message;
    } finally {
      delete ui.saving;
      paint(app);
    }
  });
  panel.querySelector("[data-proxy-test]")?.addEventListener("click", async () => {
    if (ui.testing) return;
    // 测试当前填写的设置（可能尚未保存），并在结果里标明。
    const draft = readDraft(panel);
    ui.draft = draft;
    ui.testing = true;
    ui.result = undefined;
    paint(app);
    try {
      ui.result = await api(testEndpoint, draft);
    } catch (error) {
      ui.error = error.message;
    } finally {
      delete ui.testing;
      paint(app);
    }
  });
}

export function bindNetworkSettings(app) {
  app.networkSettings ??= {};
  const panel = app.content.querySelector(panelSelector);
  const header = sectionOf(panel)?.querySelector(".panel-header");
  if (header && header.dataset.proxyBound !== "1") {
    header.dataset.proxyBound = "1";
    const toggle = () => {
      app.networkSettings.expanded = app.networkSettings.expanded !== true;
      paint(app);
    };
    header.addEventListener("click", toggle);
    header.addEventListener("keydown", event => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      toggle();
    });
  }
  return load(app);
}
