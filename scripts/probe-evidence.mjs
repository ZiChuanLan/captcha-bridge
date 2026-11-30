// 过完 hCaptcha 立刻取证：控件文案 + token 长度 + 控件截图 + 整页截图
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

let passed = false;
for (let attempt = 1; attempt <= 3 && !passed; attempt += 1) {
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
  await sleep(8000);

  let det = await call("POST", "/api/challenge", { targetId: tab.id });
  let ch = det.d.challenge;
  console.log(`#${attempt} detect:`, ch ? `${ch.kind} ${ch.size.w}x${ch.size.h}` : "null");
  if (ch && ch.kind === "click" && ch.size.w < 400) {
    const r = await call("POST", `/api/challenge/${ch.id}/actions`, { actions: [{ type: "click", x: 0.5, y: 0.5 }], waitMs: 9000 });
    ch = r.d.challenge;
    console.log(`#${attempt} 题目:`, ch ? `${ch.kind} · ${ch.prompt.slice(0, 50)}` : "无题");
  }
  if (!ch) {
    await cdp.send("Page.navigate", { url: "https://linux.do/login" }, s).catch(() => {});
    await sleep(4000);
    continue;
  }

  fs.writeFileSync("../out/evidence-challenge.jpg", Buffer.from(ch.image.split(",")[1], "base64"));
  const sv = await call("POST", `/api/challenge/${ch.id}/solve`);
  console.log(`#${attempt} solve:`, sv.status, sv.d.challenge ? "还有题" : "过了", sv.d.solvedBy || "");
  await sleep(3500);

  const st = await cdp.evaluate(
    `JSON.stringify({
       token: (() => { const el = document.querySelector('input[name="h-captcha-response"], textarea[name="h-captcha-response"]'); return el ? (el.value || '').length : -1; })(),
       head: (() => { const el = document.querySelector('input[name="h-captcha-response"], textarea[name="h-captcha-response"]'); return el && el.value ? el.value.slice(0, 30) : ''; })()
     })`,
    s,
  );
  console.log(`#${attempt} token:`, st);
  const tok = JSON.parse(st);

  if (tok.token > 0) {
    passed = true;
    // 读控件里的文案（target 型 iframe）
    const targets = (await cdp.send("Target.getTargets")).targetInfos.map((t) => ({ ...t, id: t.targetId ?? t.id }));
    for (const t of targets.filter((x) => x.type === "iframe" && /hcaptcha/.test(x.url || ""))) {
      try {
        const { sessionId } = await cdp.send("Target.attachToTarget", { targetId: t.id, flatten: true });
        await cdp.send("Runtime.enable", {}, sessionId);
        const txt = await cdp.evaluate(`(document.body.innerText || '').replace(/\\n+/g, ' | ').slice(0, 80)`, sessionId);
        console.log("控件文案:", txt);
      } catch {
        /* ignore */
      }
    }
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
        { format: "jpeg", quality: 95, clip: { x: Math.max(0, b.x - 8), y: Math.max(0, b.y - 8), width: b.w + 16, height: b.h + 16, scale: 2 } },
        s,
      );
      fs.writeFileSync("../out/evidence-widget.jpg", Buffer.from(c.data, "base64"));
      console.log("控件截图: ../out/evidence-widget.jpg");
    }
    const full = await cdp.send("Page.captureScreenshot", { format: "jpeg", quality: 85 }, s);
    fs.writeFileSync("../out/evidence-full.jpg", Buffer.from(full.data, "base64"));
    console.log("整页截图: ../out/evidence-full.jpg");
  } else {
    await cdp.send("Page.navigate", { url: "https://linux.do/login" }, s).catch(() => {});
    await sleep(4000);
  }
}
console.log(passed ? "RESULT: PASSED" : "RESULT: 未通过");
cdp.close();
