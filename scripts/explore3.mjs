// 深挖 geetest demo：SDK 是否加载、点击后是否出现 panel；顺带探腾讯 t.captcha.qq.com
import { Cdp } from "../src/cdp.ts";

const CDP = "http://127.0.0.1:9222";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function open(url) {
  const t = await fetch(CDP + "/json/new?" + encodeURIComponent(url), { method: "PUT" }).then((r) => r.json());
  await sleep(6000);
  const cdp = await Cdp.connect();
  const s = await cdp.attach(t.id);
  await cdp.send("Page.enable", {}, s);
  await cdp.send("Runtime.enable", {}, s);
  return { cdp, s, id: t.id };
}

const g = await open("https://www.geetest.com/en/demo");
console.log("title:", await g.cdp.evaluate("document.title", g.s));
console.log(
  "sdk:",
  await g.cdp.evaluate(
    `JSON.stringify({
       init4: typeof window.initGeetest4,
       holders: document.querySelectorAll('.geetest_holder').length,
       scripts: [...document.querySelectorAll('script[src]')].map((x) => x.src).filter((x) => x.includes('geetest')),
       resources: performance.getEntriesByType('resource').map((r) => r.name).filter((n) => n.includes('geetest')).slice(0, 6)
     })`,
    g.s,
  ),
);

const btn = await g.cdp.evaluate(
  `(() => { const el = document.querySelector('.geetest_btn_click, .geetest_holder'); if (!el) return 'none'; const r = el.getBoundingClientRect(); return JSON.stringify({x: Math.round(r.x + r.width/2), y: Math.round(r.y + r.height/2)}); })()`,
  g.s,
);
if (typeof btn === "string" && btn.startsWith("{")) {
  const p = JSON.parse(btn);
  await g.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y }, g.s);
  await g.cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: p.x, y: p.y, button: "left", clickCount: 1 }, g.s);
  await g.cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: p.x, y: p.y, button: "left", clickCount: 1 }, g.s);
}
await sleep(8000);
console.log(
  "after click:",
  await g.cdp.evaluate(
    `JSON.stringify({
       panels: [...document.querySelectorAll('[class*=geetest_panel], [class*=geetest_window]')].map((e) => [String(e.className).slice(0,40), Math.round(e.getBoundingClientRect().width), Math.round(e.getBoundingClientRect().height)]),
       canvases: [...document.querySelectorAll('canvas')].map((c) => [String(c.className).slice(0,30), c.width, c.height]),
       text: (document.body.innerText || '').slice(0, 200).replace(/\\n/g, ' | ')
     })`,
    g.s,
  ),
);

const t = await open("https://t.captcha.qq.com/");
console.log("qq title:", await t.cdp.evaluate("document.title", t.s));
console.log(
  "qq:",
  await t.cdp.evaluate(
    `JSON.stringify({
       iframes: [...document.querySelectorAll('iframe')].map((f) => (f.src || '').slice(0, 60)),
       caps: [...document.querySelectorAll('[class*=tcaptcha], [id*=tcaptcha]')].map((e) => [String(e.className).slice(0,40), Math.round(e.getBoundingClientRect().width), Math.round(e.getBoundingClientRect().height)]),
       text: (document.body.innerText || '').slice(0, 160).replace(/\\n/g, ' | ')
     })`,
    t.s,
  ),
);

g.cdp.close();
t.cdp.close();
