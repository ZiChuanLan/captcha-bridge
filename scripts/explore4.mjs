// 在 geetest demo 页上尝试各种触发方式，直到出现 canvas 面板
import { Cdp } from "../src/cdp.ts";

const CDP = "http://127.0.0.1:9222";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const t = await fetch(CDP + "/json/new?" + encodeURIComponent("https://www.geetest.com/en/demo"), { method: "PUT" }).then((r) => r.json());
await sleep(7000);
const cdp = await Cdp.connect();
const s = await cdp.attach(t.id);
await cdp.send("Page.enable", {}, s);
await cdp.send("Runtime.enable", {}, s);

const TEXT = `JSON.stringify({
  buttons: [...document.querySelectorAll('button, [role=button], a.btn, .geetest_btn_click, .geetest_holder')]
    .map((e) => [String(e.className).slice(0, 30) || e.tagName.toLowerCase(), (e.innerText || '').trim().slice(0, 20)])
    .filter((x) => x[1] || x[0].includes('geetest'))
    .slice(0, 20),
  canvases: [...document.querySelectorAll('canvas')].length,
  panel: document.querySelectorAll('[class*=geetest_panel]').length
})`;
console.log("before:", await cdp.evaluate(TEXT, s));

async function clickByText(txt) {
  const r = await cdp.evaluate(
    `(() => {
       const el = [...document.querySelectorAll('button, a, [role=button], .geetest_btn_click')]
         .find((e) => ((e.innerText || '').trim().includes(${JSON.stringify(txt)})));
       if (!el) return 'missing';
       const b = el.getBoundingClientRect();
       return JSON.stringify({ x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) });
     })()`,
    s,
  );
  if (r === "missing") return false;
  const p = JSON.parse(r);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y }, s);
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: p.x, y: p.y, button: "left", clickCount: 1 }, s);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: p.x, y: p.y, button: "left", clickCount: 1 }, s);
  return true;
}

for (const txt of ["Start", "Verify", "验证", "体验", "Submit", "Get Started"]) {
  const ok = await clickByText(txt);
  if (!ok) continue;
  await sleep(5000);
  const state = await cdp.evaluate(TEXT, s);
  console.log(`clicked ${txt}:`, state);
  if (String(state).includes('"canvases":0') === false) break;
}

// 最后再试一次直接点 geetest 控件中心（force）
const r = await cdp.evaluate(
  `(() => { const el = document.querySelector('.geetest_btn_click'); if (!el) return 'none'; const b = el.getBoundingClientRect(); return JSON.stringify({x: Math.round(b.x + b.width/2), y: Math.round(b.y + b.height/2)}); })()`,
  s,
);
if (r !== "none") {
  const p = JSON.parse(r);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y }, s);
  await sleep(200);
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: p.x, y: p.y, button: "left", clickCount: 1 }, s);
  await sleep(120);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: p.x, y: p.y, button: "left", clickCount: 1 }, s);
  await sleep(6000);
}
console.log("final:", await cdp.evaluate(TEXT, s));
console.log("body:", (await cdp.evaluate("document.body.innerText.slice(0, 120).replace(/\\n/g,' | ')", s)));
cdp.close();
