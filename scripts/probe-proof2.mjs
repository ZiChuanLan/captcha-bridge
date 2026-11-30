// 反复试直到弹出 hCaptcha：过掉它并截图（token 长度是硬证据）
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

const submitFake = `(() => {
  const u = document.querySelector('#login-account-name');
  const p = document.querySelector('#login-account-password');
  const set = (el, v) => { el.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); };
  if (u && p) { set(u, 'probe@example.com'); set(p, 'x12345678'); }
  document.querySelector('#login-button')?.click();
})()`;

const tokenOf = `JSON.stringify({
  token: (() => { const el = document.querySelector('input[name="h-captcha-response"], textarea[name="h-captcha-response"]'); return el ? (el.value || '').length : -1; })(),
  head: (() => { const el = document.querySelector('input[name="h-captcha-response"], textarea[name="h-captcha-response"]'); return el && el.value ? el.value.slice(0, 32) : ''; })()
})`;

const tab = await fetch(CDP + "/json/new?" + encodeURIComponent("https://linux.do/login"), { method: "PUT" }).then((r) => r.json());
await sleep(8000);
const cdp = await Cdp.connect();
const s = await cdp.attach(tab.id);
await cdp.send("Page.enable", {}, s);
await cdp.send("Runtime.enable", {}, s);

let done = false;
for (let attempt = 1; attempt <= 4 && !done; attempt += 1) {
  await cdp.evaluate(submitFake, s);
  await sleep(8000);
  let det = await call("POST", "/api/challenge", { targetId: tab.id });
  let ch = det.d.challenge;
  console.log(`#${attempt} detect:`, ch ? `${ch.kind} ${ch.size.w}x${ch.size.h}` : "null");

  if (ch && ch.kind === "click" && ch.size.w < 400) {
    const r = await call("POST", `/api/challenge/${ch.id}/actions`, { actions: [{ type: "click", x: 0.5, y: 0.5 }], waitMs: 9000 });
    ch = r.d.challenge;
    console.log(`#${attempt} 点开复选框:`, ch ? `${ch.kind} · ${ch.prompt.slice(0, 50)}` : "无题");
  }
  if (!ch) {
    await cdp.navigate("https://linux.do/login").catch(() => {});
    await sleep(5000);
    continue;
  }

  fs.writeFileSync("../out/proof-challenge.jpg", Buffer.from(ch.image.split(",")[1], "base64"));
  const sv = await call("POST", `/api/challenge/${ch.id}/solve`);
  console.log(`#${attempt} solve:`, sv.status, sv.d.challenge ? "还有题" : "过了", sv.d.solvedBy || "");
  await sleep(6000);

  const st = await cdp.evaluate(tokenOf, s);
  console.log(`#${attempt} 状态:`, st);
  const tok = JSON.parse(st);
  if (tok.token > 0) {
    done = true;
    const full = await cdp.send("Page.captureScreenshot", { format: "jpeg", quality: 85 }, s);
    fs.writeFileSync("../out/proof-full.jpg", Buffer.from(full.data, "base64"));
    const box = await cdp.evaluate(
      `JSON.stringify((() => {
         const f = [...document.querySelectorAll('iframe')].find((x) => /hcaptcha/.test(x.src || '') && x.getBoundingClientRect().width > 200 && x.getBoundingClientRect().height > 40);
         if (!f) return null;
         const r = f.getBoundingClientRect();
         return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
       })())`,
      s,
    );
    if (box && box !== "null") {
      const b = JSON.parse(box);
      const c = await cdp.send(
        "Page.captureScreenshot",
        { format: "jpeg", quality: 92, clip: { x: Math.max(0, b.x - 6), y: Math.max(0, b.y - 6), width: b.w + 12, height: b.h + 12, scale: 2 } },
        s,
      );
      fs.writeFileSync("../out/proof-widget.jpg", Buffer.from(c.data, "base64"));
    }
    const body = await cdp.evaluate(`document.body.innerText.replace(/\\n+/g, ' | ').slice(0, 220)`, s);
    console.log("页面文案:", body);
  } else {
    await cdp.navigate("https://linux.do/login").catch(() => {});
    await sleep(5000);
  }
}
console.log(done ? "RESULT: 拿到 token，截图已存 ../out/proof-full.jpg ../out/proof-widget.jpg" : "RESULT: 4 次都没弹 hCaptcha");
cdp.close();
