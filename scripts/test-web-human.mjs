// 验证「网页人工选」整条链路：挂起 → 待人工列表(带图) → 取题目 → 提交 → 看是否通过
const B = "http://127.0.0.1:8795";
const TOKEN = process.env.ADMIN_TOKEN;
const CDP = "http://127.0.0.1:9222";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const call = (method, path, body) =>
  fetch(B + path + (path.includes("?") ? "&" : "?") + "token=" + encodeURIComponent(TOKEN), {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  }).then(async (r) => {
    const d = await r.json().catch(() => ({}));
    return { status: r.status, d };
  });

const { solve } = await import("../out/src/solve.ts");

async function tokenOf(pageTargetId) {
  const ver = await fetch(CDP + "/json/version").then((r) => r.json());
  const ws = new WebSocket(ver.webSocketDebuggerUrl);
  let seq = 0;
  const waiters = new Map();
  ws.addEventListener("message", (ev) => {
    const m = JSON.parse(String(ev.data));
    if (typeof m.id !== "number") return;
    const w = waiters.get(m.id);
    if (!w) return;
    waiters.delete(m.id);
    m.error ? w.reject(new Error(m.error.message)) : w.resolve(m.result);
  });
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      waiters.set(id, { resolve, reject });
      ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
    });
  const { sessionId } = await send("Target.attachToTarget", { targetId: pageTargetId, flatten: true });
  await send("Runtime.enable", {}, sessionId);
  const r = await send(
    "Runtime.evaluate",
    { expression: `(() => { try { const t = hcaptcha.getResponse(); return t ? 'TOKEN(' + t.length + ')' : 'EMPTY'; } catch (e) { return 'ERR'; } })()`, returnByValue: true },
    sessionId,
  );
  ws.close();
  return r.result.value;
}

const tab = await fetch(CDP + "/json/new?" + encodeURIComponent("https://accounts.hcaptcha.com/demo"), { method: "PUT" }).then((r) => r.json());
await sleep(6500);

let det = (await call("POST", "/api/challenge", { targetId: tab.id })).d;
if (!det.challenge) {
  console.log("没抓到题");
  process.exit(0);
}
if (det.challenge.kind === "click" && det.challenge.size.w < 400) {
  det = (await call("POST", `/api/challenge/${det.challenge.id}/actions`, { actions: [{ type: "click", x: 0.5, y: 0.5 }], waitMs: 9000 })).d;
}
const challenge = det.challenge;
if (!challenge) {
  console.log("点开复选框后没有题");
  process.exit(0);
}
console.log("① 题目:", challenge.kind, "|", challenge.prompt.slice(0, 50));

// 1) 挂成待人工
const human = await call("POST", `/api/challenge/${challenge.id}/human`, { reason: "web 人工测试" });
console.log("② 挂起:", human.status, JSON.stringify(human.d.pending));

// 2) 待人工列表要带图
const pend = (await call("GET", "/api/pending")).d;
const item = pend.pending.find((p) => p.id === challenge.id);
console.log("③ 待人工列表:", item ? `有 ${pend.pending.length} 条，image=${item.image ? item.image.slice(0, 30) + "…" : "无"}，剩余 ${item.secondsLeft}s` : "没找到");

// 3) 面板点「去解」= GET /api/challenge/:id
const got = await call("GET", `/api/challenge/${challenge.id}`);
console.log("④ 取题目:", got.status, got.d.challenge ? `kind=${got.d.challenge.kind} 图=${got.d.challenge.image.slice(0, 24)}…` : "过期");

// 4) 人看图给答案（这里用本地求解器代劳，等价于人在图上点）
const actions = await solve(challenge, {
  cdp: {
    evaluate: async (expr, sessionId) => {
      const ver = await fetch(CDP + "/json/version").then((r) => r.json());
      const ws = new WebSocket(ver.webSocketDebuggerUrl);
      let seq = 0;
      const waiters = new Map();
      const { sessionId: pageS } = await new Promise((resolve, reject) => {
        ws.addEventListener("message", (ev) => {
          const m = JSON.parse(String(ev.data));
          if (typeof m.id !== "number") return;
          const w = waiters.get(m.id);
          if (!w) return;
          waiters.delete(m.id);
          m.error ? w.reject(new Error(m.error.message)) : w.resolve(m.result);
        });
        ws.addEventListener("open", () => {
          const id = ++seq;
          waiters.set(id, {
            resolve: (r) => resolve({ sessionId: r.sessionId }),
            reject,
          });
          ws.send(JSON.stringify({ id, method: "Target.attachToTarget", params: { targetId: tab.id, flatten: true } }));
        });
      });
      const send = (method, params, sid) =>
        new Promise((res2, rej2) => {
          const id = ++seq;
          waiters.set(id, { resolve: res2, reject: rej2 });
          ws.send(JSON.stringify({ id, method, params, ...(sid ? { sessionId: sid } : {}) }));
        });
      await send("Runtime.enable", {}, pageS);
      return (await send("Runtime.evaluate", { expression: expr, returnByValue: true }, sessionId ?? pageS)).result.value;
    },
  },
  pageSession: "",
});
console.log("⑤ 人工答案动作数:", actions ? actions.length : 0);

if (actions) {
  const res = await call("POST", `/api/challenge/${challenge.id}/actions`, { actions, waitMs: 7000 });
  console.log("⑥ 提交:", res.status, res.d.challenge ? "还有题 " + res.d.challenge.kind : "题目消失");
}
await sleep(3000);
console.log("⑦ hcaptcha.getResponse():", await tokenOf(tab.id));
const pend2 = (await call("GET", "/api/pending")).d;
console.log("⑧ 待人工列表:", pend2.pending.length, "条", pend2.pending.map((p) => p.id.slice(0, 8)).join(","));
await fetch(CDP + "/json/close/" + tab.id).catch(() => {});
