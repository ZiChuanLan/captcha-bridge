// hCaptcha 连打：多次新开 tab，记录题型（点击/九宫格/拖拽）、是否拿到 token
const B = "http://127.0.0.1:8795";
const CDP = "http://127.0.0.1:9222";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const post = (p, body) =>
  fetch(B + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) }).then(async (r) => {
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(p + " -> " + r.status + " " + JSON.stringify(d).slice(0, 160));
    return d;
  });

const results = [];

async function tokenOf(sessionId, send) {
  const r = await send("Runtime.evaluate", {
    expression: `(() => { try { const t = hcaptcha.getResponse(); return t ? 'T' + t.length : ''; } catch (e) { return 'ERR'; } })()`,
    returnByValue: true,
  }, sessionId);
  return r.result.value;
}

const ATTEMPTS = Number(process.argv[2] ?? 6);

for (let i = 1; i <= ATTEMPTS; i += 1) {
  const t = await fetch(CDP + "/json/new?" + encodeURIComponent("https://accounts.hcaptcha.com/demo"), { method: "PUT" }).then((r) => r.json());
  await sleep(6500);

  const ver = await fetch(CDP + "/json/version").then((r) => r.json());
  const ws = new WebSocket(ver.webSocketDebuggerUrl);
  let seq = 0;
  const pending = new Map();
  ws.addEventListener("message", (ev) => {
    const m = JSON.parse(String(ev.data));
    if (typeof m.id !== "number") return;
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result);
  });
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
    });
  const { sessionId } = await send("Target.attachToTarget", { targetId: t.id, flatten: true });
  await send("Runtime.enable", {}, sessionId);

  let kind = "none";
  let prompt = "";
  let passed = false;
  try {
    let det = await post("/api/challenge", { targetId: t.id });
    if (det.challenge) {
      kind = det.challenge.kind;
      prompt = det.challenge.prompt;
      let ch = det.challenge;

      // 复选框：先点开
      if (ch.kind === "click" && ch.size.w < 400) {
        const r = await post(`/api/challenge/${ch.id}/actions`, { actions: [{ type: "click", x: 0.5, y: 0.5 }], waitMs: 9000 });
        ch = r.challenge;
        if (ch) {
          kind = ch.kind;
          prompt = ch.prompt;
        }
      }

      // 每道题都把图存下来，方便回看题型
      if (ch.kind && ch.image) {
        try {
          const fs = await import("node:fs");
          const ext = ch.image.includes("image/jpeg") ? "jpg" : "png";
          fs.writeFileSync(`../out/hc-${i}-${ch.kind}.${ext}`, Buffer.from(ch.image.split(",")[1], "base64"));
        } catch {
          /* 忽略 */
        }
      }
      // 最多两轮：解 → 解题失败/换题再解
      for (let round = 0; ch && round < 2 && !passed; round += 1) {
        try {
          const solved = await post(`/api/challenge/${ch.id}/solve`);
          ch = solved.challenge ?? null;
        } catch (e) {
          // 解不出来就用换一题，再试一次
          const r = await post(`/api/challenge/${ch.id}/actions`, { actions: [{ type: "refresh" }], waitMs: 5000 }).catch(() => null);
          ch = r?.challenge ?? null;
        }
        await sleep(4000);
        const tok = await tokenOf(sessionId, send);
        if (tok && tok.startsWith("T")) {
          passed = true;
          results.push({ i, kind, prompt: prompt.slice(0, 40), result: "PASS " + tok });
        }
      }
      if (!passed) {
        const tok = await tokenOf(sessionId, send);
        results.push({ i, kind, prompt: prompt.slice(0, 40), result: tok ? "PASS " + tok : "FAIL" });
      }
    } else {
      const tok = await tokenOf(sessionId, send);
      results.push({ i, kind, prompt: "", result: tok ? "no-challenge " + tok : "no-challenge" });
    }
  } catch (e) {
    results.push({ i, kind, prompt, result: "ERR " + e.message.slice(0, 60) });
  }

  ws.close();
  await fetch(CDP + "/json/close/" + t.id).catch(() => {});
  console.log(`#${i}`, results[results.length - 1]);
  // 两次尝试之间留间隔，避免把风险分打上去
  if (i < ATTEMPTS) await sleep(Number(process.argv[3] ?? 20000));
}

console.log("\n=== summary ===");
const tally = {};
for (const r of results) {
  const k = r.result.startsWith("PASS") ? "PASS" : "FAIL/OTHER";
  tally[r.kind] = tally[r.kind] ?? { pass: 0, fail: 0 };
  tally[r.kind][k === "PASS" ? "pass" : "fail"] += 1;
}
console.log(JSON.stringify(tally));
console.log("pass:", results.filter((r) => r.result.startsWith("PASS")).length, "/", results.length);
