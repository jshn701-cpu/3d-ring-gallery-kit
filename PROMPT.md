# 任务：为现有网站增加「3D 环形画廊（环形展廊）」

你是一名资深前端 + 全栈工程师。请在**现有项目**里实现一个沉浸式 3D 画廊页面：一条环形弧形走廊，内墙挂竖图、外墙挂横图，用户可以沿走廊走、点击画作让相机走过去聚焦看大图与信息。

> 参考实现：`reference/gallery.js` + `reference/gallery.css` + `reference/api_thumb_route.py`。以下规格是**经过 10 轮实机迭代后的最终版**，照做即可避免所有已知坑。

---

## 0. 先做适配确认（动手前必须回复）

1. 目标项目的图片数据来源：接口路径、返回字段（id / 路径 / 名称 / 宽高 / 文件大小 / 分组）、鉴权方式（Bearer token / 是否支持 `?t=` URL 令牌）；
2. 原图 URL 形式；是否已有缩略图接口（没有则按 §3 加一个）；
3. 前端的路由/视图机制（SPA hash 路由？框架？能否插入独立模块和独立 CSS）；
4. 顶栏导航如何加入口；是否已有详情弹窗可复用（本方案会**取代**弹窗）；
5. 是否有「按相册组/文件夹分组」的字段（用于分组标题与选择器）；
6. 是否有写操作（隐藏/下架、下载原图）及其权限字段。
7. 回复明确计划后开始编码；不要留 TODO 或空按钮。

---

## 1. 核心技术选型（硬约束）

- **纯 CSS 3D（`perspective` + `translate3d` + `rotateY` + `transform-style: preserve-3d`）+ 原生 JS**，**不引 three.js / 任何 3D 引擎**，不引外部 CDN；
- 画廊作为**独立模块**：一个 `gallery.js`（IIFE 暴露 `window.Gallery={view,teardown}`）+ 一个 `gallery.css`（用独立前缀 `g-` / `gf-` / `gfx`），宿主只加：导航入口、路由分发、`teardown` 调用；
- 颜色一律走 CSS 变量（见 §6），`data-theme` 挂在画廊根节点上，**不污染宿主页面**；
- 所有 `<img>` 走 URL 令牌（`?t=`），因为 `<img>` 带不了 Authorization 头；能重用到宿主的 `withToken()` 就复用。

---

## 2. 数据契约（适配层只需提供这三样）

```js
// 1) 图片清单（分页拉全量）
GET /api/files/browse?kind=image&size=500&page=N
→ { total, items: [{ id, rel_path, name, size /*字节*/ }] }

// 2) 宽高清单（一次生成、静态文件，避免接口变慢）
GET /gallery_dims.json → { "<rel_path>": [width, height], ... }

// 3) 图片文件（都支持 ?t=token 鉴权）
GET /api/files/raw/by-path?p=<rel_path>               // 原图（仅「下载原图」用）
GET /api/files/thumb/by-path?p=<rel_path>&w=<width>   // 服务端缩放 + 落盘缓存
```

字段派生：
- `orient = (w && h && w < h) ? 'p' : 'l'`（竖图进内墙＝左墙，横图/方图进外墙＝右墙）
- `hall`（相册组名）：取 `rel_path` 倒数第二段的「文件名部分」——去 `^\d+_`、`^root_`、取 `__` 之后、去首尾 `_`；同名组要合并
- 宽高清单生成脚本：遍历所有图片用 Pillow `im.size`（读头部即可，快），产出 JSON（1514 张约 110 KB）

---

## 3. 后端缩略图接口（没有就必须加）

```
GET /api/files/thumb/by-path?p=<rel_path>&w=<480|520|1600>&t=<token>
```
- 鉴权同原图接口（Bearer 或 `?t=`）；
- `w` 钳到 80..1600（`THUMB_MAX_W = 1600`）；
- Pillow：`ImageOps.exif_transpose` → 转 RGB → 若 width>w 则 `LANCZOS` 等比缩 → JPEG `quality=80, optimize=True`；
- 缓存键 `md5(norm_path + "|" + w)`，落盘到 `THUMB_CACHE` 目录（默认 `/tmp/_thumbs`，容器里挂持久卷），先写 `.part.<pid>` 再 `os.replace` 原子替换；
- 响应头 `Cache-Control: private, max-age=31536000, immutable`（图不变，省带宽）；
- 坏图/非图返回 404 不 500；
- 若服务部署在主备两端：从端找不到文件时**回源主端**拉原图再缩（本方案配套的 `raw/by-path` 回源 + 缓存机制），云端首次慢、缓存后快。

为什么必须做：原图 2–8 MB（最大 8256px），走廊一次挂 30 幅，不缩略会卡死；1600px 中等图仅 200–400 KB，足够聚焦清晰显示。

---

## 4. 空间与相机（全部数值是最终调优结果）

### 4.1 环形走廊几何（世界像素，写死常量）

| 常量 | 值 | 说明 |
|---|---|---|
| `R_IN` | 470 | 内墙半径（左墙） |
| `R_OUT` | 790 | 外墙半径（右墙）→ 净宽 320 |
| `R_CAM` | 700 | 相机轨道半径（贴近外墙 90px，**这样内墙凸面可见弧才够大，左墙竖图才入镜**） |
| `H_WALL` | 460 | 层高 |
| `EYE_Y` | 170 | 眼高（画框中心 y = -176） |
| `SEG` | 64 | 圆环分段（每段面板：外墙/内墙/地面/吊顶/两圈弧槽/墙脚线/射灯） |
| `FH_MAX` / `FW_MAX` | 150 / 150 | 画框最大高/宽（弧距=2πR/N 后必须 ≥ 框宽 × 1.15） |
| `NL` / `NR` | 17 / 16 | 每圈内墙/外墙幅数（见 §5 分圈） |
| 面板拼接因子 | 1.0（弧槽 1.003） | 墙/地/顶按 1.0 拼接无缝隙 |

### 4.2 极坐标相机

```
theta 沿弧前进角；r 轨道半径；yaw 水平环视（禁止 pitch 俯仰！）
phi = π/2 - theta + yaw
C = (r·sinθ, -EYE_Y, r·cosθ)
# 世界变换（顺序不可换）：
world.style.transform =
  `translateZ(${persp}px) rotateY(${phi}rad) translate3d(${-C.x}px,${-C.y}px,${-C.z}px)`

# 投影（与上面 CSS 严格一致，命中检测 / 矩形暗幕都用它）：
dx=px-Cx, dy=py-Cy, dz=pz-Cz
X = cosφ·dx + sinφ·dz ; Z = -sinφ·dx + cosφ·dz ; depth = -Z
sx = W/2 + persp·X/depth ; sy = H/2 + persp·dy/depth   （depth≤30 丢弃）
```
- **persp 随屏宽自适应**：`persp_base = clamp(舞台宽 × 0.55, 300, 800)`，水平半视角恒定 ≈42°，窄屏不再只剩 13°；用户缩放 `zoom ∈ [0.45, 3.0]`，`persp = clamp(persp_base × zoom, 120, 2600)`；`resize` / `orientationchange` 重算（折叠屏展开就是 resize）；
- **默认 yaw 随屏宽变**（左偏，让左墙竖图入镜）：宽屏 -34°、≤1000px -42°、≤560px -52°；
- 安装 `perspective-origin: 50% 50%`；
- **掠射剔除**：墙板法线与视线夹角太小（`cos < 0.02`）时隐藏，避免 CSS 3D 排序造成的浅色竖条穿模；
- **画框剔除**：`depth < 20 || depth > 2400` 或屏幕投影宽/高 < 16px 时 `visibility:hidden`（防止背后反投影成巨幅鬼影、侧面压成细竖条）。

---

## 5. 分圈与渲染（决定有没有空白墙）

**规则：竖图一股流、横图一股流，各自 shuffle 后一次性均分到同一个 `n` 圈。**

```
Ps = 所有竖图(带 hall) ; Ls = 所有横图(带 hall)
shuffle(Ps); shuffle(Ls)
n = max(ceil(|Ps|/NL), ceil(|Ls|/NR))        # 宴单: |Ps|=769,|Ls|=733 → n=47
Pk = 均分(Ps, n)  Lk = 均分(Ls, n)            # 前 r 圈多 1 幅
circles[i] = { left: Pk[i], right: Lk[i] }
```
- **不要**用「固定槽位 NN 循环、arr[j] 为空就 continue」——那会留空槽＝空白墙；
- `renderCircle()` 里每侧按**该圈实际条数**算角度：`NN = arr.length; a = (j+0.5)·2π/NN`；
- 左墙：`radius = R_IN+9`，`rot = a`；右墙：`radius = R_OUT-9`，`rot = a+π`；
- 画框元素：`div.g-f`（`transform-origin:0 0` 必须！否则 translate(-50%,-50%) 链错位），
  `transform: translate3d(x,y,z) rotateY(rot) translate(-50%,-50%)`；
- 尺寸：竖图 `h=FH_MAX, w=min(FW_MAX, h·ar)`（下限 70）；横图 `w=FW_MAX, h=w/ar`（上限 FH_MAX）；
- 画框内容：灰框（边框 5px）+ 白卡纸（padding 9px）+ `img`（`max-width/height:100%` contain）＋下方墙签 `.g-lb`（文件名 + 相册组名）；
- 图片 `src = thumbUrl(rel, 520)`，加载完 `opacity 0→1`；
- 每圈走完 `theta≥2π` → `theta-=2π; ci=(ci+1)%n`（整库循环，无缝）；`theta<0` 同理反向；
- 每次进入画廊重新 shuffle（用户要求“每次打开随机排列”）。

---

## 6. 交互规格（逐条照做，都是踩过的坑）

### 6.1 桌面
- **滚轮**：前进/后退（`theta += deltaY · 0.0022`），`preventDefault`；
- **Ctrl/⌘ + 滚轮**（含触控板双指捏合 = 带 `ctrlKey` 的 wheel）：**缩放**（`zoom *= exp(-deltaY·0.0018)`）；普通滚轮绝不能缩放；聚焦中普通滚轮无效、Ctrl+滚轮仍可缩放；
- **按住拖拽**：只改 `yaw`（环视），**不做上下俯仰**（`pitch` 永远 0）；
- **点击 vs 拖动**：累计**位移**（相对按下点直线距离）> 10px 才算拖动并吞掉随后的 click；**禁止用“按住时长”判拖动**（人点击手慢、手抖 ≥350ms 会被误判 → 表现为“要双击才生效”）；`mousedown` 记 `(sx,sy)`，`mousemove` 更新 `dragMoved=max(dragMoved, dist)`，`mouseup` 若 `dragMoved>10` 置 `_suppressClick`（80ms 后自动清）；
- **点击命中**：把每个可见画框的 4 个角用 §4.2 `project()` 投到屏幕，做点-多边形判定（`inPoly`）；命中多个取**深度最小（最近）**；都没命中则取投影中心 26px 内最近的；
- **hover**：`mousemove` 非拖拽时做命中 → 给对应 `.g-f` 加 `.hov`（金边变亮）+ `cursor:pointer`；
- 键盘：`←/→` 环视（或聚焦中切幅）、`T`/空格 自动浏览、`F` 全屏、`Enter` 打开当前 hover、`Esc` 退出聚焦。

### 6.2 触屏（用户明确要求）
- **单指左右滑 = 沿走廊前进/后退**：`theta -= dx · 0.0075`（左滑前进）；
- **单指轻点画框 = 聚焦**：`touchend` 时 `hypot(touch - start) < 14px` 即算轻点（**不看时长**），用触摸点坐标做命中；
- **双指捏合 = 缩放**：`zoom = clamp(zoom0 × (d/d0), 0.45, 3.0)`——**手指张开画面放大**（`d/d0` 方向别写反！），`touchstart` 有 2 指时记 `{d0, zoom0}`；
- 双指上下滑 → 无效；**禁止任何上下俯仰手势**；
- `touch-action: none`；触屏手机端底部按钮只保留 `‹ 上一幅 / ▶ 自动浏览 / 下一幅 ›`（其余 `hide-m` 隐藏）。

### 6.3 通用
- 自动浏览：`▶`/`T` 切换，`theta += (2π/55)·dt`（55 秒一圈），悬停画框/任何手动操作自动暂停；
- 手动操作（滚轮/拖拽/触摸）一律 `G.auto=false`。

---

## 7. 聚焦模式（最终版：相机走过去，不是弹层）

### 7.1 进入流程（时间轴）
1. `enterFocus(idx)`：保存当前相机 `savedCam`；给 `#groot` 加 `.g-focusing`；隐藏墙签；`focusFt=0`；
2. **相机 tween 0.9s**（ease-out cubic，`theta` 走最短弧差、`yaw` 同理、`r/persp` 线性插值）到：
   ```
   r = inner ? min((R_IN+9) + 250, R_OUT-24) : max((R_OUT-9) - 250, R_IN+24)
   theta = slot.angle ; yaw = inner ? -π/2 : +π/2
   persp: 桌面 maxH = 舞台高 - 120, maxW = (舞台宽 - 286 面板预留) × 0.96
          手机 maxH = 舞台高 - 390, maxW = 舞台宽 × 0.94 → persp = min(maxH·250/slot.h, maxW·250/slot.w)
   ```
   （`FOCUS_DIST = 250`）
3. **同一时间轴 `focusFt 0→1`（0.9s）驱动三件事**（`setFt` rAF 循环，起始/结束都调 `applyFocusFx`）：
   - **暗幕**：屏幕坐标 div `#gfxhole`（`position:absolute; z-index:3`，在舞台内、画框之上、HUD/按钮之下），每帧把它的 `left/top/width/height` 设为目标画框的 `getBoundingClientRect()` 相对舞台坐标；`box-shadow: 0 0 0 4000px rgba(dimRGB, 0.40 × ft)` → **亮区严格等于画框矩形，其余均匀压暗 40%**（**不要用 radial-gradient 椭圆开口**，用户明确否决“椭圆太难看”）；
   - **其他画框**：`opacity = max(0.35, 1 - 0.65·ft)`；目标画框 `opacity 1, filter: brightness(1 + 0.10·ft)`；
   - **不要顶灯光锥/光斑**（用户删掉了：不要 `.gfx-cone` / `.gfx-glow`）；
   - 暗幕颜色从当前主题的 `--g-dimrgba` 取 RGB（`getComputedStyle`），alpha 固定 0.40×ft；主题切换要清缓存；
4. **相机到位后（tween 完成回调）延迟 60ms 才让面板滑出**：`positionPanel()` → 下一帧 `#gfbar.classList.add('on')`。

### 7.2 清晰度（关键坑：CSS 3D 放大必糊）
- 现象：画框布局只有 113×170px，相机凑近后靠 perspective 放大 4 倍，Chrome 按布局尺寸光栅化 → 2–8MB 原图也糊；
- 修法（同时做三件）：
  a) 聚焦时目标画框 `img` 改为 **1600px 中等图**（`thumb?w=1600`，点下就预取；不用原图——8MB 原图加载久）；`data-src-mode='mid'|'thumb'` 防重复；
  b) **布局放大 8 倍再缩回**：`img.style.width = slot.w*8 px; height = slot.h*8 px; transform: scale(1/8); transform-origin: center`（`setImgSharp`）→ 浏览器按 8 倍像素光栅化；
  c) 退出/切幅时全部还原（清 style、src 换回 520 缩略图）；
- 小图（自然宽很小）不参与：见 §8.3 直接过滤掉。

### 7.3 信息面板 `#gfbar`（透明、窄、从画框背后滑出）
- 桌面样式：`position:absolute; width:max-content; max-width:250px; min-width:170px; background:transparent; border:0; box-shadow:none; backdrop-filter:none;` 只有文字（`text-shadow` 保证可读）+ 细描边小胶囊按钮；
- 定位 `positionPanel()`：`left = 画框.right - root.left - 2; top = 画框.top - root.top + 4; maxHeight = min(画框高, root高 - 140)`；**右边界保险**：`left = min(left, root.width - bar.offsetWidth - 12)`；
- 「从画框背面滑出」：初始 `clip-path: inset(0 0 0 100%); opacity:0; transform: translateX(-10px)` → `.on` 时 `inset(0 0 0 0); opacity:1; translateX(0)`，`transition: clip-path .46s cubic-bezier(.22,.8,.24,1), opacity .3s ease .06s, transform .46s`；
- **舞台让位**：桌面聚焦时 `stage.style.transform = translateX(-143px)`（半个面板宽），图片不被面板压；手机 `translateY(-0.20×舞台高)`；
- **图片不给面板让位**（用户明确要求），但取景宽度已扣掉 286px 面板预留（见 7.1 步骤 2），所以宽图也会给面板留出位置、不溢出；
- 内容：`h3` 文件名；`.gf-meta`：`展厅：<hall> · <w>×<h>px · <size>` + `<br>` + `rel_path`；
- 按钮（顺序）：`下载原图`（`apiDownload(raw/by-path ...)` 走**原图**，`a.download=fileName`）、`来源文档`（有匹配才 `display:''`：用 hall 名去 `search?q=&kind=doc` 找同名文档，命中后 `safePreview`）、`复制文件名`、`隐藏`（需 `can_manage_dishes`；`POST /batch-status {ids,is_active:false}`；toast 5 秒可撤销；隐藏后自动聚焦下一幅）、`↩ 返回走廊`；
- **不要「查看原图」按钮**（用户已要求去掉）；
- 手机（≤860px）：面板变**底部抽屉**（`left:0;right:0;bottom:0;max-height:46vh;` 有毛玻璃底色 `var(--g-panel)`、顶部圆角、`translateY(104%)→0`），并多一行 `← 上一幅 / 下一幅 →`（`.m-only`），底部控制条隐藏 `.g-ctl{display:none}`；整个舞台 `translateY(-20%)` 上移，保证整张图 + 面板都完整可见（实测画框 bottom 434 < 抽屉 top 470）。

### 7.4 切幅与退出
- 切幅：`focusStep(±1)` 按 `focusOrder`（当前圈所有画框按 angle 排序）找下一个未隐藏的 → `enterFocus(next)`：只 tween 0.52s 相机（`r/yaw/theta/persp`），`fillFocus` 换内容，`restoreRawSlots` + `setImgSharp` 切换到新目标，面板保持显示；
- 退出（`Esc` / 点场景空白 / 「返回走廊」）：`G.focusOn=false; G.focusIdx=-1` 立即置位（防止残留状态）；面板先 `.on` 移除（向右收）；`stage.style.transform=''`；`setFt(0, 0.76s)` 反向；`tweenCam(savedCam, 0.76s)` 回走廊原位；恢复所有画框缩略图与 1 倍尺寸；
- 聚焦中点击舞台空白 → 退出（`if (G.focusOn) exitFocus()`）；**触屏 tap 后浏览器会补发一次 click 到舞台上，进入聚焦 450ms 内的 click 要忽略**（`G._focusOpenAt` guard），否则一进就退。

---

## 8. 主题 / 相册组 / 过滤 / 列表

### 8.1 主题（6 套，全部 CSS 变量，点击轮换）
- 变量清单（挂在 `.g-root` 与 `[data-theme=…]`）：`--g-bg --g-wo --g-wi --g-fl --g-ce --g-gr --g-lp --g-ba --g-fr --g-mat --g-fsh --g-fsh-h --g-lb-bg --g-lb-br --g-lb-t1 --g-lb-t2 --g-veil --g-et --g-em --g-seg-bg --g-seg-br --g-seg-on --g-seg-ont --g-btn-bg --g-btn-br --g-btn-tx --g-dimrgba --g-spot --g-panel --g-panel-br --g-pick-bg --g-pick-tx --g-pick-sub --g-pick-hi`；
- **选择器必须写 `.g-root,[data-theme]{...}` 与 `[data-theme="xxx"]{...}`**（不要写 `.g-root[data-theme=…]`，否则挂在 body 的聚焦层继承不到变量——踩过）；
- 6 套（顺序即轮换顺序，默认 `emerald`）：`emerald` 墨绿·黄铜 / `navy` 夜蓝·银 / `charcoal` 炭灰·聚光 / `cinnabar` 朱砂·宣纸 / `sand` 浅砂·极简 / `warm` 暖米·宣纸；具体色值见 `reference/gallery.css`；
- 主题按钮：`#gtheme` 文案 `主题 · 名称`，点击 `cycleTheme()` 轮换 + `toast`；存 `localStorage['yd_gtheme']`（换成宿主自己的 key）；
- 删掉漫游（pointer lock / WASD / 准星）——用户要求删除。

### 8.2 相册组选择器（锚定左下角组名上方）
- 左下角大标题 `#grtwrap`（组名，带 `▾`）点击 → 打开 `#ghalls`（全屏透明遮罩，`opacity 0→1`，**背景透明无毛玻璃**用户已要求）；
- 列表 `.g-hallbox`：`position:absolute; left:22px; bottom:118px; width:min(380px, 100vw-44px); max-height:min(58vh,520px)`，`transform-origin: bottom left; transform: translateY(14px) scale(.94)→none`（从标题上方往上展开，收回反向）；手机 `left:12px; bottom:128px`；
- 顶部搜索框 `#ghallq`（input 即时过滤，Enter 选第一项），每行「组名 + 幅数」，当前组 `.cur` 高亮；
- 点一项 → `jumpToHall(ci, j, side)`：切换 `ci`，`theta` tween 到该组在最佳圈的实际角度（用该圈实际条数算 `(j+0.5)·2π/NN`）；
- 组数按圈内实际画框聚合（一个组可能跨多圈，取它图最多的那圈作 `ci`）；**同名组合并**（`hallName` 相同 → 合并，否则会出现“同组不连续”）。

### 8.3 模糊图过滤（用户最终方案）
```js
const MIN_W = 400, MIN_BPP = 0.05, BPP_MAXPX = 6000000;
function tooBlurry(it) {
  const {w,h} = it, sz = it.size || 0;
  if (!w || !h) return false;
  if (w < MIN_W) return true;                         // 分辨率太小
  const px = w * h;
  return sz > 0 && px < BPP_MAXPX && (sz / px) < MIN_BPP;  // 大尺寸但被压成缩略图
}
G.items = ...filter(it => !tooBlurry(it));
```
- 实测（1514 张）：宽<400 命中 171；密度<0.05 且<600万像素命中 207；合计屏蔽 373 → 剩 1141 幅；
- 阈值可调：0.04→294 张，0.045→335，0.05→373，0.06→436；
- **绝不误杀高分辨率扫描页**（4539×5771 / 243KB，密度 0.01 但像素 2600 万 > 600 万保留）；
- **不删库**：仅画廊过滤，宿主管理页仍可见；同时要过滤列表模式与相册组计数。

### 8.4 列表模式
- 右上胶囊 `画廊 | 列表` 切换；列表 4 列 × 3 行 = 12 张/页（手机 2 列），IntersectionObserver 懒加载 400px 缩略图；分页；「显示已隐藏」勾选（`/api/files/manage?status=off&kind=image`）可恢复；点图 → `openFocusById` 进聚焦。

---

## 9. 验收清单（必须逐条自测，通过才交付）

- [ ] 走廊：左右墙都挂满（某圈最少幅数 > 0）；相邻画框无重叠（弧距 ≥ 框宽 × 1.15）；无竖条穿模；
- [ ] 左墙全是竖图、右墙全是横图（`data-side` 断言）；
- [ ] 每次进入画廊顺序不同；滚轮/拖拽/触摸都能走；`theta` 跨 2π 无缝进下一圈，最后回第 1 圈（整库循环）；
- [ ] 视口 1440×900 / 700×800 / 390×844：左墙竖图与右墙横图**同屏可见**（`Lvis>0 && Rvis>0`）；折叠屏改尺寸后 FOV 重算；
- [ ] 触屏：单指左滑→前进、右滑→后退、上下滑无效；双指张开→放大、捏合→缩小（`zoom` 增大/减小）；轻点→聚焦；
- [ ] **长按 420ms + 抖动 3px 单次点击就能进聚焦**（不能要双击）；拖 80px 只环视不误触；
- [ ] 聚焦：相机 0.9s 走过去（无全屏弹层），画框外**均匀暗 40%（矩形开口、无椭圆）**、无顶灯光锥；其他画框淡出；HUD/底部按钮保留；
- [ ] 聚焦到位后右侧面板才滑出（中途 `panelOn=false`）；透明背景、宽度 ≤250px、贴在画框右缘；面板在视口内（含超宽图）；退出面板先收；
- [ ] 聚焦画框内是 1600 中等图且**清晰**（`img.style.width` 为 8 倍布局、`scale(0.125)`；`naturalWidth ≥ 1600` 或原图就是小图）；退出后恢复缩略图；
- [ ] 面板按钮：下载原图（原文件）、来源文档（命中才显示）、复制文件名、隐藏+5s 撤销、返回走廊；**无「查看原图」**；
- [ ] Ctrl+滚轮（桌面）缩放，普通滚轮不缩放；
- [ ] 主题：6 套点一下轮换一圈回到起点；`localStorage` 记住；切主题后聚焦层颜色跟着变；
- [ ] 相册组列表：弹在左下角组名正上方（`box.bottom ≤ title.top`）、搜索过滤、点击跳转、Esc/点遮罩关闭；
- [ ] 模糊图：`w<400` 或 `密度<0.05 且 <600万像素` 被过滤；高分辨率低密度扫描页保留；管理页仍可见；
- [ ] 列表模式 12 张/页、翻页、点图进聚焦、已隐藏筛选/恢复；
- [ ] console 0 error；无「positionPanel is not defined」等删函数事故。

---

## 10. 坑位表（都踩过，照做即可避开）

1. **`transform-origin`**：所有 3D 面板与画框必须 `transform-origin:0 0`，否则 `translate(-50%,-50%)` 在 `rotateY` 之后中心点错位（画面变成一片空白墙）。
2. **相机数学要和 CSS 变换逐项一致**：`translateZ(persp) · rotateX(-pitch) · rotateY(phi) · translate3d(-C)`，`phi = π/2 - theta + yaw`；`project()` 必须用同一套（投影错 → 点击命中全错、矩形暗幕错位）。
3. **`perspective` 写死 → 窄屏 FOV 崩塌**（1440 时 42°、390 时 13.7°）。必须按 `屏宽×0.55` 计算基准并 clamp，resize 重算。
4. **FOV 太窄 + 相机在中线 → 内墙（左）永远看不见**：相机贴近外墙（R_CAM=700/R_OUT=790），默认 yaw 左偏 34/42/52°。
5. **槽位固定 NN 排布 + 数据按圈均分 → 空白墙**：改成每侧按该圈实际条数排角度（`NN = arr.length`）。
6. **按相册组顺序整库分段 → 小组/横多竖少组出现空墙**：放弃按组分段，回到“竖图流/横图流各自独立均分”，相册组只用于标题与选择器。
7. **用“按住时长”判拖动 → 真实人手点击被吞 → 要双击才生效**：只看位移（>10px），时间永远不参与判定；触屏轻点用距起点 <14px。
8. **全屏遮罩做聚焦层 → 残留遮罩吞第一次点击**：不要遮罩层；聚焦就是相机动画 + 舞台内暗幕 div + 面板；退出立即重置 `focusOn/focusIdx`。
9. **触屏 tap 后浏览器补发 click 落到舞台 → 刚进入聚焦立刻退出**：`_focusOpenAt` 450ms 内忽略舞台 click。
10. **CSS 3D 放大必糊**：小布局图层被 perspective 放 4 倍 → 必须「布局放大 8 倍 + `scale(1/8)`」+ 1600 中等图；退出还原。
11. **聚焦用原图**：8256px / 8MB 拉很久甚至不出来 → 改 1600px 中等图（200–400KB），原图只用于「下载原图」。
12. **椭圆 `radial-gradient` 暗幕**被用户否决 → 改成“画框等大矩形 + `box-shadow: 0 0 0 4000px rgba(…,0.40)`”矩形开口；暗度 40%（97.5% 太黑）。
13. **暗幕/面板 CSS 变量作用域**：聚焦层挂到 `body` 时 `.g-root[data-theme]` 选择器不生效，要用 `[data-theme=…]` 单独写一份；本方案把面板留在根内避免了这个问题。
14. **面板右边界**：宽图（ar>1.6）画框右缘贴屏幕边 → `positionPanel` 必须 clamp 到 `root.width - bar.offsetWidth - 12`，且取景时扣掉面板宽（286px）+ 舞台 `translateX(-143px)`。
15. **捏合方向**：`zoom = zoom0 × (d/d0)`（张开=放大）；写成 `d0/d` 就是反的（用户实测发现）。
16. **`pitch` 俯仰**：用户明确“走廊不要上下滑动”——删除一切 pitch 写入（拖拽/触摸/指针锁）。
17. **`focusEl`/`positionPanel` 被整段替换时误删** → 出现 `not defined`；每次重写整段要 `node --check` + Playwright 实测。
18. **画框 `cullFrames` 细条**：侧对镜头的画框投影成 16px 细竖条 → 屏幕宽/高 < 16px 隐藏。
19. **墙板掠射**：64 段面板在掠射角出现浅色竖条/接缝 → 法线余弦 < 0.02 隐藏。
20. **`Cache-Control: immutable`** 让缩略图秒开；不带会因为每次 `?t=` 不同而反复下载。

---

## 11. 适配到别的系统（改这 6 处）

1. **API 适配器**：替换 `api()`、`thumbUrl()`、`rawUrl()`、`withToken()` 四个函数即可（保持返回结构 `{total, items:[{id,rel_path,name,size}]}` + `gallery_dims.json`）；
2. **路由**：宿主 SPA 加 `#/gallery` 路由 → `window.Gallery.view(container)`，切走时 `window.Gallery.teardown()`；
3. **入口**：顶栏加「画廊」按钮 + 首页卡片「进入画廊 →」；
4. **品牌/主题**：改 `.g-hud-l b` 文案、`#gtheme` 按钮文案、默认主题（`localStorage` key 换掉）；
5. **权限/写操作**：把 `can_manage_dishes`、`batch-status`、`/api/files/search`、`safePreview` 换成宿主的权限字段和接口（没有就隐藏「隐藏」「来源文档」按钮）；
6. **图片尺寸清单**：跑一次脚本生成 `gallery_dims.json` 放静态目录（新增图片时重跑；缺条目时 `orient` 默认横图）。

---

## 12. 编码约定

- 所有 DOM id/class 用 `g-` / `gf-` / `gfx` 前缀；CSS 变量 `--g-` 前缀；`localStorage` key 用宿主项目自己的；
- 每次改动 `node -e "new (require('vm').Script)(require('fs').readFileSync('gallery.js','utf8'))"` 过语法；
- 用 Playwright 实测（桌面 1440×900 + 手机 390×844 has_touch/is_mobile）并截图 + 录 GIF，再交用户验收；
- 改完先 NAS/测试环境自测 → 用户验收 → 再生产 → GitHub（部署顺序按宿主项目规矩）。
