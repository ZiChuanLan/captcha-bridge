import { Cdp, type CdpTarget } from "./cdp.ts";
import { providerOf, type Challenge, type ChallengeKind, type NormRect, type Provider } from "./types.ts";
import { findSliderGap } from "./cv.ts";

/** 一次被捕获到的验证码：视图 + 回放所需的上下文 */
export type Detected = {
  challenge: Challenge;
  page: Cdp;
  pageSession: string;
  pageTargetId: string;
  /** 验证码 iframe 的 frameId 与隔离世界 contextId（读 DOM 用） */
  frameId: string;
  contextId: number;
  frameSession?: string;
  /** iframe 在页面视口里的位置（不含滚动量，Input 事件用视口坐标） */
  rect: { x: number; y: number; w: number; h: number };
  size: { w: number; h: number };
};

type FrameNode = { frame: { id: string; url: string }; childFrames?: FrameNode[] };
type FrameInfo = {
  prompt: string;
  tiles: { x: number; y: number; w: number; h: number }[];
  knob: { x: number; y: number; w: number; h: number } | null;
  track: { x: number; y: number; w: number; h: number } | null;
  hasText: boolean;
  body: string;
  inner: { w: number; h: number };
};

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const PROVIDER_HOST: Record<Provider, string | null> = {
  hcaptcha: "hcaptcha.com",
  geetest: "geetest",
  tencent: "captcha.qq.com",
  turnstile: "challenges.cloudflare.com",
  arkose: "arkoselabs.com",
  unknown: null,
};

function flatten(node: FrameNode, out: { id: string; url: string }[] = []): { id: string; url: string }[] {
  out.push({ id: node.frame.id, url: node.frame.url });
  for (const child of node.childFrames ?? []) flatten(child, out);
  return out;
}

async function readFrame(cdp: Cdp, session: string, contextId?: number): Promise<FrameInfo> {
  const info = await cdp.evaluate<FrameInfo>(
    `(() => {
      const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; };
      const promptEl = document.querySelector('.prompt-text, .geetest_panel_tip, .tencent-captcha-dy__header, .tencent-captcha-dy__title, [class*="prompt"]');
      return {
        prompt: promptEl ? (promptEl.innerText || '').trim().slice(0, 160) : '',
        tiles: [...document.querySelectorAll('.task-image, .tencent-captcha-dy__image-item, .geetest_slice')].map((el) => {
          const r = el.getBoundingClientRect();
          return { x: r.x, y: r.y, w: r.width, h: r.height };
        }).filter((r) => r.w > 8 && r.h > 8),
        knob: rect(document.querySelector('.geetest_slider_button, .geetest_btn, .tencent-captcha-dy__slider-block, .ui-slider-handle, [class*="slider-button"], [class*="slider-btn"]')),
        track: rect(document.querySelector('.geetest_slider_track, .geetest_slider, .tencent-captcha-dy__slider, [class*="slider-track"]')),
        hasText: !!document.querySelector('input[type=text], input[type=tel], textarea'),
        body: (document.body.innerText || '').slice(0, 160),
        inner: { w: innerWidth, h: innerHeight },
      };
    })()`,
    session,
    contextId,
  );
  return info ?? { prompt: "", tiles: [], knob: null, track: null, hasText: false, body: "", inner: { w: 0, h: 0 } };
}

function norm(rect: { x: number; y: number; w: number; h: number }, size: { w: number; h: number }): NormRect {
  return { x: rect.x / size.w, y: rect.y / size.h, w: rect.w / size.w, h: rect.h / size.h };
}

function classify(provider: Provider, info: FrameInfo): { kind: ChallengeKind; expected?: number } {
  const text = (info.prompt + " " + info.body).toLowerCase();
  if (info.tiles.length >= 4) return { kind: "grid" };
  if (info.knob) return { kind: "slider" };
  if (/drag|拖|rotate|旋转/.test(text)) return { kind: "drag" };
  if (info.hasText) return { kind: "text" };
  if (provider === "tencent") return { kind: "order", expected: 4 };
  // hCaptcha 的小复选框 iframe（"I am human"）：先点一下它才会出挑战
  if (/human|机器人|verify/i.test(text) && info.inner.w * info.inner.h < 60_000) return { kind: "click", expected: 1 };
  if (provider === "turnstile") return { kind: "click", expected: 1 };
  return { kind: "click", expected: 1 };
}

type Candidate = {
  provider: Provider;
  frameId: string;
  contextId: number;
  /** 直接 attach 到的 frame 会话（Target 型 iframe 用它读 DOM / 点提交） */
  frameSession?: string;
  rect: { x: number; y: number; w: number; h: number };
  info: FrameInfo;
  score: number;
};

/**
 * 读验证码：
 * 1) Page.getFrameTree 拿到所有 frame（含跨域 iframe，Target.getTargets 看不到它们）；
 * 2) 对每个可疑 frame 开隔离世界读 DOM（Page.createIsolatedWorld + contextId）；
 * 3) 用 frame 的 innerWidth/innerHeight 去匹配页面上同源的 iframe 元素，拿到它的页面坐标。
 * 输入事件直接在页面会话里按页面坐标派发 —— 这就是真实点击的路径。
 */
export async function detectForPage(pageTargetId = ""): Promise<Detected | null> {
  const cdp = await Cdp.connect();
  try {
    const infos = (await cdp.send<{ targetInfos: CdpTarget[] }>("Target.getTargets")).targetInfos.map((t) => ({
      ...t,
      id: t.targetId ?? t.id,
    }));
    const pages = infos.filter((t) => t.type === "page" && !/^(chrome|devtools):/.test(t.url));
    const pageTarget = pages.find((t) => t.id === pageTargetId) ?? pages[0];
    if (!pageTarget) throw new Error("没有可用的页面标签页");

    const pageSession = await cdp.attach(pageTarget.id);
    await cdp.send("Page.enable", {}, pageSession);
    await cdp.send("Runtime.enable", {}, pageSession);

    const tree = await cdp.send<{ frameTree: FrameNode }>("Page.getFrameTree", {}, pageSession);
    const frames = flatten(tree.frameTree).filter((f) => providerOf(f.url) !== "unknown");

    const candidates: Candidate[] = [];
    /**
     * 极验 / 腾讯这类是**内嵌在主页面**里的（没有 iframe），
     * 所以在 iframe 扫描之后再扫一遍主文档，命中就当 contextId=0 的候选。
     */
    const mainProbe = await cdp
      .evaluate<string>(
        `(() => {
          const rectOf = (el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; };
          const ok = (r) => r.w > 150 && r.h > 60 && r.y > -60 && r.y < innerHeight - 10;
          const find = (sel, provider) => {
            const hit = [...document.querySelectorAll(sel)]
              .map((e) => ({ e, r: rectOf(e) }))
              .filter((x) => ok(x.r))
              .sort((a, b) => b.r.w * b.r.h - a.r.w * a.r.h)[0];
            if (!hit) return null;
            const e = hit.e;
            return {
              provider,
              cls: String(e.className || '').slice(0, 60),
              rect: hit.r,
              canvases: e.querySelectorAll('canvas').length,
              images: e.querySelectorAll('img').length,
              hasKnob: !!e.querySelector('.geetest_slider_button, .geetest_btn, [class*=slider-button], [class*=slider_btn], .tcaptcha-slider-btn, [class*=slider-btn]'),
              knobRect: (() => {
                const k = e.querySelector('.geetest_btn, .geetest_slider_button, [class*=slider-button], [class*=slider_btn], .tcaptcha-slider-btn, [class*=slider-btn]');
                return k ? rectOf(k) : null;
              })(),
              trackRect: (() => {
                const t = e.querySelector('.geetest_slider_track, .geetest_slider, [class*=slider-track], [class*=slider-track-bg]');
                return t ? rectOf(t) : null;
              })(),
              hasText: !!e.querySelector('input[type=text]'),
              prompt: (e.innerText || '').trim().slice(0, 120),
            };
          };
          return JSON.stringify(
            find('.geetest_bg, .geetest_box, .geetest_panel, .geetest_window, [class*=geetest_panel], [class*=geetest_popup]', 'geetest') ||
            find('.tcaptcha, [class*=tcaptcha], [id*=tcaptcha]', 'tencent') ||
            null
          );
        })()`,
        pageSession,
      )
      .catch(() => undefined);
    if (mainProbe) {
      try {
        const main = JSON.parse(mainProbe) as {
          provider: Provider;
          cls: string;
          rect: { x: number; y: number; w: number; h: number };
          canvases: number;
          images: number;
          hasKnob: boolean;
          hasText: boolean;
          prompt: string;
          knobRect: { x: number; y: number; w: number; h: number } | null;
          trackRect: { x: number; y: number; w: number; h: number } | null;
        };
        if (main && main.rect.w > 150) {
          const info: FrameInfo = {
            prompt: main.prompt,
            tiles: [],
            knob: main.knobRect ?? null,
            track: main.trackRect ?? (main.hasKnob ? main.rect : null),
            hasText: main.hasText,
            body: main.prompt,
            inner: { w: Math.round(main.rect.w), h: Math.round(main.rect.h) },
          };
          candidates.push({
            provider: main.provider,
            frameId: tree.frameTree.frame.id,
            contextId: 0,
            rect: main.rect,
            info,
            // 主文档验证码优先：能做到就说明是内嵌的滑块/点选
            score: 200 + (main.hasKnob ? 50 : 0),
          });
        }
      } catch {
        /* 解析失败就当没有 */
      }
    }

    // 有些站点（linux.do 这种 Ember 页面）的跨域 iframe 不进 Page.getFrameTree，
    // 但 Runtime 会给出它们的 execution context —— 用 origin 认厂商，直接读 DOM。
    if (!candidates.length && !frames.some((f) => providerOf(f.url) !== "unknown")) {
      const ctxs: { id: number; origin: string }[] = [];
      const offCtx = cdp.on("Runtime.executionContextCreated", (p) => {
        const ctx = p.context as { id?: number; origin?: string } | undefined;
        if (ctx?.id) ctxs.push({ id: ctx.id, origin: ctx.origin ?? "" });
      });
      await cdp.send("Runtime.enable", {}, pageSession);
      await sleep(500);
      offCtx();
      for (const ctx of ctxs) {
        const provider = providerOf(ctx.origin);
        const host = PROVIDER_HOST[provider];
        if (!host) continue;
        const info = await readFrame(cdp, pageSession, ctx.id);
        const rect = await rectForHost(cdp, pageSession, host, info.inner);
        if (!rect) continue;
        const meaningful = info.tiles.length > 0 || Boolean(info.knob) || info.hasText || info.prompt.length > 0;
        candidates.push({
          provider,
          frameId: "",
          contextId: ctx.id,
          rect,
          info,
          score: (meaningful ? 100 : 0) + (rect.w * rect.h) / 1000,
        });
      }
    }

/** 找页面上某个厂商 iframe 的矩形；给了 inner 尺寸就按尺寸对齐 */
async function rectForHost(
  cdp: Cdp,
  pageSession: string,
  host: string,
  want?: { w: number; h: number },
): Promise<{ x: number; y: number; w: number; h: number } | null> {
  return (
    (await cdp.evaluate<{ x: number; y: number; w: number; h: number } | null>(`(() => {
      const want = ${JSON.stringify(want ?? null)};
      let list = [...document.querySelectorAll('iframe')]
        .filter((f) => ((f.src || '').includes(${JSON.stringify(host)})))
        .map((f) => f.getBoundingClientRect())
        .filter((r) => r.width > 60 && r.height > 20 && r.y > -1000)
        .map((r) => ({ x: r.x, y: r.y, w: r.width, h: r.height }));
      if (want && want.w > 0) {
        list = list.filter((r) => Math.abs(r.w - want.w) <= 80 && Math.abs(r.h - want.h) <= 80);
      }
      if (!list.length) return null;
      list.sort((a, b) => b.w * b.h - a.w * a.h);
      return list[0];
    })()`, pageSession)) ?? null
  );
}

    // 有些页面（linux.do 这种 Discourse）Chrome 不把跨域 iframe 放进 Page.getFrameTree，
    // 但它们作为 Target 存在 —— 直接 attach 到 frame target 就能读它的 DOM。
    try {
      const infos = (await cdp.send<{ targetInfos: CdpTarget[] }>("Target.getTargets")).targetInfos.map((t) => ({
        ...t,
        id: t.targetId ?? t.id,
      }));
      for (const t of infos) {
        if (t.type !== "iframe") continue;
        const provider = providerOf(t.url ?? "");
        const host = PROVIDER_HOST[provider];
        if (!host) continue;
        const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId: t.id, flatten: true });
        await cdp.send("Runtime.enable", {}, sessionId);
        const info = await readFrame(cdp, sessionId);
        if (info.inner.w < 20) continue;
        const rect = await rectForHost(cdp, pageSession, host, info.inner);
        if (!rect) continue;
        const meaningful = info.tiles.length > 0 || Boolean(info.knob) || info.hasText || info.prompt.length > 0;
        candidates.push({
          provider,
          frameId: "",
          contextId: 0,
          frameSession: sessionId,
          rect,
          info,
          score: (meaningful ? 120 : 0) + (rect.w * rect.h) / 1000,
        });
      }
    } catch {
      /* target 扫描失败不影响 frameTree 的结果 */
    }

    for (const frame of frames) {
      const provider = providerOf(frame.url);
      const host = PROVIDER_HOST[provider];
      if (!host) continue;
      const { executionContextId } = await cdp.send<{ executionContextId: number }>(
        "Page.createIsolatedWorld",
        { frameId: frame.id, worldName: `cb-${frame.id.slice(-8)}-${Date.now()}` },
        pageSession,
      );
      let info = await readFrame(cdp, pageSession, executionContextId);
      for (let i = 0; i < 4 && info.tiles.length === 0 && !info.knob && !info.hasText && !info.prompt; i += 1) {
        await sleep(600);
        info = await readFrame(cdp, pageSession, executionContextId);
      }
      // 用 frame 的内外尺寸匹配页面上的 iframe 元素
      const rect = await cdp.evaluate<{ x: number; y: number; w: number; h: number } | null>(
        `(() => {
          const want = ${JSON.stringify(info.inner)};
          const list = [...document.querySelectorAll('iframe')]
            .filter((f) => ((f.src || '').includes(${JSON.stringify(host)})))
            .map((f) => f.getBoundingClientRect())
            .filter((r) => r.width > 60 && r.height > 20 && r.y > -1000)
            .filter((r) => Math.abs(r.width - want.w) <= 80 && Math.abs(r.height - want.h) <= 80)
            .map((r) => ({ x: r.x, y: r.y, w: r.width, h: r.height }));
          if (!list.length) return null;
          list.sort((a, b) => Math.abs(a.w - want.w) + Math.abs(a.h - want.h) - (Math.abs(b.w - want.w) + Math.abs(b.h - want.h)));
          return list[0];
        })()`,
        pageSession,
      );
      if (!rect) continue;
      const meaningful = info.tiles.length > 0 || Boolean(info.knob) || info.hasText || info.prompt.length > 0;
      candidates.push({
        provider,
        frameId: frame.id,
        contextId: executionContextId,
        rect,
        info,
        score: (meaningful ? 100 : 0) + rect.w * rect.h / 1000,
      });
    }
    if (!candidates.length) {
      cdp.close();
      return null;
    }
    candidates.sort((a, b) => b.score - a.score);
    const pick = candidates[0];
    if (!pick) {
      cdp.close();
      return null;
    }

    const size = { w: Math.round(pick.rect.w), h: Math.round(pick.rect.h) };
    const scroll = await cdp.evaluate<{ x: number; y: number }>("({ x: window.scrollX, y: window.scrollY })", pageSession);
    // 很多题是「渐显」的：先淡入、再动画，单帧截图常抓到半透明/残缺状态。
    // 连续截帧直到画面稳定（两次完全一致）或到上限，取最后一帧。
    const clip = {
      x: pick.rect.x + (scroll?.x ?? 0),
      y: pick.rect.y + (scroll?.y ?? 0),
      width: size.w,
      height: size.h,
    };
    let shot = await cdp.screenshot(clip, pageSession, "jpeg").catch(() => null);
    let shotFrames = 1;
    if (shot) {
      for (let i = 0; i < 5; i += 1) {
        await sleep(320);
        const next = await cdp.screenshot(clip, pageSession, "jpeg").catch(() => null);
        shotFrames += 1;
        if (!next) break;
        const stable = next.data === shot.data;
        shot = next;
        if (stable) break;
      }
      if (shotFrames > 1) console.log(`[detect] 抓题用了 ${shotFrames} 帧（渐显/动画）`);
    }
    if (!shot) {
      cdp.close();
      return null;
    }

    const { kind, expected } = classify(pick.provider, pick.info);
    // 滑块：先用 canvas 差分算缺口，模型估 x 只作兜底
    const rawGap = kind === "slider" ? await findSliderGap(cdp, pageSession, pick.contextId, size).catch(() => null) : null;
    // 相关性太低就当没算出来（宁可回退到模型，也别拖到烂位置）
    const gap = rawGap && rawGap.confidence >= 0.35 ? rawGap : null;
    if (rawGap && !gap) console.log(`[cv/slider] 置信度太低(${rawGap.confidence.toFixed(2)})，已丢弃`);
    return {
      page: cdp,
      pageSession,
      pageTargetId: pageTarget.id,
      frameId: pick.frameId,
      contextId: pick.contextId,
      ...(pick.frameSession ? { frameSession: pick.frameSession } : {}),
      rect: pick.rect,
      size,
      challenge: {
        id: crypto.randomUUID(),
        provider: pick.provider,
        kind,
        prompt: pick.info.prompt || pick.info.body.slice(0, 100),
        image: `data:${shot.mime};base64,${shot.data}`,
        size,
        ...(pick.info.tiles.length >= 4 ? { cells: pick.info.tiles.map((t) => norm(t, size)) } : {}),
        ...(pick.info.knob && pick.info.track
          ? {
              slider: {
                knob: norm(pick.info.knob, size),
                track: norm(pick.info.track, size),
                ...(gap ? { gap: gap.gapX, gapConfidence: gap.confidence } : {}),
              },
            }
          : {}),
        ...(expected ? { expected } : {}),
        createdAt: Date.now(),
      },
    };
  } catch (err) {
    cdp.close();
    throw err;
  }
}
