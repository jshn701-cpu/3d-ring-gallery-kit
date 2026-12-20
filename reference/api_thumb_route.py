# -*- coding: utf-8 -*-
"""参考：FastAPI 缩略图接口（从宴单 backend/app/routers/files.py 抽出，独立可移植）。
依赖：fastapi、Pillow；假设已有 _file_user()/verify_url_token()/settings.DOCS_ROOT 等宿主鉴权与路径解析。"""

import os, hashlib, mimetypes
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import FileResponse

# ============ rev38: 缩略图(画廊/列表/首页用) ============
# 画廊走廊一次挂十几张图, 原图 1~8MB 太慢; 这里等比缩到宽<=w 落盘缓存。
THUMB_CACHE = os.environ.get("THUMB_CACHE") or "/tmp/_thumbs"
THUMB_MAX_W = 1600


@router.get("/thumb/by-path")
def thumb_by_path(p: str, w: int = 480, t: Optional[str] = None,
                  cred=Depends(_bearer), db: Session = Depends(get_db),
                  request: Request = None):
    """按相对路径取缩略图(等比缩到宽<=w, JPEG q80, 落盘缓存)。

    rev38: 云端首次会经 rev37 回源拿原图再缩, 之后命中缩略图缓存。
    鉴权同 raw/by-path(支持 ?t= 与 X-Origin-Token 主端回源)。
    """
    if not (request is not None and _origin_req_ok(request)):
        _file_user(cred, t, db)
    full = _resolve_docs_path(p)
    if not full:
        raise HTTPException(404, "文件不存在")
    try:
        w = int(w or 480)
    except Exception:
        w = 480
    w = max(80, min(w, THUMB_MAX_W))
    key = hashlib.md5(("%s|%d" % (os.path.normpath(p).lstrip("/"), w)).encode("utf-8")).hexdigest()
    out = os.path.join(THUMB_CACHE, key + ".jpg")
    hdr = {"Cache-Control": "private, max-age=31536000, immutable"}
    if os.path.isfile(out) and os.path.getsize(out) > 0:
        return FileResponse(out, media_type="image/jpeg", headers=hdr)
    try:
        from PIL import Image, ImageOps
        im = Image.open(full)
        im = ImageOps.exif_transpose(im)
        if im.mode not in ("RGB", "L"):
            im = im.convert("RGB")
        if im.width > w:
            im = im.resize((w, max(1, round(im.height * w / im.width))), Image.LANCZOS)
        os.makedirs(THUMB_CACHE, exist_ok=True)
        tmp = out + ".part.%d" % os.getpid()
        im.save(tmp, format="JPEG", quality=80, optimize=True)
        os.replace(tmp, out)
        return FileResponse(out, media_type="image/jpeg", headers=hdr)
    except Exception:
        raise HTTPException(404, "无法生成缩略图")


# 需要宿主提供：
#   router = APIRouter(prefix="/api/files")
#   _file_user(cred, t, db)  -> 鉴权（Bearer 或 ?t=）
#   _resolve_docs_path(rel)  -> 把 rel_path 解析成磁盘绝对路径（多根 + 防穿越）
#   可选：_origin_req_ok(request) 主端回源鉴权（X-Origin-Token）
# 路由：GET /api/files/thumb/by-path?p=&w=1600&t=...
