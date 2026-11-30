import { config } from "./config.ts";
import type { Challenge } from "./types.ts";

/**
 * 人工兜底：自动解不出来时，把题目挂起并推给你。
 *  - 面板里直接点（一直都有）
 *  - Telegram 推送：文字 + 挑战截图 + 剩余秒数（配了 token/chat 才生效）
 *  - 超时（默认 90 秒，hCaptcha 题目的寿命）自动作废，并提示「换一题」
 */

export type PendingTask = {
  id: string;
  kind: string;
  prompt: string;
  image: string;
  createdAt: number;
  expiresAt: number;
  notified: boolean;
  reason?: string;
};

const pending = new Map<string, PendingTask>();

export function telegramEnabled(): boolean {
  return Boolean(config.telegramBotToken && config.telegramChatId);
}

/** 发一条文字（可选带图）到 Telegram；没配置就返回 skipped，不算失败 */
export async function notifyTelegram(text: string, imageDataUrl?: string): Promise<"sent" | "skipped" | "failed"> {
  if (!telegramEnabled()) return "skipped";
  const base = config.telegramApiBase.replace(/\/+$/, "");
  const token = config.telegramBotToken;
  try {
    if (imageDataUrl) {
      const match = imageDataUrl.match(/^data:(image\/[a-z]+);base64,(.+)$/);
      if (match) {
        const [, mime, b64] = match as [string, string, string];
        const form = new FormData();
        form.set("chat_id", config.telegramChatId);
        form.set("caption", text.slice(0, 1000));
        form.set("photo", new Blob([Buffer.from(b64, "base64")], { type: mime }), "challenge.jpg");
        const res = await fetch(`${base}/bot${token}/sendPhoto`, {
          method: "POST",
          body: form,
          signal: AbortSignal.timeout(20_000),
        });
        if (res.ok) return "sent";
      }
    }
    const res = await fetch(`${base}/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: config.telegramChatId, text: text.slice(0, 3800), disable_web_page_preview: true }),
      signal: AbortSignal.timeout(20_000),
    });
    return res.ok ? "sent" : "failed";
  } catch {
    return "failed";
  }
}

/** 把题目挂起成「待人工」，并推送提醒 */
export async function raiseHuman(challenge: Challenge, reason?: string, panelUrl?: string): Promise<PendingTask> {
  const task: PendingTask = {
    id: challenge.id,
    kind: challenge.kind,
    prompt: challenge.prompt,
    image: challenge.image,
    createdAt: Date.now(),
    expiresAt: Date.now() + config.humanTimeoutMs,
    notified: false,
    reason,
  };
  pending.set(task.id, task);
  const seconds = Math.round(config.humanTimeoutMs / 1000);
  const text =
    `🔓 需要你点一下（${challenge.kind}，${seconds} 秒内有效）\n` +
    (challenge.prompt ? `提示：${challenge.prompt}\n` : "") +
    (reason ? `原因：${reason}\n` : "") +
    (panelUrl ? `打开：${panelUrl}` : "");
  const sent = await notifyTelegram(text, challenge.image);
  task.notified = sent === "sent";
  console.log(`[human] 挂起 ${challenge.kind} 题（${seconds}s），telegram=${sent}`);
  return task;
}

/** 只看有没有，不做过期判断（用于提交后判断「刚才是不是人工在处理」） */
export function peekPending(id: string): PendingTask | null {
  return pending.get(id) ?? null;
}

export function getPending(id: string): PendingTask | null {
  const task = pending.get(id);
  if (!task) return null;
  if (Date.now() > task.expiresAt) {
    pending.delete(id);
    return null;
  }
  return task;
}

export function listPending(): PendingTask[] {
  const now = Date.now();
  for (const [id, task] of pending) if (now > task.expiresAt) pending.delete(id);
  return [...pending.values()];
}

export function clearPending(id: string): void {
  pending.delete(id);
}

export type PendingSummary = {
  id: string;
  kind: string;
  prompt: string;
  secondsLeft: number;
  image: string;
  reason?: string;
};

/** 面板要的东西：题目图 + 提示语 + 剩余秒数，一张卡直接点 */
export function pendingSummary(): PendingSummary[] {
  return listPending().map((t) => ({
    id: t.id,
    kind: t.kind,
    prompt: t.prompt,
    secondsLeft: Math.max(0, Math.round((t.expiresAt - Date.now()) / 1000)),
    image: t.image,
    ...(t.reason ? { reason: t.reason } : {}),
  }));
}
