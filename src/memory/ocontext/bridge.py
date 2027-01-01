#!/usr/bin/env python3
"""Kaldera ↔ ocontext bridge.

Newline-delimited JSON on stdin/stdout. Each request is one object:
  {"id": 1, "op": "slab_archive", "args": {...}}
Each response is one object:
  {"id": 1, "ok": true, "result": ...}
  {"id": 1, "ok": false, "error": "..."}

The ocontext package is imported from OCONTEXT_ROOT (the cloned/installed
ocontext tree). This file does not modify ocontext.
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path
from typing import Any


def _add_ocontext_root() -> None:
    root = os.environ.get("OCONTEXT_ROOT", "").strip()
    if not root:
        raise RuntimeError("OCONTEXT_ROOT is not set")
    path = str(Path(root).resolve())
    if path not in sys.path:
        sys.path.insert(0, path)


_add_ocontext_root()
from ocontext.engine import OContextStore  # noqa: E402


_store: OContextStore | None = None


def _require_store() -> OContextStore:
    if _store is None:
        raise RuntimeError("bridge not initialized; call op=init first")
    return _store


def _init(args: dict[str, Any]) -> dict[str, Any]:
    global _store
    namespace = str(args.get("namespace") or "default")
    root_dir = args.get("root_dir")
    _store = OContextStore(namespace=namespace, root_dir=root_dir)
    return {"namespace": _store.namespace, "root": str(_store.ns_dir)}


OPS = {
    "init": _init,
    "kv_append": lambda a: _require_store().kv_append(
        topic=str(a["topic"]), content=str(a["content"]), tags=a.get("tags")
    ),
    "render_kv_prefix": lambda a: _require_store().render_kv_prefix(),
    "pad_set": lambda a: _require_store().pad_set(key=str(a["key"]), content=str(a.get("content", ""))),
    "pad_delete": lambda a: _require_store().pad_delete(key=str(a["key"])),
    "pad_promote": lambda a: _require_store().pad_promote(
        key=str(a["key"]),
        topic=a.get("topic"),
        tags=a.get("tags"),
        keep_in_pad=bool(a.get("keep_in_pad", False)),
    ),
    "render_scratchpad_tail": lambda a: _require_store().render_scratchpad_tail(),
    "view": lambda a: _require_store().view(),
    "status": lambda a: _require_store().status(),
    "slab_archive": lambda a: _require_store().slab_archive(
        title=str(a["title"]), content=str(a["content"]), tags=a.get("tags")
    ),
    "slab_load": lambda a: _require_store().slab_load(
        slab_id=str(a["slab_id"]),
        offset_chars=int(a.get("offset_chars", 0)),
        max_chars=int(a.get("max_chars", 32768)),
    ),
    "search": lambda a: _require_store().search(query=str(a.get("query", "")), limit=int(a.get("limit", 10))),
    "check_deja_vu": lambda a: _require_store().check_deja_vu(
        action=str(a["action"]),
        signature=str(a.get("signature", "")),
        threshold=int(a.get("threshold", 2)),
    ),
}


def _handle(req: dict[str, Any]) -> dict[str, Any]:
    req_id = req.get("id")
    op = req.get("op")
    args = req.get("args") or {}
    if not isinstance(args, dict):
        return {"id": req_id, "ok": False, "error": "args must be an object"}
    fn = OPS.get(str(op or ""))
    if fn is None:
        return {"id": req_id, "ok": False, "error": f"unknown op {op!r}"}
    try:
        result = fn(args)
        return {"id": req_id, "ok": True, "result": result}
    except Exception as exc:  # noqa: BLE001 — bridge must never crash the host
        return {"id": req_id, "ok": False, "error": f"{type(exc).__name__}: {exc}"}


def main() -> None:
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except json.JSONDecodeError as exc:
            sys.stdout.write(json.dumps({"id": None, "ok": False, "error": f"invalid json: {exc}"}) + "\n")
            sys.stdout.flush()
            continue
        if not isinstance(req, dict):
            sys.stdout.write(json.dumps({"id": None, "ok": False, "error": "request must be an object"}) + "\n")
            sys.stdout.flush()
            continue
        sys.stdout.write(json.dumps(_handle(req), ensure_ascii=False) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
