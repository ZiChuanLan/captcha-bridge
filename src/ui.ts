/** 面板：一张截图 + 按题型切换的叠加层。所有坐标都是 0–1，直接用百分比定位，天然自适应缩放。 */
export function page(): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>验证码中转</title>
<style>
  :root { --bg:#f6f7f9; --card:#fff; --ink:#1b1e26; --muted:#525c6b; --line:#e6e8ec; --ok:#047857; --warn:#b45309; --bad:#dc2626; --brand:#111318; }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--ink); font:14px/1.6 system-ui,-apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif; }
  main { max-width: 780px; margin: 0 auto; padding: 18px 14px 60px; }
  h1 { font-size: 17px; margin: 0 0 2px; }
  .sub { color: var(--muted); font-size: 12.5px; margin-bottom: 14px; }
  .card { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 13px 15px; margin-bottom: 12px; }
  h2 { font-size: 13.5px; margin: 0 0 9px; }
  .row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  .muted { color: var(--muted); font-size: 12.5px; }
  .badge { font-size: 11.5px; padding: 1px 8px; border-radius: 999px; background:#eef0f4; color:var(--muted); }
  .badge.ok { background:#ecfdf5; color:var(--ok); } .badge.bad { background:#fef2f2; color:var(--bad); } .badge.warn { background:#fffbeb; color:var(--warn); }
  button { font: inherit; border: 1px solid var(--line); background:#fff; border-radius: 8px; padding: 6px 12px; cursor: pointer; }
  button.primary { background: var(--brand); color:#fff; border-color: var(--brand); }
  button:disabled { opacity:.5; cursor: default; }
  input[type=text], select { font: inherit; border:1px solid var(--line); border-radius:8px; padding:6px 10px; background:#fff; }
  .stage { position: relative; width: 100%; user-select: none; touch-action: none; }
  .stage img { width: 100%; display: block; border-radius: 10px; border: 1px solid var(--line); }
  .layer { position: absolute; inset: 0; }
  .cell { position: absolute; border: 2px solid rgba(255,255,255,.5); border-radius: 6px; background: rgba(0,0,0,.06); color:#fff; font-weight: 700; text-shadow: 0 1px 3px #000; }
  .cell.on { border-color:#22c55e; background: rgba(34,197,94,.35); }
  .mark { position: absolute; width: 24px; height: 24px; margin: -12px 0 0 -12px; border-radius: 50%; background: #22c55e; color: #fff; font-size: 12px; font-weight: 700; display: grid; place-items: center; box-shadow: 0 1px 4px rgba(0,0,0,.4); }
  .guide { position: absolute; top: 0; bottom: 0; width: 2px; background: #f59e0b; }
  .toast { position: fixed; left: 50%; bottom: 18px; transform: translateX(-50%); background:#111318; color:#fff; padding:8px 14px; border-radius:999px; font-size:12.5px; opacity:0; transition:opacity .2s; pointer-events:none; }
  .toast.show { opacity:.95; }
  pre { white-space: pre-wrap; font-size: 12px; color: var(--muted); margin: 6px 0 0; }
</style>
</head>
<body>
<main>
  <h1>🔓 验证码中转</h1>
  <div class="sub">把浏览器里的验证码搬到这儿：点 / 拖都行；能自动就自动</div>

  <div class="card" id="gate" style="display:none">
    <div class="row"><input type="password" id="tokenInput" placeholder="ADMIN_TOKEN" style="flex:1" /><button class="primary" onclick="saveToken()">进入</button></div>
  </div>

  <div id="app" style="display:none">
    <div class="card">
      <div class="row" style="justify-content:space-between">
        <div class="row">
          <span id="cdpBadge" class="badge">CDP …</span>
          <span id="aiBadge" class="badge">AI …</span>
        </div>
        <div class="row"><button onclick="loadTargets()">刷新标签页</button></div>
      </div>
      <div class="row" style="margin-top:10px">
        <select id="target" style="flex:1"></select>
        <button class="primary" onclick="grab()">抓验证码</button>
      </div>
    </div>
    <div class="card" id="pendingCard" style="display:none">
      <div class="row" style="justify-content:space-between;margin-bottom:6px">
        <h2 style="margin:0">待人工 <span id="pendingCount" class="badge warn">0</span></h2>
        <span class="muted" id="pendingHint">打开这个页面就会自动刷新，点题目就能直接答</span>
      </div>
      <div class="list" id="pendingList"><div class="muted">暂无</div></div>
    </div>

    <div class="card" id="challengeCard" style="display:none">
      <div class="row" style="justify-content:space-between;margin-bottom:8px">
        <div>
          <h2 style="margin:0"><span id="provider"></span> · <span id="kind"></span></h2>
          <div class="muted" id="prompt"></div>
        </div>
        <div class="row">
          <button id="aiBtn" onclick="aiSolve()">AI 解</button>
          <button onclick="refreshChallenge()">换一题</button>
          <button onclick="closeChallenge()">关闭</button>
        </div>
      </div>

      <div class="stage" id="stage">
        <img id="shot" alt="验证码" />
        <div class="layer" id="layer"></div>
      </div>

      <div class="row" style="margin-top:10px">
      <div class="row" id="humanBanner" style="display:none;background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:6px 10px;margin-top:8px;font-size:13px;color:#92400e"></div>
        <span class="muted" id="hint"></span>
      </div>
      <div class="row" style="margin-top:8px">
        <input type="text" id="textAnswer" placeholder="输入答案" style="flex:1;display:none" />
        <button class="primary" id="submitBtn" onclick="submit()">提交</button>
        <button onclick="clearMarks()">清空</button>
        <button onclick="pushTelegram()">推送到 Telegram</button>
      </div>
    </div>

    <div class="card" id="resultCard" style="display:none">
      <h2>结果</h2>
      <div id="resultMsg" class="muted"></div>
      <pre id="pageText"></pre>
    </div>
  </div>
</main>
<div class="toast" id="toast"></div>
<script>
  let TOKEN = localStorage.getItem("cb_token") || "";
  let challenge = null;
  let picked = [];          // 归一化点
  let cellsOn = new Set();  // 九宫格格子 index
  let dragMode = false;

  const $ = (id) => document.getElementById(id);
  function toast(msg) {
    const el = $("toast"); el.textContent = msg; el.classList.add("show");
    clearTimeout(el._t); el._t = setTimeout(() => el.classList.remove("show"), 2200);
  }
  async function api(path, options = {}) {
    const headers = Object.assign({}, options.headers || {});
    if (TOKEN) headers["x-admin-token"] = TOKEN;
    if (options.body) headers["content-type"] = "application/json";
    const res = await fetch(path, Object.assign({}, options, { headers }));
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) { $("gate").style.display = "block"; $("app").style.display = "none"; throw new Error(data.error || "需要口令"); }
    if (!res.ok) throw new Error(data.error || ("HTTP " + res.status));
    return data;
  }
  function saveToken() { TOKEN = $("tokenInput").value.trim(); localStorage.setItem("cb_token", TOKEN); loadTargets(); }

  async function loadTargets() {
    try {
      const d = await api("/api/targets");
      $("gate").style.display = "none"; $("app").style.display = "block";
      $("cdpBadge").textContent = d.cdp.online ? (d.cdp.browser || "Chrome 在线") : "CDP 离线";
      $("cdpBadge").className = "badge " + (d.cdp.online ? "ok" : "bad");
      $("aiBadge").textContent = d.ai.enabled ? "AI " + d.ai.model : "AI 未配置";
      $("aiBadge").className = "badge " + (d.ai.enabled ? "ok" : "");
      $("aiBtn").disabled = !d.ai.enabled;
      const sel = $("target");
      sel.innerHTML = (d.targets || []).map(t => '<option value="' + t.id + '">' + esc(t.url.slice(0, 90)) + '</option>').join("") || '<option value="">（没有可用标签页）</option>';
      if (d.error) toast(d.error);
    } catch (e) { toast(e.message); }
  }

  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }

  async function grab() {
    const targetId = $("target").value;
    if (!targetId) return toast("先选一个标签页");
    try {
      const d = await api("/api/challenge", { method: "POST", body: JSON.stringify({ targetId }) });
      if (!d.challenge) { showResult("当前页面没有捕获到验证码（可能还没弹出，或已经通过）", ""); return; }
      setChallenge(d.challenge);
    } catch (e) { toast(e.message); }
  }

  function setChallenge(c) {
    challenge = c; picked = []; cellsOn = new Set(); dragMode = false;
    // 滑块：差分已经算出缺口就直接预置成拖拽终点
    if (c.kind === "slider" && c.slider && typeof c.slider.gap === "number") {
      picked = [{ x: c.slider.gap, y: c.slider.knob.y + c.slider.knob.h / 2 }];
    }
    $("challengeCard").style.display = "block";
    $("provider").textContent = c.provider;
    $("kind").textContent = c.kind;
    $("prompt").textContent = c.prompt || "（没读到提示语）";
    $("shot").src = c.image;
    $("textAnswer").style.display = c.kind === "text" ? "block" : "none";
    $("hint").textContent = hintFor(c);
    $("submitBtn").disabled = false;
    renderLayer();
  }

  function hintFor(c) {
    if (c.kind === "grid") return "点选命中的格子，然后提交";
    if (c.kind === "slider") return c.slider && c.slider.gap ? "已用差分算出缺口（虚线处），直接提交；也可自己点" : "点一下缺口位置，再提交（会从滑块拖过去）";
    if (c.kind === "order") return "按顺序点击：" + (c.expected || 4) + " 下";
    if (c.kind === "click") return "点中目标即可";
    if (c.kind === "drag") return "点起点，再点终点 = 一次拖拽（对着图上的目标）";
    if (c.kind === "rotate") return "沿弧线依次点几个点（≥2），提交时整条路径都会走";
    if (c.kind === "text") return "输入答案后提交";
    return "手动点击目标位置";
  }

  function renderLayer() {
    const layer = $("layer");
    layer.innerHTML = "";
    if (!challenge) return;
    if (challenge.kind === "grid" && challenge.cells) {
      challenge.cells.forEach((r, i) => {
        const b = document.createElement("button");
        b.className = "cell" + (cellsOn.has(i) ? " on" : "");
        b.style.left = (r.x * 100) + "%"; b.style.top = (r.y * 100) + "%";
        b.style.width = (r.w * 100) + "%"; b.style.height = (r.h * 100) + "%";
        b.textContent = String(i + 1);
        b.onclick = () => { cellsOn.has(i) ? cellsOn.delete(i) : cellsOn.add(i); renderLayer(); };
        layer.appendChild(b);
      });
      return;
    }
    picked.forEach((p, i) => {
      const m = document.createElement("div");
      m.className = "mark";
      m.style.left = (p.x * 100) + "%"; m.style.top = (p.y * 100) + "%";
      m.textContent = String(i + 1);
      layer.appendChild(m);
    });
    if (challenge.kind === "slider" && picked[0]) {
      const g = document.createElement("div");
      g.className = "guide"; g.style.left = (picked[0].x * 100) + "%";
      layer.appendChild(g);
    }
  }

  $("stage").addEventListener("click", (ev) => {
    if (!challenge) return;
    if (challenge.kind === "grid") return; // 格子自己处理
    const r = $("shot").getBoundingClientRect();
    const x = (ev.clientX - r.left) / r.width;
    const y = (ev.clientY - r.top) / r.height;
    if (challenge.kind === "slider") picked = [{ x, y }];
    else if (challenge.kind === "drag") picked = picked.length >= 2 ? [{ x, y }] : [...picked, { x, y }];
    else picked.push({ x, y });
    renderLayer();
  });

  function clearMarks() { picked = []; cellsOn = new Set(); renderLayer(); }

  function buildActions() {
    if (!challenge) return null;
    if (challenge.kind === "grid") {
      const cells = challenge.cells || [];
      const actions = [...cellsOn].sort((a, b) => a - b).map(i => {
        const c = cells[i];
        return { type: "click", x: c.x + c.w / 2, y: c.y + c.h / 2 };
      });
      actions.push({ type: "submit" });
      return actions;
    }
    if (challenge.kind === "text") {
      const text = $("textAnswer").value.trim();
      if (!text) return null;
      return [{ type: "type", text }, { type: "submit" }];
    }
    if (challenge.kind === "slider") {
      if (!picked[0] || !challenge.slider) return null;
      const knob = challenge.slider.knob;
      const from = { x: knob.x + knob.w / 2, y: knob.y + knob.h / 2 };
      return [{ type: "drag", path: [from, { x: picked[0].x, y: from.y }], durationMs: 700 }];
    }
    if (challenge.kind === "drag") {
      if (picked.length < 2) return null;
      return [{ type: "drag", path: [picked[0], picked[1]], durationMs: 800 }];
    }
    if (challenge.kind === "rotate") {
      if (picked.length < 2) return null;
      // 弧线：把用户点的整条路径交给服务端逐段派发
      return [{ type: "drag", path: picked, durationMs: 900 }];
    }
    if (!picked.length) return null;
    return [...picked.map(p => ({ type: "click", x: p.x, y: p.y })), { type: "submit" }];
  }

  async function submit() {
    const actions = buildActions();
    if (!actions) return toast("还没选好");
    $("submitBtn").disabled = true;
    try {
      const d = await api("/api/challenge/" + challenge.id + "/actions", { method: "POST", body: JSON.stringify({ actions }) });
      handleResult(d);
    } catch (e) { toast(e.message); $("submitBtn").disabled = false; }
  }

  async function aiSolve() {
    if (!challenge) return;
    $("aiBtn").disabled = true;
    try {
      const d = await api("/api/challenge/" + challenge.id + "/solve", { method: "POST" });
      handleResult(d);
    } catch (e) { toast(e.message); }
    $("aiBtn").disabled = false;
  }

  async function refreshChallenge() {
    if (!challenge) return;
    try {
      const d = await api("/api/challenge/" + challenge.id + "/actions", { method: "POST", body: JSON.stringify({ actions: [{ type: "refresh" }], waitMs: 4000 }) });
      handleResult(d);
    } catch (e) { toast(e.message); }
  }

  function handleResult(d) {
    if (d.needsHuman) {
      // 自动解不出来 → 挂成待人工，题目留在面板里等你点
      toast("自动解失败，已转人工" + (d.pending && d.pending.telegram ? "（已推送 Telegram）" : ""));
      startHumanCountdown(d.pending ? d.pending.secondsLeft : Math.round((state.humanTimeoutMs || 90000) / 1000));
      return;
    }
    stopHumanCountdown();
    if (d.challenge) { setChallenge(d.challenge); toast("还有题目，继续"); }
    else { $("challengeCard").style.display = "none"; challenge = null; showResult("没有检测到验证码了 —— 大概率已通过", d.pageText || ""); }
  }

  let humanTimer = null;
  function startHumanCountdown(seconds) {
    stopHumanCountdown();
    let left = seconds;
    const el = $("humanBanner");
    el.style.display = "block";
    const paint = () => {
      el.textContent = left > 0 ? "[人工] 等你手动解：还剩 " + left + "s（过了就点「换一题」）" : "[超时] 这道题已过期，点「换一题」重新抓";
    };
    paint();
    humanTimer = setInterval(() => { left -= 1; paint(); if (left <= -30) stopHumanCountdown(); }, 1000);
  }
  function stopHumanCountdown() {
    if (humanTimer) clearInterval(humanTimer);
    humanTimer = null;
    const el = $("humanBanner");
    if (el) el.style.display = "none";
  }

  async function pushTelegram() {
    if (!challenge) return;
    try {
      const d = await api("/api/challenge/" + challenge.id + "/human", { method: "POST", body: JSON.stringify({ reason: "面板手动推送" }) });
      toast(d.pending && d.pending.notified ? "已推送到 Telegram" : "Telegram 没配置或推送失败，直接在面板点吧");
    } catch (e) { toast(e.message); }
  }
  }

  function showResult(msg, text) {
    $("resultCard").style.display = "block";
    $("resultMsg").textContent = msg;
    $("pageText").textContent = text || "";
  }

  async function closeChallenge() {
    if (challenge) { try { await api("/api/challenge/" + challenge.id, { method: "DELETE" }); } catch (e) {} }
    challenge = null;
    $("challengeCard").style.display = "none";
  }

  /* ---------------- 待人工：手机/别的电脑打开这个页面就能点 ---------------- */

  async function pollPending() {
    try {
      const d = await api("/api/pending");
      const list = d.pending || [];
      $("pendingCard").style.display = "block";
      $("pendingCount").textContent = String(list.length);
      $("pendingHint").textContent = d.telegram ? "也会推送到 Telegram" : "未配 Telegram，只能在这个页面答";
      const box = $("pendingList");
      if (!list.length) {
        box.innerHTML = '<div class="muted">暂无（自动解失败时会出现在这里）</div>';
        return;
      }
      box.innerHTML = list
        .map((p) => {
          const thumb = p.image ? '<img src="' + p.image + '" style="width:96px;border-radius:6px;border:1px solid var(--line)" alt="" />' : "";
          const left = p.secondsLeft > 0 ? p.secondsLeft + "s" : "已过期";
          return (
            '<div style="align-items:flex-start">' +
            '<div class="row" style="gap:10px;align-items:flex-start">' +
            thumb +
            "<div><b>" + esc(p.kind) + "</b> · <span class=\"muted\">" + esc((p.prompt || "").slice(0, 60)) + "</span>" +
            '<div class="muted">剩余 ' + left + (p.reason ? " · " + esc(p.reason.slice(0, 40)) : "") + "</div></div>" +
            "</div>" +
            '<button class="primary" onclick="openPending(\'' + p.id + '\')">去解</button>' +
            "</div>"
          );
        })
        .join("");
      // 没有任何题在解时，自动把第一道待人工的打开
      if (!challenge && list[0] && $("challengeCard").style.display === "none") openPending(list[0].id, true);
    } catch (e) {
      /* 没口令时静默 */
    }
  }

  async function openPending(id, quiet) {
    try {
      const d = await api("/api/challenge/" + id);
      setChallenge(d.challenge);
      if (!quiet) $("challengeCard").scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (e) {
      toast("这道题已过期，等下一道吧");
    }
  }

  loadTargets().then(() => pollPending());
  setInterval(pollPending, 3000);
</script>
</body>
</html>`;
}
