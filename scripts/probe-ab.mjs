// A/B：同一个 bridge，在 hCaptcha demo 上还认不认？linux.do 上到底差在哪？
const B = "http://127.0.0.1:8795";
const TOKEN = process.env.ADMIN_TOKEN || "";
const CDP = "http://127.0.0.1:9222";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const { Cdp } = await import("../out/src/cdp.ts");

const call = (method, path, body) =>
  fetch(B + path + (path.includes("?") ? "&" : "?") + "token=" + encodeURIComponent(TOKEN), {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  }).then(async (r) => ({ status: r.status, d: await r.json().catch(() => ({})) }));

async function open(url) {
  const tab = await fetch(CDP + "/json/new?" + encodeURIComponent(url), { method: "PUT" }).then((r) => r.json());
  await sleep(7000);
  const cdp = await Cdp.connect();
  const session = await cdp.attach(tab.id);
  await cdp.send("Page.enable", {}, session);
  await cdp.send("Runtime.enable", {}, session);
  return { tab, cdp, session };
}

async function stats(cdp, session) {
  const tree = await cdp.send("Page.getFrameTree", {}, session);
  const flat = (n, out = []) => {
    out.push(n.frame.url.slice(0, 40));
    for (const c of n.childFrames ?? []) flat(c, out);
    return out;
  };
  const frames = flat(tree.frameTree);
  const dom = await cdp.evaluate(
    `JSON.stringify({ win: window.length, iframes: [...document.querySelectorAll('iframe')].map((f) => (f.src || '').slice(0, 40)) })`,
    session,
  );
  return { frames: frames.length, urls: frames, dom };
}

console.log("=== A. hCaptcha demo ===");
{
  const { tab, cdp, session } = await open("https://accounts.hcaptcha.com/demo");
  let det = await call("POST", "/api/challenge", { targetId: tab.id });
  console.log("detect(未点框):", det.d.challenge ? det.d.challenge.kind + " " + det.d.challenge.size.w + "x" + det.d.challenge.size.h : "null");
  if (det.d.challenge) {
    const r = await call("POST", `/api/challenge/${det.d.challenge.id}/actions`, { actions: [{ type: "click", x: 0.5, y: 0.5 }], waitMs: 8000 });
    console.log("点复选框后:", r.d.challenge ? r.d.challenge.kind + " · " + r.d.challenge.prompt.slice(0, 40) : "无题");
    if (r.d.challenge) {
      const s = await call("POST", `/api/challenge/${r.d.challenge.id}/solve`);
      console.log("solve:", s.status, s.d.challenge ? "还有题" : "过了");
    }
  }
  console.log("帧/ DOM:", JSON.stringify(await stats(cdp, session)));
  cdp.close();
  await fetch(CDP + "/json/close/" + tab.id).catch(() => {});
}

console.log("=== B. linux.do ===");
{
  const { tab, cdp, session } = await open("https://linux.do/login");
  await cdp.evaluate(
    `(() => {
       const u = document.querySelector('#login-account-name');
       const p = document.querySelector('#login-account-password');
       const set = (el, v) => { el.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); };
       if (u && p) { set(u, 'probe@example.com'); set(p, 'x12345678'); }
       document.querySelector('#login-button')?.click();
     })()`,
    session,
  );
  await sleep(9000);
  const st = await stats(cdp, session);
  console.log("帧/ DOM:", JSON.stringify(st));
  const det = await call("POST", "/api/challenge", { targetId: tab.id });
  console.log("detect:", det.d.challenge ? det.d.challenge.kind : "null");
  cdp.close();
  await fetch(CDP + "/json/close/" + tab.id).catch(() => {});
}
