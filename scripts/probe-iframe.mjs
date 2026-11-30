// linux.do 上的 hCaptcha iframe 到底加载没加载？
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

console.log(
  await cdp.evaluate(
    `JSON.stringify((() => {
       const rows = [...document.querySelectorAll('iframe')].map((f) => {
         let state = 'cross-origin';
         let len = -1;
         try { const d = f.contentDocument; if (d) { state = 'same-origin'; len = (d.body ? d.body.innerHTML.length : -1); } } catch (e) { state = 'throws'; }
         const r = f.getBoundingClientRect();
         return { src: (f.src || '').slice(0, 46), box: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)], state, docLen: len };
       });
       const res = performance.getEntriesByType('resource').map((r) => r.name).filter((n) => /hcaptcha|turnstile/.test(n)).map((n) => n.slice(0, 70));
       return { rows, resources: res.slice(0, 6), win: window.length };
     })())`,
    s,
  ),
);

// 看 network：hcaptcha 的请求状态
const failed = [];
const off = cdp.on("Network.loadingFailed", (p) => failed.push(String(p.errorText).slice(0, 60) + " " + String(p.blockedReason ?? "")));
await cdp.send("Network.enable", {}, s);
await sleep(3000);
off();
console.log("近 3 秒失败请求:", failed.slice(0, 6));

cdp.close();
await fetch(CDP + "/json/close/" + tab.id).catch(() => {});
