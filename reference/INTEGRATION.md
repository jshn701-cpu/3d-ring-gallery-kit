# 接入清单（把参考实现接到新系统）

以「宴单」为蓝本，改成你的系统只需 6 步。参考实现中所有宿主依赖都集中在文件开头或 `api()` 附近，替换即可。

## 1. 后端准备

1. 新增缩略图接口：照 `api_thumb_route.py`，挂到你的文件路由（`GET /api/files/thumb/by-path?p=&w=&t=`）。需要 Pillow；`THUMB_CACHE` 放可写目录（容器挂卷）。
2. 确认原图接口可用于下载：`GET /api/files/raw/by-path?p=&t=`。
3. 生成宽高清单：遍历图片用 Pillow `Image.open(p).size`，输出 `gallery_dims.json`（`{rel_path: [w,h]}`）放进前端静态目录。新增图片后重跑一次。
4. 如果有「隐藏/下架」与「来源文档搜索」接口，记下路径；没有就把面板里对应按钮隐藏掉（`#gfbar button[data-a=hide]` 默认禁用、`data-a=doc` 保持 `display:none`）。

## 2. 前端适配器（gallery.js 里只改这 4 个函数）

```js
function api(path, opts) {...}        // 宿主的带鉴权 fetch（返回 JSON）
function thumbUrl(rel, w) {...}       // 拼 `/api/files/thumb/by-path?p=&w=` + ?t=token
function rawUrl(rel) {...}            // 拼 `/api/files/raw/by-path?p=` + ?t=token
function withToken(url) {...}         // 给 URL 追加 ?t=<token>
```
其余依赖（宿主全局）：
- `esc()`、`toast()`、`copyText()`、`apiDownload(url, filename)`、`safePreview(rel, fid, name)`、`S.perms`（判断 `can_manage_dishes`）—— 用宿主同名函数替换或补一层薄包装。
- 数据源：`loadAll()` 里的图片清单接口（`GET /api/files/browse?kind=image&size=500&page=N`）与 `gallery_dims.json`。

## 3. 路由与入口

```js
// 宿主的 render 分发：
else if (S.view === 'gallery' && window.Gallery) await window.Gallery.view(m);
// 离开其它视图或进入其它视图时：
if (S.view !== 'gallery' && window.Gallery && window.Gallery.teardown) window.Gallery.teardown();
```
- `index.html`：`<link rel="stylesheet" href="/gallery.css?v=1">`、`<script src="/gallery.js?v=1"></script>`（放主脚本之后），导航加 `<button data-v="gallery">画廊</button>`。
- 版本号 `?v=` 每次改动递增（浏览器/Service Worker 缓存）。
- 宿主 body 需要 `body.g-mode{overflow:hidden}` 与 `body.g-mode .wrap{padding:0;max-width:none}`（gallery.css 已带），并确保 `.g-root` 的 `top:54px; bottom:0` 匹配宿主顶栏高度，手机 `bottom:56px` 匹配底部导航。

## 4. 主题与品牌

- `.g-hud-l b` 文案「宴单 · 画廊」→ 你的名字；
- `localStorage` 的 key `yd_gtheme` → 你的前缀；
- 默认主题 `G.theme = 'emerald'`（或你选的）；
- 6 套主题色在 `gallery.css` 顶部 `[data-theme=…]` 块里，改色值即可。

## 5. 权限与写操作

| 功能 | 宴单实现 | 换系统时 |
|---|---|---|
| 隐藏 | `POST /api/files/batch-status {ids:[id],is_active:false}` | 宿主的下架接口；或在 `doHide` 里改 URL |
| 撤销 | 同上 `is_active:true` | 同上 |
| 来源文档 | `GET /api/files/search?q=<hall 名>&kind=doc&size=10` 同名匹配 → `safePreview` | 宿主搜索接口；没有就删掉这块 |
| 隐藏权限 | `S.perms.can_manage_dishes` | 宿主的编辑权限字段 |

## 6. 自测

- 按 `PROMPT.md §9 验收清单` 逐条跑；重点：`Lvis>0 && Rvis>0`、长按点击、矩形暗幕、聚焦清晰度（8 倍布局 + 1600 图）、宽图面板在视口内、模糊图过滤。
- 用 Playwright 1440×900 + 390×844（`has_touch=True, is_mobile=True`）；手机轻点用 `touchscreen.tap`、单指滑/双指捏合用 CDP `Input.dispatchTouchEvent`。
- 改完先测试环境 → 验收 → 生产 → GitHub；每次改动前备份目标文件。

## 已知可选项（按需）

- 「自动浏览」（55 秒一圈）已内置：`#gauto` / `T` 键 / 空格；
- 「列表模式」已内置：右上胶囊；
- 「全屏」`#gfull` / `F`；「回到入口」`#ghome`；
- 不想显示相册组选择器：删掉 `#grtwrap` 的点击绑定即可（标题仍显示当前组名）。
