import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { config, aiEnabled } from "./config.ts";
import { cdpList, cdpVersion, replay } from "./cdp.ts";
import { detectForPage, type Detected } from "./detect.ts";
import { solveAuto } from "./pipeline.ts";
import { clearPending, notifyTelegram, peekPending, pendingSummary, raiseHuman, telegramEnabled } from "./human.ts";
import { loadStats } from "./stats.ts";
import type { Action, Challenge } from "./types.ts";
import { page } from "./ui.ts";

const app = new Hono();

app.use("/api/*", async (c, next) => {
  if (!config.adminToken) return next();
  const given = c.req.header("x-admin-token") ?? c.req.query("token") ?? "";
  if (given !== config.adminToken) return c.json({ error: "需要口令", needAuth: true }, 401);
  return next();
});

type Session = Detected;
const sessions = new Map<string, Session>();
const TTL = 10 * 60_000;

function sweep(): void {
  for (const [id, s] of sessions) {
    if (Date.now() - s.challenge.createdAt > TTL) {
      s.page.close();
      sessions.delete(id);
    }
  }
}

app.get("/", (c) => c.html(page()));

app.get("/api/targets", async (c) => {
  const version = await cdpVersion();
  let targets: { id: string; url: string; title?: string }[] = [];
  let error: string | null = null;
  try {
    const list = await cdpList();
    targets = await Promise.all(
      list
        .filter((t) => t.type === "page" && !/^(chrome|devtools):/.test(t.url))
        .map(async (t) => ({ id: t.id, url: t.url })),
    );
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }
  return c.json({
    cdp: version ? { online: true, browser: version.Browser ?? "Chrome" } : { online: false },
    ai: { enabled: aiEnabled, model: aiEnabled ? config.aiModel : null },
    telegram: telegramEnabled(),
    humanTimeoutMs: config.humanTimeoutMs,
    pending: pendingSummary(),
    targets,
    error,
  });
});

/** 在指定页面里找验证码，返回归一化视图。找不到就返回 null（说明当前没有验证码）。 */
app.post("/api/challenge", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { targetId?: string };
  try {
    const detected = await detectForPage(body.targetId ?? "");
    if (!detected) return c.json({ ok: true, challenge: null });
    sweep();
    const session: Session = detected;
    sessions.set(detected.challenge.id, session);
    return c.json({ ok: true, challenge: detected.challenge });
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
  }
});

app.get("/api/challenge/:id", (c) => {
  const s = sessions.get(c.req.param("id"));
  if (!s) return c.json({ error: "这次挑战已过期，请重新抓取" }, 404);
  return c.json({ ok: true, challenge: s.challenge });
});

/** 覆盖题型（检测猜错时用） */
app.patch("/api/challenge/:id", async (c) => {
  const s = sessions.get(c.req.param("id"));
  if (!s) return c.json({ error: "这次挑战已过期" }, 404);
  const body = (await c.req.json().catch(() => ({}))) as { kind?: Challenge["kind"] };
  if (body.kind) s.challenge.kind = body.kind;
  return c.json({ ok: true, challenge: s.challenge });
});

async function afterActions(session: Session, actions: Action[], waitMs: number) {
  await replay(
    {
      page: session.page,
      pageSession: session.pageSession,
      contextId: session.contextId,
      ...(session.frameSession ? { frameSession: session.frameSession } : {}),
      rect: session.rect,
    },
    session.size,
    actions,
  );
  await new Promise((r) => setTimeout(r, Math.min(Math.max(waitMs, 1000), 15000)));
  // 回放后重新抓一次：还有题目 = 没过；没有了 = 可能过了
  const next = await detectForPage(session.pageTargetId).catch(() => null);
  if (!next) {
    const pageText = await session.page.evaluate<string>("document.body.innerText.slice(0, 300)", session.pageSession).catch(() => "");
    sessions.delete(session.challenge.id);
    session.page.close();
    return { ok: true as const, challenge: null, pageText: pageText ?? "" };
  }
  session.page.close();
  // 旧 challenge id 必须清掉，否则后续请求会打在已关闭的 CDP 连接上（表现为「CDP 超时」）
  sessions.delete(session.challenge.id);
  const updated: Session = next;
  sessions.set(next.challenge.id, updated);
  return { ok: true as const, challenge: next.challenge };
}

/** 人工/AI 给的动作：回放 → 重新抓题 → 返回新题目或「已通过」 */
app.post("/api/challenge/:id/actions", async (c) => {
  const session = sessions.get(c.req.param("id"));
  if (!session) return c.json({ error: "这次挑战已过期，请重新抓取" }, 404);
  const body = (await c.req.json().catch(() => ({}))) as { actions?: Action[]; waitMs?: number };
  if (!Array.isArray(body.actions) || !body.actions.length) return c.json({ error: "没有动作" }, 400);
  try {
    const oldId = session.challenge.id;
    // 人工正在处理时，冷却/自动逻辑不再干预；提交后把「待人工」迁到新题目上
    const wasHuman = Boolean(peekPending(oldId));
    const result = await afterActions(session, body.actions, body.waitMs ?? 4000);
    clearPending(oldId);
    if (result.challenge) {
      // 换了一道题：还是人工在解，就把倒计时挪到新题
      if (wasHuman) {
        const task = await raiseHuman(result.challenge, "继续人工（上一题未通过）");
        return c.json({
          ...result,
          pending: { id: task.id, secondsLeft: Math.round((task.expiresAt - Date.now()) / 1000), notified: task.notified },
        });
      }
      return c.json(result);
    }
    // 通过了：通知一声并清掉待办
    if (wasHuman) await notifyTelegram("✅ 验证已通过，不用再点了");
    return c.json(result);
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
  }
});

/** 自动解；解不出来就挂起成「待人工」并推提醒（不再调用任何第三方打码平台） */
app.post("/api/challenge/:id/solve", async (c) => {
  const session = sessions.get(c.req.param("id"));
  if (!session) return c.json({ error: "这次挑战已过期，请重新抓取" }, 404);
  try {
    const report = await solveAuto(session.challenge, {
      cdp: session.page,
      pageSession: session.pageSession,
      pageTargetId: session.pageTargetId,
    });
    if (report.status === "cooldown") {
      const mins = Math.ceil(report.cooldownMs / 60_000);
      return c.json(
        { error: `这个题型刚失败过，冷却中（还剩 ${mins} 分钟）；可以直接人工点选`, cooldownMs: report.cooldownMs },
        429,
      );
    }
    if (report.status === "needs_human") {
      const task = await raiseHuman(session.challenge, report.error);
      return c.json({
        ok: true,
        needsHuman: true,
        pending: { id: task.id, secondsLeft: Math.round((task.expiresAt - Date.now()) / 1000), notified: task.notified, telegram: telegramEnabled() },
        error: report.error,
      });
    }
    return c.json({
      ...(await afterActions(session, report.actions, 5000)),
      solvedBy: report.by,
      mode: "actions",
      ms: report.ms,
    });
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
  }
});

/** 待人工的题（面板/TG 都在这里看） */
app.get("/api/pending", (c) =>
  c.json({ pending: pendingSummary(), telegram: telegramEnabled(), timeoutMs: config.humanTimeoutMs }),
);

/** 主动把当前题挂成待人工（自动解不出来时面板会调；也可以手动点「我来解」） */
app.post("/api/challenge/:id/human", async (c) => {
  const session = sessions.get(c.req.param("id"));
  if (!session) return c.json({ error: "这次挑战已过期，请重新抓取" }, 404);
  const body = (await c.req.json().catch(() => ({}))) as { reason?: string };
  const task = await raiseHuman(session.challenge, body.reason ?? "手动转人工");
  return c.json({
    ok: true,
    pending: { id: task.id, secondsLeft: Math.round((task.expiresAt - Date.now()) / 1000), notified: task.notified },
  });
});

/** 各题型成功率（local = 自动解，human = 人工解） */
app.get("/api/stats", (c) =>
  c.json({
    stats: loadStats(),
    telegram: telegramEnabled(),
    humanTimeoutMs: config.humanTimeoutMs,
  }),
);

app.delete("/api/challenge/:id", (c) => {
  const s = sessions.get(c.req.param("id"));
  if (s) {
    s.page.close();
    sessions.delete(c.req.param("id"));
    clearPending(c.req.param("id"));
  }
  return c.json({ ok: true });
});

serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
  console.log(`[captcha-bridge] http://${config.host}:${info.port}  (CDP: ${config.cdpBase}, AI: ${aiEnabled ? config.aiModel : "off"})`);
});
