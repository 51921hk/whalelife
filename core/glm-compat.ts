/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { clock, exchangeGap, timeContext, timestamp } from "./time.ts";
import { originOf, speakerText } from "./provenance.ts";

type GLMConnection = { protocol?: string; base_url?: string; model?: string };

/** The mainland standard API only. Relays and Coding Plan retain their own settings. */
function standardEndpoint(provider?: GLMConnection): boolean {
  if (!provider?.base_url || (provider.protocol ?? "openai-compatible") !== "openai-compatible") return false;
  try {
    const url = new URL(provider.base_url);
    return url.href === "https://open.bigmodel.cn/api/paas/v4" || url.href === "https://open.bigmodel.cn/api/paas/v4/";
  } catch { return false; }
}

export function isOfficialGLM(provider?: GLMConnection): boolean {
  return typeof provider?.model === "string" && /^glm-\S+$/i.test(provider.model) && standardEndpoint(provider);
}

export function isGLM53Flash(provider?: GLMConnection) {
  return isOfficialGLM(provider) && provider?.model?.toLowerCase() === "glm-5.3-flash";
}

/**
 * Reconstruct only from the current, already filtered transcript. Replaying the
 * last request would leak old recalls, hidden turns, tool payloads or reasoning.
 * Ordinary user messages keep their original role and body across turns.
 */
export function glmChatHistory(rows: any[], zone: string, origin: any, received: string) {
  const start = timestamp(received);
  if (start === null) return;
  const history: { role: string; content: string }[] = [];
  let source = "", day = "", minute = "", last: number | null = null;
  function marker(at: number, location: string, from: string, user: boolean) {
    const time = clock(location, at);
    const date = time.local.slice(0, 10) + " " + time.weekday + " " + time.timezone + " " + time.offset;
    const hhmm = time.local.slice(11);
    const label = [
      ...(from !== source ? ["来源 " + from] : []),
      ...(date !== day ? [date] : []),
      ...(user || hhmm !== minute || date !== day || from !== source ? [hhmm] : []),
      ...(user ? ["距上次" + exchangeGap(last, at)] : []),
    ];
    source = from;
    day = date;
    minute = hhmm;
    last = at;
    return label.length ? "【" + label.join("；") + "】" : "";
  }
  for (const row of rows) {
    const at = timestamp(row.ts);
    // Old, undated and cross-zone records keep the full original representation.
    if (at === null || row.timezone !== zone || !["user", "assistant"].includes(row.role)) return;
    const from = originOf(row);
    const { action: _, ...where } = from ?? {};
    const user = row.role === "user";
    const label = marker(at, zone, from ? JSON.stringify(where) : "未记录", user);
    if (user) history.push({ role: "user", content: label });
    history.push({ role: row.role, content: user ? speakerText(row.speaker, row.content) :
      (label ? label + "\n" : "") + row.content });
  }
  const prior = rows.at(-1);
  const atReceipt = timeContext(zone, received, prior ? [{type: "message", role: prior.role, ts: prior.ts}] : [], start);
  const current = marker(start, zone, JSON.stringify(originOf({origin})), true);
  return { history, current, atReceipt };
}

// https://docs.bigmodel.cn/cn/guide/models/vlm/glm-5.3-flash
// Sessions already return each tool call's original reasoning within this turn.
// Keep caller overrides, plugin requests and other models untouched.
export function glmToolProvider<T extends GLMConnection & { parameters?: Record<string, unknown>; reasoning_compatibility?: unknown }>(provider: T) {
  if (!isGLM53Flash(provider) || provider.reasoning_compatibility)
    return provider;
  const thinking = provider.parameters?.thinking;
  if (thinking !== undefined && (!thinking || typeof thinking !== "object" ||
    !("type" in thinking) || thinking.type !== "enabled" || "clear_thinking" in thinking)) return provider;
  return { ...provider, parameters: { ...provider.parameters,
    thinking: { ...thinking, type: "enabled", clear_thinking: false } } };
}

// https://docs.bigmodel.cn/cn/api/api-code
// Do not turn every 429 into a quota error or forward arbitrary provider text.
export function glmRateLimitReason(provider: GLMConnection, body: unknown) {
  if (!standardEndpoint(provider)) return;
  const code = (body as { error?: { code?: unknown } } | null)?.error?.code;
  if (code === "1305" || code === 1305) return "智谱当前模型访问量过大，请稍后重试（1305）。";
  if (code === "1302" || code === 1302) return "智谱账号已达到速率限制，请降低请求频率（1302）。";
  if (code === "1308" || code === 1308) return "智谱账号已达到使用上限，请在开放平台查看额度和重置时间（1308）。";
}
