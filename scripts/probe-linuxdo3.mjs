// linux.do：点登录 → 过 hCaptcha → 看是否进入「密码错误」阶段（那就算验证码过了）
const B = "http://127.0.0.1:8795";
const TOKEN = process.env.ADMIN_TOKEN || "";
const CDP = "http://127.0.0.1:9222";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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

const pageState = async (label) => {
  const r = await cdp.evaluate(
    `JSON.stringify({
      hcap: (() => { const el = document.querySelector('input[name="h-captcha-response"], textarea[name="h-captcha-response"]'); return el ? (el.value || '').length : -1; })(),
      msg: (document.querySelector('.alert-error, #login-alert, .frow > .alert, .alert') || {}).innerText || '',
      body: (document.body.innerText || '').replace(/\\n+/g, ' | ').slice(0, 150)
    })`,
    s,
  );
  console.log(`[${label}]`, r);
};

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
await pageState("点登录后");

let det = await call("POST", "/api/challenge", { targetId: tab.id });
console.log("detect:", det.d.challenge ? `${det.d.challenge.provider}/${det.d.challenge.kind} ${det.d.challenge.size.w}x${det.d.challenge.size.h}` : "null");

if (det.d.challenge) {
  // 复选框 → 点开
  if (det.d.challenge.kind === "click" && det.d.challenge.size.w < 400) {
    const r = await call("POST", `/api/challenge/${det.d.challenge.id}/actions`, { actions: [{ type: "click", x: 0.5, y: 0.5 }], waitMs: 9000 });
    det = r;
    console.log("点开复选框:", det.d.challenge ? `${det.d.challenge.kind} · ${det.d.challenge.prompt.slice(0, 50)}` : "无题");
  }
  if (det.d.challenge) {
    const fs = await import("node:fs");
    fs.writeFileSync("../out/ld-captcha.jpg", Buffer.from(det.d.challenge.image.split(",")[1], "base64"));
    const solved = await call("POST", `/api/challenge/${det.d.challenge.id}/solve`);
    console.log("solve:", solved.status, solved.d.challenge ? "还有题 " + solved.d.challenge.kind : "题目消失", solved.d.solvedBy || "");
    await sleep(6000);
    await pageState("solve 后");
    const after = await call("POST", "/api/challenge", { targetId: tab.id });
    console.log("再抓:", after.d.challenge ? after.d.challenge.kind : "null");
  }
}
cdp.close();
