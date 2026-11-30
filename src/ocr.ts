import type { Cdp } from "./cdp.ts";
import { config, aiEnabled } from "./config.ts";
import type { Challenge, NormRect } from "./types.ts";

/**
 * OCR 通道：普通视觉模型给「点」常偏几像素，给「框」就稳得多。
 * 这里让模型输出每个文本/图标的归一化 bbox，再在页面里用 canvas 把框内
 * 的墨迹质心算出来当点击点 —— 模型的粗框 + 像素级 refine。
 */

export type OcrItem = { text: string; box: NormRect };

const OCR_MODEL = () => config.ocrModel || config.aiModel;
const OCR_BASE = () => (config.ocrBaseUrl || config.aiBaseUrl).replace(/\/+$/, "");
const OCR_KEY = () => config.ocrApiKey || config.aiApiKey;

export function ocrEnabled(): boolean {
  return Boolean(OCR_BASE() && OCR_KEY() && OCR_MODEL());
}

function parseJson(text: string): Record<string, unknown> | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** 问模型要「图里所有可点的文字/图标 + 归一化 bbox」 */
export async function ocrItems(challenge: Challenge): Promise<OcrItem[]> {
  if (!ocrEnabled()) return [];
  const res = await fetch(OCR_BASE() + "/chat/completions", {
    method: "POST",
    headers: { authorization: "Bearer " + OCR_KEY(), "content-type": "application/json" },
    body: JSON.stringify({
      model: OCR_MODEL(),
      temperature: 0,
      max_tokens: 1200,
      messages: [
        {
          role: "system",
          content:
            "你是 OCR 引擎。逐行识别图里的所有文字（含单个汉字、字母、数字、按钮文字），" +
            "给出每行文字的外接框，坐标按左上(0,0)、右下(1,1)归一化：x0,y0 是左上角，x1,y1 是右下角。" +
            '只输出 JSON：{"items":[{"text":"识别到的文字","box":[x0,y0,x1,y1]}]}，不要解释。',
        },
        { role: "user", content: [{ type: "image_url", image_url: { url: challenge.image } }] },
      ],
    }),
    signal: AbortSignal.timeout(config.aiTimeoutMs),
  });
  const text = await res.text();
  if (!res.ok) throw new Error("OCR 请求失败 HTTP " + res.status + "：" + text.slice(0, 160));
  const envelope = JSON.parse(text) as { choices?: { message?: { content?: string } }[] };
  const content = envelope.choices?.[0]?.message?.content ?? "";
  if (!content) throw new Error("OCR 返回空内容：" + text.slice(0, 160));
  const json = parseJson(content);
  if (!json) console.log("[ocr] 模型没给 JSON:", content.slice(0, 240).replace(/\s+/g, " "));
  const raw = Array.isArray(json?.items) ? (json.items as unknown[]) : [];
  const items: OcrItem[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as { text?: unknown; box?: unknown };
    const t = String(obj.text ?? "").trim();
    const b = obj.box;
    if (!t || !Array.isArray(b) || b.length < 4) continue;
    const [x0, y0, x1, y1] = b.map(Number) as [number, number, number, number];
    if (![x0, y0, x1, y1].every((n) => Number.isFinite(n) && n >= 0 && n <= 1)) continue;
    const box: NormRect = { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) };
    if (box.w <= 0 || box.h <= 0) continue;
    items.push({ text: t, box });
  }
  if (!items.length) console.log("[ocr] 0 条，模型原文:", content.slice(0, 240).replace(/\s+/g, " "));
  return items;
}

/** 从提示语里取「要依次点击的字符」：支持『…』「…」"…" '…' 及明显的引号字符序列 */
export function extractTargets(prompt: string): string[] {
  const quoted = prompt.match(/[『「"“'‘]([^』」"”'’]{1,12})[』」"”'’]/);
  const raw = quoted?.[1] ?? "";
  const cleaned = raw.replace(/[\s,，、。.:：;；]/g, "");
  if (!cleaned) return [];
  return [...cleaned];
}

/** 页面内：把框内的墨迹质心算出来（用截图自己解码，避免引 PNG 解析库） */
const SNAP_SCRIPT = (image: string, boxes: NormRect[]) => `(async () => {
  const img = new Image();
  img.src = ${JSON.stringify(image)};
  await img.decode();
  const c = document.createElement('canvas');
  c.width = img.naturalWidth; c.height = img.naturalHeight;
  const ctx = c.getContext('2d');
  ctx.drawImage(img, 0, 0);
  const boxes = ${JSON.stringify(boxes)};
  const out = [];
  for (const b of boxes) {
    const x0 = Math.max(0, Math.floor(b.x * c.width));
    const y0 = Math.max(0, Math.floor(b.y * c.height));
    const w = Math.max(1, Math.floor(b.w * c.width));
    const h = Math.max(1, Math.floor(b.h * c.height));
    const data = ctx.getImageData(x0, y0, Math.min(w, c.width - x0), Math.min(h, c.height - y0)).data;
    let sx = 0, sy = 0, n = 0;
    const W = Math.min(w, c.width - x0);
    for (let y = 0; y < Math.min(h, c.height - y0); y += 1) {
      for (let x = 0; x < W; x += 1) {
        const i = (y * W + x) * 4;
        const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
        const alpha = data[i + 3];
        if (alpha > 40 && lum < 110) { sx += x; sy += y; n += 1; }
      }
    }
    if (n >= 8) out.push({ x: (x0 + sx / n) / c.width, y: (y0 + sy / n) / c.height, snapped: true });
    else out.push({ x: b.x + b.w / 2, y: b.y + b.h / 2, snapped: false });
  }
  return JSON.stringify(out);
})()`;

/** 把模型给的粗框吸附到真实墨迹上；吸附失败的用框心 */
export async function snapBoxes(
  cdp: Cdp,
  pageSession: string,
  image: string,
  boxes: NormRect[],
): Promise<{ x: number; y: number; snapped: boolean }[]> {
  const raw = await cdp.evaluate<string>(SNAP_SCRIPT(image, boxes), pageSession).catch(() => undefined);
  if (!raw) return boxes.map((b) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2, snapped: false }));
  try {
    return JSON.parse(raw) as { x: number; y: number; snapped: boolean }[];
  } catch {
    return boxes.map((b) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2, snapped: false }));
  }
}

/** 按提示语里的字符顺序，从 OCR 结果里挑出对应的框（支持单字/词组） */
export function matchTargets(items: OcrItem[], targets: string[]): OcrItem[] {
  const used = new Set<number>();
  const picked: OcrItem[] = [];
  for (const target of targets) {
    const hit = items.findIndex((it, i) => !used.has(i) && it.text.replace(/\s/g, "").includes(target));
    if (hit >= 0) {
      used.add(hit);
      picked.push(items[hit]!);
    }
  }
  return picked;
}

export function ocrConfigSummary(): string {
  return ocrEnabled() ? `${OCR_MODEL()} @ ${OCR_BASE()}` : "off";
}

export const _aiEnabled = aiEnabled;
