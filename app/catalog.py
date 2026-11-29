"""In-memory catalog index, filtering, Steam genre expansion, and background sync."""

from __future__ import annotations

import asyncio
from collections import Counter
from datetime import datetime, timedelta
import gzip
import json
import os
import random
import re
import time
from typing import Any, Callable

import httpx

from app.steam import STEAM_GENRES

SOURCE_API_URL = os.getenv("ONENNABE_API_URL", "https://steamunlockonennabe.duckdns.org/api/onennabe")
SEED_PATH = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "seed_catalog.json.gz")
REFRESH_SECONDS = 1800
_SIZE_RE = re.compile(r"([\d.]+)")
_ADULT_DESCRIPTORS = frozenset({"1", "3", "4"})
_ADULT_GENRES = frozenset({"71", "72"})


def _parse_size_gb(raw: Any) -> float:
    if not raw:
        return 0.0
    m = _SIZE_RE.search(str(raw))
    if not m:
        return 0.0
    val = float(m.group(1))
    if "mb" in str(raw).lower():
        return round(val / 1024.0, 3)
    return val


def normalize_entry(raw: dict[str, Any]) -> dict[str, Any]:
    """Normalize a raw upstream catalog record into compact indexed structure."""
    appid = str(raw.get("appid") or "").strip()
    genre_id = str(raw.get("primary_genre") or "0").strip()
    if genre_id == "None" or not genre_id:
        genre_id = "0"
    genre_name, genre_group = STEAM_GENRES.get(genre_id, (f"Genre #{genre_id}", "other"))

    descriptors = [str(c) for c in (raw.get("content_descriptors") or [])]
    is_adult = genre_id in _ADULT_GENRES or any(c in _ADULT_DESCRIPTORS for c in descriptors)

    return {
        "appid": appid,
        "name": (raw.get("name") or f"App {appid}").strip(),
        "name_lc": (raw.get("name") or f"App {appid}").strip().lower(),
        "added_on": str(raw.get("added_on") or ""),
        "downloads": int(raw.get("downloads") or 0),
        "new": bool(raw.get("new")),
        "size_gb": str(raw.get("size_gb") or "—"),
        "size_num": _parse_size_gb(raw.get("size_gb")),
        "genre_id": genre_id,
        "genre_name": genre_name,
        "genre_group": genre_group,
        "online": raw.get("online_supported") == "Yes",
        "bypass": raw.get("bypass_supported") == "Yes",
        "hypervisor": bool(raw.get("hypervisor_bypass")),
        "denuvo": bool(raw.get("requires_membership")),
        "adult": is_adult,
        "descriptors": descriptors,
        "st_file": str(raw.get("st_file") or f"{appid}.lua"),
    }


class CatalogStore:
    """Thread/async-safe catalog snapshot with fast faceted filtering and sorting."""

    def __init__(self) -> None:
        self.items: list[dict[str, Any]] = []
        self.by_appid: dict[str, dict[str, Any]] = {}
        self.genre_counts: list[dict[str, Any]] = []
        self.badge_counts: dict[str, int] = {}
        self.ready = False
        self.last_updated: str = ""
        self.last_refresh_ts: float = 0.0
        self._refresh_lock = asyncio.Lock()
        self._refresh_task: asyncio.Task[None] | None = None
        self._rank_state: dict[str, dict[str, dict[str, Any]]] = {}
        self.on_rank_save: Callable[[str, dict[str, dict[str, Any]]], None] | None = None
        self._showcase_cache: dict[tuple[Any, ...], list[str]] = {}

    async def start(self) -> None:
        self._load_seed()
        self._refresh_task = asyncio.create_task(self._refresh_loop())

    def _apply_raw_list(self, raw_list: list[Any], *, from_seed: bool = False) -> bool:
        if not isinstance(raw_list, list) or not raw_list:
            return False

        items: list[dict[str, Any]] = []
        by_appid: dict[str, dict[str, Any]] = {}
        genre_counter: Counter[str] = Counter()
        badges = Counter({"bypass": 0, "denuvo": 0, "hypervisor": 0, "online": 0, "adult": 0, "new": 0})

        for raw in raw_list:
            if not isinstance(raw, dict) or not raw.get("appid"):
                continue
            entry = normalize_entry(raw)
            items.append(entry)
            by_appid[entry["appid"]] = entry
            genre_counter[entry["genre_id"]] += 1
            for key in ("bypass", "denuvo", "hypervisor", "online", "adult", "new"):
                if entry[key]:
                    badges[key] += 1

        genre_meta: list[dict[str, Any]] = []
        for gid, count in genre_counter.items():
            name, group = STEAM_GENRES.get(gid, (f"Genre #{gid}", "other"))
            genre_meta.append({"id": gid, "name": name, "group": group, "count": count})
        group_order = {"core": 0, "software": 1, "mature": 2, "other": 3}
        genre_meta.sort(key=lambda g: (group_order.get(g["group"], 9), -g["count"], g["name"]))

        self.items = items
        self.by_appid = by_appid
        self.genre_counts = genre_meta
        self.badge_counts = dict(badges)
        self._showcase_cache.clear()
        if not from_seed:
            self.last_refresh_ts = time.time()
        self.ready = True
        return True

    def _load_seed(self) -> None:
        if self.ready or not os.path.exists(SEED_PATH):
            return
        try:
            with gzip.open(SEED_PATH, "rb") as f:
                raw_list = json.loads(f.read().decode("utf-8"))
            if self._apply_raw_list(raw_list, from_seed=True):
                print(f"[catalog] loaded seed snapshot: {len(self.items)} items", flush=True)
        except Exception as exc:
            print(f"[catalog] seed load failed: {exc!r}", flush=True)

    async def stop(self) -> None:
        if self._refresh_task:
            self._refresh_task.cancel()
            try:
                await self._refresh_task
            except asyncio.CancelledError:
                pass

    async def _refresh_loop(self) -> None:
        while True:
            ok = await self.refresh_once()
            if ok:
                await asyncio.sleep(REFRESH_SECONDS)
            else:
                await asyncio.sleep(30 if not self.ready else 120)

    async def refresh_if_stale(self, max_age: int = 60) -> bool:
        if self.ready and (time.time() - self.last_refresh_ts) < max_age:
            return False
        async with self._refresh_lock:
            if self.ready and (time.time() - self.last_refresh_ts) < max_age:
                return False
            return await self.refresh_once()

    async def refresh_once(self) -> bool:
        try:
            transport = httpx.AsyncHTTPTransport(local_address="0.0.0.0")
            async with httpx.AsyncClient(
                transport=transport,
                timeout=httpx.Timeout(30.0, connect=12.0),
                follow_redirects=True,
            ) as client:
                resp = await client.get(SOURCE_API_URL, headers={"User-Agent": "Mozilla/5.0"})
                resp.raise_for_status()
                raw_list = resp.json()
            if not self._apply_raw_list(raw_list, from_seed=False):
                print("[catalog] upstream returned empty/non-list", flush=True)
                return False
            print(f"[catalog] synced {len(self.items)} items from upstream", flush=True)
            return True
        except Exception as exc:
            print(f"[catalog] refresh failed: {exc!r}", flush=True)
            return False

    def _filter_items(
        self,
        *,
        q: str = "",
        search_name: bool = True,
        search_appid: bool = True,
        genres: list[str] | None = None,
        badges: list[str] | None = None,
        hide_adult: bool = False,
        size: str = "",
        appids: list[str] | None = None,
    ) -> list[dict[str, Any]]:
        q_clean = q.strip().lower()
        terms = [t for t in q_clean.split() if t] if q_clean else []
        genre_set = set(genres) if genres else None
        appid_set = set(appids) if appids is not None else None
        badge_list = [b for b in (badges or []) if b in {"bypass", "denuvo", "hypervisor", "online", "adult", "new"}]

        filtered: list[dict[str, Any]] = []
        for item in self.items:
            if appid_set is not None and item["appid"] not in appid_set:
                continue
            if hide_adult and item["adult"]:
                continue
            if genre_set and item["genre_id"] not in genre_set:
                continue
            if badge_list and not all(item[b] for b in badge_list):
                continue
            if size:
                sz = item["size_num"]
                if size == "xs" and not (0 < sz < 5):
                    continue
                if size == "sm" and not (5 <= sz < 25):
                    continue
                if size == "md" and not (25 <= sz < 80):
                    continue
                if size == "lg" and sz < 80:
                    continue
            if terms:
                name_hit = search_name and (q_clean in item["name_lc"] or all(t in item["name_lc"] for t in terms))
                id_hit = search_appid and (q_clean in item["appid"])
                if not name_hit and not id_hit:
                    continue
            filtered.append(item)
        return filtered

    def query(
        self,
        *,
        q: str = "",
        search_name: bool = True,
        search_appid: bool = True,
        genres: list[str] | None = None,
        badges: list[str] | None = None,
        hide_adult: bool = False,
        size: str = "",
        appids: list[str] | None = None,
        sort: str = "newest",
        page: int = 1,
        limit: int = 24,
    ) -> dict[str, Any]:
        filtered = self._filter_items(
            q=q,
            search_name=search_name,
            search_appid=search_appid,
            genres=genres,
            badges=badges,
            hide_adult=hide_adult,
            size=size,
            appids=appids,
        )

        if sort == "downloads":
            filtered.sort(key=lambda x: x["downloads"], reverse=True)
        elif sort == "name":
            filtered.sort(key=lambda x: x["name_lc"])
        elif sort == "size_desc":
            filtered.sort(key=lambda x: x["size_num"], reverse=True)
        elif sort == "size_asc":
            filtered.sort(key=lambda x: x["size_num"])
        else:
            filtered.sort(key=lambda x: x["added_on"], reverse=True)

        total = len(filtered)
        limit = max(1, min(limit, 60))
        total_pages = max(1, (total + limit - 1) // limit)
        page = max(1, min(page, total_pages))
        start = (page - 1) * limit
        slice_items = filtered[start : start + limit]

        return {
            "ready": self.ready,
            "total": total,
            "page": page,
            "limit": limit,
            "total_pages": total_pages,
            "items": slice_items,
        }

    def random_pick(
        self,
        *,
        genres: list[str] | None = None,
        badges: list[str] | None = None,
        hide_adult: bool = False,
        size: str = "",
    ) -> dict[str, Any] | None:
        pool = self._filter_items(genres=genres, badges=badges, hide_adult=hide_adult, size=size)
        return random.choice(pool) if pool else None

    def showcase_batch(
        self,
        *,
        q: str = "",
        search_name: bool = True,
        search_appid: bool = True,
        genres: list[str] | None = None,
        badges: list[str] | None = None,
        hide_adult: bool = False,
        size: str = "",
        appids: list[str] | None = None,
        seed: int | None = None,
        page: int = 1,
        limit: int = 30,
    ) -> dict[str, Any]:
        """Return a deterministic shuffled catalog slice (or ranked search slice) for Showcase Mode."""
        seed_val = int(seed) if seed is not None else random.randint(1, 2_147_483_647)
        q_clean = q.strip().lower()
        cache_key = (
            seed_val,
            q_clean,
            search_name,
            search_appid,
            tuple(sorted(genres)) if genres else (),
            tuple(sorted(badges)) if badges else (),
            hide_adult,
            size,
            tuple(appids) if appids is not None else None,
        )

        ordered_ids = self._showcase_cache.get(cache_key)
        if ordered_ids is None:
            pool = self._filter_items(
                q=q,
                search_name=search_name,
                search_appid=search_appid,
                genres=genres,
                badges=badges,
                hide_adult=hide_adult,
                size=size,
                appids=appids,
            )
            if q_clean:
                # Prioritize exact AppID / prefix matches and popular titles during Showcase Auto-Search
                pool.sort(
                    key=lambda x: (
                        0 if x["appid"] == q_clean else 1 if x["name_lc"].startswith(q_clean) else 2,
                        -x["downloads"],
                        x["name_lc"],
                    )
                )
                ordered_ids = [item["appid"] for item in pool]
            else:
                ordered_ids = [item["appid"] for item in pool]
                random.Random(seed_val).shuffle(ordered_ids)

            if len(self._showcase_cache) >= 4:
                self._showcase_cache.pop(next(iter(self._showcase_cache)), None)
            self._showcase_cache[cache_key] = ordered_ids

        total = len(ordered_ids)
        limit = max(1, min(limit, 40))
        total_pages = max(1, (total + limit - 1) // limit)
        page = max(1, min(page, total_pages))
        start = (page - 1) * limit
        slice_ids = ordered_ids[start : start + limit]
        slice_items = [self.by_appid[aid] for aid in slice_ids if aid in self.by_appid]

        return {
            "ready": self.ready,
            "total": total,
            "page": page,
            "limit": limit,
            "total_pages": total_pages,
            "seed": seed_val,
            "items": slice_items,
        }

    def related_items(self, entry: dict[str, Any], limit: int = 6) -> list[dict[str, Any]]:
        """Find related titles sharing the same primary Steam genre."""
        gid = entry["genre_id"]
        aid = entry["appid"]
        same_genre = [
            x
            for x in self.items
            if x["appid"] != aid and x["genre_id"] == gid and (not x["adult"] or entry["adult"])
        ]
        same_genre.sort(key=lambda x: x["downloads"], reverse=True)
        return same_genre[:limit]

    def featured_picks(self, limit: int = 8) -> list[dict[str, Any]]:
        """Curated safe-for-work spotlight titles blending newest & top-downloaded entries."""
        if not self.items:
            return []
        picks: list[dict[str, Any]] = []
        seen: set[str] = set()

        def add_from(candidates: list[dict[str, Any]], cap: int) -> None:
            for item in candidates:
                if item["adult"] or item["appid"] in seen:
                    continue
                seen.add(item["appid"])
                picks.append(item)
                if len(picks) >= cap:
                    break

        top_dl = sorted(self.items, key=lambda x: x["downloads"], reverse=True)
        add_from([x for x in top_dl if x["bypass"] or x["online"] or x["denuvo"]], 4)
        add_from(top_dl, limit)
        return picks[:limit]

    def ranking_candidates(self, mode: str, *, hide_adult: bool = False) -> list[dict[str, Any]]:
        """Return candidate items for Top 30 ranking modes."""
        pool = [x for x in self.items if not (hide_adult and x["adult"])]
        if mode == "rising":
            cutoff = (datetime.utcnow() - timedelta(days=90)).strftime("%Y-%m-%d")
            recent = [x for x in pool if x["added_on"][:10] >= cutoff]
            recent.sort(key=lambda x: x["downloads"], reverse=True)
            return recent[:50] if recent else sorted(pool, key=lambda x: x["added_on"], reverse=True)[:50]
        return sorted(pool, key=lambda x: x["downloads"], reverse=True)[:50]

    def apply_rank_deltas(
        self, mode: str, ordered: list[tuple[dict[str, Any], int]]
    ) -> list[dict[str, Any]]:
        """Compute rank movement (up/down/new) and metric deltas against last observed shift."""
        now = time.time()
        prev_map = self._rank_state.setdefault(mode, {})
        top30 = ordered[:30]
        new_ranks = {entry["appid"]: idx for idx, (entry, _) in enumerate(top30, 1)}
        new_metrics = {entry["appid"]: metric for entry, metric in top30}

        has_baseline = bool(prev_map)
        changed = not has_baseline or any(
            (aid not in prev_map)
            or prev_map[aid]["rank"] != rank
            or prev_map[aid]["metric"] != new_metrics[aid]
            for aid, rank in new_ranks.items()
        )

        rows: list[dict[str, Any]] = []
        for idx, (entry, metric) in enumerate(top30, 1):
            aid = entry["appid"]
            old = prev_map.get(aid)
            if not has_baseline:
                rank_delta = 0
                metric_delta = 0
                is_new = False
                prev_rank = idx
                shift_ts = 0.0
            elif old is None:
                rank_delta = 0
                metric_delta = 0
                is_new = True
                prev_rank = None
                shift_ts = now
            elif old["rank"] != idx or old["metric"] != metric:
                rank_delta = old["rank"] - idx
                metric_delta = metric - old["metric"]
                is_new = False
                prev_rank = old["rank"]
                shift_ts = now
            else:
                # Hold recent movement badge for up to 5 minutes so live animations/indicators remain readable
                keep = (now - old.get("shift_ts", 0.0)) < 300
                rank_delta = old.get("last_rank_delta", 0) if keep else 0
                metric_delta = old.get("last_metric_delta", 0) if keep else 0
                is_new = old.get("last_is_new", False) if keep else False
                prev_rank = old.get("last_prev_rank", idx) if keep else idx
                shift_ts = old.get("shift_ts", 0.0) if keep else 0.0

            rows.append(
                {
                    "entry": entry,
                    "rank": idx,
                    "prev_rank": prev_rank,
                    "rank_delta": rank_delta,
                    "metric": metric,
                    "metric_delta": metric_delta,
                    "is_new_rank": is_new,
                    "_shift_ts": shift_ts,
                }
            )

        if changed:
            self._rank_state[mode] = {
                r["entry"]["appid"]: {
                    "rank": r["rank"],
                    "metric": r["metric"],
                    "last_rank_delta": r["rank_delta"],
                    "last_metric_delta": r["metric_delta"],
                    "last_is_new": r["is_new_rank"],
                    "last_prev_rank": r["prev_rank"],
                    "shift_ts": r["_shift_ts"],
                }
                for r in rows
            }
            if self.on_rank_save:
                self.on_rank_save(mode, self._rank_state[mode])
        return rows
