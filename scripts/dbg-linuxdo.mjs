// 为什么 linux.do 上的 hCaptcha 没被 bridge 认出来？逐帧打印
const CDP = "http://127.0.0.1:9222";

const tabs = await fetch(CDP + "/json/list").then((r) => r.json());
const tab = tabs.find((t) => t.type === "page" && t.url.includes("linux.do"));
if (!tab) {
  console.log("没找到 linux.do 标签页");
  process.exit(0);
}
console.log("tab:", tab.url);

const { Cdp } = await import("../out/src/cdp.ts");
const { providerOf } = await import("../out/src/types.ts");

const cdp = await Cdp.connect();
const session = await cdp.attach(tab.id);
await cdp.send("Page.enable", {}, session);
await cdp.send("Runtime.enable", {}, session);

const tree = await cdp.send("Page.getFrameTree", {}, session);
const flat = (n, out = []) => {
  out.push({ id: n.frame.id, url: n.frame.url });
  for (const c of n.childFrames ?? []) flat(c, out);
  return out;
};
const frames = flat(tree.frameTree);
console.log("frames:", frames.map((f) => `${providerOf(f.url)} ${f.url.slice(0, 60)}`));

for (const f of frames) {
  if (providerOf(f.url) === "unknown") continue;
  try {
    const { executionContextId } = await cdp.send(
      "Page.createIsolatedWorld",
      { frameId: f.id, worldName: "dbg-" + f.id.slice(-6) },
      session,
    );
    const info = await cdp.evaluate(
      `JSON.stringify({ inner: [innerWidth, innerHeight], tiles: document.querySelectorAll('.task-image').length, prompt: (document.querySelector('.prompt-text')||{}).innerText || '', body: (document.body&&document.body.innerText||'').slice(0,60).replace(/\\n/g,' ') })`,
      session,
      executionContextId,
    );
    console.log("frame", f.id.slice(-8), f.url.slice(0, 50), "ctx", executionContextId, "->", info);
  } catch (e) {
    console.log("frame", f.id.slice(-8), "FAILED:", e.message);
  }
}

const rects = await cdp.evaluate(
  `JSON.stringify([...document.querySelectorAll('iframe')].map((f) => { const r = f.getBoundingClientRect(); return { src: (f.src||'').slice(0,50), x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; }))`,
  session,
);
console.log("iframe rects:", rects);
cdp.close();
