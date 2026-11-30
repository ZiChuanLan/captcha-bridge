// linux.do 的 hCaptcha 是不是独立 target？能不能直接 attach？
const CDP = "http://127.0.0.1:9222";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const { Cdp } = await import("../out/src/cdp.ts");

const tab = await fetch(CDP + "/json/new?" + encodeURIComponent("https://linux.do/login"), { method: "PUT" }).then((r) => r.json());
await sleep(7000);
const cdp = await Cdp.connect();
const s = await cdp.attach(tab.id);
await cdp.send("Page.enable", {}, s);
await cdp.send("Runtime.enable", {}, s);
await cdp.evaluate(
  `(() => {
     const u = document.querySelector('#login-account-name');
     const p = document.querySelector('#login-account-password');
     const set = (el, v) => { el.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); };
     if (u && p) { set(u, 'probe@example.com'); set(p, 'x12345678'); }
     document.querySelector('#login-button')?.click();
   })()`,
  s,
);
await sleep(9000);

const all = (await cdp.send("Target.getTargets")).targetInfos.map((t) => ({ ...t, id: t.targetId ?? t.id }));
console.log("全部 target:", all.map((t) => `${t.type}|${(t.url || "(none)").slice(0, 60)}`));

const tree = await cdp.send("Page.getFrameTree", {}, s);
const flat = (n, out = []) => {
  out.push(n.frame.url.slice(0, 50));
  for (const c of n.childFrames ?? []) flat(c, out);
  return out;
};
console.log("frameTree:", flat(tree.frameTree));

// 对 hcaptcha target 直接 attach 试读
for (const t of all.filter((x) => /hcaptcha/.test(x.url || ""))) {
  try {
    const { sessionId } = await cdp.send("Target.attachToTarget", { targetId: t.id, flatten: true });
    await cdp.send("Runtime.enable", {}, sessionId);
    const r = await cdp.evaluate(
      `JSON.stringify({ size: [innerWidth, innerHeight], body: (document.body && document.body.innerText || '').slice(0, 60).replace(/\\n/g, ' '), tiles: document.querySelectorAll('.task-image').length, cb: !!document.querySelector('#checkbox') })`,
      sessionId,
    );
    console.log("attach 成功:", t.url.slice(0, 50), "→", r);
  } catch (e) {
    console.log("attach 失败:", t.url.slice(0, 50), e.message);
  }
}
cdp.close();
await fetch(CDP + "/json/close/" + tab.id).catch(() => {});
