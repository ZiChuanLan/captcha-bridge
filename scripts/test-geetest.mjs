// 在极验 demo 上走一遍 bridge：打开面板 → 抓题目 → AI/CV 解
const B = "http://127.0.0.1:8795";
const CDP = "http://127.0.0.1:9222";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const post = (p, body) =>
  fetch(B + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) }).then(async (r) => {
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(p + " -> " + r.status + " " + JSON.stringify(d).slice(0, 200));
    return d;
  });

const created = await fetch(CDP + "/json/new?" + encodeURIComponent("https://www.geetest.com/en/adaptive-captcha-demo"), { method: "PUT" }).then((r) => r.json());
console.log("tab:", created.id);
await sleep(7000);

// 直接在页面里点开验证码（geetest 的按钮需要真实鼠标事件）
const ver = await fetch(CDP + "/json/version").then((r) => r.json());
const ws = new WebSocket(ver.webSocketDebuggerUrl);
let seq = 0;
const pending = new Map();
ws.addEventListener("message", (ev) => {
  const m = JSON.parse(String(ev.data));
  if (typeof m.id !== "number") return;
  const p = pending.get(m.id);
  if (!p) return;
  pending.delete(m.id);
  m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result);
});
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
const send = (method, params = {}, sessionId) =>
  new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
  });
const { sessionId } = await send("Target.attachToTarget", { targetId: created.id, flatten: true });
await send("Runtime.enable", {}, sessionId);

const btn = await send(
  "Runtime.evaluate",
  {
    expression: `(() => {
      const el = document.querySelector('.geetest_btn_click, .geetest_content, .geetest_holder');
      if (!el) return 'none';
      const r = el.getBoundingClientRect();
      return JSON.stringify({ x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) });
    })()`,
    returnByValue: true,
  },
  sessionId,
);
console.log("btn:", btn.result.value);
if (typeof btn.result.value === "string" && btn.result.value.startsWith("{")) {
  const p = JSON.parse(btn.result.value);
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y }, sessionId);
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x: p.x, y: p.y, button: "left", clickCount: 1 }, sessionId);
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: p.x, y: p.y, button: "left", clickCount: 1 }, sessionId);
}
await sleep(5000);

const dump = await send(
  "Runtime.evaluate",
  {
    expression: `(() => {
      const r = (el) => { const b = el.getBoundingClientRect(); return [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)]; };
      return JSON.stringify({
        panels: [...document.querySelectorAll('[class*=geetest]')].map((e) => [String(e.className).slice(0, 60), ...r(e)]).filter((x) => x[3] > 60).slice(0, 10),
        canvases: [...document.querySelectorAll('canvas')].map((c) => [String(c.className).slice(0, 40), c.width, c.height, ...r(c)]),
      });
    })()`,
    returnByValue: true,
  },
  sessionId,
);
console.log("dom:", dump.result.value);
ws.close();

const det = await post("/api/challenge", { targetId: created.id });
console.log("detect:", det.challenge ? { provider: det.challenge.provider, kind: det.challenge.kind, prompt: det.challenge.prompt.slice(0, 60), size: det.challenge.size, gap: det.challenge.slider?.gap } : "none");
if (det.challenge) {
  try {
    const solved = await post(`/api/challenge/${det.challenge.id}/solve`);
    console.log("solve:", solved.challenge ? "还有题 " + solved.challenge.kind : "过了/无题");
  } catch (e) {
    console.log("solve FAILED:", e.message);
  }
}
