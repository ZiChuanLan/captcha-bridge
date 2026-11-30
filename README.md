# 验证码中转 (captcha-bridge)

把浏览器里的验证码**搬到任意屏幕上**（面板 / 手机 / 模型），把操作**回放**到浏览器。
题型无关：九宫格、滑块、顺序点选、旋转拖拽、文字输入都走同一套协议。

## 为什么单独一个项目

验证码这件事和「领哪个游戏」无关，它是浏览器层的能力：

- **检测**：找到验证码的 iframe（hCaptcha / 极验 / 腾讯 / Turnstile / Arkose），读出提示语与控件几何；
- **视图**：只截验证码区域，转换成归一化坐标（0–1），不泄露整屏；
- **回放**：`click` / `drag`（带加速度与抖动）/ `type` / `submit` / `refresh`，在 iframe 自己的坐标系里派发真实输入事件；
- **预解**：任意 OpenAI 兼容的视觉模型给动作；解不出来就落到人工。

epic-claimer 是它的第一个调用方，但任何站点的验证码都能用。

## 协议

```ts
// 服务 → 你
type Challenge = {
  id: string;
  provider: "hcaptcha" | "geetest" | "tencent" | "turnstile" | "arkose" | "unknown";
  kind: "grid" | "slider" | "order" | "click" | "rotate" | "text" | "unknown";
  prompt: string;                 // 提示语
  image: string;                  // data URL，只有验证码区域
  size: { w: number; h: number }; // 截图原始像素
  cells?: NormRect[];             // grid：每格归一化矩形
  slider?: { track: NormRect; knob: NormRect };
  expected?: number;              // order/click 需要点几下
};

// 你 → 服务（归一化坐标，0–1）
type Action =
  | { type: "click"; x: number; y: number }
  | { type: "drag"; path: { x: number; y: number }[]; durationMs?: number }
  | { type: "type"; text: string }
  | { type: "submit" }
  | { type: "refresh" };
```

**关键点**：坐标全是归一化值，面板用百分比定位就能自适应任何缩放；AI 也只需要输出 0–1 的数字，不需要知道设备像素比。

## HTTP

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/targets` | CDP 状态 + 可用标签页 + AI 是否配置 |
| POST | `/api/challenge` | `{targetId}` → 抓当前的验证码；没有就返回 `challenge: null` |
| GET | `/api/challenge/:id` | 取当前视图 |
| PATCH | `/api/challenge/:id` | 覆盖题型（检测猜错时） |
| POST | `/api/challenge/:id/actions` | 回放动作 → 重新抓题 → 返回新题或「已通过」+ 页面文字 |
| POST | `/api/challenge/:id/solve` | 让视觉模型给动作；失败 400 |
| DELETE | `/api/challenge/:id` | 放弃这次 |

设了 `ADMIN_TOKEN` 就要带 `x-admin-token`（或 `?token=`）。

## 运行

```bash
Xvfb :99 -screen 0 1440x900x24 &
DISPLAY=:99 google-chrome --no-sandbox --user-data-dir=$HOME/.cb-chrome \
  --remote-debugging-port=9222 about:blank &

cp .env.example .env    # CDP_BASE / ADMIN_TOKEN / AI_*
pnpm install
pnpm start              # http://127.0.0.1:8795
```

CDP 无鉴权，别暴露到公网。

## 题型怎么走

| 题型 | 检测依据 | 人工 | AI |
| --- | --- | --- | --- |
| hCaptcha 九宫格 | `.task-image` ≥ 4 | 点格子（带编号） | 模型回 `{"cells":[1,3]}` |
| 滑块（极验等） | `.geetest_slider_button` | 点缺口位置 | **CV**：页面 canvas 里做 NCC 差分算缺口（置信度 <0.35 丢弃，回退模型估 x） |
| 顺序点选（腾讯） | provider=tencent | 按顺序点 | **OCR**：模型出 `{"items":[{text,box}]}` → 按提示语引用顺序匹配 → 框内墨迹质心吸附 → 依次点 |
| 旋转/拖拽（Arkose / hCaptcha） | provider / prompt 含 drag/rotate | 沿弧线点几个点 | 模型回 `{"pairs":[[源x,源y,目标x,目标y],...]}`；回放按整条 path 逐段派发 |
| Turnstile | `challenges.cloudflare.com` | 点一下 | 通常不需要 |
| 文字题 | 有 `input[type=text]` | 输入 | 文本模型直接给 |

**检测只是启发式**：识别不出就用 `PATCH /api/challenge/:id` 手动改题型，视图和回放不变。

## 已知限制

- 旋转/弧线题：回放已按 `path` 多点逐段派发，但 AI 目前只会给「源点→目标点」两点的直线，弧线需要模型给中间点或人工补点。
- 极验/腾讯的 DOM 选择器会随版本变；`detect.ts` 里集中在一处，改一个文件。
- AI 给的滑块偏移是「看图估计」，不如像素级模板匹配稳；要更稳就把 `solveSlider` 换成在页面 canvas 里做差分。
- 所有操作都在真实浏览器里发生，风控会记录行为；本工具的重点是**不藏着**：题目交给人，模型只是加速。

## 解题链路：本地自动 → 人工兜底

**不接任何收费打码平台**（没有 key、没有第三方队列），解题只有两条路：

```
抓到挑战 → 本地 CV / 视觉模型 → 通过就继续
                          ↘ 解不出来 → 挂起「待人工」→ 面板点 / Telegram 推提醒
```

- **自动解**：滑块走 CV 差分、找不同走图像分割、九宫格/点选/语义单选/拖拽走视觉模型，全部进程内完成。
- **题型冷却**：某题型解失败后进入冷却（默认 10 分钟，`SOLVE_COOLDOWN_MS`），期间 `/solve` 直接回 429 —— 实测同一 IP 连打会把风控打上去，连原本能过的题都过不了。
- **多帧抓题**：挑战常是渐显/动画，检测时会连续截图直到画面稳定（最多 6 帧），避免拿到半透明/残缺的一帧。
- **人工兜底（`src/human.ts`）**：
  - `POST /api/challenge/:id/human` 把当前题挂起，返回剩余秒数；
  - `GET /api/pending` 列出所有待人工的题；
  - 配了 `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` 就把「提示语 + 挑战截图 + 剩余秒数」推到手机；
  - 你提交后如果换了一道题，倒计时会自动迁到新题上；通过则推送「已完成」并清掉待办；
  - 默认 90 秒（`HUMAN_TIMEOUT_MS`）——对应 hCaptcha 题目的寿命，过期提示点「换一题」。

### 支持哪些验证码引擎

| 引擎 | 检测 | 自动解 | 说明 |
| --- | --- | --- | --- |
| hCaptcha | ✅ | ✅ 九宫格 / 多目标点选 / 语义单选 / 找不同 / 拖拽 | 实测拿到 token（2400–2600 字符） |
| 极验 Geetest | ✅ | ⚠️ 滑块能算出缺口，尚未跑通 | GT4 的滑块是 div+背景图，CV 已能定位缺口 |
| 腾讯 TCaptcha | ✅ 选择器 | ❌ | 只有降级到主文档的框，未取到真题验证 |
| Cloudflare Turnstile / Arkose | ✅ 识别 | ❌ | 只做到「识别出来交给人」 |

检测只是启发式：识别错就用 `PATCH /api/challenge/:id` 手动改题型，视图和回放不变。

## 配置

| 变量 | 说明 |
| --- | --- |
| `PORT` / `HOST` | 默认 `127.0.0.1:8795` |
| `ADMIN_TOKEN` | 面板口令，留空不校验 |
| `CDP_BASE` | Chrome 的 CDP 地址 |
| `AI_BASE_URL` / `AI_API_KEY` / `AI_MODEL` | 任意 OpenAI 兼容视觉模型；不配则只有人工 |
| `OCR_BASE_URL` / `OCR_API_KEY` / `OCR_MODEL` | OCR 通道，留空复用 `AI_*` |
| `LOCAL_SOLVE` | 本地自动解总开关 |
| `SOLVE_COOLDOWN_MS` | 解失败后该题型冷却时长，默认 10 分钟 |
| `HUMAN_TIMEOUT_MS` | 人工兜底的有效期，默认 90 秒 |
| `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` | 待人工时推送题目截图（可选） |
| `DATA_DIR` | `stats.json` 等状态目录，默认 `./data` |
