import { existsSync } from "node:fs";
import { resolve } from "node:path";

for (const file of [".env"]) {
  const p = resolve(process.cwd(), file);
  if (existsSync(p)) {
    try {
      process.loadEnvFile(p);
    } catch {
      /* 忽略损坏的 env */
    }
  }
}

const str = (key: string, fallback = "") => (process.env[key] ?? fallback).trim();
const num = (key: string, fallback: number) => {
  const raw = Number(str(key));
  return Number.isFinite(raw) && raw > 0 ? raw : fallback;
};
const bool = (key: string, fallback: boolean) => {
  const raw = str(key).toLowerCase();
  if (!raw) return fallback;
  return raw === "1" || raw === "true" || raw === "yes" || raw === "on";
};

export const config = {
  port: num("PORT", 8795),
  host: str("HOST", "127.0.0.1"),
  adminToken: str("ADMIN_TOKEN"),
  /** 状态目录（stats.json 等） */
  dataDir: str("DATA_DIR", "./data"),
  /** 被操作的 Chrome 的 CDP 地址 */
  cdpBase: str("CDP_BASE", "http://127.0.0.1:9222").replace(/\/+$/, ""),
  /** 视觉模型：任意 OpenAI 兼容接口 */
  aiBaseUrl: str("AI_BASE_URL").replace(/\/+$/, ""),
  aiApiKey: str("AI_API_KEY"),
  aiModel: str("AI_MODEL"),
  aiTimeoutMs: num("AI_TIMEOUT_MS", 45_000),
  /** OCR 通道：不填就复用上面的 AI_*（模型给 bbox，比给点准） */
  ocrBaseUrl: str("OCR_BASE_URL").replace(/\/+$/, ""),
  ocrApiKey: str("OCR_API_KEY"),
  ocrModel: str("OCR_MODEL"),
  /** 一次挑战最多让 AI 自解几轮 */
  aiMaxRounds: num("AI_MAX_ROUNDS", 2),
  /** 挑战截图最大宽度：hCaptcha 520 就够，太大会拖慢手机 */
  maxShotWidth: num("MAX_SHOT_WIDTH", 640),
  /** 本地解题（CV + 视觉模型）总开关 */
  localSolve: bool("LOCAL_SOLVE", true),
  /** 人工兜底：题目挂起多久算过期（hCaptcha 约 60–90 秒） */
  humanTimeoutMs: num("HUMAN_TIMEOUT_MS", 90_000),
  /** 人工兜底提醒：Telegram（可选） */
  telegramBotToken: str("TELEGRAM_BOT_TOKEN"),
  telegramChatId: str("TELEGRAM_CHAT_ID"),
  telegramApiBase: str("TELEGRAM_API_BASE", "https://api.telegram.org"),
  /** 某题型解题失败后冷却多久（风控吃频率，实测静置 2 小时能放干净） */
  solveCooldownMs: num("SOLVE_COOLDOWN_MS", 600_000),
} as const;

export const aiEnabled = Boolean(config.aiBaseUrl && config.aiApiKey && config.aiModel);
