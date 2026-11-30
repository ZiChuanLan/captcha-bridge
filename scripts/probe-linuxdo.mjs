// 探 linux.do 登录页：看看它到底弹什么验证码，bridge 认不认得、能不能解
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
console.log("tab:", tab.id);
await sleep(9000);

// 直接读页面信息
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

const info = await send("Runtime.evaluate", {
  expression: `JSON.stringify({
    title: document.title,
    url: location.href,
    body: (document.body.innerText || '').replace(/\\n+/g, ' | ').slice(0, 400),
    iframes: [...document.querySelectorAll('iframe')].map((f) => (f.src || '').slice(0, 80)),
    sitekeys: [...document.querySelectorAll('[data-sitekey]')].map((e) => [String(e.className).slice(0, 30), e.getAttribute('data-sitekey')]),
    turnstile: document.querySelectorAll('.cf-turnstile, [class*=turnstile]').length,
    hcaptcha: document.querySelectorAll('.h-captcha, [class*=h-captcha]').length,
    inputs: [...document.querySelectorAll('input')].map((i) => [i.type, i.name || i.id || '', i.placeholder || ''])
  })`,
  returnByValue: true,
}, sessionId);
console.log("页面:", info.result.value);

const shot = await send("Page.captureScreenshot", { format: "jpeg", quality: 80 }, sessionId);
fs.writeFileSync("../out/ld-login.jpg", Buffer.from(shot.data, "base64"));
console.log("截图: ../out/ld-login.jpg", Buffer.from(shot.data, "base64").length, "bytes");

// 让 bridge 认一下
const det = await call("POST", "/api/challenge", { targetId: tab.id });
console.log("bridge detect:", det.status, det.d.challenge ? { provider: det.d.challenge.provider, kind: det.d.challenge.kind, prompt: det.d.challenge.prompt.slice(0, 60), size: det.d.challenge.size } : "null");
if (det.d.challenge) {
  fs.writeFileSync("../out/ld-challenge.jpg", Buffer.from(det.d.challenge.image.split(",")[1], "base64"));
  const s = await call("POST", `/api/challenge/${det.d.challenge.id}/solve`);
  console.log("bridge solve:", s.status, JSON.stringify(s.d).slice(0, 220));
  await sleep(4000);
  const again = await call("POST", "/api/challenge", { targetId: tab.id });
  console.log("再来一次:", again.d.challenge ? again.d.challenge.kind + " / " + again.d.challenge.prompt.slice(0, 50) : "没有验证码了（可能通过或被拦）");
}
ws.close();
