// 单元验证 dragPath：在没有验证码的页面上记录鼠标事件序列，看起点/终点/中间点数是否正确
import { Cdp } from "../src/cdp.ts";
import { replay } from "../src/cdp.ts";

const CDP = "http://127.0.0.1:9222";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const html = `<!doctype html><meta charset="utf-8"><body style="margin:0">
<div id="pad" style="width:800px;height:600px;background:#eee"></div>
<script>
  window.__log = [];
  const pad = document.getElementById('pad');
  for (const type of ['mousedown', 'mousemove', 'mouseup']) {
    pad.addEventListener(type, (e) => {
      window.__log.push([type, Math.round(e.clientX), Math.round(e.clientY), e.buttons]);
    });
  }
</script></body>`;

const t = await fetch(CDP + "/json/new?" + encodeURIComponent("data:text/html," + encodeURIComponent(html)), { method: "PUT" }).then((r) => r.json());
await sleep(1200);
const cdp = await Cdp.connect();
const session = await cdp.attach(t.id);
await cdp.send("Page.enable", {}, session);
await cdp.send("Runtime.enable", {}, session);

await replay(
  { page: cdp, pageSession: session, contextId: 0, rect: { x: 0, y: 0, w: 800, h: 600 } },
  { w: 800, h: 600 },
  [
    { type: "drag", path: [{ x: 0.2, y: 0.5 }, { x: 0.7, y: 0.5 }], durationMs: 600 },
    { type: "drag", path: [{ x: 0.1, y: 0.2 }, { x: 0.5, y: 0.3 }, { x: 0.9, y: 0.4 }], durationMs: 600 },
  ],
);
await sleep(300);

const log = JSON.parse(await cdp.evaluate("JSON.stringify(window.__log)", session));
const downs = log.filter((l) => l[0] === "mousedown");
const ups = log.filter((l) => l[0] === "mouseup");
const moves = log.filter((l) => l[0] === "mousemove");

console.log("mousedown:", downs);
console.log("mouseup:", ups);
console.log("moves:", moves.length, "first:", moves[0], "last:", moves[moves.length - 1]);
console.log("轨迹单调递增:", moves.every((m, i) => i === 0 || m[1] >= moves[i - 1][1] || m[0] === "mousemove" && m[2] !== moves[i - 1][2]));
cdp.close();
