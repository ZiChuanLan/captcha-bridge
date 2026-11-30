// 极验滑块面板里，每张图是 data: 还是 http(s):？
import { Cdp } from "../src/cdp.ts";

const CDP = "http://127.0.0.1:9222";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const t = await fetch(CDP + "/json/new?" + encodeURIComponent("https://www.geetest.com/en/demo"), { method: "PUT" }).then((r) => r.json());
await sleep(8000);
const cdp = await Cdp.connect();
const s = await cdp.attach(t.id);
await cdp.send("Page.enable", {}, s);
await cdp.send("Runtime.enable", {}, s);

const centerOf = (sel) => `(() => {
  const list = [...document.querySelectorAll(${JSON.stringify(sel)})].map((e) => e.getBoundingClientRect()).filter((r) => r.width > 10 && r.height > 10);
  const b = list[list.length - 1];
  if (!b) return 'none';
  return JSON.stringify({ x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) });
})()`;

async function clickAt(expr) {
  const r = await cdp.evaluate(expr, s);
  if (typeof r !== "string" || !r.startsWith("{")) return String(r);
  const p = JSON.parse(r);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y }, s);
  await sleep(150);
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: p.x, y: p.y, button: "left", clickCount: 1 }, s);
  await sleep(90);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: p.x, y: p.y, button: "left", clickCount: 1 }, s);
  return "ok";
}

console.log("slide:", await clickAt(`(() => {
  const el = [...document.querySelectorAll('button')].find((e) => (e.innerText || '').includes('Slide CAPTCHA'));
  if (!el) return 'none';
  const b = el.getBoundingClientRect();
  return JSON.stringify({ x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) });
})()`));
await sleep(2500);
console.log("open:", await clickAt(centerOf(".geetest_btn_click")));
await sleep(6000);

console.log(
  await cdp.evaluate(
    `(() => {
       const panel = document.querySelector('.geetest_box');
       if (!panel) return 'no panel';
       const box = (el) => { const r = el.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]; };
       const bgEls = [...panel.querySelectorAll('*')]
         .map((el) => ({ el, cs: getComputedStyle(el), r: el.getBoundingClientRect() }))
         .filter((x) => x.cs.backgroundImage && x.cs.backgroundImage.includes('url(') && x.r.width > 40 && x.r.height > 40)
         .map((x) => ({
           cls: String(x.el.className).slice(0, 40),
           box: box(x.el),
           kind: x.cs.backgroundImage.includes('data:') ? 'data' : x.cs.backgroundImage.slice(0, 90),
           size: x.cs.backgroundSize,
         }));
       return JSON.stringify({ bgEls, slice: box(document.querySelector('.geetest_slice')), sliceBg: box(document.querySelector('.geetest_slice_bg')), panel: box(panel) }, null, 1);
     })()`,
    s,
  ),
);
cdp.close();
