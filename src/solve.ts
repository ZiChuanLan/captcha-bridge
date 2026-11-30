import { config, aiEnabled } from "./config.ts";
import type { Action, Challenge } from "./types.ts";
import { extractTargets, matchTargets, ocrEnabled, ocrItems, snapBoxes } from "./ocr.ts";
import { findOddShape } from "./cv.ts";

/**
 * AI 预解：只负责「看图 → 给归一化动作」，不碰浏览器。
 * 任何题型失败都返回 null，交给人来点。
 */

type Message = { role: "system" | "user"; content: unknown };

async function ask(messages: Message[]): Promise<string> {
  if (!aiEnabled) throw new Error("未配置视觉模型（AI_BASE_URL / AI_API_KEY / AI_MODEL）");
  let res: Response;
  try {
    res = await fetch(config.aiBaseUrl + "/chat/completions", {
      method: "POST",
      headers: { authorization: "Bearer " + config.aiApiKey, "content-type": "application/json" },
      body: JSON.stringify({
        model: config.aiModel,
        messages,
        temperature: 0,
        max_tokens: 400,
      }),
      signal: AbortSignal.timeout(config.aiTimeoutMs),
    });
  } catch (err) {
    const cause = (err as { cause?: { message?: string; code?: string } }).cause;
    throw new Error(
      "模型请求没有发出去：" +
        (err instanceof Error ? err.message : String(err)) +
        (cause ? "（" + (cause.code ?? "") + " " + (cause.message ?? "") + "）" : ""),
    );
  }
  const text = await res.text();
  if (!res.ok) throw new Error("模型请求失败 HTTP " + res.status + "：" + text.slice(0, 160));
  const json = JSON.parse(text) as { choices?: { message?: { content?: string } }[] };
  return json.choices?.[0]?.message?.content ?? "";
}

function jsonOf(text: string): Record<string, unknown> | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

const imagePart = (challenge: Challenge) => ({ type: "image_url", image_url: { url: challenge.image } });

/** 九宫格：模型只回格子编号（1–9），我们负责换算成点击动作 + 提交 */
async function solveGrid(challenge: Challenge): Promise<Action[] | null> {
  const cells = challenge.cells ?? [];
  if (!cells.length) return null;
  const content = await ask([
    {
      role: "system",
      content:
        "你在解 hCaptcha 九宫格。图里是一次挑战：上方有提示语，下方是 3x3 的图片格，按阅读顺序编号 1-9（左上=1，右下=9）。" +
        "只输出 JSON：{\"cells\":[命中的格子编号...]}，不要解释。如果提示语是「请选择所有包含 X 的图片」，就选出所有包含 X 的格子。",
    },
    {
      role: "user",
      content: [
        { type: "text", text: "提示语：" + (challenge.prompt || "（未读到，按图片判断常见目标）") },
        imagePart(challenge),
      ],
    },
  ]);
  const json = jsonOf(content);
  const picked = Array.isArray(json?.cells) ? (json.cells as unknown[]).map(Number).filter((n) => n >= 1 && n <= cells.length) : [];
  if (!picked.length) return null;
  const actions: Action[] = picked.map((n) => {
    const cell = cells[n - 1];
    return { type: "click", x: (cell?.x ?? 0) + (cell?.w ?? 0) / 2, y: (cell?.y ?? 0) + (cell?.h ?? 0) / 2 };
  });
  actions.push({ type: "submit" });
  return actions;
}

/** 点选/顺序点选：模型给归一化坐标（0–1），按给出的顺序点 */
async function solvePoints(challenge: Challenge): Promise<Action[] | null> {
  const content = await ask([
    {
      role: "system",
      content:
        "你在解点选类验证码。图片是验证码区域，坐标按左上角(0,0)、右下角(1,1)归一化。" +
        "只输出 JSON：{\"points\":[[x,y],...]}，按需要点击的顺序排列。提示语若要求依次点击某些文字/图标，就按该顺序给出它们中心点。",
    },
    {
      role: "user",
      content: [
        { type: "text", text: "提示语：" + (challenge.prompt || "（未读到）") + `；需要点 ${challenge.expected ?? 1} 下` },
        imagePart(challenge),
      ],
    },
  ]);
  const json = jsonOf(content);
  const raw = Array.isArray(json?.points) ? (json.points as unknown[]) : [];
  const points: [number, number][] = [];
  for (const p of raw) {
    if (!Array.isArray(p)) continue;
    const x = Number(p[0]);
    const y = Number(p[1]);
    if (x >= 0 && x <= 1 && y >= 0 && y <= 1) points.push([x, y]);
  }
  if (!points.length) return null;
  return [...points.map(([x, y]) => ({ type: "click" as const, x, y })), { type: "submit" }];
}
/**
 * 「Tap every X / 点击所有 X」：目标数量不固定，要让模型把**所有**命中点都给出，
 * 一个都没有就返回 null（交给人或换题），不要瞎点。
 */
async function solveTap(challenge: Challenge): Promise<Action[] | null> {
  const content = await ask([
    {
      role: "system",
      content:
        "你在解 hCaptcha 的「点击所有目标」题。图里可能有多张目标图片（比如所有电器、所有公交车、所有包含某物的图片）。" +
        "请找出**全部**符合提示语的目标，给出每个目标中心点，坐标按左上(0,0)、右下(1,1)归一化。" +
        '只输出 JSON：{"points":[[x,y],...]}。没有符合的目标就输出 {"points":[]}。不要解释。',
    },
    {
      role: "user",
      content: [{ type: "text", text: "提示语：" + (challenge.prompt || "（未读到）") }, imagePart(challenge)],
    },
  ]);
  const json = jsonOf(content);
  const raw = Array.isArray(json?.points) ? (json.points as unknown[]) : [];
  const points: [number, number][] = [];
  for (const p of raw) {
    if (!Array.isArray(p) || p.length < 2) continue;
    const x = Number(p[0]);
    const y = Number(p[1]);
    if (Number.isFinite(x) && Number.isFinite(y) && x >= 0 && x <= 1 && y >= 0 && y <= 1) points.push([x, y]);
  }
  console.log(`[solve/tap] prompt="${challenge.prompt.slice(0, 40)}" 命中 ${points.length} 个`);
  if (!points.length) return null;
  return [...points.map(([x, y]) => ({ type: "click" as const, x, y })), { type: "submit" }];
}

/**
 * 「Select the shape that is different」：图里若干相同图案，恰好一个不同。
 * 先让模型把每个图形的位置+特征列出来，再选那个不一样的 —— 直接问「哪个不同」它常常瞎蒙。
 */
async function solveOdd(challenge: Challenge, ctx?: SolveContext): Promise<Action[] | null> {
  // 先用图像分割找离群图形（比让模型「看哪个不一样」稳得多）
  if (ctx) {
    const odd = await findOddShape(ctx.cdp, ctx.pageSession, challenge.image).catch(() => null);
    if (odd) {
      console.log(`[solve/odd] CV 命中 (${odd.center.x.toFixed(2)},${odd.center.y.toFixed(2)})，跳过模型`);
      return [{ type: "click", x: odd.center.x, y: odd.center.y }, { type: "submit" }];
    }
  }
  const content = await ask([
    {
      role: "system",
      content:
        "你在解 hCaptcha 的「找出不同图形」题。图里有若干个本应相同的图案（三角/方块/圆点组成的图形），" +
        "其中一个在**旋转角度、缺一块、线条方向或排列**上不同。请逐一圈出所有图形，说明特征，再指出不同的那个。" +
        "坐标按图左上(0,0)、右下(1,1)归一化。只输出 JSON：" +
        '{"shapes":[{"center":[x,y],"note":"特征"}],"odd":0} 其中 odd 是 shapes 里那个不同图形的小标号。',
    },
    {
      role: "user",
      content: [{ type: "text", text: "提示语：" + (challenge.prompt || "（未读到）") }, imagePart(challenge)],
    },
  ]);
  const json = jsonOf(content);
  const shapes = Array.isArray(json?.shapes) ? (json.shapes as unknown[]) : [];
  const parsed: { center: [number, number]; note: string }[] = [];
  for (const s of shapes) {
    if (!s || typeof s !== "object") continue;
    const obj = s as { center?: unknown; note?: unknown };
    const c = obj.center;
    if (!Array.isArray(c) || c.length < 2) continue;
    const x = Number(c[0]);
    const y = Number(c[1]);
    if (Number.isFinite(x) && Number.isFinite(y) && x >= 0 && x <= 1 && y >= 0 && y <= 1) {
      parsed.push({ center: [x, y], note: String(obj.note ?? "") });
    }
  }
  const oddIndex = Number(json?.odd);
  console.log(
    `[solve/odd] 形状 ${parsed.length} 个, odd=${oddIndex}, 描述:`,
    parsed.map((p, i) => `${i}${i === oddIndex ? "*" : ""}(${p.center[0].toFixed(2)},${p.center[1].toFixed(2)}) ${p.note.slice(0, 12)}`).join(" | "),
  );
  const target = parsed[oddIndex];
  if (!target) return null;
  return [{ type: "click", x: target.center[0], y: target.center[1] }, { type: "submit" }];
}

/**
 * 「Click the item connected to X」这类语义单选题：先让模型把所有物品列出来（位置+一句话描述），
 * 再让它选最符合主题的那个。直接问「点哪个」模型经常挑错，列一遍再选明显稳。
 */
async function solveSemantic(challenge: Challenge): Promise<Action[] | null> {
  const content = await ask([
    {
      role: "system",
      content:
        "你在解 hCaptcha 的语义单选题。图里散落着若干卡通物品/角色，提示语要求点「和某个主题相关的那一个」。" +
        "请先把图里所有明显的物品逐个列出（中心点 + 一句话描述它是什么、在做什么），然后选出最契合提示语的那一个。" +
        "坐标按图左上(0,0)、右下(1,1)归一化。只输出 JSON：" +
        '{"items":[{"center":[x,y],"desc":"描述"}],"pick":0}，pick 是 items 里选中的下标。',
    },
    {
      role: "user",
      content: [{ type: "text", text: "提示语：" + (challenge.prompt || "（未读到）") }, imagePart(challenge)],
    },
  ]);
  const json = jsonOf(content);
  const raw = Array.isArray(json?.items) ? (json.items as unknown[]) : [];
  const items: { center: [number, number]; desc: string }[] = [];
  for (const it of raw) {
    if (!it || typeof it !== "object") continue;
    const obj = it as { center?: unknown; desc?: unknown };
    const c = obj.center;
    if (!Array.isArray(c) || c.length < 2) continue;
    const x = Number(c[0]);
    const y = Number(c[1]);
    if (Number.isFinite(x) && Number.isFinite(y) && x >= 0 && x <= 1 && y >= 0 && y <= 1) {
      items.push({ center: [x, y], desc: String(obj.desc ?? "") });
    }
  }
  const pick = Number(json?.pick ?? 0);
  console.log(
    `[solve/semantic] "${challenge.prompt.slice(0, 40)}" 物品 ${items.length} 个, pick=${pick}, 选中: ${items[pick]?.desc.slice(0, 20) ?? "?"}`,
  );
  const target = items[pick];
  if (!target) return null;
  return [{ type: "click", x: target.center[0], y: target.center[1] }, { type: "submit" }];
}


/** 滑块：优先用 canvas 差分的缺口位置；算不出来才让模型估一个 */
async function solveSlider(challenge: Challenge): Promise<Action[] | null> {
  const slider = challenge.slider;
  if (!slider) return null;
  let x = Number(slider.gap);
  let source = "cv";
  if (!Number.isFinite(x) || x <= 0 || x >= 1) {
    source = "model";
    const content = await ask([
      {
        role: "system",
        content:
          "你在解滑块验证码。图里有一条轨道和一个滑块，拼图块通常在最左侧。判断拼图块应该拖到横向什么位置才能对上缺口，" +
          "给出目标中心点在整张图里的横向比例（0–1）。只输出 JSON：{\"x\":0.42}。",
      },
      { role: "user", content: [imagePart(challenge)] },
    ]);
    const json = jsonOf(content);
    x = Number(json?.x);
  }
  if (!Number.isFinite(x) || x <= 0 || x >= 1) return null;
  console.log(`[solve/slider] x=${x.toFixed(3)} 来源=${source}${slider.gapConfidence ? " 置信度=" + slider.gapConfidence.toFixed(2) : ""}`);
  const fromX = slider.knob.x + slider.knob.w / 2;
  const fromY = slider.knob.y + slider.knob.h / 2;
  return [
    {
      type: "drag",
      path: [
        { x: fromX, y: fromY },
        { x, y: fromY },
      ],
      durationMs: 700,
    },
  ];
}
/**
 * 拖拽配对（hCaptcha「Drag the TWO shapes to their matching outlines」这类）：
 * 模型要给每个可拖动图形 → 对应轮廓的「源点、目标点」，我们逐个回放拖拽。
 */
async function solveDrag(challenge: Challenge): Promise<Action[] | null> {
  const content = await ask([
    {
      role: "system",
      content:
        "你在解拖拽类验证码。图里有可拖动的图形，也有需要用它们填上的虚线轮廓/剪影。" +
        "请找出每一对「可拖动图形 → 对应轮廓」的中心点。坐标按图左上(0,0)、右下(1,1)归一化。" +
        "只输出 JSON：{\"pairs\":[[源x,源y,目标x,目标y],...]}，按从左到右的顺序。",
    },
    {
      role: "user",
      content: [
        { type: "text", text: "提示语：" + (challenge.prompt || "（未读到，按图判断）") },
        imagePart(challenge),
      ],
    },
  ]);
  console.log("[solve/drag] model:", content.slice(0, 300));
  const json = jsonOf(content);
  const raw = Array.isArray(json?.pairs) ? (json.pairs as unknown[]) : [];
  const pairs: [number, number, number, number][] = [];
  for (const p of raw) {
    if (!Array.isArray(p) || p.length < 4) continue;
    const nums = p.map(Number);
    const [sx, sy, dx, dy] = nums as [number, number, number, number];
    if (![sx, sy, dx, dy].every((n) => Number.isFinite(n) && n >= 0 && n <= 1)) continue;
    pairs.push([sx, sy, dx, dy]);
  }
  if (!pairs.length) return null;
  console.log("[solve/drag] pairs:", JSON.stringify(pairs));
  const actions: Action[] = pairs.map(([sx, sy, dx, dy]) => ({
    type: "drag" as const,
    path: [
      { x: sx, y: sy },
      { x: dx, y: dy },
    ],
    durationMs: 700,
  }));
  // 拖拽题不会自动提交，右下角会亮起 Verify
  actions.push({ type: "submit" });
  return actions;
}

/**
 * 顺序点选（「请依次点击『某某』」）：先 OCR 出所有文字的 bbox，
 * 再按提示语里的字符顺序匹配，最后用页面 canvas 把框吸附到墨迹质心。
 * 文字的 box 比模型直接给的「点」稳一个量级，吸附再补掉最后几像素。
 */
async function solveOrder(challenge: Challenge, ctx?: SolveContext): Promise<Action[] | null> {
  const targets = extractTargets(challenge.prompt);
  if (!targets.length || !ocrEnabled()) return solvePoints(challenge);
  const items = await ocrItems(challenge).catch(() => []);
  const picked = matchTargets(items, targets);
  console.log(
    `[solve/order] 目标=${targets.join("")} OCR=${items.map((i) => i.text).slice(0, 12).join("|")} 命中=${picked.length}`,
  );
  if (picked.length < targets.length) return solvePoints(challenge);
  const boxes = picked.map((p) => p.box);
  const points = ctx
    ? await snapBoxes(ctx.cdp, ctx.pageSession, challenge.image, boxes)
    : boxes.map((b) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2, snapped: false }));
  console.log(`[solve/order] 吸附: ${points.map((p) => (p.snapped ? "墨迹" : "框心")).join(",")}`);
  return [...points.map((p) => ({ type: "click" as const, x: p.x, y: p.y })), { type: "submit" }];
}


export type SolveContext = { cdp: import("./cdp.ts").Cdp; pageSession: string };

export async function solve(challenge: Challenge, ctx?: SolveContext): Promise<Action[] | null> {
  if (!aiEnabled && !ocrEnabled()) return null;
  if (challenge.kind === "grid") return solveGrid(challenge);
  if (challenge.kind === "order") return solveOrder(challenge, ctx);
  if (challenge.kind === "click") {
    // 「Tap every X」是可变数量的多目标题，走专门的求解；其它单目标点击走 solvePoints
    // 多目标：「tap every X」「点击所有 X」；单目标：「click on the shape that ...」
    if (/different|odd one|not match|不一样|不同/i.test(challenge.prompt)) return solveOdd(challenge, ctx);
    if (/connected to|associated with|related to|belongs? to|相关/i.test(challenge.prompt)) return solveSemantic(challenge);
    // 多目标：「tap every X」「点击所有 X」；单目标：「click on the shape that ...」
    return /every|all (the|of)|所有|全部|每个/i.test(challenge.prompt) ? solveTap(challenge) : solvePoints(challenge);
  }
  if (challenge.kind === "slider") return solveSlider(challenge);
  if (challenge.kind === "drag" || challenge.kind === "rotate") return solveDrag(challenge);
  return null;
}
