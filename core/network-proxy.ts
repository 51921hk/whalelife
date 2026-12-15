/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
// 主干出网代理：默认关闭。开启后，本模块把代理分发器挂到所有 fetch 上；
// 关闭时行为与改动前完全一致。界面配置优先，未配置时回落到环境变量。
import { isIP } from "node:net";
import { ProxyAgent } from "undici";

export interface NetworkProxySettings { enabled?: unknown; url?: unknown; no_proxy?: unknown }
export interface ProxySummary { enabled: boolean; source: "settings" | "env" | null; url: string; noProxy: string[] }
export interface NetworkProxyTest { ok: boolean; url: string; status?: number; ms: number; mode: "proxy" | "direct"; proxy: string; error?: string }

let agent: ProxyAgent | undefined;
let state: { url: string; source: "settings" | "env"; noProxy: string[] } | undefined;

const maxURLLength = 512;
const scheme = /^[a-z][a-z0-9+.-]*:\/\//i;
const isLoopback = (host: string) => host === "localhost" || host === "::1" || (isIP(host) === 4 && host.startsWith("127."));

/** 展示用：带认证信息的代理地址隐去用户名与密码，避免写进日志或接口返回。 */
export function redactProxyURL(value: string): string {
  if (!value) return "";
  try {
    const parsed = new URL(value);
    if (!parsed.username && !parsed.password) return value;
    return parsed.protocol + "//***@" + parsed.host;
  } catch {
    return "";
  }
}

/** 规范化代理地址：允许省略协议；只接受 undici 能隧道的 HTTP 代理。 */
export function normalizeProxyURL(value: unknown): string {
  if (typeof value !== "string") return "";
  let text = value.trim();
  if (!text || text.length > maxURLLength) return "";
  if (!scheme.test(text)) text = "http://" + text;
  let parsed: URL;
  try { parsed = new URL(text); } catch { return ""; }
  if (parsed.protocol !== "http:" || !parsed.hostname || parsed.search || parsed.hash) return "";
  if (parsed.pathname !== "" && parsed.pathname !== "/") return "";
  const credentials = parsed.username ? parsed.username + (parsed.password ? ":" + parsed.password : "") + "@" : "";
  return parsed.protocol + "//" + credentials + parsed.host;
}

export function parseNoProxy(value: unknown): string[] {
  if (typeof value !== "string") return [];
  return value.split(",").map(item => item.trim().toLowerCase()).filter(item => item && item.length <= 255);
}

/** NO_PROXY 规则：*、精确主机、.后缀 或 *.后缀，可选 :端口；回环地址始终直连。 */
export function bypassProxy(hostname: string, port: string, rules: readonly string[]) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (isLoopback(host)) return true;
  return rules.some(rule => {
    if (rule === "*") return true;
    let pattern = rule, rulePort = "";
    const bracketed = /^\[([^\]]+)\](?::(\d+))?$/.exec(rule);
    if (bracketed) { pattern = bracketed[1]; rulePort = bracketed[2] ?? ""; }
    else {
      const colon = rule.lastIndexOf(":");
      if (colon > 0 && rule.indexOf(":") === colon && /^\d+$/.test(rule.slice(colon + 1))) {
        pattern = rule.slice(0, colon); rulePort = rule.slice(colon + 1);
      }
    }
    if (rulePort && rulePort !== port) return false;
    pattern = pattern.replace(/^\*?\./, "");
    if (!pattern) return false;
    return host === pattern || host.endsWith("." + pattern);
  });
}

const envURL = (env: NodeJS.ProcessEnv) => normalizeProxyURL(env.HTTPS_PROXY ?? env.https_proxy ?? env.HTTP_PROXY ?? env.http_proxy);
const envNoProxy = (env: NodeJS.ProcessEnv) => env.NO_PROXY ?? env.no_proxy;

interface ProxyPlan { state?: { url: string; source: "settings" | "env"; noProxy: string[] }; agent?: ProxyAgent }

/** 先造候选代理但不切换：创建失败会抛出，当前状态和连接不受影响。 */
function planNetworkProxy(settings: NetworkProxySettings | undefined, env: NodeJS.ProcessEnv): ProxyPlan {
  const configured = settings?.enabled === true ? normalizeProxyURL(settings.url) : "";
  const source = configured ? "settings" : "env";
  const chosen = configured || envURL(env);
  const noProxy = parseNoProxy(configured ? settings?.no_proxy : envNoProxy(env));
  if (!chosen) return {};
  return { state: { url: chosen, source, noProxy }, agent: new ProxyAgent({ uri: chosen, proxyTunnel: true }) };
}

/** 试建代理并立即释放；保存设置前调用，创建失败直接抛出。 */
export function validateNetworkProxy(settings: NetworkProxySettings | undefined, env: NodeJS.ProcessEnv = process.env): void {
  planNetworkProxy(settings, env).agent?.destroy().catch(() => {});
}

/** 应用代理设置并重建分发器；只有新代理创建成功才替换旧连接，失败时保留原设置。 */
export function configureNetworkProxy(settings: NetworkProxySettings | undefined, env: NodeJS.ProcessEnv = process.env): ProxySummary {
  const next = planNetworkProxy(settings, env);
  const previous = agent;
  agent = next.agent;
  state = next.state;
  previous?.destroy().catch(() => {});
  return summary();
}

export function summary(): ProxySummary {
  return state
    ? { enabled: true, source: state.source, url: redactProxyURL(state.url), noProxy: [...state.noProxy] }
    : { enabled: false, source: null, url: "", noProxy: [] };
}

export function dispatcherFor(input: string | URL) {
  if (!state || !agent) return;
  const url = typeof input === "string" ? new URL(input) : input;
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  return bypassProxy(url.hostname, port, state.noProxy) ? undefined : agent;
}

export type NetworkFetch = (input: string | URL, init?: RequestInit) => Promise<Response>;

/** 所有主干出网请求的统一入口：开启代理时附带分发器，否则与直接 fetch 等价。 */
export async function networkFetch(input: string | URL, init: RequestInit = {}) {
  const dispatcher = dispatcherFor(input);
  return dispatcher ? fetch(input, { ...init, dispatcher } as RequestInit) : fetch(input, init);
}

/** 连接测试：默认只测 github.com，返回状态码与耗时。 */
export async function testProxyConnection(target = "https://github.com", timeoutMs = 15_000): Promise<NetworkProxyTest> {
  const started = performance.now();
  const mode = state ? "proxy" : "direct";
  const proxy = redactProxyURL(state?.url ?? "");
  const elapsed = () => Math.round(performance.now() - started);
  try {
    const response = await networkFetch(target, { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
    await response.body?.cancel();
    return { ok: response.status > 0 && response.status < 500, url: target, status: response.status, ms: elapsed(), mode, proxy };
  } catch (error: any) {
    const message = error?.name === "TimeoutError" ? "连接超时" : String(error?.message ?? error).slice(0, 200);
    return { ok: false, url: target, ms: elapsed(), mode, proxy, error: message };
  }
}
