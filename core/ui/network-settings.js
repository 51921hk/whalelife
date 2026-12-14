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

function summaryOf(data) {
  const effective = data.effective ?? { enabled: false, source: null, url: "" };
  if (!effective.enabled) return "未启用，全部直连";
  return (effective.source === "settings" ? "界面配置" : "环境变量") + "：" + effective.url;
}

export function networkSettingsContent(app) {
  const ui = app.networkSettings;
  if (!ui || ui.expanded !== true) return "";
  if (ui.error && !ui.data) return `<div class="pref-row"><div class="pref-info"><div class="pref-title">出网代理</div>
    <div class="pref-description">${e(ui.error)} <button type="button" class="btn link small" data-proxy-retry>重试</button></div></div></div>`;
  if (!ui.data) return `<div class="pref-row"><div class="pref-info"><div class="pref-title">出网代理</div><div class="pref-description">读取中…</div></div></div>`;
  const data = ui.data;
  const settings = data.settings ?? { enabled: false, url: "", no_proxy: "" };
  const busy = ui.saving || ui.testing;
  const result = ui.result
    ? (ui.result.ok
        ? `连接正常：${e(ui.result.url)} 返回 HTTP ${ui.result.status}，用时 ${ui.result.ms} ms（${ui.result.mode === "proxy" ? "经代理" : "直连"}）`
        : `连接失败：${e(ui.result.error || "未知错误")}，用时 ${ui.result.ms} ms（${ui.result.mode === "proxy" ? "经代理" : "直连"}）`)
    : "";
  return `<div class="pref-row"><div class="pref-info">
      <label class="pref-title" for="network-proxy-enabled">出网代理</label>
      <small class="pref-description" id="network-proxy-help">开启后，检查更新、插件商店与插件下载都经代理出网。当前：${e(summaryOf(data))}</small></div>
    <div class="pref-action"><input class="pref-toggle" id="network-proxy-enabled" type="checkbox" role="switch" aria-describedby="network-proxy-help"
      ${settings.enabled ? "checked" : ""} ${busy ? "disabled" : ""}></div></div>
  <div class="pref-detail pref-editor">
    <label class="pref-label" for="network-proxy-url">代理地址</label>
    <input class="pref-input" id="network-proxy-url" type="text" spellcheck="false" autocomplete="off"
      placeholder="http://127.0.0.1:7890" value="${e(settings.url)}" ${busy ? "disabled" : ""}>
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
    const enabled = panel.querySelector("#network-proxy-enabled")?.checked === true;
    const url = panel.querySelector("#network-proxy-url")?.value?.trim() ?? "";
    const noProxy = panel.querySelector("#network-proxy-no-proxy")?.value?.trim() ?? "";
    ui.saving = true;
    ui.result = undefined;
    paint(app);
    try {
      const saved = await api(endpoint, { revision: ui.data.revision, enabled, url, no_proxy: noProxy });
      ui.data = saved;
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
    ui.testing = true;
    ui.result = undefined;
    paint(app);
    try {
      ui.result = await api(testEndpoint, {});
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
