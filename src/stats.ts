import { config } from "./config.ts";

/** 运营统计：每个 provider × 题型 的成功率，用来动态排序（打码平台按次收费，别乱试） */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export type StatRow = { attempts: number; success: number; fail: number; lastError?: string; lastAt?: string };
export type StatTable = Record<string, Record<string, StatRow>>;

const FILE = join(resolve(config.dataDir || "./data"), "stats.json");

export function loadStats(): StatTable {
  if (!existsSync(FILE)) return {};
  try {
    return JSON.parse(readFileSync(FILE, "utf8")) as StatTable;
  } catch {
    return {};
  }
}

export function record(provider: string, kind: string, ok: boolean, error?: string): void {
  const table = loadStats();
  const byKind = (table[provider] ??= {});
  const row = (byKind[kind] ??= { attempts: 0, success: 0, fail: 0 });
  row.attempts += 1;
  if (ok) row.success += 1;
  else row.fail += 1;
  row.lastAt = new Date().toISOString();
  if (error) row.lastError = error.slice(0, 200);
  try {
    writeFileSync(FILE, JSON.stringify(table, null, 2));
  } catch {
    /* 统计写不进去不影响解题 */
  }
}

/** 拉普拉斯平滑后的成功率；没数据时给 0.5，避免一上来就打死某个 provider */
export function scoreOf(provider: string, kind: string): number {
  const row = loadStats()[provider]?.[kind];
  if (!row || row.attempts === 0) return 0.5;
  return (row.success + 1) / (row.attempts + 2);
}

/** 按题型排序：成功率高的在前，同分保持原始顺序 */
export function rankProviders<T extends { id: string }>(providers: T[], kind: string): T[] {
  return [...providers]
    .map((p, i) => ({ p, i, s: scoreOf(p.id, kind) }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((x) => x.p);
}
