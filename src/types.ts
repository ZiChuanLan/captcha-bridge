/**
 * 协议：验证码 → 归一化视图 → 归一化动作。
 *
 * 设计目标：把「验证码长什么样」和「怎么操作浏览器」解耦。
 * 所有坐标都是相对挑战截图左上角的归一化值（0–1），
 * 这样面板、AI、Telegram 都不需要理解 CSS 像素，服务端负责映射回真实坐标。
 */

export type Provider = "hcaptcha" | "geetest" | "tencent" | "turnstile" | "arkose" | "unknown";

/**
 * grid   九宫格图选（hCaptcha 主题型、部分 Arkose）
 * slider 拖动滑块（极验、部分腾讯）
 * order  按顺序点选（腾讯点选、文字顺序）
 * click  自由点击若干点（点图标、复选框）
 * rotate 旋转/拖拽类（Arkose 旋转、拼图）
 * text   输入文字
 */
export type ChallengeKind = "grid" | "slider" | "order" | "click" | "drag" | "rotate" | "text" | "unknown";

/** 归一化矩形（0–1，相对挑战截图） */
export type NormRect = { x: number; y: number; w: number; h: number };

export type Challenge = {
  id: string;
  provider: Provider;
  kind: ChallengeKind;
  prompt: string;
  /** 挑战截图（data URL） */
  image: string;
  /** 截图区域在 iframe 内的像素尺寸，仅用于前端显示比例 */
  size: { w: number; h: number };
  /** 九宫格（grid）每一格的归一化矩形，按阅读顺序 0..8 */
  cells?: NormRect[];
  /** 滑块（slider）：轨道与滑块的归一化矩形 */
  /** 滑块：轨道、滑块，以及 CV 算出的缺口归一化横坐标（gap）与置信度 */
  slider?: { track: NormRect; knob: NormRect; gap?: number; gapConfidence?: number };
  /** 需要点几下（order/click）时的建议次数，仅供前端提示 */
  expected?: number;
  /** 前端给的额外提示（例如「按顺序点出 4 个字」） */
  hint?: string;
  createdAt: number;
};

export type Action =
  | { type: "click"; x: number; y: number }
  | { type: "drag"; path: { x: number; y: number }[]; durationMs?: number }
  | { type: "type"; text: string }
  /** 点「验证 / 提交 / 确认」这类按钮（选择器按 provider 兜底） */
  | { type: "submit" }
  | { type: "refresh" };

/** 面板提交的东西：动作序列 + 可选的回放后等待时间 */
export type AnswerPayload = {
  actions: Action[];
  waitMs?: number;
};

export const PROVIDER_MATCHERS: { provider: Provider; pattern: RegExp }[] = [
  { provider: "hcaptcha", pattern: /hcaptcha\.com/i },
  { provider: "geetest", pattern: /(geetest|gtimg|geevisit)/i },
  { provider: "tencent", pattern: /(captcha\.qq\.com|turing\.captcha)/i },
  { provider: "turnstile", pattern: /challenges\.cloudflare\.com/i },
  { provider: "arkose", pattern: /arkoselabs\.com/i },
];

export function providerOf(url: string): Provider {
  for (const m of PROVIDER_MATCHERS) if (m.pattern.test(url)) return m.provider;
  return "unknown";
}
