// 打开极验 demo，点开验证码面板，dump 出面板里的结构与 canvas
import { Cdp } from "../src/cdp.ts";

const CDP = "http://127.0.0.1:9222";
const created = await fetch(CDP + "/json/new?" + encodeURIComponent("https://www.geetest.com/en/adaptive-captcha-demo"), { method: "PUT" }).then((r) => r.json());
await new Promise((r) => setTimeout(r, 7000));

const cdp = await Cdp.connect();
const pageSession = await cdp.attach(created.id);
await cdp.send("Page.enable", {}, pageSession);
await cdp.send("Runtime.enable", {}, pageSession);

const clicked = await cdp.evaluate(
  `(() => {
     const btn = document.querySelector('.geetest_btn_click, .geetest_holder .geetest_btn, .geetest_content');
     if (!btn) return "no-btn";
     const r = btn.getBoundingClientRect();
     return JSON.stringify({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
   })()`,
  pageSession,
);
console.log("btn:", clicked);
if (typeof clicked === "string" && clicked.startsWith("{")) {
  const p = JSON.parse(clicked);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y }, pageSession);
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: p.x, y: p.y, button: "left", clickCount: 1 }, pageSession);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: p.x, y: p.y, button: "left", clickCount: 1 }, pageSession);
}
await new Promise((r) => setTimeout(r, 4000));

const DUMP = `(() => {
  const rect = (el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; };
  const caps = [...document.querySelectorAll('[class*=geetest]')]
    .map((el) => ({ tag: el.tagName.toLowerCase(), cls: String(el.className).slice(0, 80), ...rect(el) }))
    .filter((x) => x.w > 40 && x.h > 20);
  const canvases = [...document.querySelectorAll('canvas')].map((c) => ({ tag: 'canvas', cls: String(c.className).slice(0, 50), w: c.width, h: c.height, ...rect(c) }));
  const imgs = [...document.querySelectorAll('img')].map((i) => ({ src: (i.src || '').slice(0, 40), ...rect(i) })).filter((x) => x.w > 60).slice(0, 10);
  return JSON.stringify({ caps: caps.slice(0, 24), canvases, imgs }, null, 1);
})()`;
console.log(await cdp.evaluate(DUMP, pageSession));
cdp.close();
