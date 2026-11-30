// 人工兜底端到端：抓题 → 挂起待人工 → 模拟人点 → 看是否拿到 token
const B = "http://127.0.0.1:8795";
const CDP = "http://127.0.0.1:9222";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const post = (p, body) =>
  fetch(B + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) }).then(
    async (r) => {
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(p + " -> " + r.status + " " + JSON.stringify(d).slice(0, 160));
      return d;
    },
  );
const get = (p) => fetch(B + p).then((r) => r.json());

const t = await fetch(CDP + "/json/new?" + encodeURIComponent("https://accounts.hcaptcha.com/demo"), { method: "PUT" }).then((r) => r.json());
await sleep(6500);

const targets = await get("/api/targets");
console.log("telegram:", targets.telegram, "humanTimeoutMs:", targets.humanTimeoutMs, "pending:", targets.pending.length);

let det = await post("/api/challenge", { targetId: t.id });
if (!det.challenge) {
  console.log("没抓到题");
  process.exit(0);
}
console.log("① 抓到:", det.challenge.kind, det.challenge.size);
if (det.challenge.kind === "click" && det.challenge.size.w < 400) {
  const r = await post(`/api/challenge/${det.challenge.id}/actions`, { actions: [{ type: "click", x: 0.5, y: 0.5 }], waitMs: 8000 });
  det = r;
  console.log("② 点开复选框后:", det.challenge ? det.challenge.kind + " / " + det.challenge.prompt.slice(0, 50) : "无题");
}
if (!det.challenge) process.exit(0);

// ③ 转人工（等价于「自动解失败」）
const human = await post(`/api/challenge/${det.challenge.id}/human`, { reason: "测试：自动解失败" });
console.log("③ 挂起待人工:", human.pending);
const pend = await get("/api/pending");
console.log("   待人工列表:", JSON.stringify(pend.pending));

// ④ 模拟人：按题型给出动作
const ch = det.challenge;
let actions = null;
const fs = await import("node:fs");
fs.writeFileSync("../out/human-challenge.jpg", Buffer.from(ch.image.split(",")[1], "base64"));
if (ch.kind === "drag") {
  // 人眼看到的是「把形状拖到剪影」，这里点两个保守位置（只为验证通道，不保证过）
  actions = [
    { type: "drag", path: [{ x: 0.85, y: 0.35 }, { x: 0.25, y: 0.35 }], durationMs: 700 },
    { type: "drag", path: [{ x: 0.85, y: 0.65 }, { x: 0.25, y: 0.65 }], durationMs: 700 },
    { type: "submit" },
  ];
} else if (ch.kind === "grid" && ch.cells) {
  actions = [{ type: "click", x: ch.cells[0].x + ch.cells[0].w / 2, y: ch.cells[0].y + ch.cells[0].h / 2 }, { type: "submit" }];
} else {
  actions = [{ type: "click", x: 0.5, y: 0.5 }, { type: "submit" }];
}
const res = await post(`/api/challenge/${ch.id}/actions`, { actions, waitMs: 7000 });
console.log("④ 提交后:", res.challenge ? "还有题 " + res.challenge.kind : "题目消失");

// ⑤ 看页面 token
const ver = await fetch(CDP + "/json/version").then((r) => r.json());
const ws = new WebSocket(ver.webSocketDebuggerUrl);
let seq = 0;
const pendingMsgs = new Map();
ws.addEventListener("message", (ev) => {
  const m = JSON.parse(String(ev.data));
  if (typeof m.id !== "number") return;
  const p = pendingMsgs.get(m.id);
  if (!p) return;
  pendingMsgs.delete(m.id);
  m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result);
});
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
const send = (method, params = {}, sessionId) =>
  new Promise((resolve, reject) => {
    const id = ++seq;
    pendingMsgs.set(id, { resolve, reject });
    ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
  });
const { sessionId } = await send("Target.attachToTarget", { targetId: t.id, flatten: true });
await send("Runtime.enable", {}, sessionId);
const tok = await send("Runtime.evaluate", {
  expression: `(() => { try { const x = hcaptcha.getResponse(); return x ? 'TOKEN(' + x.length + ')' : 'EMPTY'; } catch (e) { return 'ERR ' + e.message; } })()`,
  returnByValue: true,
}, sessionId);
console.log("⑤ hcaptcha.getResponse():", tok.result.value);

const pend2 = await get("/api/pending");
console.log("⑥ 提交后待人工列表应为空:", JSON.stringify(pend2.pending));
ws.close();
await fetch(CDP + "/json/close/" + t.id).catch(() => {});
