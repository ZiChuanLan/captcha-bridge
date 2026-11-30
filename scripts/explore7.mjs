// 只关心：面板里到底有什么图（canvas / img / 背景图）和滑块元素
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

const PROBE = `(() => {
  const panel = document.querySelector('.geetest_box, .geetest_window, .geetest_panel');
  if (!panel) return JSON.stringify({ panel: false });
  const box = (el) => { const r = el.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]; };
  return JSON.stringify({
    panel: box(panel),
    canvases: [...panel.querySelectorAll('canvas')].map((c) => [String(c.className).slice(0, 40), c.width, c.height, ...box(c)]),
    imgs: [...panel.querySelectorAll('img')].map((i) => [(i.src || '').slice(0, 40), i.naturalWidth, i.naturalHeight, ...box(i)]),
    sliderish: [...panel.querySelectorAll('[class*=slider], [class*=btn], [class*=slice], [class*=piece]')]
      .map((e) => [String(e.className).slice(0, 50), ...box(e)]),
    text: (panel.innerText || '').replace(/\\n/g, ' | ').slice(0, 80)
  });
})()`;

for (let i = 0; i < 10; i += 1) {
  const r = await cdp.evaluate(PROBE, s);
  console.log(`t+${i + 1}s`, r);
  if (typeof r === "string" && (r.includes('"canvases":[[') || r.includes('"imgs":[['))) break;
  await sleep(1000);
}
cdp.close();
