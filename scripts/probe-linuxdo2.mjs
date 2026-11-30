// linux.do 登录页：填一组假账号 + 点登录，看 Turnstile 到底在什么时候出现、bridge 认不认
const B = "http://127.0.0.1:8795";
const TOKEN = process.env.ADMIN_TOKEN || "";
const CDP = "http://127.0.0.1:9222";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fs = await import("node:fs");

const call = (method, path, body) =>
  fetch(B + path + (path.includes("?") ? "&" : "?") + "token=" + encodeURIComponent(TOKEN), {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  }).then(async (r) => ({ status: r.status, d: await r.json().catch(() => ({})) }));

const tab = await fetch(CDP + "/json/new?" + encodeURIComponent("https://linux.do/login"), { method: "PUT" }).then((r) => r.json());
await sleep(8000);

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
const { sessionId } = await send("Target.attachToTarget", { targetId: tab.id, flatten: true });
await send("Page.enable", {}, sessionId);
await send("Runtime.enable", {}, sessionId);

const probe = async (label) => {
  const r = await send("Runtime.evaluate", {
    expression: `JSON.stringify({
      body: (document.body.innerText || '').replace(/\\n+/g, ' | ').slice(0, 200),
      iframes: [...document.querySelectorAll('iframe')].map((f) => [(f.src || '').slice(0, 70), Math.round(f.getBoundingClientRect().width), Math.round(f.getBoundingClientRect().height)]),
      token: (() => { const el = document.querySelector('input[name="cf-turnstile-response"], textarea[name="cf-turnstile-response"]'); return el ? (el.value || '').length : -1; })(),
      err: (document.querySelector('.alert-error, .error, #login-error, .fancy-title') || {}).innerText || ''
    })`,
    returnByValue: true,
  }, sessionId);
  console.log(`[${label}]`, r.result.value);
};

await probe("初始");

// 填假账号 → 点登录（只为看验证码行为，不会登进去）
const filled = await send("Runtime.evaluate", {
  expression: `(() => {
     const u = document.querySelector('#login-account-name') || document.querySelector('input[name=username]');
     const p = document.querySelector('#login-account-password') || document.querySelector('input[name=password]');
     if (!u || !p) return 'inputs-missing';
     const set = (el, v) => {
       el.focus();
       const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
       setter.call(el, v);
       el.dispatchEvent(new Event('input', { bubbles: true }));
     };
     set(u, 'probe-' + Math.random().toString(36).slice(2, 8) + '@example.com');
     set(p, 'x' + Math.random().toString(36).slice(2, 10));
     return 'filled';
   })()`,
  returnByValue: true,
}, sessionId);
console.log("填表:", filled.result.value);
await sleep(600);

const clicked = await send("Runtime.evaluate", {
  expression: `(() => { const b = document.querySelector('#login-button, button[type=submit], .btn-primary'); if (!b) return 'no-button'; b.click(); return (b.innerText || '').trim(); })()`,
  returnByValue: true,
}, sessionId);
console.log("点登录:", clicked.result.value);

for (const wait of [3000, 6000, 8000]) {
  await sleep(wait);
  await probe(`+${wait}ms`);
}

const det = await call("POST", "/api/challenge", { targetId: tab.id });
console.log("bridge detect:", det.status, det.d.challenge ? { provider: det.d.challenge.provider, kind: det.d.challenge.kind, size: det.d.challenge.size } : "null");
if (det.d.challenge) {
  fs.writeFileSync("../out/ld-challenge.jpg", Buffer.from(det.d.challenge.image.split(",")[1], "base64"));
  const s = await call("POST", `/api/challenge/${det.d.challenge.id}/solve`);
  console.log("bridge solve:", s.status, JSON.stringify(s.d).slice(0, 240));
  await sleep(5000);
  await probe("solve 后");
}

const shot = await send("Page.captureScreenshot", { format: "jpeg", quality: 80 }, sessionId);
fs.writeFileSync("../out/ld-after-login.jpg", Buffer.from(shot.data, "base64"));
console.log("截图: ../out/ld-after-login.jpg");
ws.close();
await fetch(CDP + "/json/close/" + tab.id).catch(() => {});
