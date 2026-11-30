// 复现一次并截图：linux.do 登录页 hCaptcha 通过后的证据
const B = "http://127.0.0.1:8795";
const TOKEN = process.env.ADMIN_TOKEN || "";
const CDP = "http://127.0.0.1:9222";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fs = await import("node:fs");
const { Cdp } = await import("../out/src/cdp.ts");

const call = (method, path, body) =>
  fetch(B + path + (path.includes("?") ? "&" : "?") + "token=" + encodeURIComponent(TOKEN), {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  }).then(async (r) => ({ status: r.status, d: await r.json().catch(() => ({})) }));

const tab = await fetch(CDP + "/json/new?" + encodeURIComponent("https://linux.do/login"), { method: "PUT" }).then((r) => r.json());
await sleep(8000);
const cdp = await Cdp.connect();
const s = await cdp.attach(tab.id);
await cdp.send("Page.enable", {}, s);
await cdp.send("Runtime.enable", {}, s);

await cdp.evaluate(
  `(() => {
     const u = document.querySelector('#login-account-name');
     const p = document.querySelector('#login-account-password');
     const set = (el, v) => { el.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); };
     if (u && p) { set(u, 'probe@example.com'); set(p, 'x12345678'); }
     document.querySelector('#login-button')?.click();
   })()`,
  s,
);
await sleep(7000);

let det = await call("POST", "/api/challenge", { targetId: tab.id });
console.log("① detect:", det.d.challenge ? `${det.d.challenge.provider}/${det.d.challenge.kind} ${det.d.challenge.size.w}x${det.d.challenge.size.h}` : "null");
let ch = det.d.challenge;
if (ch && ch.kind === "click" && ch.size.w < 400) {
  const r = await call("POST", `/api/challenge/${ch.id}/actions`, { actions: [{ type: "click", x: 0.5, y: 0.5 }], waitMs: 9000 });
  ch = r.d.challenge;
  console.log("② 点开:", ch ? `${ch.kind} · ${ch.prompt.slice(0, 50)}` : "无题");
}
if (ch) {
  fs.writeFileSync("../out/ld-challenge.jpg", Buffer.from(ch.image.split(",")[1], "base64"));
  const sv = await call("POST", `/api/challenge/${ch.id}/solve`);
  console.log("③ solve:", sv.status, sv.d.challenge ? "还有题" : "过了", sv.d.solvedBy || "");
  await sleep(6000);
}

const state = await cdp.evaluate(
  `JSON.stringify({
     token: (() => { const el = document.querySelector('input[name="h-captcha-response"], textarea[name="h-captcha-response"]'); return el ? (el.value || '').length : -1; })(),
     tokenHead: (() => { const el = document.querySelector('input[name="h-captcha-response"], textarea[name="h-captcha-response"]'); return el && el.value ? el.value.slice(0, 40) : ''; })(),
     body: (document.body.innerText || '').replace(/\\n+/g, ' | ').slice(0, 200)
   })`,
  s,
);
console.log("④ 页面状态:", state);

// 整页截图
const full = await cdp.send("Page.captureScreenshot", { format: "jpeg", quality: 85 }, s);
fs.writeFileSync("../out/ld-success-full.jpg", Buffer.from(full.data, "base64"));

// 只截 hCaptcha 控件那块（通过后是绿色的勾）
const box = await cdp.evaluate(
  `JSON.stringify((() => {
     const f = [...document.querySelectorAll('iframe')].find((x) => /hcaptcha/.test(x.src || '') && x.getBoundingClientRect().width > 200 && x.getBoundingClientRect().height > 40);
     if (!f) return null;
     const r = f.getBoundingClientRect();
     return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
   })())`,
  s,
);
console.log("控件位置:", box);
if (box && box !== "null") {
  const b = JSON.parse(box);
  const c = await cdp.send("Page.captureScreenshot", {
    format: "jpeg",
    quality: 92,
    clip: { x: b.x - 6, y: b.y - 6, width: b.w + 12, height: b.h + 12, scale: 2 },
  }, s);
  fs.writeFileSync("../out/ld-success-widget.jpg", Buffer.from(c.data, "base64"));
}
cdp.close();
