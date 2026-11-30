// 用真实浏览器验证两件事：
// 1) 滑块 CV：造一个已知缺口位置的双 canvas 页面（真随机噪点），看 findSliderGap 算回来多少
// 2) OCR 通道：拿 hCaptcha 的拖拽截图，看模型能不能给出文字 + bbox
import { Cdp, cdpList } from "../src/cdp.ts";
import { findSliderGap } from "../src/cv.ts";
import { ocrItems, snapBoxes } from "../src/ocr.ts";

const CDP = "http://127.0.0.1:9222";
const TRUE_DX = 137;

const html = `<!doctype html><meta charset="utf-8"><body style="margin:0;background:#222">
<div style="position:relative;width:340px;height:180px">
  <canvas id="bg" width="340" height="180" style="position:absolute;left:0;top:0"></canvas>
  <canvas id="piece" width="340" height="180" style="position:absolute;left:0;top:0"></canvas>
</div>
<script>
  // 线性同余伪随机，保证背景纹理唯一且可复现
  // 真随机噪点（crypto），保证纹理唯一，避免伪随机周期造成的假相关
  const buf = new Uint8Array(340 * 180 * 4);
  // getRandomValues 单次上限 65536 字节，分块填
  for (let i = 0; i < buf.length; i += 65536) {
    crypto.getRandomValues(buf.subarray(i, Math.min(i + 65536, buf.length)));
  }
  let kk = 0;
  const rnd = () => buf[kk++ % buf.length] / 255;

  const bgEl = document.getElementById('bg');
  const bg = bgEl.getContext('2d');
  const img = bg.createImageData(340, 180);
  for (let i = 0; i < img.data.length; i += 4) {
    img.data[i] = Math.floor(rnd() * 255);
    img.data[i + 1] = Math.floor(rnd() * 255);
    img.data[i + 2] = Math.floor(rnd() * 255);
    img.data[i + 3] = 255;
  }
  bg.putImageData(img, 0, 0);

  // 快照：拼图块就是从快照里裁出来的那一块
  const snap = document.createElement('canvas');
  snap.width = 340; snap.height = 180;
  snap.getContext('2d').drawImage(bgEl, 0, 0);

  // 缺口：同一块区域覆盖一层半透明阴影
  bg.save();
  bg.fillStyle = 'rgba(0,0,0,0.55)';
  bg.beginPath();
  bg.roundRect(30 + ${TRUE_DX}, 60, 52, 52, 10);
  bg.fill();
  bg.restore();

  const pc = document.getElementById('piece').getContext('2d');
  pc.clearRect(0, 0, 340, 180);
  pc.save();
  pc.beginPath(); pc.roundRect(30, 60, 52, 52, 10); pc.clip();
  pc.drawImage(snap, 0, 0);
  pc.restore();
</script>`;

const created = await fetch(CDP + "/json/new?" + encodeURIComponent("data:text/html," + encodeURIComponent(html)), {
  method: "PUT",
}).then((r) => r.json());
await new Promise((r) => setTimeout(r, 1500));

const cdp = await Cdp.connect();
const pageSession = await cdp.attach(created.id);
await cdp.send("Page.enable", {}, pageSession);
await cdp.send("Runtime.enable", {}, pageSession);

const gap = await findSliderGap(cdp, pageSession, 0, { w: 340, h: 180 });
const expectCenter = 30 + TRUE_DX + 26;
console.log("滑块 CV: 期望缺口中心", expectCenter, "px，算出", gap ? Math.round(gap.gapX * 340) : null, "px，误差", gap ? Math.round(Math.abs(gap.gapX * 340 - expectCenter)) : "-", "px");
console.log("  置信度:", gap ? gap.confidence.toFixed(3) : "-", " dx:", gap ? Math.round(gap.dx) : "-");

// ---- OCR：真实 hCaptcha 截图（JPEG） ----
const fs = await import("node:fs");
const OCR_SAMPLE = "../out/ocr-sample.png";
if (!fs.existsSync(OCR_SAMPLE)) { console.log("OCR 跳过：缺", OCR_SAMPLE); process.exit(0); }
const shot = fs.readFileSync(OCR_SAMPLE);
const challenge = {
  id: "ocr-test",
  provider: "hcaptcha",
  kind: "order",
  prompt: "请依次点击『拖 拽 形 状』",
  image: "data:image/jpeg;base64," + shot.toString("base64"),
  size: { w: 466, h: 442 },
  createdAt: Date.now(),
};
const items = await ocrItems(challenge);
console.log("OCR items:", items.length);
for (const it of items.slice(0, 8)) {
  console.log("  ", JSON.stringify(it.text), "box=", [it.box.x, it.box.y, it.box.w, it.box.h].map((n) => n.toFixed(3)).join(","));
}

// 吸附：把 OCR 的粗框 refined 到墨迹质心
const picked = items.filter((i) => /^(X|Skip)$/.test(i.text));
if (picked.length) {
  const snapped = await snapBoxes(cdp, pageSession, challenge.image, picked.map((p) => p.box));
  console.log(
    "吸附:",
    picked
      .map((p, i) => {
        const boxCenter = `(${(p.box.x + p.box.w / 2).toFixed(3)},${(p.box.y + p.box.h / 2).toFixed(3)})`;
        const s = snapped[i];
        return p.text + " 框心=" + boxCenter + " 吸附=" + (s ? `(${s.x.toFixed(3)},${s.y.toFixed(3)}) ${s.snapped ? "墨迹" : "框心"}` : "-");
      })
      .join(" | "),
  );
}
const all = await cdpList();
console.log("pages:", all.filter((t) => t.type === "page").length);
cdp.close();
