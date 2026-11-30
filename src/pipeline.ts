import { config } from "./config.ts";
import { solve as solveLocal } from "./solve.ts";
import type { Cdp } from "./cdp.ts";
import { record } from "./stats.ts";
import type { Action, Challenge } from "./types.ts";

/**
 * 解题流水线（全部本地，不接任何收费打码平台）：
 *   1) 本地 CV / 视觉模型尝试自动解；
 *   2) 解不出来 → 挂起成「待人工」，把题目留在面板/Telegram 上等你点；
 *   3) 失败题型进入冷却，避免把风控打上去。
 */

export type SolveContext = {
  cdp: Cdp;
  pageSession: string;
  pageTargetId: string;
};

export type SolveReport =
  | { status: "solved"; actions: Action[]; by: string; ms: number }
  | { status: "needs_human"; error?: string; cooldownMs?: number }
  | { status: "cooldown"; cooldownMs: number };

const cooldown = new Map<string, number>();

export function cooldownLeft(kind: string): number {
  return Math.max(0, (cooldown.get(kind) ?? 0) - Date.now());
}

function markFailure(kind: string): void {
  cooldown.set(kind, Date.now() + config.solveCooldownMs);
}

export async function solveAuto(challenge: Challenge, ctx: SolveContext): Promise<SolveReport> {
  const left = cooldownLeft(challenge.kind);
  if (left > 0) return { status: "cooldown", cooldownMs: left };
  if (!config.localSolve) return { status: "needs_human", error: "本地解题已关闭" };

  const started = Date.now();
  try {
    const actions = await solveLocal(challenge, { cdp: ctx.cdp, pageSession: ctx.pageSession });
    const ms = Date.now() - started;
    if (actions && actions.length) {
      record("local", challenge.kind, true);
      return { status: "solved", actions, by: "local", ms };
    }
    record("local", challenge.kind, false, "no-answer");
    markFailure(challenge.kind);
    return {
      status: "needs_human",
      error: "本地没解出来（模型给的答案为空），交给人工",
      cooldownMs: config.solveCooldownMs,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    record("local", challenge.kind, false, message);
    markFailure(challenge.kind);
    return { status: "needs_human", error: message, cooldownMs: config.solveCooldownMs };
  }
}
