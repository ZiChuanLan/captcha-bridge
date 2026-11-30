// 极验 demo：切到 Slide CAPTCHA → 点开滑块面板 → 用 bridge 抓题并解 → 看是否 Verification Success
import { Cdp } from "../src/cdp.ts";

const B = "http://127.0.0.1:8795";
const CDP = "http://127.0.0.1:9222";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const post = (p, body) =>
  fetch(B + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) }).then(async (r) => {
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(p + " -> " + r.status + " " + JSON.stringify(d).slice(0, 200));
    return d;
  });

const t = await fetch(CDP + "/json/new?" + encodeURIComponent("https://www.geetest.com/en/demo"), { method: "PUT" }).then((r) => r.json());
await sleep(7000);
const cdp = await Cdp.connect();
const s = await cdp.attach(t.id);
await cdp.send("Page.enable", {}, s);
await cdp.send("Runtime.enable", {}, s);

async function clickText(txt) {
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

console.log("switch slide:", await clickText("Slide CAPTCHA"));
await sleep(3500);
const widgetBtn = await cdp.evaluate(
  `(() => {
     const list = [...document.querySelectorAll('.geetest_btn_click, .geetest_holder')]
       .map((e) => e.getBoundingClientRect())
       .filter((r) => r.width > 10 && r.height > 10);
     const b = list[list.length - 1];
     if (!b) return 'none';
     return JSON.stringify({ x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) });
   })()`,
  s,
);
console.log("widget btn:", widgetBtn);
if (typeof widgetBtn === "string" && widgetBtn.startsWith("{")) {
  const p = JSON.parse(widgetBtn);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y }, s);
  await sleep(150);
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: p.x, y: p.y, button: "left", clickCount: 1 }, s);
  await sleep(80);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: p.x, y: p.y, button: "left", clickCount: 1 }, s);
}
await sleep(6000);

const DOM = `JSON.stringify({
  panels: [...document.querySelectorAll('[class*=geetest_panel], [class*=geetest_window], [class*=geetest_box]')]
    .map((e) => { const b = e.getBoundingClientRect(); return [String(e.className).slice(0, 46), Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)]; }),
  canvases: [...document.querySelectorAll('canvas')].map((c) => { const b = c.getBoundingClientRect(); return [String(c.className).slice(0, 30), c.width, c.height, Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)]; }),
  status: (document.querySelector('.geetest_holder') || {}).innerText || ''
})`;
console.log("dom:", await cdp.evaluate(DOM, s));

const det = await post("/api/challenge", { targetId: t.id });
console.log(
  "detect:",
  det.challenge
    ? {
        provider: det.challenge.provider,
        kind: det.challenge.kind,
        prompt: det.challenge.prompt.slice(0, 60),
        size: det.challenge.size,
        gap: det.challenge.slider?.gap,
        gapConf: det.challenge.slider?.gapConfidence,
      }
    : "none",
);

if (det.challenge) {
  const fs = await import("node:fs");
  fs.writeFileSync("../out/slider-before.png", Buffer.from(det.challenge.image.split(",")[1], "base64"));
  try {
    const solved = await post(`/api/challenge/${det.challenge.id}/solve`);
    console.log("solve:", solved.challenge ? "还有题 " + solved.challenge.kind : "题目消失");
    if (solved.challenge) fs.writeFileSync("../out/slider-after.png", Buffer.from(solved.challenge.image.split(",")[1], "base64"));
  } catch (e) {
    console.log("solve FAILED:", e.message);
  }
  await sleep(3000);
  console.log("final dom:", await cdp.evaluate(DOM, s));
}
cdp.close();
