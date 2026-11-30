// 极验滑块：抓题 → 看 CV gap → 解 → 轮询结果文案
const B = "http://127.0.0.1:8795";
const CDP = "http://127.0.0.1:9222";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const post = (p, body) =>
  fetch(B + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) }).then(async (r) => {
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(p + " -> " + r.status + " " + JSON.stringify(d).slice(0, 200));
    return d;
  });

const t = await fetch(CDP + "/json/new?" + encodeURIComponent("https://www.geetest.com/en/demo"), { method: "PUT" }).then((r) => r.json());
await sleep(8000);

// 用 CDP 点开：切 Slide 模式 → 点控件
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
const { sessionId } = await send("Target.attachToTarget", { targetId: t.id, flatten: true });
await send("Runtime.enable", {}, sessionId);

async function clickExpr(expr) {
  const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true }, sessionId);
  const v = r.result.value;
  if (typeof v !== "string" || !v.startsWith("{")) return v;
  const p = JSON.parse(v);
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y }, sessionId);
  await sleep(120);
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x: p.x, y: p.y, button: "left", clickCount: 1 }, sessionId);
  await sleep(80);
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: p.x, y: p.y, button: "left", clickCount: 1 }, sessionId);
  return "ok";
}

const centerOf = (sel) => `(() => {
  const list = [...document.querySelectorAll(${JSON.stringify(sel)})].map((e) => e.getBoundingClientRect()).filter((r) => r.width > 10);
  const b = list[list.length - 1];
  if (!b) return 'none';
  return JSON.stringify({ x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) });
})()`;

console.log("slide:", await clickExpr(`(() => {
  const el = [...document.querySelectorAll('button')].find((e) => (e.innerText || '').includes('Slide CAPTCHA'));
  if (!el) return 'none';
  const b = el.getBoundingClientRect();
  return JSON.stringify({ x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) });
})()`));
await sleep(2500);
console.log("open:", await clickExpr(centerOf(".geetest_btn_click")));
await sleep(6000);

const det = await post("/api/challenge", { targetId: t.id });
console.log("detect:", det.challenge ? { kind: det.challenge.kind, size: det.challenge.size, gap: det.challenge.slider?.gap, conf: det.challenge.slider?.gapConfidence } : "none");

if (det.challenge) {
  let solved;
  try {
    solved = await post(`/api/challenge/${det.challenge.id}/solve`);
    console.log("solve:", solved.challenge ? "还有题" : "题目消失");
  } catch (e) {
    console.log("solve FAILED:", e.message);
  }
  // 轮询控件文案，看 geetest 有没有认可
  for (let i = 0; i < 8; i += 1) {
    const r = await send("Runtime.evaluate", {
      expression: `(() => {
        const holder = document.querySelector('.geetest_holder');
        const box = document.querySelector('.geetest_box');
        return JSON.stringify({
          holder: holder ? (holder.innerText || '').replace(/\\n/g, ' | ').slice(0, 60) : null,
          boxVisible: box ? box.getBoundingClientRect().width > 10 : false
        });
      })()`,
      returnByValue: true,
    }, sessionId);
    console.log(`t+${i + 1}s`, r.result.value);
    await sleep(1000);
  }
}
ws.close();
