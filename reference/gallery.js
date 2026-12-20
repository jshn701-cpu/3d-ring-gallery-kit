/* ============================================================
   宴单 · 弧形展廊 rev40
   · 环形走廊 + 极坐标相机（左竖右横，按相册组同圈排列，每次进入随机）
   · 聚焦模式：相机对准画作 + 射灯开灯动画同步四周变暗（取代弹窗）
   · 6 套主题点击轮换（默认墨绿·黄铜） · 相册组选择器（透明列表 + 搜索）
   · 自动浏览 / 全屏 / 列表模式 / 隐藏可撤销
   ============================================================ */
'use strict';
(function () {
  /* ---------------- 几何常量（世界像素） ---------------- */
  const SEG = 64;
  const R_CAM = 700, R_IN = 470, R_OUT = 790;
  const H_WALL = 460, EYE_Y = 170;
  const PERSP = 800;
  const NL = 17, NR = 16;   // 46 圈：左 17 竖(弧距 2π·479/17≈177px) / 右 16 横(弧距 307px)，两边挂满不空墙
  const FH_MAX = 150, FW_MAX = 150;
  const THUMB_W = 520, MID_W = 1600;
  const MIN_W = 400;        // 画廊屏蔽：宽 < 400px 的小图(不删库)
  const MIN_BPP = 0.05;     // 像素密度 < 0.05 字节/像素 且 像素数 < 600 万 → 被压糊的缩略图
  const BPP_MAXPX = 6000000;
  function tooBlurry(it) {
    const w = it.w, h = it.h;
    if (!w || !h) return false;
    if (w < MIN_W) return true;
    const px = w * h, sz = it.size || 0;
    if (sz > 0 && px < BPP_MAXPX && (sz / px) < MIN_BPP) return true;
    return false;
  }
  const LIST_SIZE = 12;
  const TAU = Math.PI * 2;
  const ZOOM_MIN = 0.45, ZOOM_MAX = 3.0;
  const FOCUS_DIST = 250;
  const THEMES = ['emerald', 'navy', 'charcoal', 'cinnabar', 'sand', 'warm'];
  const THEME_NAME = { emerald: '墨绿·黄铜', navy: '夜蓝·银', charcoal: '炭灰·聚光', cinnabar: '朱砂·宣纸', sand: '浅砂·极简', warm: '暖米·宣纸' };

  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

  function calcBaseP() {
    const w = G.stage ? G.stage.clientWidth : 1440;
    return clamp(w * 0.55, 300, 800);
  }
  function calcYaw0() {
    const w = G.stage ? G.stage.clientWidth : 1440;
    const d = w <= 560 ? -52 : (w <= 1000 ? -42 : -34);
    return d * Math.PI / 180;
  }

  const G = {
    ready: false, loading: null,
    items: [], circles: [], ci: 0,
    theta: 0, yaw: 0, pitch: 0, r: R_CAM, persp: PERSP, baseP: PERSP, zoom: 1,
    auto: false, autoSpeed: TAU / 55,
    mode: 'corridor', root: null, stage: null, world: null,
    arch: null, framesEl: null, slots: [], panels: [],
    listPage: 1, showHidden: false,
    hiddenIds: new Set(), hiddenItems: [], docCache: {}, dims: {},
    hoverIdx: -1, keys: {}, raf: 0, lastT: 0,
    dragging: false, dragMoved: 0, reduced: false, built: false,
    focusOn: false, focusIdx: -1, focusFt: 0, ftAnim: null, focusOffY: 0,
    tw: null, savedCam: null,
    halls: [], hallsOpen: false,
    theme: 'emerald',
  };
  try { G.reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { }
  try { G.theme = localStorage.getItem('yd_gtheme') || 'emerald'; } catch (e) { }
  if (THEMES.indexOf(G.theme) < 0) G.theme = 'emerald';

  /* ---------------- 工具 ---------------- */
  function thumbUrl(rel, w) { return withToken('/api/files/thumb/by-path?p=' + encodeURIComponent(rel) + '&w=' + (w || THUMB_W)); }
  function rawUrl(rel) { return withToken('/api/files/raw/by-path?p=' + encodeURIComponent(rel)); }
  function fmtSize(n) {
    if (!n) return '—';
    if (n < 1024) return n + ' B';
    if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1048576).toFixed(2) + ' MB';
  }
  function shuffle(a) {
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  /* ---------------- 数据 ---------------- */
  function loadAll() {
    if (G.ready) return Promise.resolve();
    if (G.loading) return G.loading;
    G.loading = (async () => {
      const out = [];
      for (let page = 1; page <= 20; page++) {
        const d = await api('/api/files/browse?kind=image&size=500&page=' + page);
        out.push(...(d.items || []));
        if (!d.items || !d.items.length || out.length >= (d.total || 0)) break;
      }
      let dims = {};
      try {
        const r = await fetch('/gallery_dims.json', { cache: 'force-cache' });
        if (r.ok) dims = await r.json();
      } catch (e) { }
      G.dims = dims || {};
      G.items = out.map(it => {
        const dd = G.dims[it.rel_path] || [0, 0];
        const w = dd[0] || 0, h = dd[1] || 0;
        return Object.assign({}, it, { w, h, orient: (w && h && w < h) ? 'p' : 'l' });
      }).filter(it => !tooBlurry(it));      // 屏蔽模糊小图(宽<400 或 低密度缩略图)
      G.ready = true;
    })();
    return G.loading;
  }

  function roomKeyOf(it) {
    const seg = ((it.sub_dir || '').split('/').pop() || '').trim();
    return seg || it.top_dir || '其他';
  }
  function hallName(it) {
    let seg = ((it.sub_dir || '').split('/').pop() || it.top_dir || '其他');
    seg = seg.replace(/^\d+_/, '');
    if (seg.indexOf('__') >= 0) seg = seg.split('__').pop();
    seg = seg.replace(/^root_/, '').replace(/^\d+_/, '').replace(/^_+/, '');
    return seg || '其他';
  }
  function roomLabel(it) {
    const seg = hallName(it);
    const td = it.top_dir || '';
    if (td && td !== '_pdfimg' && td !== seg) return td + ' · ' + seg;
    return seg;
  }

  /* ---------------- 分圈：组序随机，但同组同圈（连续） ---------------- */
  function buildCircles() {
    const byHall = new Map();
    for (const it of G.items) {
      if (G.hiddenIds.has(it.id)) continue;
      const k = roomKeyOf(it);
      if (!byHall.has(k)) byHall.set(k, []);
      byHall.get(k).push(it);
    }
    // 同名相册组合并，保证整库按组严格连续
    const merged = new Map();
    for (const [k, arr] of byHall.entries()) {
      const lb = hallName(arr[0]);
      if (!merged.has(lb)) merged.set(lb, { k: lb, label: lb, top: arr[0].top_dir || '', items: [] });
      merged.get(lb).items.push(...arr);
    }
    const halls = shuffle([...merged.values()].map(h => Object.assign(h, { items: shuffle(h.items.slice()) })));
    // 竖图流 / 横图流各自独立、随机顺序；每圈左 10 竖 + 右 16 横，两面墙都挂满
    const Ps = [], Ls = [];
    for (const h of halls) for (const it of h.items) {
      if (it.orient === 'p') Ps.push({ it: it, hall: h.label });
      else Ls.push({ it: it, hall: h.label });
    }
    shuffle(Ps); shuffle(Ls);
    const n = Math.max(Math.ceil(Ps.length / NL), Math.ceil(Ls.length / NR), 1);
    // 均分到 n 圈（前 r 圈多 1 幅）→ 两股流同时用完，绝不出现空墙
    const chunk = (arr, k) => {
      const out = []; const base = Math.floor(arr.length / k), r = arr.length % k;
      let i = 0;
      for (let j = 0; j < k; j++) { const m = base + (j < r ? 1 : 0); out.push(arr.slice(i, i + m)); i += m; }
      return out;
    };
    const Pk = chunk(Ps, n), Lk = chunk(Ls, n);
    const circles = [];
    for (let i = 0; i < n; i++) {
      const left = Pk[i], right = Lk[i];
      const label = (left[0] || right[0] || {}).hall || '宴单';
      circles.push({ left: left, right: right, label: label, halls: [label] });
    }
    G.circles = circles.length ? circles : [{ left: [], right: [], label: '' }];
    G.ci = 0; G.theta = 0; G.yaw = calcYaw0(); G.pitch = 0; G.r = R_CAM; G.zoom = 1;
    buildHalls();
  }

  /* ---------------- 相册组目录（混合排布：一个组可能跨多圈/多组同圈） ---------------- */
  function buildHalls() {
    const map = new Map();
    G.circles.forEach((c, ci) => {
      for (const side of ['left', 'right']) c[side].forEach((w, j) => {
        const h = w.hall || '';
        if (!map.has(h)) map.set(h, { label: h, count: 0, per: {} });
        const o = map.get(h);
        o.count++;
        const key = ci + ':' + side + ':' + j;
        const kc = ci + ':' + side;
        if (!o.per[kc]) o.per[kc] = { ci: ci, j: j, side: side, n: 0 };
        o.per[kc].n++;
      });
    });
    const out = [];
    for (const o of map.values()) {
      let best = null;
      for (const kk in o.per) { const v = o.per[kk]; if (!best || v.n > best.n) best = v; }
      out.push({ label: o.label, count: o.count, ci: best ? best.ci : 0, j: best ? best.j : 0, side: best ? best.side : 'left' });
    }
    out.sort((a, b) => b.count - a.count);
    G.halls = out;
  }

  /* ---------------- 建环 ---------------- */
  function panel(cls, w, h, transform) {
    const d = document.createElement('div');
    d.className = 'g-w ' + cls;
    d.style.width = w + 'px';
    d.style.height = h + 'px';
    d.style.transform = transform;
    return d;
  }
  function buildArch() {
    const arch = G.arch; arch.innerHTML = ''; G.panels = [];
    const reg = (el, x, y, z, nx, ny, nz, th) => { G.panels.push({ el, x, y, z, nx, ny, nz, th }); return el; };
    const da = TAU / SEG;
    for (let i = 0; i < SEG; i++) {
      const a = (i + 0.5) * da;
      const sa = Math.sin(a), ca = Math.cos(a);
      const deg = a * 180 / Math.PI;
      const cOut = 2 * R_OUT * Math.sin(da / 2) * 1.0;
      const cIn = 2 * R_IN * Math.sin(da / 2) * 1.0;
      const cMid = 2 * ((R_IN + R_OUT) / 2) * Math.sin(da / 2) * 1.0;
      const D = R_OUT - R_IN;
      arch.appendChild(reg(panel('g-wall-out', cOut, H_WALL,
        `translate3d(${R_OUT * sa}px,${-H_WALL / 2}px,${R_OUT * ca}px) rotateY(${deg + 180}deg) translate(-50%,-50%)`),
        R_OUT * sa, -H_WALL / 2, R_OUT * ca, -sa, 0, -ca, -2));
      arch.appendChild(reg(panel('g-wall-in', cIn, H_WALL,
        `translate3d(${R_IN * sa}px,${-H_WALL / 2}px,${R_IN * ca}px) rotateY(${deg}deg) translate(-50%,-50%)`),
        R_IN * sa, -H_WALL / 2, R_IN * ca, sa, 0, ca, -2));
      arch.appendChild(reg(panel('g-floor', cMid, D,
        `translate3d(${R_IN * sa}px,0px,${R_IN * ca}px) rotateY(${deg}deg) rotateX(90deg)`),
        R_IN * sa, 0, R_IN * ca, 0, 1, 0, 0.05));
      arch.appendChild(reg(panel('g-ceil', cMid, D,
        `translate3d(${R_IN * sa}px,${-H_WALL}px,${R_IN * ca}px) rotateY(${deg}deg) rotateX(90deg)`),
        R_IN * sa, -H_WALL, R_IN * ca, 0, -1, 0, 0.05));
      for (const rr of [540, 700]) {
        const c = 2 * rr * Math.sin(da / 2) * 1.003;
        arch.appendChild(reg(panel('g-groove', c, 7,
          `translate3d(${rr * sa}px,${-H_WALL + 1}px,${rr * ca}px) rotateY(${deg}deg) rotateX(90deg)`),
          rr * sa, -H_WALL, rr * ca, 0, -1, 0, 0.08));
      }
      arch.appendChild(reg(panel('g-base', cIn, 10,
        `translate3d(${R_IN * sa}px,-6px,${R_IN * ca}px) rotateY(${deg}deg) translate(-50%,-50%)`),
        R_IN * sa, -6, R_IN * ca, sa, 0, ca, -2));
      arch.appendChild(reg(panel('g-base', cOut, 10,
        `translate3d(${R_OUT * sa}px,-6px,${R_OUT * ca}px) rotateY(${deg + 180}deg) translate(-50%,-50%)`),
        R_OUT * sa, -6, R_OUT * ca, -sa, 0, -ca, -2));
      if (i % 6 === 0) {
        arch.appendChild(reg(panel('g-lamp', 30, 30,
          `translate3d(${(R_CAM - 15) * sa}px,${-H_WALL + 3}px,${(R_CAM - 15) * ca}px) rotateY(${deg}deg) rotateX(90deg)`),
          (R_CAM - 15) * sa, -H_WALL, (R_CAM - 15) * ca, 0, -1, 0, 0.04));
      }
    }
    G.built = true;
  }

  /* ---------------- 画框 ---------------- */
  function renderCircle() {
    const c = G.circles[G.ci] || { left: [], right: [] };
    G.framesEl.innerHTML = '';
    G.slots = []; G.hoverIdx = -1; G.focusOrder = [];
    for (const side of ['left', 'right']) {
      const arr = side === 'left' ? c.left : c.right;
      const inner = side === 'left';
      const NN = Math.max(arr.length, 1);   // 按该圈实际数量满排，不留空槽
      for (let j = 0; j < NN; j++) {
        const wrap = arr[j]; if (!wrap) continue;
        const it = wrap.it;
        const a = (j + 0.5) * TAU / NN;
        const radius = inner ? R_IN + 9 : R_OUT - 9;
        const rot = inner ? a : a + Math.PI;
        const ar = (it.w && it.h) ? it.w / it.h : 4 / 3;
        let w, h;
        if (inner) { h = FH_MAX; w = Math.min(FW_MAX, h * ar); if (w < 70) { w = 70; h = w / ar; } }
        else { w = FW_MAX; h = w / ar; if (h > FH_MAX) { h = FH_MAX; w = h * ar; } }
        const x = radius * Math.sin(a), z = radius * Math.cos(a), y = -EYE_Y - 6;
        const el = document.createElement('div');
        el.className = 'g-f';
        el.dataset.side = inner ? 'L' : 'R';
        el.dataset.rel = it.rel_path;
        el.style.width = w + 'px';
        el.style.height = h + 'px';
        el.style.transform = `translate3d(${x}px,${y}px,${z}px) rotateY(${rot * 180 / Math.PI}deg) translate(-50%,-50%)`;
        el.innerHTML = '<div class="g-fr"><span class="g-ld"></span></div>' +
          '<div class="g-lb"><b>' + esc(it.name) + '</b><i>' + esc(wrap.hall || '') + '</i></div>';
        const img = new Image();
        img.alt = it.name;
        img.onload = () => { img.classList.add('on'); const ld = el.querySelector('.g-ld'); if (ld) ld.remove(); };
        img.onerror = () => { const ld = el.querySelector('.g-ld'); if (ld) ld.style.opacity = '.35'; };
        img.src = thumbUrl(it.rel_path, THUMB_W);
        el.querySelector('.g-fr').appendChild(img);
        G.framesEl.appendChild(el);
        G.slots.push({ el, item: it, angle: a, side, inner, radius, rot, w, h, y, hall: wrap.hall || '', hidden: false });
      }
    }
    G.focusOrder = G.slots.map((s, i) => i).sort((i, j) => G.slots[i].angle - G.slots[j].angle);
    updateHud();
  }

  /* ---------------- 相机 ---------------- */
  function applyCam() {
    const th = G.theta;
    const phi = Math.PI / 2 - th + G.yaw;
    const cx = G.r * Math.sin(th), cz = G.r * Math.cos(th), cy = -EYE_Y;
    if (!G.baseP) G.baseP = calcBaseP();
    G.persp = clamp(G.baseP * (G.zoom || 1), 120, 2600);
    if (G.stage) {
      G.stage.style.perspective = G.persp + 'px';
      // 手机端聚焦：整个舞台向上平移，给底部抽屉让位（HUD/按钮是兄弟节点不受影响）
      G.stage.style.transform = G.focusOffY ? 'translateY(-' + G.focusOffY + 'px)' : '';
    }
    G.world.style.transform =
      'translateZ(' + G.persp + 'px) rotateY(' + (phi * 180 / Math.PI) + 'deg) ' +
      'translate3d(' + (-cx) + 'px,' + (-cy) + 'px,' + (-cz) + 'px)';
    G._cam = { cx, cy, cz, phi };
    cullPanels(cx, cy, cz);
  }

  function cullPanels(cx, cy, cz) {
    for (let i = 0; i < G.panels.length; i++) {
      const p = G.panels[i];
      const dx = cx - p.x, dy = cy - p.y, dz = cz - p.z;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
      const c = (p.nx * dx + p.ny * dy + p.nz * dz) / d;
      const hide = c < p.th;
      if (p.hidden !== hide) { p.hidden = hide; p.el.style.visibility = hide ? 'hidden' : ''; }
    }
  }

  function project(px, py, pz) {
    const c = G._cam; if (!c) return null;
    const dx = px - c.cx, dy = py - c.cy, dz = pz - c.cz;
    const sp = Math.sin(c.phi), cp = Math.cos(c.phi);
    const X = cp * dx + sp * dz;
    const Z = -sp * dx + cp * dz;
    const depth = -Z;
    if (depth <= 30) return null;
    const st = G.stage;
    const P = G.persp || PERSP;
    return { x: st.clientWidth / 2 + P * X / depth, y: st.clientHeight / 2 + P * dy / depth, depth: depth };
  }

  function cullFrames() {
    for (let i = 0; i < G.slots.length; i++) {
      const s = G.slots[i];
      const p = project(s.radius * Math.sin(s.angle), s.y, s.radius * Math.cos(s.angle));
      let vis = !s.hidden && !!p && p.depth > 20 && p.depth < 2400;
      if (vis) {
        // 侧对镜头的画框会投影成细竖条(穿模观感) → 屏幕宽/高太小时剔除
        const q = slotQuad(s, 1);
        if (!q) vis = false;
        else {
          let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
          for (const t of q) { x0 = Math.min(x0, t.x); x1 = Math.max(x1, t.x); y0 = Math.min(y0, t.y); y1 = Math.max(y1, t.y); }
          if (x1 - x0 < 16 || y1 - y0 < 16) vis = false;
        }
      }
      if (s.vis !== vis) { s.vis = vis; if (s.el) s.el.style.visibility = vis ? '' : 'hidden'; }
    }
  }

  function slotQuad(s, k) {
    const kk = k || 1;
    const hw = s.w * kk / 2, hh = s.h * kk / 2;
    const ux = Math.cos(s.rot), uz = -Math.sin(s.rot);
    const cx = s.radius * Math.sin(s.angle), cz = s.radius * Math.cos(s.angle);
    const out = [];
    for (const [su, sv] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const p = project(cx + ux * hw * su, s.y + hh * sv, cz + uz * hw * su);
      if (!p || p.depth < 30) return null;
      out.push(p);
    }
    return out;
  }
  function polyArea(q) {
    let a = 0;
    for (let i = 0; i < q.length; i++) { const p = q[i], n = q[(i + 1) % q.length]; a += p.x * n.y - n.x * p.y; }
    return Math.abs(a) / 2;
  }
  function inPoly(q, x, y) {
    let inside = false;
    for (let i = 0, j = q.length - 1; i < q.length; j = i++) {
      const xi = q[i].x, yi = q[i].y, xj = q[j].x, yj = q[j].y;
      if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi)) inside = !inside;
    }
    return inside;
  }
  function hitTest(x, y) {
    // 取「包含该点且离镜头最近(可见)」的画框；都没有再用中心 26px 热区兜底
    let best = -1, bestDepth = Infinity;
    for (let i = 0; i < G.slots.length; i++) {
      const s = G.slots[i];
      if (s.hidden || s.vis === false) continue;
      const q = slotQuad(s, 1);
      if (!q || !inPoly(q, x, y)) continue;
      const c = project(s.radius * Math.sin(s.angle), s.y, s.radius * Math.cos(s.angle));
      if (c && c.depth < bestDepth) { bestDepth = c.depth; best = i; }
    }
    if (best >= 0) return best;
    let best2 = -1, bestD = 26 * 26;
    for (let i = 0; i < G.slots.length; i++) {
      const s = G.slots[i];
      if (s.hidden || s.vis === false) continue;
      const q = slotQuad(s, 1);
      if (!q) continue;
      let cx = 0, cy = 0;
      for (const p of q) { cx += p.x; cy += p.y; }
      cx /= 4; cy /= 4;
      const d = (x - cx) * (x - cx) + (y - cy) * (y - cy);
      if (d < bestD) { bestD = d; best2 = i; }
    }
    return best2;
  }

  /* ---------------- HUD ---------------- */
  function updateHud() {
    const total = G.items.filter(x => !G.hiddenIds.has(x.id)).length;
    const prog = document.querySelector('#gprog');
    if (prog) prog.textContent = '第 ' + (G.ci + 1) + ' / ' + G.circles.length + ' 圈 · ' + total + ' 幅';
    const cur = currentHallLabel();
    const rt = document.querySelector('#grt'); if (rt) rt.textContent = cur || '宴单画廊';
    const gr = document.querySelector('#groom'); if (gr) gr.textContent = '· ' + (cur || '');
    const ab = document.querySelector('#gauto'); if (ab) ab.classList.toggle('on', G.auto);
    const tb = document.querySelector('#gtheme'); if (tb) tb.textContent = '主题 · ' + (THEME_NAME[G.theme] || G.theme);
  }
  function currentHallLabel() {
    let best = null, bd = 1e9;
    for (const s of G.slots) {
      if (s.hidden || s.vis === false) continue;
      let d = s.angle - (G.theta + 0.35);
      d = ((d % TAU) + TAU) % TAU; if (d > Math.PI) d = TAU - d;
      if (d < bd) { bd = d; best = s; }
    }
    if (best && best.hall) return best.hall;
    const c = G.circles[G.ci]; return (c && c.label) || '';
  }

  /* ---------------- 相机补间 ---------------- */
  function tweenCam(to, dur, done, fromOverride) {
    if (G.tw) { cancelAnimationFrame(G.tw.raf); G.tw = null; }
    const from = fromOverride || { theta: G.theta, r: G.r, yaw: G.yaw, persp: G.persp };
    let dTheta = to.theta - from.theta;
    dTheta = ((dTheta + Math.PI) % TAU + TAU) % TAU - Math.PI;
    const phi0 = Math.PI / 2 - from.theta + from.yaw;
    const phi1 = Math.PI / 2 - to.theta + to.yaw;
    let dPhi = ((phi1 - phi0 + Math.PI) % TAU + TAU) % TAU - Math.PI;
    const t0 = performance.now();
    const step = (ts) => {
      const e = G.reduced ? 1 : Math.min(1, (ts - t0) / dur);
      const k = 1 - Math.pow(1 - e, 3);
      G.theta = from.theta + dTheta * k;
      const phi = phi0 + dPhi * k;
      G.yaw = phi - (Math.PI / 2 - G.theta);
      G.r = from.r + (to.r - from.r) * k;
      G.persp = from.persp + (to.persp - from.persp) * k;
      if (G.baseP) G.zoom = G.persp / G.baseP;
      if (e >= 1) {
        G.tw = null;
        // 归一化到 [0,2π)：聚焦时可能跨过 2π（最短弧），不归一化会让退出后立刻误触发跨圈
        while (G.theta >= TAU) G.theta -= TAU;
        while (G.theta < 0) G.theta += TAU;
        if (done) done();
        return;
      }
      G.tw = { raf: requestAnimationFrame(step) };
    };
    if (G.reduced) step(t0 + dur); else G.tw = { raf: requestAnimationFrame(step) };
  }

  /* ---------------- 主循环 ---------------- */
  function tick(ts) {
    if (!G.stage || !document.body.contains(G.stage)) { G.raf = 0; return; }
    const dt = Math.min(0.05, (ts - (G.lastT || ts)) / 1000);
    G.lastT = ts;
    if (G.mode === 'corridor') {
      if (!G.focusOn && !G.tw) {
        if (G.keys['arrowleft']) G.yaw -= 1.6 * dt;
        else if (G.keys['arrowright']) G.yaw += 1.6 * dt;
        if (G.auto && G.hoverIdx < 0 && !G.dragging) G.theta += G.autoSpeed * dt;
      }
      // 聚焦期间禁止跨圈(跨圈会 renderCircle 重建 DOM, 导致被聚焦的画框元素被移除变空)
      if (!G.tw && !G.focusOn) {
        if (G.theta >= TAU) { G.theta -= TAU; nextCircle(1); }
        else if (G.theta < 0) { G.theta += TAU; nextCircle(-1); }
      }
      applyCam();
      if (G.focusOn || G.focusFt > 0.001) updateHole();
      if (!G.focusOn) cullFrames();
      if (G.auto || G.mode === 'corridor') updateProgress();
    }
    G.raf = requestAnimationFrame(tick);
  }
  let _lastProg = '';
  function updateProgress() {
    const cur = currentHallLabel();
    if (cur === _lastProg) return;
    _lastProg = cur;
    const rt = document.querySelector('#grt'); if (rt) rt.textContent = cur || '宴单画廊';
    const gr = document.querySelector('#groom'); if (gr) gr.textContent = '· ' + (cur || '');
  }
  function nextCircle(dir) {
    if (dir > 0) G.ci = (G.ci + 1) % G.circles.length;
    else G.ci = (G.ci - 1 + G.circles.length) % G.circles.length;
    renderCircle();
    _lastProg = '';
  }

  /* ---------------- 聚焦模式（相机走过去，无弹层） ---------------- */
  function focusTarget(slot) {
    const wallR = slot.inner ? (R_IN + 9) : (R_OUT - 9);
    const r = slot.inner ? Math.min(wallR + FOCUS_DIST, R_OUT - 24) : Math.max(wallR - FOCUS_DIST, R_IN + 24);
    const theta = slot.angle;
    const yaw = slot.inner ? -Math.PI / 2 : Math.PI / 2;
    const st = G.stage;
    const mob = window.innerWidth <= 860;
    const maxH = Math.max(120, (st.clientHeight || 800) - (mob ? 390 : 120));
    // 桌面：舞台左移半个面板宽，右侧空出面板位置（图片仍用尽量大的宽度）
    const panelReserve = mob ? 0 : 286;
    const maxW = Math.max(160, (st.clientWidth || 1200) - panelReserve) * (mob ? 0.94 : 0.96);
    const P = Math.min(maxH * FOCUS_DIST / slot.h, maxW * FOCUS_DIST / slot.w);
    // 手机端：投影中心上移，把画面让给底部抽屉（改 perspective-origin，不用 3D translateY）
    G.focusOffY = mob ? Math.round((st.clientHeight || 800) * 0.20) : 0;
    G.focusOffX = mob ? 0 : Math.round(panelReserve / 2);
    applyStageShift();
    return { theta: theta, r: r, yaw: yaw, persp: clamp(P, 200, 2600) };
  }

  function buildFocusBar() {
    const el = document.querySelector('#gfbar');
    if (!el) return null;
    return el;
  }
  function fillFocus(slot) {
    const el = document.querySelector('#gfbar');
    if (!el) return;
    const it = slot.item;
    el.querySelector('.gf-info h3').textContent = it.name;
    el.querySelector('.gf-meta').innerHTML =
      '展厅：' + esc(slot.hall || hallName(it)) +
      ' · ' + (it.w && it.h ? it.w + '×' + it.h + 'px' : '—') +
      ' · ' + fmtSize(it.size) +
      '<br>' + esc(it.rel_path);
    const hb = el.querySelector('button[data-a="hide"]');
    const perms = (typeof S !== 'undefined' && S && S.perms) || {};
    if (!perms.can_manage_dishes) { hb.disabled = true; hb.title = '没有管理权限'; }
    else { hb.disabled = false; hb.title = ''; }
    const db = el.querySelector('button[data-a="doc"]');
    db.style.display = 'none'; G._focusDoc = null;
    findDoc(it).then(hit => {
      if (!hit || !G.focusOn) return;
      const s2 = G.slots[G.focusIdx];
      if (!s2 || s2.item !== it) return;
      G._focusDoc = hit; db.style.display = '';
    });
    // 预取相邻中等图
    const order = G.focusOrder, pos = order.indexOf(G.focusIdx);
    for (const d of [-1, 1]) {
      const j = order[pos + d];
      if (j !== undefined && G.slots[j]) { const im = new Image(); im.src = thumbUrl(G.slots[j].item.rel_path, MID_W); }
    }
  }

  /* 矩形暗幕：屏幕坐标里画一个与画框等大的矩形，用无穷大 box-shadow 铺满其余区域 → 亮区=整幅画框 */
  function dimBaseRGB() {
    if (!G._dimRgb) {
      const v = getComputedStyle(G.root).getPropertyValue('--g-dimrgba').trim() || '';
      const m = v.match(/rgba?\(([^)]+)\)/);
      G._dimRgb = m ? m[1].split(',').slice(0, 3).map(x => parseInt(x, 10)) : [3, 6, 4];
    }
    return G._dimRgb;
  }
  function updateHole() {
    const hole = document.querySelector('#gfxhole');
    const s = G.slots[G.focusIdx];
    if (!hole || !s || !s.el) return;
    const r = s.el.getBoundingClientRect();
    const rr = G.stage.getBoundingClientRect();
    hole.style.left = (r.left - rr.left) + 'px';
    hole.style.top = (r.top - rr.top) + 'px';
    hole.style.width = r.width + 'px';
    hole.style.height = r.height + 'px';
    const rgb = dimBaseRGB();
    const a = (0.40 * Math.max(0, Math.min(1, G.focusFt))).toFixed(3);
    hole.style.boxShadow = '0 0 0 4000px rgba(' + rgb.join(',') + ',' + a + ')';
  }
  function applyFocusFx() {
    const t = G.focusFt;
    const hole = document.querySelector('#gfxhole');
    if (hole) hole.style.opacity = t > 0.001 ? '1' : '0';
    for (let i = 0; i < G.slots.length; i++) {
      const s = G.slots[i];
      if (!s.el) continue;
      if (t <= 0.001) { s.el.style.opacity = ''; s.el.style.filter = ''; continue; }
      if (i === G.focusIdx) {
        s.el.style.visibility = '';          // 走廊里被剔除的画框进入聚焦时要显示出来
        s.el.style.opacity = '1';
        s.el.style.filter = 'brightness(' + (1 + 0.10 * t).toFixed(3) + ')';
      } else {
        s.el.style.opacity = Math.max(0.35, 1 - 0.65 * t).toFixed(3);
        s.el.style.filter = '';
      }
    }
    updateHole();
  }
  function positionPanel() {
    const bar = document.querySelector('#gfbar');
    if (!bar) return;
    if (window.innerWidth <= 860) {           // 手机：底部抽屉，由 CSS 定位
      bar.style.left = ''; bar.style.top = ''; bar.style.bottom = ''; bar.style.maxHeight = '';
      return;
    }
    const s = G.slots[G.focusIdx];
    if (!s || !s.el) return;
    const r = s.el.getBoundingClientRect();
    const rr = G.root.getBoundingClientRect();
    const maxH = Math.max(140, Math.min(r.height, rr.height - 140));
    let left = Math.round(r.right - rr.left - 2);
    const top = Math.max(8, Math.round(r.top - rr.top + 4));
    bar.style.maxHeight = Math.round(maxH) + 'px';
    bar.style.left = left + 'px';
    bar.style.top = top + 'px';
    bar.style.bottom = 'auto';
    // 右边界保险：面板不得超出视口
    const bw = bar.offsetWidth || 240;
    const maxLeft = rr.width - bw - 12;
    if (left > maxLeft) bar.style.left = Math.max(12, maxLeft) + 'px';
  }
  function showPanel(on) {
    const bar = document.querySelector('#gfbar');
    if (!bar) return;
    if (on) positionPanel();
    bar.classList.toggle('on', !!on);
  }
  function setFt(to, dur, done) {
    if (G.ftAnim) { cancelAnimationFrame(G.ftAnim); G.ftAnim = null; }
    const from = G.focusFt, t0 = performance.now();
    if (G.reduced || dur <= 1) {
      G.focusFt = to; applyFocusFx();
      if (done) done();
      return;
    }
    const step = (ts) => {
      const e = Math.min(1, (ts - t0) / dur);
      const k = 1 - Math.pow(1 - e, 3);
      G.focusFt = from + (to - from) * k;
      applyFocusFx();
      if (e >= 1) { G.ftAnim = null; if (done) done(); return; }
      G.ftAnim = requestAnimationFrame(step);
    };
    G.ftAnim = requestAnimationFrame(step);
  }


  /* 聚焦时画框内显示原图（清晰）；退出或离开该幅时换回 520px 缩略图 */
  function setFrameImg(slot, full) {
    if (!slot || !slot.el) return;
    const img = slot.el.querySelector('.g-fr img');
    if (!img) return;
    // 聚焦显示 1600px 中等图(服务端缩放+落盘缓存, 约 200-400KB); 原图只在「下载原图」时拉
    const want = full ? thumbUrl(slot.item.rel_path, MID_W) : thumbUrl(slot.item.rel_path, THUMB_W);
    if (img.getAttribute('data-src-mode') === (full ? 'mid' : 'thumb')) return;
    img.setAttribute('data-src-mode', full ? 'mid' : 'thumb');
    if (full) {
      // 原图先预载，加载完再替换（避免闪烁）；期间仍显示缩略图
      const pre = new Image();
      pre.onload = () => {
        if (G.focusOn && G.focusIdx >= 0 && G.slots[G.focusIdx] === slot) img.src = pre.src;
        else if (G._focusRawSlot === slot) img.src = pre.src;
      };
      pre.src = want;
      G._focusRawSlot = slot;
    } else {
      img.src = want;
    }
  }
  function restoreRawSlots(exceptIdx) {
    for (let i = 0; i < G.slots.length; i++) {
      if (i === exceptIdx) continue;
      const s2 = G.slots[i];
      if (s2 && s2._raw) { setFrameImg(s2, false); s2._raw = false; }
    }
  }


  /* 聚焦清晰度：把画框内 img 的布局尺寸放大 k 倍、再用 scale(1/k) 缩回显示
     → 图层按 k 倍像素光栅化，CSS 3D 放大后依然清晰；退出/切幅时还原 */
  function setImgSharp(slot, on) {
    if (!slot || !slot.el) return;
    const img = slot.el.querySelector('.g-fr img');
    if (!img) return;
    if (on) {
      const k = 8;
      img.style.maxWidth = 'none'; img.style.maxHeight = 'none';
      img.style.width = (slot.w * k) + 'px';
      img.style.height = (slot.h * k) + 'px';
      img.style.transform = 'scale(' + (1 / k) + ')';
      img.style.transformOrigin = 'center center';
    } else {
      ['maxWidth', 'maxHeight', 'width', 'height', 'transform', 'transformOrigin']
        .forEach(k2 => { img.style[k2] = ''; });
    }
  }


  function applyStageShift() {
    if (!G.stage) return;
    const tx = G.focusOn ? (G.focusOffX || 0) : 0;
    const ty = G.focusOn ? (G.focusOffY || 0) : 0;
    const parts = [];
    if (tx) parts.push('translateX(-' + tx + 'px)');
    if (ty) parts.push('translateY(-' + ty + 'px)');
    G.stage.style.transform = parts.join(' ');
  }

  function enterFocus(idx) {
    const slot = G.slots[idx];
    if (!slot || slot.hidden) return;
    G.auto = false;
    if (!G.focusOn) {
      G.savedCam = { theta: G.theta, r: G.r, yaw: G.yaw, persp: G.persp, zoom: G.zoom };
      G.focusOn = true;
      G.focusIdx = idx;
      G.root.classList.add('g-focusing');
      showPanel(false);
      fillFocus(slot);
      restoreRawSlots(-1);
      G.slots.forEach(x => { if (x && x._sharp) { x._sharp = false; setImgSharp(x, false); } });
      slot._raw = true; setFrameImg(slot, true);
      slot._sharp = true; setImgSharp(slot, true);
      G.focusFt = 0; applyFocusFx();
      const dur = G.reduced ? 1 : 900;
      setFt(1, dur);
      tweenCam(focusTarget(slot), dur, () => {
        // 相机到位后，面板才从画框背面缓慢滑出
        if (G.focusOn) setTimeout(() => {
          if (!G.focusOn) return;
          positionPanel();
          requestAnimationFrame(() => { if (G.focusOn) document.querySelector('#gfbar').classList.add('on'); });
        }, G.reduced ? 0 : 60);
      });
    } else {
      if (idx === G.focusIdx) return;
      G.focusIdx = idx;
      fillFocus(slot);
      restoreRawSlots(idx);
      G.slots.forEach(x => { if (x && x._sharp) { x._sharp = false; setImgSharp(x, false); } });
      slot._raw = true; setFrameImg(slot, true);
      slot._sharp = true; setImgSharp(slot, true);
      applyFocusFx();
      tweenCam(focusTarget(slot), G.reduced ? 1 : 520, () => {
        if (!G.focusOn) return;
        positionPanel();
        requestAnimationFrame(() => { if (G.focusOn) document.querySelector('#gfbar').classList.add('on'); });
      });
    }
  }
  function focusStep(dir) {
    const order = G.focusOrder;
    let pos = order.indexOf(G.focusIdx);
    if (pos < 0) return;
    let i = pos;
    for (let k = 0; k < order.length; k++) {
      i += dir;
      if (i < 0 || i >= order.length) return;
      if (!G.slots[order[i]].hidden) { enterFocus(order[i]); return; }
    }
  }
  function exitFocus() {
    if (!G.focusOn) return;
    G.auto = false;
    const back = G.savedCam || { theta: G.theta, r: R_CAM, yaw: calcYaw0(), persp: calcBaseP() };
    G.focusOn = false;
    G.focusIdx = -1;
    G.root.classList.remove('g-focusing');
    setTimeout(() => { if (!G.focusOn) cullFrames(); }, 900);
    G._focusRawSlot = null;
    restoreRawSlots(-1);
    G.slots.forEach(x => { if (x && x._sharp) { x._sharp = false; setImgSharp(x, false); } });
    if (G.stage) G.stage.style.transform = '';
    showPanel(false);                     // 面板先向右收回
    G.focusOffY = 0;
    const dur = G.reduced ? 1 : 760;
    setFt(0, dur, () => { applyFocusFx(); });
    tweenCam({ theta: back.theta, r: back.r, yaw: back.yaw, persp: back.persp }, dur);
  }
  function hideFocus() {
    const idx = G.focusIdx; if (idx < 0) return;
    const slot = G.slots[idx]; if (!slot) return;
    const order = G.focusOrder, pos = order.indexOf(idx);
    let nextIdx = -1;
    for (let k = pos + 1; k < order.length; k++) if (!G.slots[order[k]].hidden) { nextIdx = order[k]; break; }
    if (nextIdx < 0) for (let k = pos - 1; k >= 0; k--) if (!G.slots[order[k]].hidden) { nextIdx = order[k]; break; }
    doHide(slot, () => {
      if (nextIdx >= 0 && G.focusOn) enterFocus(nextIdx);
      else if (G.focusOn) exitFocus();
    });
  }

  async function doHide(slot, after) {
    try {
      await api('/api/files/batch-status', { method: 'POST', body: { ids: [slot.item.id], is_active: false } });
    } catch (e) { toast('隐藏失败：' + e.message, 'err'); return; }
    slot.hidden = true;
    G.hiddenIds.add(slot.item.id);
    if (slot._raw) { slot._raw = false; setFrameImg(slot, false); }
    if (slot._sharp) { slot._sharp = false; setImgSharp(slot, false); }
    if (slot.el) { slot.el.style.visibility = 'hidden'; }
    gToast('已隐藏：' + slot.item.name, '撤销', async () => {
      try {
        await api('/api/files/batch-status', { method: 'POST', body: { ids: [slot.item.id], is_active: true } });
      } catch (e) { toast('撤销失败：' + e.message, 'err'); return; }
      slot.hidden = false;
      G.hiddenIds.delete(slot.item.id);
      if (slot.el) slot.el.style.visibility = '';
      toast('已恢复', 'ok');
      buildHalls();
    });
    if (after) after();
    if (G.mode === 'list') renderList();
  }

  /* ---------------- 主题 ---------------- */
  function applyTheme(name) {
    if (THEMES.indexOf(name) < 0) name = 'emerald';
    G.theme = name; G._dimRgb = null;
    if (G.root) G.root.dataset.theme = name;
    try { localStorage.setItem('yd_gtheme', name); } catch (e) { }
    updateHud();
  }
  function cycleTheme() {
    const i = THEMES.indexOf(G.theme);
    const nxt = THEMES[(i + 1) % THEMES.length];
    applyTheme(nxt);
    toast('主题：' + THEME_NAME[nxt], 'ok');
  }

  /* ---------------- 相册组选择器 ---------------- */
  function openHalls() {
    const ov = document.querySelector('#ghalls');
    if (!ov) return;
    G.hallsOpen = true;
    ov.classList.add('on');
    const inp = ov.querySelector('input');
    inp.value = '';
    renderHallList('');
    setTimeout(() => inp.focus(), 40);
  }
  function closeHalls() {
    const ov = document.querySelector('#ghalls');
    if (ov) ov.classList.remove('on');
    G.hallsOpen = false;
  }
  function renderHallList(q) {
    const list = document.querySelector('#ghalllist');
    if (!list) return;
    q = (q || '').trim().toLowerCase();
    const cur = currentHallLabel();
    const arr = G.halls.filter(h => !q || h.label.toLowerCase().indexOf(q) >= 0);
    if (!arr.length) { list.innerHTML = '<div class="g-hallempty">没有匹配的相册组</div>'; return; }
    list.innerHTML = arr.map(h =>
      '<div class="g-hallit' + (h.label === cur ? ' cur' : '') + '" data-ci="' + h.ci + '" data-j="' + h.j + '" data-side="' + h.side + '">' +
      '<span class="nm">' + esc(h.label) + (h.label === cur ? ' ✓' : '') + '</span>' +
      '<span class="ct">' + h.count + ' 幅</span></div>').join('');
    list.querySelectorAll('.g-hallit').forEach(el => {
      el.onclick = () => {
        const ci = +el.dataset.ci, j = +el.dataset.j, side = el.dataset.side;
        closeHalls();
        jumpToHall(ci, j, side);
      };
    });
  }
  function jumpToHall(ci, j, side) {
    const before = { theta: G.theta, r: G.r, yaw: G.yaw, persp: G.persp };
    if (G.focusOn) exitFocus();
    G.auto = false;
    G.ci = clamp(ci, 0, G.circles.length - 1);
    const cc = G.circles[G.ci] || { left: [], right: [] };
    const NN = Math.max((side === 'left' ? cc.left : cc.right).length, 1);
    const targetTheta = (j + 0.5) * TAU / NN;
    renderCircle();
    G.theta = targetTheta;
    _lastProg = '';
    G.zoom = 1;
    tweenCam({ theta: targetTheta, r: R_CAM, yaw: calcYaw0(), persp: calcBaseP() }, G.reduced ? 1 : 520, null, before);
    updateHud();
  }

  /* ---------------- 交互绑定 ---------------- */
  function bindStage() {
    const st = G.stage;
    st.addEventListener('wheel', e => {
      if (G.mode !== 'corridor') return;
      e.preventDefault();
      if (e.ctrlKey) {                       // Ctrl+滚轮 / 触控板捏合 = 缩放
        G.zoom = clamp((G.zoom || 1) * Math.exp(-e.deltaY * 0.0018), ZOOM_MIN, ZOOM_MAX);
        applyCam();
        return;
      }
      if (G.focusOn) return;
      G.auto = false; updateHud();
      G.theta += e.deltaY * 0.0022;
    }, { passive: false });

    let tx = 0, tdrag = false, tMoved = 0, pinch = null, tx0 = 0, ty0 = 0;
    const tdist = e => {
      const a = e.touches[0], b = e.touches[1];
      return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1;
    };
    st.addEventListener('touchstart', e => {
      if (G.mode !== 'corridor') return;
      if (e.touches.length >= 2) {
        if (G.focusOn) return;
        tdrag = false;
        pinch = { d0: tdist(e), zoom0: G.zoom || 1 };
        return;
      }
      if (e.touches.length === 1) {
        tx = e.touches[0].clientX; tx0 = tx; ty0 = e.touches[0].clientY;
        tdrag = true; tMoved = 0; pinch = null;
      }
    }, { passive: true });
    st.addEventListener('touchmove', e => {
      if (G.mode !== 'corridor') return;
      if (e.touches.length >= 2 && pinch && !G.focusOn) {
        const d = tdist(e);
        G.zoom = clamp(pinch.zoom0 * (d / pinch.d0), ZOOM_MIN, ZOOM_MAX);
        return;
      }
      if (!tdrag || !e.touches.length) return;
      const x = e.touches[0].clientX;
      const dx = x - tx; tx = x;
      tMoved += Math.abs(dx);
      if (G.focusOn) return;
      G.auto = false;
      G.theta -= dx * 0.0075;
    }, { passive: true });
    st.addEventListener('touchend', e => {
      if (e.touches.length < 2) pinch = null;
      if (!tdrag) return;
      if (e.touches.length) return;
      tdrag = false;
      if (G.focusOn) {
        const dx = (e.changedTouches && e.changedTouches[0] ? e.changedTouches[0].clientX : tx) - tx0;
        if (Math.abs(dx) > 56) focusStep(dx < 0 ? 1 : -1);
        return;
      }
      const t = (e.changedTouches && e.changedTouches.length) ? e.changedTouches[0] : null;
      if (t) {
        // 只按位移判定：手指移动 < 14px 一律算轻点（不看按下时长）
        const moved = Math.hypot(t.clientX - tx0, t.clientY - ty0);
        if (moved < 14) {
          const r = st.getBoundingClientRect();
          const i = hitTest(t.clientX - r.left, t.clientY - r.top);
          if (i >= 0) { G._focusOpenAt = Date.now(); enterFocus(i); }
        }
      }
    }, { passive: true });

    st.addEventListener('mousedown', e => {
      if (G.mode !== 'corridor' || G.focusOn) return;
      if (e.button !== 0) return;
      G.dragging = true; G.dragMoved = 0; G._lx = e.clientX; G._ly = e.clientY;
      G._sx = e.clientX; G._sy = e.clientY;
      st.classList.add('drag');
    });
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    st.addEventListener('mousemove', e => {
      if (G.mode !== 'corridor' || G.dragging || G.focusOn) return;
      const r = st.getBoundingClientRect();
      setHover(hitTest(e.clientX - r.left, e.clientY - r.top));
    });
    st.addEventListener('mouseleave', () => setHover(-1));
    st.addEventListener('click', e => {
      if (G.mode !== 'corridor') return;
      if (G.focusOn) {
        // 移动端 tap 会在 touchend 后补发 click → 刚进入聚焦的 450ms 内忽略
        if (Date.now() - (G._focusOpenAt || 0) > 450) exitFocus();
        return;
      }
      if (G._suppressClick) { G._suppressClick = false; return; }
      const r = st.getBoundingClientRect();
      const i = hitTest(e.clientX - r.left, e.clientY - r.top);
      if (i >= 0) enterFocus(i);
    });
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
  }
  function setHover(i) {
    if (i === G.hoverIdx) return;
    if (G.hoverIdx >= 0 && G.slots[G.hoverIdx]) G.slots[G.hoverIdx].el.classList.remove('hov');
    G.hoverIdx = i;
    if (i >= 0 && G.slots[i]) G.slots[i].el.classList.add('hov');
    if (G.stage) G.stage.style.cursor = i >= 0 ? 'pointer' : 'grab';
  }
  function onMove(e) {
    if (!G.dragging || G.focusOn) return;
    const dx = e.clientX - G._lx, dy = e.clientY - G._ly;
    G._lx = e.clientX; G._ly = e.clientY;
    // 位移 = 相对按下点的最大直线距离（只按位移判拖动，不看时长）
    const d = Math.hypot(e.clientX - (G._sx == null ? e.clientX : G._sx),
                         e.clientY - (G._sy == null ? e.clientY : G._sy));
    if (d > G.dragMoved) G.dragMoved = d;
    if (G.dragMoved > 6) G.auto = false;
    G.yaw -= dx * 0.0042;
  }
  function onUp() {
    if (!G.dragging) return;
    G.dragging = false;
    if (G.stage) G.stage.classList.remove('drag');
    if (G.dragMoved > 10) {
      G._suppressClick = true;
      setTimeout(() => { G._suppressClick = false; }, 80);
    }
  }
  function onKeyDown(e) {
    const tag = (e.target && e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') {
      if (e.key === 'Escape') closeHalls();
      return;
    }
    const k = e.key.toLowerCase();
    if (G.hallsOpen) { if (k === 'escape') { closeHalls(); e.preventDefault(); } return; }
    if (G.focusOn) {
      if (k === 'escape') { exitFocus(); e.preventDefault(); }
      else if (k === 'arrowleft') { focusStep(-1); e.preventDefault(); }
      else if (k === 'arrowright') { focusStep(1); e.preventDefault(); }
      return;
    }
    if (G.mode !== 'corridor') return;
    if (k === 'arrowleft' || k === 'arrowright' || k === 'arrowup' || k === 'arrowdown') {
      G.keys[k] = true;
    }
    if (k === 't' || k === ' ') { toggleAuto(); e.preventDefault(); }
    if (k === 'f') toggleFull();
    if (k === 'escape') exitFocus();
    if (k === 'enter' && G.hoverIdx >= 0) enterFocus(G.hoverIdx);
  }
  function onKeyUp(e) { delete G.keys[e.key.toLowerCase()]; }

  /* ---------------- 控件 ---------------- */
  function toggleAuto() {
    if (G.focusOn) exitFocus();
    G.auto = !G.auto;
    updateHud();
  }
  function toggleFull() {
    const el = G.root;
    if (!document.fullscreenElement) { if (el.requestFullscreen) el.requestFullscreen().catch(() => { }); }
    else document.exitFullscreen();
  }
  function goHome() {
    if (G.focusOn) exitFocus();
    G.theta = 0; G.yaw = calcYaw0(); G.pitch = 0; G.r = R_CAM; G.ci = 0; G.auto = false; G.zoom = 1;
    renderCircle(); applyCam(); updateHud();
  }
  function stepBy(frames) {
    if (G.focusOn) return;
    G.auto = false;
    G.theta += (TAU / NL) * frames;
  }

  /* ---------------- 文档匹配 ---------------- */
  async function docNameOf(it) {
    const seg = ((it.sub_dir || '').split('/').pop() || '');
    if (seg.indexOf('__') < 0) return '';
    return seg.split('__').pop().replace(/^root_/, '').replace(/^\d+_/, '');
  }
  async function findDoc(it) {
    const nm = await docNameOf(it);
    if (!nm) return null;
    if (G.docCache[nm] !== undefined) return G.docCache[nm];
    try {
      const d = await api('/api/files/search?q=' + encodeURIComponent(nm) + '&kind=doc&size=10');
      const base = s => String(s || '').replace(/\.[^.]+$/, '').replace(/\s+/g, '');
      const hit = (d.items || []).find(x => base(x.name) === base(nm)) || null;
      G.docCache[nm] = hit;
      return hit;
    } catch (e) { G.docCache[nm] = null; return null; }
  }

  /* ---------------- 视图 ---------------- */
  async function view(m) {
    document.body.classList.add('g-mode');
    m.innerHTML =
      '<div class="g-root" id="groot">' +
      '<div class="g-hud"><div class="g-hud-l"><b>宴单 · 画廊</b><span id="groom"></span></div>' +
      '<div class="g-hud-m" id="gprog"></div>' +
      '<div class="g-seg"><button data-m="corridor" class="on">画廊</button>' +
      '<button data-m="list">列表</button></div></div>' +
      '<div class="g-stage" id="gstage"><div class="g-world" id="gworld">' +
      '<div id="garch" style="position:absolute;left:0;top:0;transform-style:preserve-3d"></div>' +
      '<div id="gframes" style="position:absolute;left:0;top:0;transform-style:preserve-3d"></div>' +
      '</div><div class="g-veil"></div>' +
      '<div class="gfx" id="gfx"><div class="gfx-hole" id="gfxhole"></div></div>' +
      '</div>' +
      '<div class="g-hint"><div class="k">YOU ARE WALKING PAST</div>' +
      '<div class="t" id="grtwrap"><span id="grt"></span><span class="caret">▾</span></div>' +
      '<div class="s" id="gsub"></div></div>' +
      '<div class="g-ctl">' +
      '<button class="g-cbtn" id="gprev">‹ 上一幅</button>' +
      '<button class="g-cbtn" id="gauto">▶ 自动浏览</button>' +
      '<button class="g-cbtn" id="gnext">下一幅 ›</button>' +
      '<button class="g-cbtn" id="gtheme">主题</button>' +
      '<button class="g-cbtn" id="gfull">全屏</button>' +
      '<button class="g-cbtn" id="ghome">回到入口</button>' +
      '</div>' +
      '<div class="gf-bar" id="gfbar">' +
      '<div class="gf-info"><h3></h3><div class="gf-meta"></div></div>' +
      '<div class="gf-btns">' +
      '<div class="gf-row m-only"><button class="gf-btn" data-a="prev">← 上一幅</button>' +
      '<button class="gf-btn" data-a="next">下一幅 →</button></div>' +
      '<button class="gf-btn" data-a="download">下载原图</button>' +
      '<button class="gf-btn" data-a="doc" style="display:none">来源文档</button>' +
      '<div class="gf-row"><button class="gf-btn" data-a="copy">复制文件名</button>' +
      '<button class="gf-btn danger" data-a="hide">隐藏</button></div>' +
      '<button class="gf-btn primary" data-a="back">↩ 返回走廊</button>' +
      '</div></div>' +
      '<div class="g-halls" id="ghalls"><div class="g-hallbox">' +
      '<div class="g-hallhd"><input id="ghallq" placeholder="搜索相册组…" autocomplete="off">' +
      '<button class="x" id="ghallx" title="关闭">×</button></div>' +
      '<div class="g-halllist" id="ghalllist"></div></div></div>' +
      '<div class="g-list" id="glist" hidden></div></div>';

    G.root = document.querySelector('#main .g-root');
    G.stage = document.querySelector('#gstage');
    G.world = document.querySelector('#gworld');
    G.arch = document.querySelector('#garch');
    G.framesEl = document.querySelector('#gframes');
    G.hoverIdx = -1; G.focusOn = false; G.focusIdx = -1; G.focusFt = 0;
    G.baseP = calcBaseP();
    G.yaw = calcYaw0();
    if (!G._resizeBound) {
      G._resizeBound = true;
      const onR = () => {
        if (!G.stage) return;
        G.baseP = calcBaseP();
        if (G.mode === 'corridor' && !G.tw) applyCam();
        if (G.focusOn) { G.focusOffY = window.innerWidth <= 860 ? Math.round((G.stage.clientHeight || 800) * 0.20) : 0; positionPanel(); }
      };
      window.addEventListener('resize', onR);
      window.addEventListener('orientationchange', onR);
    }

    G.root.querySelector('.g-seg').addEventListener('click', e => {
      const b = e.target.closest('button[data-m]'); if (!b) return;
      setMode(b.dataset.m);
    });
    document.querySelector('#gauto').onclick = toggleAuto;
    document.querySelector('#gtheme').onclick = cycleTheme;
    document.querySelector('#gfull').onclick = toggleFull;
    document.querySelector('#ghome').onclick = goHome;
    document.querySelector('#gprev').onclick = () => { if (G.focusOn) focusStep(-1); else stepBy(-1); };
    document.querySelector('#gnext').onclick = () => { if (G.focusOn) focusStep(1); else stepBy(1); };
    document.querySelector('#gfbar').addEventListener('click', e => {
      const b = e.target.closest('button[data-a]'); if (!b) return;
      const a = b.dataset.a;
      if (a === 'back') exitFocus();
      else if (a === 'prev') focusStep(-1);
      else if (a === 'next') focusStep(1);
      else if (a === 'download') {
        const s2 = G.slots[G.focusIdx]; if (!s2) return;
        apiDownload(rawUrl(s2.item.rel_path), s2.item.name).catch(err => toast('下载失败：' + err.message, 'err'));
      }
      else if (a === 'copy') {
        const s2 = G.slots[G.focusIdx]; if (!s2) return;
        copyText(s2.item.name).then(ok => toast(ok ? '已复制：' + s2.item.name : '复制失败', ok ? 'ok' : 'err'));
      }
      else if (a === 'hide') hideFocus();
      else if (a === 'doc' && G._focusDoc) { const d = G._focusDoc; safePreview(d.rel_path, d.id, d.name); }
    });
    document.querySelector('#grtwrap').onclick = openHalls;
    const qIn = document.querySelector('#ghallq');
    qIn.addEventListener('input', () => renderHallList(qIn.value));
    qIn.addEventListener('keydown', e => { if (e.key === 'Enter') { const first = document.querySelector('#ghalllist .g-hallit'); if (first) first.click(); } });
    document.querySelector('#ghallx').onclick = closeHalls;
    document.querySelector('#ghalls').addEventListener('click', e => { if (e.target.id === 'ghalls') closeHalls(); });
    document.querySelector('#gsub').textContent = '滚动 / 拖动环视 · 点击画作聚焦 · 自动浏览(T)';

    if (!G.ready) {
      try { await loadAll(); } catch (e) {
        m.innerHTML = '<div class="empty">画廊加载失败：' + esc(e.message) + '</div>'; return;
      }
    }
    buildCircles();
    if (!G.built) buildArch();
    renderCircle();
    bindStage();
    applyTheme(G.theme);
    applyCam();
    G.lastT = 0;
    if (!G.raf) G.raf = requestAnimationFrame(tick);
    if (G.reduced) setMode('list'); else setMode(G.mode || 'corridor');
  }

  function teardown() {
    if (G.raf) { cancelAnimationFrame(G.raf); G.raf = 0; }
    if (G.tw) { cancelAnimationFrame(G.tw.raf); G.tw = null; }
    if (G.ftAnim) { cancelAnimationFrame(G.ftAnim); G.ftAnim = null; }
    G.focusOn = false; G.focusIdx = -1; G.focusFt = 0;
    G.hallsOpen = false;
    document.body.classList.remove('g-mode');
    const lt = document.querySelector('.g-toast'); if (lt) lt.remove();
    G.auto = false;
  }

  /* ---------------- 隐藏 / 提示 ---------------- */
  let gToastT = null;
  function gToast(msg, actLabel, cb) {
    const old = document.querySelector('.g-toast'); if (old) old.remove();
    if (gToastT) clearTimeout(gToastT);
    const d = document.createElement('div');
    d.className = 'g-toast';
    d.innerHTML = '<span>' + esc(msg) + '</span>' + (actLabel ? '<button>' + esc(actLabel) + '</button>' : '');
    document.body.appendChild(d);
    if (actLabel) d.querySelector('button').onclick = () => { d.remove(); if (gToastT) clearTimeout(gToastT); cb && cb(); };
    gToastT = setTimeout(() => d.remove(), 5000);
  }

  /* ---------------- 列表模式 ---------------- */
  function setMode(mode) {
    if (mode === 'list' && G.focusOn) exitFocus();
    G.mode = mode;
    const seg = document.querySelector('.g-seg');
    if (seg) seg.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.m === mode));
    const stage = G.stage, list = document.querySelector('#glist');
    if (!stage || !list) return;
    const ctl = document.querySelector('.g-ctl'), hint = document.querySelector('.g-hint'), hud = document.querySelector('.g-hud');
    if (mode === 'list') {
      stage.style.display = 'none';
      if (ctl) ctl.style.display = 'none';
      if (hint) hint.style.display = 'none';
      list.hidden = false;
      if (G.slots.length) {
        const items = G.items.filter(x => !G.hiddenIds.has(x.id));
        const cur = G.slots.find(s => s && !s.hidden);
        if (cur) {
          const pos = items.findIndex(x => x.id === cur.item.id);
          if (pos >= 0) G.listPage = Math.floor(pos / LIST_SIZE) + 1;
        }
      }
      renderList();
    } else {
      list.hidden = true;
      stage.style.display = '';
      if (ctl) ctl.style.display = '';
      if (hint) hint.style.display = '';
      applyCam();
    }
  }

  function openFocusById(id) {
    for (let i = 0; i < G.slots.length; i++) if (G.slots[i] && G.slots[i].item.id === id) { enterFocus(i); return; }
    for (let c = 0; c < G.circles.length; c++) {
      const cc = G.circles[c];
      const all = cc.left.concat(cc.right);
      if (all.some(x => x.it.id === id)) {
        G.ci = c; G.theta = 0; renderCircle(); applyCam();
        for (let i = 0; i < G.slots.length; i++) if (G.slots[i].item.id === id) { enterFocus(i); return; }
      }
    }
    toast('该图片在画廊中不可见', 'err');
  }

  async function renderList() {
    const list = document.querySelector('#glist');
    if (!list) return;
    const items = G.items.filter(x => !G.hiddenIds.has(x.id));
    const pages = Math.max(1, Math.ceil(items.length / LIST_SIZE));
    G.listPage = clamp(G.listPage, 1, pages);
    const pageItems = items.slice((G.listPage - 1) * LIST_SIZE, G.listPage * LIST_SIZE);
    let extra = '';
    if (G.showHidden) {
      if (!G.hiddenItems.length) {
        try {
          const d = await api('/api/files/manage?status=off&kind=image&size=100&page=1');
          G.hiddenItems = d.items || [];
        } catch (e) { G.hiddenItems = []; }
      }
      extra = G.hiddenItems.length
        ? '<div class="g-list-hd" style="margin-top:22px"><span class="t" style="font-size:15px">已隐藏的图片（' + G.hiddenItems.length + '）</span></div>' +
        '<div class="g-grid">' + G.hiddenItems.map(it =>
          '<div class="g-cell off" data-id="' + it.id + '"><div class="th"><span class="g-ld"></span></div>' +
          '<div class="nm">' + esc(it.name) + '</div>' +
          '<div class="sb">' + esc(roomLabel(it)) + ' · 点击恢复</div></div>').join('') + '</div>'
        : '';
    }
    list.innerHTML =
      '<div class="g-list-hd"><span class="t">全部图片</span>' +
      '<span class="sp"><span>' + items.length + ' 张 · 每页 ' + LIST_SIZE + ' 张</span>' +
      '<label class="g-chk"><input type="checkbox" id="gshowhidden"' + (G.showHidden ? ' checked' : '') + '>显示已隐藏</label></span></div>' +
      '<div class="g-grid">' +
      (pageItems.length ? pageItems.map(it =>
        '<div class="g-cell" data-id="' + it.id + '"><div class="th"><span class="g-ld"></span></div>' +
        '<div class="nm">' + esc(it.name) + '</div><div class="sb">' + esc(roomLabel(it)) + '</div></div>').join('')
        : '<div class="empty">没有图片</div>') +
      '</div>' +
      '<div class="g-pager"><button id="gpprev"' + (G.listPage <= 1 ? ' disabled' : '') + '>上一页</button>' +
      '<span>第 ' + G.listPage + ' / ' + pages + ' 页</span>' +
      '<button id="gpnext"' + (G.listPage >= pages ? ' disabled' : '') + '>下一页</button></div>' + extra;

    const io = 'IntersectionObserver' in window ? new IntersectionObserver((ents, obs) => {
      ents.forEach(en => {
        if (!en.isIntersecting) return;
        const cell = en.target, id = +cell.dataset.id;
        const it = G.items.find(x => x.id === id) || G.hiddenItems.find(x => x.id === id);
        if (it) loadCellThumb(cell, it);
        obs.unobserve(cell);
      });
    }, { root: list, rootMargin: '200px' }) : null;
    list.querySelectorAll('.g-cell').forEach(cell => {
      if (io) io.observe(cell);
      else {
        const id = +cell.dataset.id;
        const it = G.items.find(x => x.id === id) || G.hiddenItems.find(x => x.id === id);
        if (it) loadCellThumb(cell, it);
      }
      cell.onclick = () => {
        const id = +cell.dataset.id;
        if (cell.classList.contains('off')) { unhideItem(id); return; }
        openFocusById(id);
      };
    });
    const sb = list.querySelector('#gshowhidden');
    if (sb) sb.onchange = () => { G.showHidden = sb.checked; if (sb.checked) G.hiddenItems = []; renderList(); };
    const pp = list.querySelector('#gpprev'), pn = list.querySelector('#gpnext');
    if (pp) pp.onclick = () => { G.listPage--; renderList(); list.scrollTop = 0; };
    if (pn) pn.onclick = () => { G.listPage++; renderList(); list.scrollTop = 0; };
  }

  function loadCellThumb(cell, it) {
    const th = cell.querySelector('.th'); if (!th) return;
    const img = new Image();
    img.alt = it.name;
    img.onload = () => { const ld = th.querySelector('.g-ld'); if (ld) ld.remove(); };
    img.onerror = () => { const ld = th.querySelector('.g-ld'); if (ld) ld.style.opacity = '.4'; };
    img.src = thumbUrl(it.rel_path, 400);
    th.appendChild(img);
  }

  async function unhideItem(id) {
    try {
      await api('/api/files/batch-status', { method: 'POST', body: { ids: [id], is_active: true } });
    } catch (e) { toast('恢复失败：' + e.message, 'err'); return; }
    G.hiddenItems = G.hiddenItems.filter(x => x.id !== id);
    G.hiddenIds.delete(id);
    try {
      const out = [];
      for (let page = 1; page <= 20; page++) {
        const d = await api('/api/files/browse?kind=image&size=500&page=' + page);
        out.push(...(d.items || []));
        if (!d.items || !d.items.length || out.length >= (d.total || 0)) break;
      }
      G.items = out.map(it => {
        const dd = G.dims[it.rel_path] || [0, 0];
        const w = dd[0] || 0, h = dd[1] || 0;
        return Object.assign({}, it, { w, h, orient: (w && w < h) ? 'p' : 'l' });
      }).filter(it => !tooBlurry(it));
      buildCircles(); renderCircle();
    } catch (e) { }
    toast('已恢复', 'ok');
    renderList();
  }

  window.Gallery = { view: view, teardown: teardown, _G: G, _apply: applyCam, _hit: hitTest };
})();
