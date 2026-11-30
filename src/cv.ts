import type { Cdp } from "./cdp.ts";
import type { NormRect } from "./types.ts";

/**
 * 滑块缺口 CV：归一化互相关（NCC）。
 *
 * 两种承载方式都要支持：
 *  1) canvas / img：直接画进离屏 canvas 读像素（同源）；
 *  2) **div + background-image（极验 GT4 就是这种）**：图片是跨域的，
 *     直接画会污染 canvas，所以先把 url 抓回服务端转成 data URL 再画。
 *
 * NCC 而不是逐像素差：缺口上常盖一层半透明阴影，NCC 对亮度缩放不敏感。
 * 搜索从拼图块自身左边界之后开始（滑块只能右移），避免 dx=0 的自匹配假解。
 */

export type GapResult = {
  /** 拼图块需要横向移动多少 CSS 像素 */
  dx: number;
  /** 缺口中心的归一化横坐标（0–1，相对挑战截图） */
  gapX: number;
  /** 0–1，相关性越好越高 */
  confidence: number;
  source: { bg: string; piece: string; width: number; height: number };
};

export type ImageHolder = {
  tag: string;
  cls: string;
  rect: { x: number; y: number; w: number; h: number };
  /** 图片地址；canvas 为 null，直接页面内读 */
  url: string | null;
  canvasIndex: number;
};

const COLLECT_SCRIPT = `(() => {
  // 只在验证码面板里找图：页面上其它带背景图的 div 会干扰（例如整页的 .form）
  const knob = document.querySelector('.geetest_btn, .geetest_slider_button, [class*=slider-btn], .tcaptcha-slider-btn');
  const panel = (knob && knob.closest('.geetest_box, .geetest_panel, .geetest_window, .geetest_captcha, .tcaptcha')) || document.body;
  const holders = [];
  let canvasIndex = 0;
  const push = (el, url) => {
    const r = el.getBoundingClientRect();
    if (r.width < 40 || r.height < 30 || r.width > 1400) return;
    holders.push({
      tag: el.tagName.toLowerCase(),
      cls: String(el.className || '').slice(0, 48),
      rect: { x: r.x, y: r.y, w: r.width, h: r.height },
      url,
      canvasIndex: -1,
    });
  };
  for (const el of panel.querySelectorAll('canvas')) {
    push(el, null);
    const last = holders[holders.length - 1];
    if (last) last.canvasIndex = canvasIndex;
    canvasIndex += 1;
  }
  for (const el of panel.querySelectorAll('img')) {
    if (el.naturalWidth < 40) continue;
    push(el, el.currentSrc || el.src || null);
  }
  for (const el of panel.querySelectorAll('div, span, i')) {
    const bg = getComputedStyle(el).backgroundImage;
    const m = bg && bg.match(/url\\("?([^")]+)"?\\)/);
    if (!m) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 40 || r.height < 30) continue;
    push(el, m[1]);
  }
  return JSON.stringify(holders);
})()`;

/** 服务端抓图 → data URL（跨域图片必须先落到这里，否则 canvas 会污染） */
async function toDataUrl(url: string, timeoutMs = 8000): Promise<string | null> {
  if (!url) return null;
  if (url.startsWith("data:")) return url;
  if (!/^https?:/i.test(url)) return null;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    const type = res.headers.get("content-type") ?? "image/png";
    if (!type.startsWith("image/")) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength > 3_000_000) return null;
    return `data:${type};base64,${buf.toString("base64")}`;
  } catch {
    return null;
  }
}

const pickPiece = (holders: ImageHolder[]): { bg: ImageHolder; piece: ImageHolder } | null => {
  if (holders.length < 2) return null;
  const area = (h: ImageHolder) => h.rect.w * h.rect.h;
  // 背景：够宽、名字像 bg、且不是切片
  const bgCandidates = holders.filter((h) => h.rect.w >= 180 && !/slice(?!_?bg)/i.test(h.cls));
  const bg =
    bgCandidates.find((h) => /geetest_bg|(^|[-_])bg($|[-_])/i.test(h.cls)) ??
    [...bgCandidates].sort((a, b) => area(b) - area(a))[0];
  if (!bg) return null;
  // 拼图块：优先精确的 slice（不是 slice_bg），其次名字像 piece/puzzle 的小图
  const piece =
    holders.find((h) => h !== bg && /geetest_slice$|(^|[-_])slice($|[-_])/i.test(h.cls)) ??
    holders.find((h) => h !== bg && /piece|puzzle|block/i.test(h.cls)) ??
    [...holders].filter((h) => h !== bg && area(h) < area(bg) * 0.5).sort((a, b) => area(b) - area(a))[0];
  if (!piece) return null;
  return { bg, piece };
};

/**
 * 在页面里跑一次 NCC：页内 canvas + 服务端转好的 data URL 一起喂进来。
 * 返回 gapCss（缺口中心相对 region 的 CSS 横坐标）与 ncc。
 */
const ANALYZE_SCRIPT = (
  region: { w: number; h: number },
  entries: { key: "bg" | "piece"; data: string | null; canvasIndex: number; rect: { x: number; y: number; w: number; h: number } }[],
) => `(async () => {
  const region = ${JSON.stringify(region)};
  const entries = ${JSON.stringify(entries)};
  const load = async (e) => {
    const c = document.createElement('canvas');
    if (e.data) {
      const img = new Image();
      img.src = e.data;
      await img.decode();
      c.width = img.naturalWidth; c.height = img.naturalHeight;
      c.getContext('2d').drawImage(img, 0, 0);
    } else {
      const el = document.querySelectorAll('canvas')[e.canvasIndex];
      if (!el) return null;
      c.width = el.width; c.height = el.height;
      try { c.getContext('2d').drawImage(el, 0, 0, c.width, c.height); } catch { return null; }
    }
    let data;
    try { data = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; } catch { return null; }
    const w = c.width;
    const h = c.height;
    const gray = new Float32Array(w * h);
    let transparent = 0;
    for (let i = 0, p = 0; p < gray.length; i += 4, p += 1) {
      if (data[i + 3] < 16) transparent += 1;
      gray[p] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    }
    // 边缘强度：缺口的轮廓和拼图块的轮廓要对上（缺口本身是平的，灰度相关会失败）
    const edge = new Float32Array(w * h);
    for (let y = 1; y < h - 1; y += 1) {
      for (let x = 1; x < w - 1; x += 1) {
        const i = y * w + x;
        const gx = gray[i + 1] - gray[i - 1];
        const gy = gray[i + w] - gray[i - w];
        edge[i] = Math.abs(gx) + Math.abs(gy);
      }
    }
    return { data, gray, edge, w, h, alphaZero: transparent / (w * h), rect: e.rect };
  };

  const bgE = entries.find((e) => e.key === 'bg');
  const pcE = entries.find((e) => e.key === 'piece');
  if (!bgE || !pcE) return JSON.stringify(null);
  const bg = await load(bgE);
  const piece = await load(pcE);
  if (!bg || !piece) return JSON.stringify(null);

  let x0 = piece.w, x1 = -1, y0 = piece.h, y1 = -1;
  for (let y = 0; y < piece.h; y += 1) {
    for (let x = 0; x < piece.w; x += 1) {
      if (piece.data[(y * piece.w + x) * 4 + 3] > 128) {
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
    }
  }
  // 不带透明通道（不透明背景块）时退回整张图
  if (x1 < 0) { x0 = 0; x1 = piece.w - 1; y0 = 0; y1 = piece.h - 1; }
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
  if (bw < 8 || bh < 8) return JSON.stringify(null);

  // 轮廓模板匹配：取拼图块 alpha 的**边界**点（忽略内部纹理与投影），
  // 在背景的边缘图上找「这些边界点落上去最亮」的位置 —— 也就是缺口轮廓所在处。
  const boundary = [];
  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      const a = (xx, yy) => (xx < 0 || yy < 0 || xx >= piece.w || yy >= piece.h ? 0 : piece.data[(yy * piece.w + xx) * 4 + 3]);
      if (a(x, y) <= 128) continue;
      if (a(x - 1, y) <= 32 || a(x + 1, y) <= 32 || a(x, y - 1) <= 32 || a(x, y + 1) <= 32) boundary.push([x, y]);
    }
  }
  if (boundary.length < 24) return JSON.stringify(null);

  const minDx = Math.max(4, x0 + 6);
  const maxDx = Math.max(minDx, bg.w - x1 - 1);
  let best = { dx: minDx, score: -1 };
  let total = 0;
  let counted = 0;
  for (let dx = minDx; dx <= maxDx; dx += 1) {
    let sum = 0;
    let n = 0;
    for (const [x, y] of boundary) {
      const bx = x + dx;
      if (bx >= bg.w) continue;
      sum += bg.edge[y * bg.w + bx];
      n += 1;
    }
    if (n < 20) continue;
    const score = sum / n;
    total += score;
    counted += 1;
    if (score > best.score) best = { dx, score };
  }
  if (best.score < 0 || !counted) return JSON.stringify(null);
  const mean = total / counted;
  // 相对均值高出多少作为置信度；轮廓对上时通常能到 0.5 以上
  const ncc = Math.max(0, Math.min(1, (best.score - mean) / (mean || 1)));

  const scale = bg.rect.w / bg.w || 1;
  const pieceOffsetCss = (piece.rect.x - bg.rect.x) / scale;
  const gapCss = (pieceOffsetCss + x0 + best.dx + bw / 2) * scale;
  return JSON.stringify({
    dx: best.dx * scale,
    gapCss,
    ncc,
    bg: { cls: bgE.key, width: bg.w, height: bg.h, x: bg.rect.x },
    pieceW: bw,
  });
})()`;

/** 在验证码区域里找滑块缺口；返回归一化缺口横坐标 */
export async function findSliderGap(
  cdp: Cdp,
  pageSession: string,
  contextId: number,
  region: { w: number; h: number },
): Promise<GapResult | null> {
  const raw = await cdp.evaluate<string>(COLLECT_SCRIPT, pageSession, contextId).catch(() => undefined);
  if (!raw) return null;
  let holders: ImageHolder[] = [];
  try {
    holders = JSON.parse(raw) as ImageHolder[];
  } catch {
    return null;
  }
  console.log(
    "[cv/slider] holders:",
    holders.map((h) => `${h.tag}.${h.cls} ${Math.round(h.rect.w)}x${Math.round(h.rect.h)}${h.url ? " url" : " canvas"}`).join(" | "),
  );
  const pair = pickPiece(holders);
  if (!pair) return null;
  console.log("[cv/slider] pick:", pair.bg.cls, "<-bg / piece->", pair.piece.cls);

  const [bgData, pieceData] = await Promise.all([
    pair.bg.url ? toDataUrl(pair.bg.url) : Promise.resolve(null),
    pair.piece.url ? toDataUrl(pair.piece.url) : Promise.resolve(null),
  ]);
  const entries = [
    { key: "bg" as const, data: bgData, canvasIndex: pair.bg.canvasIndex, rect: pair.bg.rect },
    { key: "piece" as const, data: pieceData, canvasIndex: pair.piece.canvasIndex, rect: pair.piece.rect },
  ];
  const analyzed = await cdp.evaluate<string>(ANALYZE_SCRIPT(region, entries), pageSession, contextId).catch(() => undefined);
  if (!analyzed) return null;
  type Parsed = { gapCss: number; ncc: number; dx: number; bg: { width: number; height: number } };
  let parsed: Parsed | null = null;
  try {
    parsed = JSON.parse(analyzed) as Parsed;
  } catch {
    return null;
  }
  if (!parsed || !Number.isFinite(parsed.gapCss)) return null;
  const gapX = parsed.gapCss / region.w;
  if (!(gapX > 0 && gapX < 1)) return null;
  return {
    dx: parsed.dx,
    gapX,
    confidence: Math.max(0, Math.min(1, parsed.ncc)),
    source: {
      bg: pair.bg.cls || pair.bg.tag,
      piece: pair.piece.cls || pair.piece.tag,
      width: parsed.bg?.width ?? 0,
      height: parsed.bg?.height ?? 0,
    },
  };
}
/**
 * 「找出不同图形」：不依赖模型，用图像分割 + 形状自相似度找离群的那个。
 * 做法：按饱和度阈值取色块 → 连通域 → 每个连通域缩放到 24×24 掩膜 →
 * 两两 IoU，平均相似度最低的那个就是「不同的」。
 */
const ODD_SCRIPT = (image: string) => `(async () => {
  const img = new Image();
  img.src = ${JSON.stringify(image)};
  await img.decode();
  const w = img.naturalWidth, h = img.naturalHeight;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  ctx.drawImage(img, 0, 0);
  const data = ctx.getImageData(0, 0, w, h).data;

  // 1) 掩膜：高饱和 + 够亮（图形一般是鲜明的色块，背景是低饱和的场景）
  const mask = new Uint8Array(w * h);
  for (let i = 0, p = 0; p < mask.length; i += 4, p += 1) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    if (mx > 165 && mx - mn > 70) mask[p] = 1;
  }

  // 2) 连通域（8 邻域，BFS）
  const seen = new Uint8Array(w * h);
  const comps = [];
  const minArea = Math.max(120, Math.round(w * h * 0.002));
  for (let p0 = 0; p0 < mask.length; p0 += 1) {
    if (!mask[p0] || seen[p0]) continue;
    const stack = [p0];
    seen[p0] = 1;
    let area = 0, x0 = w, x1 = -1, y0 = h, y1 = -1;
    const pixels = [];
    while (stack.length) {
      const p = stack.pop();
      const x = p % w, y = (p - x) / w;
      area += 1;
      pixels.push(p);
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const np = ny * w + nx;
          if (mask[np] && !seen[np]) { seen[np] = 1; stack.push(np); }
        }
      }
    }
    if (area < minArea) continue;
    // 整片同色的背景块不算图形
    if (area > w * h * 0.2) continue;
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    if (bw < 12 || bh < 12) continue;
    const aspect = bw / bh;
    if (aspect < 0.35 || aspect > 2.8) continue;
    comps.push({ area, x0, y0, bw, bh, pixels });
  }
  if (comps.length < 3) return JSON.stringify({ ok: false, reason: 'components=' + comps.length });

  // 3) 每个连通域 → 24×24 掩膜（按 bbox 归一化）
  const N = 24;
  const sigs = comps.map((comp) => {
    const grid = new Uint8Array(N * N);
    for (const p of comp.pixels) {
      const x = p % w, y = (p - x) / w;
      const gx = Math.min(N - 1, Math.floor(((x - comp.x0) / comp.bw) * N));
      const gy = Math.min(N - 1, Math.floor(((y - comp.y0) / comp.bh) * N));
      grid[gy * N + gx] = 1;
    }
    return grid;
  });

  const iou = (a, b) => {
    let inter = 0, uni = 0;
    for (let i = 0; i < a.length; i += 1) {
      if (a[i] && b[i]) inter += 1;
      if (a[i] || b[i]) uni += 1;
    }
    return uni ? inter / uni : 0;
  };

  const scores = sigs.map((s, i) => {
    let sum = 0, n = 0;
    for (let j = 0; j < sigs.length; j += 1) {
      if (i === j) continue;
      sum += iou(s, sigs[j]);
      n += 1;
    }
    return n ? sum / n : 0;
  });
  const sorted = [...scores].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  let idx = 0;
  for (let i = 1; i < scores.length; i += 1) if (scores[i] < scores[idx]) idx = i;
  const comp = comps[idx];
  return JSON.stringify({
    ok: true,
    center: { x: (comp.x0 + comp.bw / 2) / w, y: (comp.y0 + comp.bh / 2) / h },
    similarity: scores[idx],
    median,
    components: comps.length,
    boxes: comps.map((x) => [Math.round(x.x0), Math.round(x.y0), Math.round(x.bw), Math.round(x.bh)]),
  });
})()`;

export type OddResult = {
  center: { x: number; y: number };
  similarity: number;
  median: number;
  components: number;
};

/** 找「不同的那个图形」；置信度不够（和别的差不多）就返回 null */
export async function findOddShape(
  cdp: Cdp,
  pageSession: string,
  image: string,
): Promise<OddResult | null> {
  const raw = await cdp.evaluate<string>(ODD_SCRIPT(image), pageSession).catch(() => undefined);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as {
      ok?: boolean;
      reason?: string;
      center?: { x: number; y: number };
      similarity?: number;
      median?: number;
      components?: number;
    };
    if (!parsed.ok || !parsed.center) {
      console.log("[cv/odd] 分割失败:", parsed.reason ?? "unknown");
      return null;
    }
    const similarity = parsed.similarity ?? 0;
    const median = parsed.median ?? 0;
    console.log(
      `[cv/odd] 图形 ${parsed.components} 个，离群相似度 ${similarity.toFixed(2)} / 中位 ${median.toFixed(2)}`,
    );
    // 离群的那个应该比其余明显不像
    if (median - similarity < 0.08) {
      console.log("[cv/odd] 差距不够大，放弃");
      return null;
    }
    return { center: parsed.center, similarity, median, components: parsed.components ?? 0 };
  } catch {
    return null;
  }
}


export function gapToRect(gapX: number, region: { w: number; h: number }): NormRect {
  return { x: gapX, y: 0.5, w: 0.01, h: 0.01 };
}
