// 探索页面：列出 iframe、可能的验证码容器、canvas、按钮文字
import { Cdp } from "../src/cdp.ts";

const CDP = "http://127.0.0.1:9222";
const url = process.argv[2] ?? "https://www.geetest.com/en/adaptive-captcha-demo";
const clickText = process.argv[3] ?? "";

const created = await fetch(CDP + "/json/new?" + encodeURIComponent(url), { method: "PUT" }).then((r) => r.json());
await new Promise((r) => setTimeout(r, 6000));

const cdp = await Cdp.connect();
const pageSession = await cdp.attach(created.id);
await cdp.send("Page.enable", {}, pageSession);
await cdp.send("Runtime.enable", {}, pageSession);

console.log("title:", await cdp.evaluate("document.title", pageSession));

const DUMP = `(() => {
  const rect = (el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; };
  const iframes = [...document.querySelectorAll('iframe')].map((f) => ({ src: (f.src || '').slice(0, 70), ...rect(f) })).filter((x) => x.w > 40);
  const caps = [...document.querySelectorAll('[class*=captcha], [id*=captcha], [class*=geetest], [id*=geetest], [class*=tcaptcha], [class*=slider]')]
    .map((el) => ({ tag: el.tagName.toLowerCase(), cls: String(el.className).slice(0, 70), ...rect(el) }))
    .filter((x) => x.w > 60 && x.h > 30)
    .slice(0, 12);
  const canvases = [...document.querySelectorAll('canvas')].map((c) => ({ cls: String(c.className).slice(0, 40), ...rect(c) })).filter((x) => x.w > 50).slice(0, 8);
  const buttons = [...document.querySelectorAll('button, a[role=button], .btn')].map((el) => (el.innerText || '').trim()).filter((t) => t && t.length < 26).slice(0, 24);
  return JSON.stringify({ iframes, caps, canvases, buttons }, null, 1);
})()`;

console.log(await cdp.evaluate(DUMP, pageSession));

if (clickText) {
  const expr = `(() => {
    const el = [...document.querySelectorAll('button, a, div[role=button], .btn')]
      .find((b) => ((b.innerText || '').trim().includes(${JSON.stringify(clickText)})));
    if (!el) return false;
    el.click();
    return true;
  })()`;
  console.log("clicked:", await cdp.evaluate(expr, pageSession), JSON.stringify(clickText));
  await new Promise((r) => setTimeout(r, 4000));
  console.log(await cdp.evaluate(DUMP, pageSession));
}

cdp.close();
