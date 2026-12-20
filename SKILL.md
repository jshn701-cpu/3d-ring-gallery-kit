---
name: yandan-gallery
description: Use when changing, porting or debugging the Yandan 3D ring gallery (宴单画廊).
---

# 宴单 · 画廊（3D 环形展廊）

给「宴单」项目做的环形画廊功能（rev38→rev47，已上生产 NAS/PVE/云端与 GitHub）。
本技能=该功能的完整经验 + 可移植提示词（给别的系统加同款画廊用）。

## 文件位置

| 内容 | 路径 |
|---|---|
| 完整可移植提示词套件（PROMPT.md / README / reference / screenshots） | `/opt/data/r47/kit/`（独立 GitHub 仓库 `jshn701-cpu/3d-ring-gallery-kit`） |
| 生产前端（PC/云/主仓同一份） | `/opt/yandan/backend/frontend/gallery.js` + `gallery.css` + `gallery_dims.json`（NAS: `/vol2/1000/docker/yandan/backend/frontend/`） |
| 后端缩略图接口 | `backend/app/routers/files.py` → `GET /api/files/thumb/by-path?p=&w=&t=`（Pillow 缩放 + 落盘 `THUMB_CACHE` + `Cache-Control: immutable`，`THUMB_MAX_W=1600`） |
| 宽高清单 | `frontend/gallery_dims.json`（1514 张 rel_path→[w,h]；生成脚本 `/opt/data/r38/step1_dims.py`，新增图片后要重跑） |
| 验收/截图脚本 | `/opt/data/r43/verify43.py`、`/opt/data/r44/verify44.py`、`/opt/data/r45/verify45.py`、`/opt/data/r46/verify46.py`（Playwright，桌面+手机） |
| 项目总技能 | `projects/yandan-menu-project/SKILL.md`（rev38–47 有逐版记录） |

## 核心参数（改之前先看）

- 环形空间：`R_IN=470 / R_OUT=790 / R_CAM=700 / H_WALL=460 / EYE_Y=170 / SEG=64`；内墙(左)只挂竖图、外墙(右)只挂横图
- 相机：极坐标 `theta`(沿弧) + `yaw`(环视) + `r`；**禁止 pitch**；`phi=π/2-theta+yaw`；`persp_base=clamp(宽×0.55,300,800)`（水平 FOV 恒定）；默认 yaw 左偏（宽屏 -34°、≤1000 -42°、≤560 -52°）；`world.transform = translateZ(persp) rotateY(phi) translate3d(-C)`
- 分圈：竖图流/横图流各自 shuffle 后**均分到同一 n 圈**（<1514 张、过滤后 1141 张 → 36 圈；实测 NL=17/NR=16 时 47 圈）；`renderCircle` 按**该圈实际条数**排角度（`NN=arr.length`），否则空白墙
- 画框：`FH_MAX=FW_MAX=150`；`transform-origin:0 0`（必须）；`.g-f` 内灰框+白卡纸+`img`+墙签 `.g-lb`
- 模糊图过滤：`w<400` 或 `size/(w*h) < 0.05 且 w*h < 6e6`（1514→1141，屏蔽 373；不删库）
- 主题：6 套 CSS 变量（emerald/navy/charcoal/cinnabar/sand/warm，默认 emerald），选择器写 `.g-root,[data-theme]` 与 `[data-theme=…]`；`localStorage['yd_gtheme']`；`#gtheme` 点击轮换
- 聚焦：相机 tween 0.9s 走到画框正前方（`r=wallR∓250`，`yaw=∓π/2`，persp 按可用高/宽），同步 `ft 0→1`：**矩形暗幕 40%**（`#gfxhole` 屏幕坐标等大矩形 + `box-shadow:0 0 0 4000px rgba(...,0.40*ft)`，**没有椭圆/光锥**）、其他画框到 0.35、目标 brightness 1.10、墙签隐；到位 60ms 后右侧**透明窄面板**（≤250px，`clip-path inset(0 0 0 100%)→0` 从画框背后滑出）；退出反向；`Esc`/点空白/「返回走廊」
- 清晰度：聚焦层 `img` 换 **1600px 缩略图**（不是原图；原图只在「下载原图」）+ `img.style.width=slot.w*8; height=slot.h*8; transform:scale(1/8)`（CSS3D 放大不糊的关键）；退出还原
- 面板：下载原图 / 来源文档(命中才显) / 复制文件名 / 隐藏(5s 撤销) / 返回走廊；**无「查看原图」**；桌面舞台 `translateX(-143px)` + 取景扣 286px；手机底部抽屉(46vh)+舞台 `translateY(-20%)`
- 相册组选择器：`#grtwrap` 点击 → `#ghallbox` 锚定**左下角组名上方**（`left:22px;bottom:118px;width:min(380px,…);max-height:58vh`），顶部搜索、组名+幅数、点击跳转
- 交互：滚轮=进退；Ctrl+滚轮/触控板=缩放；拖拽=只改 yaw；**点击判定位移>10px 才算拖动（禁止用按下时长）**；触屏单指左右滑=进退、轻点<14px=聚焦、双指捏合=缩放(`zoom=zoom0*d/d0`，张开=放大)、上下滑无效；`_focusOpenAt` 450ms 内忽略舞台 click（tap 后补发）

## 坑位速查（详见 `/opt/data/r47/kit/PROMPT.md` §10）

1. `transform-origin:0 0` 漏 → 整个 3D 错位
2. `perspective` 写死 → 窄屏 FOV 13°；相机在中线 → 看不到左墙
3. 槽位固定 NN + 数据均分 → 空白墙
4. 按相册组顺序分段 → 小/横多竖少的组出现空墙（已改回竖/横两股流混合）
5. 用“按住时长>350ms 判拖动” → 真点击被吞 → 表现为“要双击”
6. 全屏遮罩做聚焦层 → 残留遮罩吞第一次点击
7. CSS3D 放大必然糊：必须 8 倍布局光栅 + 1600 图
8. 聚焦拉原图 8MB → 加载很久/不出（改 1600 缩略）
9. 椭圆 radial-gradient 暗幕被否决 → 矩形 box-shadow 开口，暗度 40%
10. 捏合方向写反（`d0/d` vs `d/d0`）
11. 变量作用域：聚焦层挂 body 时 `.g-root[data-theme]` 不生效，要 `[data-theme=…]`
12. 宽图面板溢出：面板右边界 clamp + 取景扣面板宽 + 舞台左移
13. 删函数事故：整段替换 `positionPanel` 后出现 `not defined` → 每次改完 `node --check` + Playwright 冒烟

## 移植到别的系统

直接读 `/opt/data/r47/kit/PROMPT.md`（通用版提示词，整段贴给 AI）与 `reference/INTEGRATION.md`（改 6 处：API 适配器 4 个函数 / 路由 / 入口 / 主题品牌 / 权限写操作 / dims 生成脚本）。
