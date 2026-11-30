import { config } from "./config.ts";
import type { Action, NormRect } from "./types.ts";

export type CdpTarget = { id: string; targetId?: string; type: string; url: string; webSocketDebuggerUrl?: string };
export type Region = { x: number; y: number; w: number; h: number; scrollX: number; scrollY: number };

async function browserWs(): Promise<string> {
  const res = await fetch(`${config.cdpBase}/json/version`, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error("CDP 不可用：HTTP " + res.status);
  const json = (await res.json()) as { webSocketDebuggerUrl?: string };
  if (!json.webSocketDebuggerUrl) throw new Error("CDP 没有返回 browser websocket 地址");
  return json.webSocketDebuggerUrl;
}

export async function cdpList(): Promise<(CdpTarget & { webSocketDebuggerUrl: string })[]> {
  const res = await fetch(`${config.cdpBase}/json/list`, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error("CDP 不可用：HTTP " + res.status);
  return (await res.json()) as (CdpTarget & { webSocketDebuggerUrl: string })[];
}

export async function cdpVersion(): Promise<{ Browser?: string } | null> {
  try {
    const res = await fetch(`${config.cdpBase}/json/version`, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return null;
    return (await res.json()) as { Browser?: string };
  } catch {
    return null;
  }
}

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout };

/**
 * 必须连 **browser** 级的 websocket（/json/version 给的那个）。
 * 连页面自己的 ws 时 Target.getTargets 看不到跨域 iframe（OOPIF），
 * 而验证码恰好都在跨域 iframe 里。
 */
export class Cdp {
  private ws: WebSocket;
  private seq = 0;
  private pending = new Map<number, Pending>();
  private listeners = new Map<string, ((params: Record<string, unknown>) => void)[]>();

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener("message", (ev) => {
      let msg: { id?: number; method?: string; params?: unknown; result?: unknown; error?: { message?: string } };
      try {
        msg = JSON.parse(String((ev as MessageEvent).data)) as typeof msg;
      } catch {
        return;
      }
      if (typeof msg.id !== "number") {
        if (msg.method) {
          for (const fn of this.listeners.get(msg.method) ?? []) fn((msg.params ?? {}) as Record<string, unknown>);
        }
        return;
      }
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new Error("CDP error: " + (msg.error.message ?? "unknown")));
      else p.resolve(msg.result);
    });
  }

  static async connect(): Promise<Cdp> {
    const ws = new WebSocket(await browserWs());
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("CDP websocket 连接超时")), 10_000);
      ws.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
      ws.addEventListener("error", () => { clearTimeout(timer); reject(new Error("CDP websocket 连接失败")); }, { once: true });
    });
    return new Cdp(ws);
  }

  send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}, sessionId?: string, timeoutMs = 30_000): Promise<T> {
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error("CDP 超时：" + method)); }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      this.ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
    });
  }

  /** 挂到一个 target（页面或 iframe）上，返回 flat sessionId */
  async attach(targetId: string): Promise<string> {
    const r = await this.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
    return r.sessionId;
  }

  /** 订阅 CDP 事件（Target.attachedToTarget 这类），返回取消函数 */
  on(method: string, handler: (params: Record<string, unknown>) => void): () => void {
    const list = this.listeners.get(method) ?? [];
    list.push(handler);
    this.listeners.set(method, list);
    return () => {
      const next = (this.listeners.get(method) ?? []).filter((fn) => fn !== handler);
      this.listeners.set(method, next);
    };
  }

  async evaluate<T = unknown>(expression: string, sessionId?: string, contextId?: number): Promise<T | undefined> {
    const r = await this.send<{ result?: { value?: T } }>(
      "Runtime.evaluate",
      contextId ? { expression, returnByValue: true, awaitPromise: true, contextId } : { expression, returnByValue: true, awaitPromise: true },
      sessionId,
    );
    return r.result?.value;
  }

  /** 截图只截挑战区；默认 jpeg，体积比 png 小一个数量级，模型上传更稳 */
  async screenshot(
    clip: { x: number; y: number; width: number; height: number },
    sessionId?: string,
    format: "png" | "jpeg" = "jpeg",
  ): Promise<{ data: string; mime: string }> {
    const r = await this.send<{ data?: string }>(
      "Page.captureScreenshot",
      format === "jpeg"
        ? { format, quality: 82, clip: { ...clip, scale: 1 } }
        : { format, clip: { ...clip, scale: 1 } },
      sessionId,
    );
    if (!r.data) throw new Error("截图失败");
    return { data: r.data, mime: format === "jpeg" ? "image/jpeg" : "image/png" };
  }

  close(): void {
    try { this.ws.close(); } catch { /* ignore */ }
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** 归一化矩形 → 截图区域内的像素矩形 */
export function denorm(rect: NormRect, size: { w: number; h: number }): { x: number; y: number; w: number; h: number } {
  return { x: rect.x * size.w, y: rect.y * size.h, w: rect.w * size.w, h: rect.h * size.h };
}

/** 回放上下文：页面会话 + 验证码 iframe 的隔离世界 + iframe 的页面坐标 */
export type PlayContext = {
  page: Cdp;
  pageSession: string;
  contextId: number;
  /** Target 型 iframe：直接用它的会话读/点，contextId 不用 */
  frameSession?: string;
  rect: { x: number; y: number; w: number; h: number };
};

/** 在页面坐标系里点一下（视口坐标，事件会命中 iframe 内部的元素） */
export async function clickAt(page: Cdp, pageSession: string, x: number, y: number): Promise<void> {
  const px = Math.round(x);
  const py = Math.round(y);
  await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: px, y: py }, pageSession);
  await page.send("Input.dispatchMouseEvent", { type: "mousePressed", x: px, y: py, button: "left", clickCount: 1 }, pageSession);
  await sleep(60);
  await page.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: px, y: py, button: "left", clickCount: 1 }, pageSession);
}

/**
 * 按路径拖拽（多点）：直线、弧线、折线都能走。
 * 极验一类会检查轨迹，所以每段带 easeOut 与轻微抖动，释放点精确落在终点。
 */
export async function dragPath(
  page: Cdp,
  pageSession: string,
  points: { x: number; y: number }[],
  durationMs = 700,
): Promise<void> {
  if (points.length < 2) return;
  const first = points[0]!;
  const last = points[points.length - 1]!;
  const r = Math.round;
  await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: r(first.x), y: r(first.y) }, pageSession);
  await page.send(
    "Input.dispatchMouseEvent",
    { type: "mousePressed", x: r(first.x), y: r(first.y), button: "left", clickCount: 1 },
    pageSession,
  );

  const segs: { a: { x: number; y: number }; b: { x: number; y: number }; len: number }[] = [];
  let total = 0;
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    segs.push({ a, b, len });
    total += len;
  }
  const steps = Math.max(14, Math.min(90, Math.round(durationMs / 14)));
  for (const seg of segs) {
    const n = Math.max(2, Math.round(steps * (seg.len / (total || 1))));
    for (let i = 1; i <= n; i += 1) {
      const t = i / n;
      const eased = 1 - (1 - t) * (1 - t);
      const x = seg.a.x + (seg.b.x - seg.a.x) * eased;
      const y = seg.a.y + (seg.b.y - seg.a.y) * eased + (i === n ? 0 : Math.sin(t * Math.PI * 3) * 1.5);
      await page.send(
        "Input.dispatchMouseEvent",
        { type: "mouseMoved", x: r(x), y: r(y), button: "left", buttons: 1 },
        pageSession,
      );
      await sleep(Math.max(6, Math.round(durationMs / steps)));
    }
  }
  await page.send(
    "Input.dispatchMouseEvent",
    { type: "mouseReleased", x: r(last.x), y: r(last.y), button: "left", clickCount: 1 },
    pageSession,
  );
}

const SUBMIT_SELECTORS = [
  "#challenge-submit",
  'div[role=button][aria-label*="Verify"]',
  ".button-submit",
  ".geetest_commit",
  ".geetest_next",
  ".geetest_btn",
  ".tencent-captcha-dy__verify",
  ".tencent-captcha-dy__footer .tcaptcha-btn",
  'button[type=submit]',
];

/** 回放面板/AI 给出的动作序列（归一化坐标 → iframe 内的页面坐标） */
export async function replay(ctx: PlayContext, size: { w: number; h: number }, actions: Action[]): Promise<void> {
  const px = (nx: number) => ctx.rect.x + nx * size.w;
  const py = (ny: number) => ctx.rect.y + ny * size.h;
  for (const action of actions) {
    if (action.type === "click") {
      await clickAt(ctx.page, ctx.pageSession, px(action.x), py(action.y));
      await sleep(250);
    } else if (action.type === "drag") {
      // 整条路径都走：rotate/弧线题靠多点路径才能过
      const pts = action.path.map((p) => ({ x: px(p.x), y: py(p.y) }));
      if (pts.length < 2) continue;
      await dragPath(ctx.page, ctx.pageSession, pts, action.durationMs ?? 700);
    } else if (action.type === "type") {
      await ctx.page.send("Input.insertText", { text: action.text }, ctx.pageSession);
    } else if (action.type === "submit") {
      await ctx.page.evaluate(
        `(() => {
          for (const sel of ${JSON.stringify(SUBMIT_SELECTORS)}) {
            const el = document.querySelector(sel);
            if (el && !el.disabled) { el.click(); return; }
          }
          const btn = [...document.querySelectorAll('button, div[role=button], a[role=button]')]
            .find((b) => /^(验证|提交|确认|下一步|Verify|Submit|Continue)/i.test((b.innerText || '').trim()));
          if (btn) btn.click();
        })()`,
        ctx.frameSession ?? ctx.pageSession,
        ctx.frameSession ? undefined : ctx.contextId,
      );
    } else if (action.type === "refresh") {
      await ctx.page.evaluate(
        `(() => {
          const btn = document.querySelector('div[role=button][aria-label*="Refresh"], .refresh, .geetest_refresh, .tencent-captcha-dy__refresh');
          if (btn) btn.click();
        })()`,
        ctx.frameSession ?? ctx.pageSession,
        ctx.frameSession ? undefined : ctx.contextId,
      );
    }
  }
}
