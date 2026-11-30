// 把极验滑块的两张图存下来，肉眼看看到底长什么样
import { Cdp } from "../src/cdp.ts";
import { writeFileSync } from "node:fs";

const CDP = "http://127.0.0.1:9222";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const t = await fetch(CDP + "/json/new?" + encodeURIComponent("https://www.geetest.com/en/demo"), { method: "PUT" }).then((r) => r.json());
await sleep(8000);
const cdp = await Cdp.connect();
const s = await cdp.attach(t.id);
await cdp.send("Page.enable", {}, s);
await cdp.send("Runtime.enable", {}, s);

const centerOf = (sel) => `(() => {
  const list = [...document.querySelectorAll(${JSON.stringify(sel)})].map((e) => e.getBoundingClientRect()).filter((r) => r.width > 10);
  const b = list[list.length - 1];
  if (!b) return 'none';
  return JSON.stringify({ x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) });
})()`;

async function clickAt(expr) {
  const r = await cdp.evaluate(expr, s);
  if (typeof r !== "string" || !r.startsWith("{")) return String(r);
  const p = JSON.parse(r);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y }, s);
  await sleep(120);
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: p.x, y: p.y, button: "left", clickCount: 1 }, s);
  await sleep(80);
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
await sleep(7000);

const urls = await cdp.evaluate(
  `(() => {
     const panel = document.querySelector('.geetest_box') || document.body;
     const out = {};
     for (const el of panel.querySelectorAll('div, img')) {
       const bg = getComputedStyle(el).backgroundImage;
       const m = bg && bg.match(/url\\("?([^")]+)"?\\)/);
       const url = m ? m[1] : (el.tagName === 'IMG' ? el.src : null);
       if (!url) continue;
       const r = el.getBoundingClientRect();
       const cls = String(el.className || '').slice(0, 40);
       if (r.width >= 150 || /slice|piece/.test(cls)) out[cls || el.tagName] = { url, w: Math.round(r.width), h: Math.round(r.height) };
     }
     return JSON.stringify(out, null, 1);
   })()`,
  s,
);
console.log(urls);
const map = JSON.parse(urls);
for (const [k, v] of Object.entries(map)) {
  const res = await fetch(v.url);
  const buf = Buffer.from(await res.arrayBuffer());
  const ext = v.url.includes(".webp") ? "webp" : v.url.includes(".jpg") ? "jpg" : "png";
  const name = k.includes("slice") ? "gt-piece" : "gt-bg";
  writeFileSync(`../out/${name}.${ext}`, buf);
  console.log("saved", name, ext, buf.length, "bytes", "from", v.url.slice(0, 60), v.w + "x" + v.h);
}
cdp.close();
