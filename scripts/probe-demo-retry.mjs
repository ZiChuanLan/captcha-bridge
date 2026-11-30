// hCaptcha demo：最多试 3 次，过了就截图（绿勾 + page 上标注 getResponse() 长度）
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

for (let attempt = 1; attempt <= 3; attempt += 1) {
  const tab = await fetch(CDP + "/json/new?" + encodeURIComponent("https://accounts.hcaptcha.com/demo"), { method: "PUT" }).then((r) => r.json());
  await sleep(8000);
  const cdp = await Cdp.connect();
  const s = await cdp.attach(tab.id);
  await cdp.send("Page.enable", {}, s);
  await cdp.send("Runtime.enable", {}, s);

  let ch = (await call("POST", "/api/challenge", { targetId: tab.id })).d.challenge;
  console.log(`#${attempt} 复选框:`, ch ? `${ch.kind} ${ch.size.w}x${ch.size.h}` : "null");
  if (ch && ch.kind === "click" && ch.size.w < 400) {
    const r = await call("POST", `/api/challenge/${ch.id}/actions`, { actions: [{ type: "click", x: 0.5, y: 0.5 }], waitMs: 9000 });
    ch = r.d.challenge;
    console.log(`#${attempt} 题目:`, ch ? `${ch.kind} · ${ch.prompt.slice(0, 50)}` : "无题");
  }
  if (ch) {
    fs.writeFileSync("../out/demo-challenge.jpg", Buffer.from(ch.image.split(",")[1], "base64"));
    const sv = await call("POST", `/api/challenge/${ch.id}/solve`);
    console.log(`#${attempt} solve:`, sv.status, sv.d.challenge ? "还有题" : "过了", sv.d.solvedBy || "");
    await sleep(4000);
  }

  const tok = await cdp.evaluate(`(() => { try { const t = hcaptcha.getResponse(); return t ? t.length : 0; } catch (e) { return -1; } })()`, s);
  console.log(`#${attempt} token:`, tok);

  if (tok > 0) {
    await cdp.evaluate(
      `(() => {
         const d = document.createElement('div');
         d.style.cssText = 'position:fixed;left:12px;top:12px;z-index:2147483647;background:#065f46;color:#fff;padding:10px 14px;border-radius:8px;font:600 14px system-ui;box-shadow:0 2px 10px rgba(0,0,0,.3)';
         d.textContent = 'hCaptcha verified — getResponse() = ' + ${JSON.stringify(String(tok))} + ' chars';
         document.body.appendChild(d);
       })()`,
      s,
    );
    await sleep(300);
    const full = await cdp.send("Page.captureScreenshot", { format: "jpeg", quality: 88 }, s);
    fs.writeFileSync("../out/demo-passed.jpg", Buffer.from(full.data, "base64"));
    const box = await cdp.evaluate(
      `JSON.stringify((() => { const f = [...document.querySelectorAll('iframe')].find((x) => /hcaptcha/.test(x.src || '') && x.getBoundingClientRect().width > 200); if (!f) return null; const r = f.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; })())`,
      s,
    );
    if (box && box !== "null") {
      const b = JSON.parse(box);
      const c = await cdp.send("Page.captureScreenshot", { format: "jpeg", quality: 95, clip: { x: Math.max(0, b.x - 8), y: Math.max(0, b.y - 8), width: b.w + 16, height: b.h + 16, scale: 2 } }, s);
      fs.writeFileSync("../out/demo-widget.jpg", Buffer.from(c.data, "base64"));
    }
    console.log("RESULT: PASSED，截图已存");
    cdp.close();
    break;
  }
  cdp.close();
  await fetch(CDP + "/json/close/" + tab.id).catch(() => {});
}
