// dump 极验滑块面板内部结构：谁承载图片、滑块在哪
import { Cdp } from "../src/cdp.ts";

const CDP = "http://127.0.0.1:9222";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const t = await fetch(CDP + "/json/new?" + encodeURIComponent("https://www.geetest.com/en/demo"), { method: "PUT" }).then((r) => r.json());
await sleep(7000);
const cdp = await Cdp.connect();
const s = await cdp.attach(t.id);
await cdp.send("Page.enable", {}, s);
await cdp.send("Runtime.enable", {}, s);

async function clickAt(expr) {
  const r = await cdp.evaluate(expr, s);
  if (typeof r !== "string" || !r.startsWith("{")) return r;
  const p = JSON.parse(r);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y }, s);
  await sleep(120);
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: p.x, y: p.y, button: "left", clickCount: 1 }, s);
  await sleep(80);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: p.x, y: p.y, button: "left", clickCount: 1 }, s);
  return "clicked";
}

const center = (sel) => `(() => {
  const list = [...document.querySelectorAll(${JSON.stringify(sel)})].map((e) => e.getBoundingClientRect()).filter((r) => r.width > 10);
  const b = list[list.length - 1];
  if (!b) return 'none';
  return JSON.stringify({ x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) });
})()`;

console.log(await clickAt(`(() => {
  const el = [...document.querySelectorAll('button')].find((e) => (e.innerText || '').includes('Slide CAPTCHA'));
  if (!el) return 'no-slide-btn';
  const b = el.getBoundingClientRect();
  return JSON.stringify({ x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) });
})()`));
await sleep(3000);
console.log("open:", await clickAt(center(".geetest_btn_click")));
await sleep(6000);

const DUMP = `(() => {
  const panel = document.querySelector('.geetest_box') || document.querySelector('.geetest_window');
  if (!panel) return JSON.stringify({ error: 'no panel' });
  const info = (el) => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return {
      tag: el.tagName.toLowerCase(),
      cls: String(el.className || '').slice(0, 44),
      box: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)],
      bg: cs.backgroundImage === 'none' ? '' : cs.backgroundImage.slice(0, 40),
      pos: cs.position,
      alpha: cs.opacity,
    };
  };
  const walk = (el, depth, out) => {
    out.push(info(el));
    if (depth <= 0) return out;
    for (const c of el.children) walk(c, depth - 1, out);
    return out;
  };
  const nodes = walk(panel, 3, []).filter((x) => x.box[2] > 8 && x.box[3] > 8);
  const withBg = [...panel.querySelectorAll('*')]
    .map(info)
    .filter((x) => x.bg && x.box[2] > 20);
  const canvases = [...panel.querySelectorAll('canvas')].map((c) => [String(c.className).slice(0, 30), c.width, c.height]);
  const imgs = [...panel.querySelectorAll('img')].map((i) => [(i.src || '').slice(0, 30), i.naturalWidth, i.naturalHeight]);
  return JSON.stringify({ nodes, withBg, canvases, imgs }, null, 1);
})()`;
console.log(await cdp.evaluate(DUMP, s));
cdp.close();
