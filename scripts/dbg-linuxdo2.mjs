// linux.do 上 hCaptcha iframe 到底在哪个 frame tree / target 里？
const CDP = "http://127.0.0.1:9222";
const tabs = await fetch(CDP + "/json/list").then((r) => r.json());
const pages = tabs.filter((t) => t.type === "page" && t.url.includes("linux.do"));
console.log("linux.do 标签页数量:", pages.length, pages.map((p) => p.id.slice(0, 8)));

const { Cdp } = await import("../out/src/cdp.ts");
const cdp = await Cdp.connect();

const targets = (await cdp.send("Target.getTargets")).targetInfos.map((t) => ({ ...t, id: t.targetId ?? t.id }));
console.log(
  "所有 target:",
  targets.map((t) => `${t.type} ${(t.url || "").slice(0, 55)}`).filter((s) => /iframe|captcha|linux/.test(s)),
);

for (const page of pages) {
  const session = await cdp.attach(page.id);
  await cdp.send("Page.enable", {}, session);
  await cdp.send("Runtime.enable", {}, session);
  const tree = await cdp.send("Page.getFrameTree", {}, session);
  const flat = (n, out = []) => {
    out.push({ url: n.frame.url.slice(0, 50), parent: n.frame.parentId ?? "-" });
    for (const c of n.childFrames ?? []) flat(c, out);
    return out;
  };
  const frames = flat(tree.frameTree);
  const win = await cdp.evaluate(
    `JSON.stringify({ frames: window.frames.length, hrefs: [...document.querySelectorAll('iframe')].map((f) => { try { return (f.contentWindow.location.href || '').slice(0, 40); } catch (e) { return 'cross-origin:' + (f.src || '').slice(0, 40); } }) })`,
    session,
  );
  console.log(`tab ${page.id.slice(0, 8)} frames(tree)=${frames.length}`, JSON.stringify(frames));
  console.log(`  window.frames=${win}`);
}
cdp.close();
