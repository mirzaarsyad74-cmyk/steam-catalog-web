"""In-memory catalog index, filtering, Steam genre expansion, and background sync."""

from __future__ import annotations

import asyncio
from collections import Counter
import os
import re
from typing import Any

import httpx

from app.steam import STEAM_GENRES

SOURCE_API_URL = os.getenv("ONENNABE_API_URL", "https://steamunlockonennabe.duckdns.org/api/onennabe")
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
        self._refresh_task: asyncio.Task[None] | None = None

    async def start(self) -> None:
        self._refresh_task = asyncio.create_task(self._refresh_loop())

    async def stop(self) -> None:
        if self._refresh_task:
            self._refresh_task.cancel()
            try:
                await self._refresh_task
            except asyncio.CancelledError:
                pass

    async def _refresh_loop(self) -> None:
        while True:
            await self.refresh_once()
            await asyncio.sleep(REFRESH_SECONDS)

    async def refresh_once(self) -> bool:
        try:
            async with httpx.AsyncClient(timeout=httpx.Timeout(25.0, connect=10.0)) as client:
                resp = await client.get(SOURCE_API_URL, headers={"User-Agent": "Mozilla/5.0"})
                resp.raise_for_status()
                raw_list = resp.json()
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
            self.ready = True
            return True
        except Exception:
            return False

    def query(
        self,
        *,
        q: str = "",
        search_name: bool = True,
        search_appid: bool = True,
        genres: list[str] | None = None,
        badges: list[str] | None = None,
        hide_adult: bool = False,
        sort: str = "newest",
        page: int = 1,
        limit: int = 24,
    ) -> dict[str, Any]:
        q_clean = q.strip().lower()
        terms = [t for t in q_clean.split() if t] if q_clean else []
        genre_set = set(genres) if genres else None
        badge_list = [b for b in (badges or []) if b in {"bypass", "denuvo", "hypervisor", "online", "adult", "new"}]

        filtered: list[dict[str, Any]] = []
        for item in self.items:
            if hide_adult and item["adult"]:
                continue
            if genre_set and item["genre_id"] not in genre_set:
                continue
            if badge_list and not all(item[b] for b in badge_list):
                continue
            if terms:
                name_hit = search_name and (q_clean in item["name_lc"] or all(t in item["name_lc"] for t in terms))
                id_hit = search_appid and (q_clean in item["appid"])
                if not name_hit and not id_hit:
                    continue
            filtered.append(item)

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
