"""Steam Store metadata hydration, official genres/tags, HTML sanitization, and SQLite cache."""

from __future__ import annotations

import asyncio
import html
from html.parser import HTMLParser
import json
import os
import sqlite3
import tempfile
import time
from typing import Any
from urllib.parse import quote

import httpx

STEAM_ASSET_BASE = "https://shared.fastly.steamstatic.com/store_item_assets/"
STEAM_TRAILER_BASE = "https://video.akamai.steamstatic.com/store_trailers/"
STEAM_GET_ITEMS_URL = "https://api.steampowered.com/IStoreBrowseService/GetItems/v1"
STEAM_APPDETAILS_URL = "https://store.steampowered.com/api/appdetails"
STEAM_POPULAR_TAGS_URL = "https://store.steampowered.com/tagdata/populartags/english"
STEAM_CURRENT_PLAYERS_URL = "https://api.steampowered.com/ISteamUserStats/GetNumberOfCurrentPlayers/v1"

META_TTL_OK = 7 * 86400
META_TTL_MISS = 6 * 3600
LRU_LIMIT = 2000

# Official Steam primary_genre taxonomy mapped to (Display Name, Group)
# Groups: "core" (shown by default), "software" & "mature" (revealed on "Expand All Steam Genres")
STEAM_GENRES: dict[str, tuple[str, str]] = {
    "1": ("Action", "core"),
    "25": ("Adventure", "core"),
    "4": ("Casual", "core"),
    "23": ("Indie", "core"),
    "29": ("Massively Multiplayer", "core"),
    "9": ("Racing", "core"),
    "3": ("RPG", "core"),
    "28": ("Simulation", "core"),
    "18": ("Sports", "core"),
    "2": ("Strategy", "core"),
    "37": ("Free To Play", "core"),
    "70": ("Early Access", "core"),
    "33": ("Classic", "software"),
    "34": ("Arcade", "software"),
    "50": ("Accounting", "software"),
    "51": ("Animation & Modeling", "software"),
    "52": ("Audio Production", "software"),
    "53": ("Design & Illustration", "software"),
    "54": ("Education", "software"),
    "60": ("Game Development", "software"),
    "55": ("Photo Editing", "software"),
    "57": ("Utilities", "software"),
    "58": ("Video Production", "software"),
    "59": ("Web Publishing", "software"),
    "71": ("Sexual Content", "mature"),
    "72": ("Nudity", "mature"),
    "73": ("Violent", "mature"),
    "74": ("Gore", "mature"),
    "0": ("Uncategorized", "other"),
}

_ALLOWED_TAGS = frozenset({"p", "br", "b", "strong", "i", "em", "ul", "ol", "li", "h1", "h2", "h3", "h4", "blockquote"})
_VOID_TAGS = frozenset({"br"})


class _SafeHtmlSanitizer(HTMLParser):
    """Strip unsafe tags, scripts, and attributes from Steam HTML snippets."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self._parts: list[str] = []
        self._skip_depth = 0

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        tag = tag.lower()
        if tag in ("script", "style", "iframe", "object"):
            self._skip_depth += 1
            return
        if self._skip_depth:
            return
        if tag in _ALLOWED_TAGS:
            self._parts.append(f"<{tag}>")

    def handle_endtag(self, tag: str) -> None:
        tag = tag.lower()
        if tag in ("script", "style", "iframe", "object"):
            self._skip_depth = max(0, self._skip_depth - 1)
            return
        if self._skip_depth:
            return
        if tag in _ALLOWED_TAGS and tag not in _VOID_TAGS:
            self._parts.append(f"</{tag}>")

    def handle_data(self, data: str) -> None:
        if not self._skip_depth and data:
            self._parts.append(html.escape(data))

    def result(self) -> str:
        return "".join(self._parts).strip()


def sanitize_steam_html(raw: str | None) -> str:
    """Convert Steam description HTML into safe, minimal markup."""
    if not raw:
        return ""
    parser = _SafeHtmlSanitizer()
    parser.feed(raw)
    parser.close()
    return parser.result()


def _resolve_asset_url(fmt: str, filename: str | None) -> str | None:
    if not fmt or not filename:
        return None
    if filename.startswith("http://") or filename.startswith("https://"):
        return filename
    return STEAM_ASSET_BASE + fmt.replace("${FILENAME}", filename)


def _real_portrait_asset(filename: str | None) -> str | None:
    """Reject Steam's auto-generated smeared-bottom portrait.png fallback."""
    if not filename or str(filename).lower().startswith("portrait."):
        return None
    return filename


def fallback_steam_meta(appid: str) -> dict[str, Any]:
    """Predictable Steam CDN URLs used only if Steam API is unavailable."""
    return {
        "appid": appid,
        "cover_url": f"{STEAM_ASSET_BASE}steam/apps/{appid}/library_600x900_2x.jpg",
        "header_url": f"{STEAM_ASSET_BASE}steam/apps/{appid}/header.jpg",
        "hero_url": f"{STEAM_ASSET_BASE}steam/apps/{appid}/library_hero.jpg",
        "short_description": "",
        "developers": [],
        "publishers": [],
        "release_ts": None,
        "screenshots": [],
        "trailers": [],
        "tags": [],
        "steam_genres": [],
        "review_label": "",
        "review_pct": None,
        "review_count": None,
        "price": "",
        "final_price": "",
        "discount_pct": 0,
        "steam_deck": 0,
        "platforms": [],
        "found": False,
    }


class SteamStoreClient:
    """Async Steam metadata client backed by SQLite WAL cache and bounded LRU."""

    def __init__(self, db_path: str | None = None) -> None:
        self.db_path = db_path or os.getenv("STEAM_CACHE_DB") or os.path.join(tempfile.gettempdir(), "steam_cache.db")
        os.makedirs(os.path.dirname(self.db_path) or ".", exist_ok=True)
        self._conn = sqlite3.connect(self.db_path, check_same_thread=False)
        self._conn.execute("PRAGMA journal_mode=WAL;")
        self._conn.execute("PRAGMA synchronous=NORMAL;")
        self._conn.execute(
            "CREATE TABLE IF NOT EXISTS steam_meta (appid TEXT PRIMARY KEY, data_json TEXT NOT NULL, updated_at INTEGER NOT NULL)"
        )
        self._conn.execute(
            "CREATE TABLE IF NOT EXISTS steam_details (appid TEXT PRIMARY KEY, data_json TEXT NOT NULL, updated_at INTEGER NOT NULL)"
        )
        self._conn.execute(
            "CREATE TABLE IF NOT EXISTS steam_tags (id INTEGER PRIMARY KEY, name TEXT NOT NULL)"
        )
        self._conn.execute(
            "CREATE TABLE IF NOT EXISTS rank_snapshots (mode TEXT PRIMARY KEY, data_json TEXT NOT NULL, updated_at INTEGER NOT NULL)"
        )
        self._conn.commit()
        self._db_lock = asyncio.Lock()
        self._inflight_meta: dict[str, asyncio.Future[dict[str, Any]]] = {}
        self._inflight_details: dict[str, asyncio.Future[dict[str, Any]]] = {}
        self._lru_meta: dict[str, tuple[int, dict[str, Any]]] = {}
        self._player_cache: dict[str, tuple[float, int]] = {}
        self._player_lock = asyncio.Lock()
        self._tag_names: dict[int, str] = self._load_cached_tags()
        self._http = httpx.AsyncClient(
            timeout=httpx.Timeout(10.0, connect=5.0),
            headers={"User-Agent": "Mozilla/5.0 (compatible; CyberSteamVault/1.0)"},
            follow_redirects=True,
        )

    def _load_cached_tags(self) -> dict[int, str]:
        rows = self._conn.execute("SELECT id, name FROM steam_tags").fetchall()
        return {int(r[0]): r[1] for r in rows}

    async def close(self) -> None:
        await self._http.aclose()
        self._conn.close()

    async def ensure_tags_loaded(self) -> None:
        """Populate Steam's official English tag dictionary once."""
        if len(self._tag_names) > 100:
            return
        try:
            resp = await self._http.get(STEAM_POPULAR_TAGS_URL)
            resp.raise_for_status()
            items = resp.json()
            if isinstance(items, list) and items:
                pairs = [(int(it["tagid"]), str(it["name"])) for it in items if "tagid" in it and "name" in it]
                async with self._db_lock:
                    self._conn.executemany("INSERT OR REPLACE INTO steam_tags (id, name) VALUES (?, ?)", pairs)
                    self._conn.commit()
                self._tag_names = {k: v for k, v in pairs}
        except Exception:
            pass

    def tag_name(self, tag_id: int) -> str | None:
        return self._tag_names.get(tag_id)

    def _put_lru(self, appid: str, expires_at: int, data: dict[str, Any]) -> None:
        if len(self._lru_meta) >= LRU_LIMIT:
            oldest_key = next(iter(self._lru_meta))
            self._lru_meta.pop(oldest_key, None)
        self._lru_meta[appid] = (expires_at, data)

    def _read_cached_meta(self, appids: list[str], now: int) -> tuple[dict[str, dict[str, Any]], list[str]]:
        hits: dict[str, dict[str, Any]] = {}
        missing: list[str] = []
        db_lookup: list[str] = []

        for appid in appids:
            cached = self._lru_meta.get(appid)
            if cached and cached[0] > now:
                hits[appid] = cached[1]
            else:
                db_lookup.append(appid)

        if db_lookup:
            placeholders = ",".join("?" for _ in db_lookup)
            rows = self._conn.execute(
                f"SELECT appid, data_json, updated_at FROM steam_meta WHERE appid IN ({placeholders})",
                db_lookup,
            ).fetchall()
            by_id = {r[0]: (r[1], r[2]) for r in rows}
            for appid in db_lookup:
                row = by_id.get(appid)
                if row:
                    data = json.loads(row[0])
                    ttl = META_TTL_OK if data.get("found") else META_TTL_MISS
                    expires_at = int(row[1]) + ttl
                    if expires_at > now and "trailers" in data and data.get("currency") == "MY" and "/portrait.png" not in (data.get("cover_url") or ""):
                        hits[appid] = data
                        self._put_lru(appid, expires_at, data)
                        continue
                missing.append(appid)
        return hits, missing

    def _parse_browse_item(self, item: dict[str, Any]) -> dict[str, Any]:
        appid = str(item.get("appid", ""))
        assets = item.get("assets") or {}
        fmt = assets.get("asset_url_format") or ""

        cover_url = (
            _resolve_asset_url(fmt, _real_portrait_asset(assets.get("library_capsule_2x")))
            or _resolve_asset_url(fmt, _real_portrait_asset(assets.get("library_capsule")))
            or _resolve_asset_url(fmt, assets.get("main_capsule_2x"))
            or _resolve_asset_url(fmt, assets.get("main_capsule"))
            or _resolve_asset_url(fmt, assets.get("header_2x"))
            or _resolve_asset_url(fmt, assets.get("header"))
            or f"{STEAM_ASSET_BASE}steam/apps/{appid}/library_600x900_2x.jpg"
        )
        header_url = (
            _resolve_asset_url(fmt, assets.get("header_2x"))
            or _resolve_asset_url(fmt, assets.get("header"))
            or _resolve_asset_url(fmt, assets.get("main_capsule_2x"))
            or _resolve_asset_url(fmt, assets.get("main_capsule"))
            or cover_url
        )
        hero_url = (
            _resolve_asset_url(fmt, assets.get("library_hero_2x"))
            or _resolve_asset_url(fmt, assets.get("library_hero"))
            or header_url
        )

        basic = item.get("basic_info") or {}
        shots_obj = item.get("screenshots") or {}
        raw_shots = shots_obj.get("all_ages_screenshots") or shots_obj.get("mature_content_screenshots") or []
        screenshots = [
            STEAM_ASSET_BASE + s["filename"]
            for s in raw_shots[:8]
            if isinstance(s, dict) and s.get("filename")
        ]

        tags: list[str] = []
        for t in (item.get("tags") or [])[:8]:
            tid = t.get("tagid")
            if isinstance(tid, int):
                name = self._tag_names.get(tid)
                if name:
                    tags.append(name)

        trailers: list[dict[str, Any]] = []
        for h in ((item.get("trailers") or {}).get("highlights") or [])[:4]:
            if not isinstance(h, dict):
                continue
            t_fmt = h.get("trailer_url_format") or ""
            q_suffix = f"?{t_fmt.split('?', 1)[1]}" if "?" in t_fmt else ""
            poster = _resolve_asset_url(
                t_fmt, h.get("screenshot_medium") or h.get("screenshot_small") or h.get("screenshot_full")
            )
            hls_path = next(
                (a.get("cdn_path") for a in (h.get("adaptive_trailers") or []) if a.get("encoding") == "hls_h264" and a.get("cdn_path")),
                None,
            )
            micro_mp4 = next(
                (m.get("filename") for m in (h.get("microtrailer") or []) if m.get("type") == "video/mp4" and m.get("filename")),
                None,
            )
            micro_webm = next(
                (m.get("filename") for m in (h.get("microtrailer") or []) if m.get("type") == "video/webm" and m.get("filename")),
                None,
            )
            if hls_path or micro_mp4 or micro_webm:
                trailers.append(
                    {
                        "name": h.get("trailer_name") or "Trailer",
                        "thumbnail": poster or header_url,
                        "hls_url": f"{STEAM_TRAILER_BASE}{hls_path}{q_suffix}" if hls_path else None,
                        "microtrailer_mp4": f"{STEAM_TRAILER_BASE}{micro_mp4}{q_suffix}" if micro_mp4 else None,
                        "microtrailer_webm": f"{STEAM_TRAILER_BASE}{micro_webm}{q_suffix}" if micro_webm else None,
                    }
                )

        rev = ((item.get("reviews") or {}).get("summary_filtered")) or {}
        bpo = item.get("best_purchase_option") or {}
        plats = item.get("platforms") or {}
        platform_list = [
            p
            for p, ok in (
                ("WIN", plats.get("windows")),
                ("MAC", plats.get("mac")),
                ("LINUX", plats.get("steamos_linux")),
            )
            if ok
        ]
        orig_price = bpo.get("formatted_original_price") or ""
        final_price = bpo.get("formatted_final_price") or ""
        if not orig_price and not final_price and item.get("is_free"):
            final_price = "Free to Play"

        return {
            "appid": appid,
            "steam_name": item.get("name") or "",
            "cover_url": cover_url,
            "header_url": header_url,
            "hero_url": hero_url,
            "short_description": (basic.get("short_description") or "").strip(),
            "developers": [d["name"] for d in (basic.get("developers") or []) if d.get("name")],
            "publishers": [p["name"] for p in (basic.get("publishers") or []) if p.get("name")],
            "release_ts": (item.get("release") or {}).get("steam_release_date"),
            "screenshots": screenshots,
            "trailers": trailers,
            "tags": tags,
            "steam_genres": [],
            "review_label": rev.get("review_score_label") or "",
            "review_pct": rev.get("percent_positive"),
            "review_count": rev.get("review_count"),
            "price": orig_price or final_price,
            "final_price": final_price or orig_price,
            "discount_pct": int(bpo.get("discount_pct") or 0),
            "steam_deck": int(plats.get("steam_deck_compat_category") or 0),
            "platforms": platform_list,
            "currency": "MY",
            "found": True,
        }

    async def hydrate_batch(self, appids: list[str]) -> dict[str, dict[str, Any]]:
        """Resolve Steam images, short descriptions, and tags in a single batch call."""
        clean_ids = [str(a).strip() for a in appids if str(a).strip().isdigit()]
        if not clean_ids:
            return {}

        now = int(time.time())
        hits, missing = self._read_cached_meta(clean_ids, now)
        if not missing:
            return hits

        loop = asyncio.get_running_loop()
        to_fetch: list[str] = []
        waiters: dict[str, asyncio.Future[dict[str, Any]]] = {}

        for aid in missing:
            if aid in self._inflight_meta:
                waiters[aid] = self._inflight_meta[aid]
            else:
                fut: asyncio.Future[dict[str, Any]] = loop.create_future()
                self._inflight_meta[aid] = fut
                waiters[aid] = fut
                to_fetch.append(aid)

        if to_fetch:
            asyncio.create_task(self._fetch_and_store_batch(to_fetch, now))

        results = await asyncio.gather(*(waiters[aid] for aid in missing), return_exceptions=True)
        for aid, res in zip(missing, results):
            hits[aid] = res if isinstance(res, dict) else fallback_steam_meta(aid)
        return hits

    async def _fetch_and_store_batch(self, appids: list[str], now: int) -> None:
        resolved: dict[str, dict[str, Any]] = {}
        try:
            for i in range(0, len(appids), 48):
                chunk = appids[i : i + 48]
                payload = {
                    "ids": [{"appid": int(a)} for a in chunk],
                    "context": {"language": "english", "country_code": "MY"},
                    "data_request": {
                        "include_assets": True,
                        "include_basic_info": True,
                        "include_release": True,
                        "include_screenshots": True,
                        "include_trailers": True,
                        "include_reviews": True,
                        "include_platforms": True,
                        "include_tag_count": 8,
                    },
                }
                url = f"{STEAM_GET_ITEMS_URL}?input_json={quote(json.dumps(payload, separators=(',', ':')))}"
                resp = await self._http.get(url)
                resp.raise_for_status()
                items = (resp.json().get("response") or {}).get("store_items") or []
                for item in items:
                    parsed = self._parse_browse_item(item)
                    if parsed["appid"]:
                        resolved[parsed["appid"]] = parsed

            rows_to_save: list[tuple[str, str, int]] = []
            for aid in appids:
                entry = resolved.get(aid) or fallback_steam_meta(aid)
                ttl = META_TTL_OK if entry.get("found") else META_TTL_MISS
                self._put_lru(aid, now + ttl, entry)
                rows_to_save.append((aid, json.dumps(entry, separators=(",", ":")), now))

            async with self._db_lock:
                self._conn.executemany(
                    "INSERT OR REPLACE INTO steam_meta (appid, data_json, updated_at) VALUES (?, ?, ?)",
                    rows_to_save,
                )
                self._conn.commit()
        except Exception:
            for aid in appids:
                resolved.setdefault(aid, fallback_steam_meta(aid))
        finally:
            for aid in appids:
                fut = self._inflight_meta.pop(aid, None)
                if fut and not fut.done():
                    fut.set_result(resolved.get(aid) or fallback_steam_meta(aid))

    async def get_app_details(self, appid: str) -> dict[str, Any]:
        """Lazily fetch full Steam appdetails (genres, rich description, screenshots, specs) for modal."""
        if not appid.isdigit():
            return {}
        now = int(time.time())
        row = self._conn.execute(
            "SELECT data_json, updated_at FROM steam_details WHERE appid = ?", (appid,)
        ).fetchone()
        if row:
            data = json.loads(row[0])
            ttl = META_TTL_OK if data.get("found") else META_TTL_MISS
            if int(row[1]) + ttl > now and (not data.get("found") or ("movies" in data and data.get("currency") == "MY")):
                return data

        if appid in self._inflight_details:
            return await self._inflight_details[appid]

        loop = asyncio.get_running_loop()
        fut: asyncio.Future[dict[str, Any]] = loop.create_future()
        self._inflight_details[appid] = fut
        try:
            resp = await self._http.get(STEAM_APPDETAILS_URL, params={"appids": appid, "l": "english", "cc": "MY"})
            resp.raise_for_status()
            raw_entry = resp.json().get(appid) or {}
            if not raw_entry.get("success") or not isinstance(raw_entry.get("data"), dict):
                result = {"appid": appid, "found": False}
            else:
                d = raw_entry["data"]
                pc_req = d.get("pc_requirements") if isinstance(d.get("pc_requirements"), dict) else {}
                result = {
                    "appid": appid,
                    "currency": "MY",
                    "found": True,
                    "name": d.get("name") or "",
                    "type": d.get("type") or "",
                    "short_description": (d.get("short_description") or "").strip(),
                    "about_html": sanitize_steam_html(d.get("about_the_game") or d.get("detailed_description")),
                    "header_image": d.get("header_image") or "",
                    "background": d.get("background_raw") or d.get("background") or "",
                    "developers": d.get("developers") or [],
                    "publishers": d.get("publishers") or [],
                    "release_date": (d.get("release_date") or {}).get("date") or "",
                    "coming_soon": bool((d.get("release_date") or {}).get("coming_soon")),
                    "genres": [g.get("description") for g in (d.get("genres") or []) if g.get("description")],
                    "categories": [c.get("description") for c in (d.get("categories") or []) if c.get("description")],
                    "metacritic": (d.get("metacritic") or {}).get("score"),
                    "screenshots": [
                        {"thumb": s.get("path_thumbnail"), "full": s.get("path_full")}
                        for s in (d.get("screenshots") or [])[:12]
                        if s.get("path_full")
                    ],
                    "movies": [
                        {
                            "id": m.get("id"),
                            "name": m.get("name") or "Trailer",
                            "thumbnail": m.get("thumbnail") or "",
                            "hls_url": m.get("hls_h264") or "",
                            "highlight": bool(m.get("highlight")),
                        }
                        for m in (d.get("movies") or [])[:6]
                        if m.get("hls_h264")
                    ],
                    "pc_minimum": sanitize_steam_html(pc_req.get("minimum")),
                    "pc_recommended": sanitize_steam_html(pc_req.get("recommended")),
                    "website": d.get("website") or "",
                    "price_overview": (d.get("price_overview") or {}).get("final_formatted")
                    or ("Free to Play" if d.get("is_free") else ""),
                }

            async with self._db_lock:
                self._conn.execute(
                    "INSERT OR REPLACE INTO steam_details (appid, data_json, updated_at) VALUES (?, ?, ?)",
                    (appid, json.dumps(result, separators=(",", ":")), now),
                )
                self._conn.commit()
            if not fut.done():
                fut.set_result(result)
            return result
        except Exception:
            fallback = {"appid": appid, "found": False}
            if not fut.done():
                fut.set_result(fallback)
            return fallback
        finally:
            self._inflight_details.pop(appid, None)

    async def get_live_player_counts(self, appids: list[str], ttl_seconds: int = 20) -> dict[str, int]:
        """Fetch live concurrent Steam player counts with 20s cache and concurrency cap."""
        clean_ids = [str(a).strip() for a in appids if str(a).strip().isdigit()]
        if not clean_ids:
            return {}

        now = time.time()
        out: dict[str, int] = {}
        missing: list[str] = []
        for aid in clean_ids:
            cached = self._player_cache.get(aid)
            if cached and cached[0] > now:
                out[aid] = cached[1]
            else:
                missing.append(aid)

        if not missing:
            return out

        async with self._player_lock:
            now = time.time()
            still_missing: list[str] = []
            for aid in missing:
                cached = self._player_cache.get(aid)
                if cached and cached[0] > now:
                    out[aid] = cached[1]
                else:
                    still_missing.append(aid)

            if still_missing:
                sem = asyncio.Semaphore(12)

                async def fetch_one(aid: str) -> tuple[str, int]:
                    async with sem:
                        try:
                            resp = await self._http.get(
                                STEAM_CURRENT_PLAYERS_URL, params={"appid": aid}, timeout=6.0
                            )
                            resp.raise_for_status()
                            cnt = int((resp.json().get("response") or {}).get("player_count") or 0)
                            return aid, cnt
                        except Exception:
                            prev = self._player_cache.get(aid)
                            return aid, prev[1] if prev else 0

                results = await asyncio.gather(*(fetch_one(aid) for aid in still_missing))
                exp = time.time() + ttl_seconds
                for aid, cnt in results:
                    self._player_cache[aid] = (exp, cnt)
                    out[aid] = cnt

        return out

    def load_rank_snapshots(self) -> dict[str, dict[str, dict[str, Any]]]:
        rows = self._conn.execute("SELECT mode, data_json FROM rank_snapshots").fetchall()
        out: dict[str, dict[str, dict[str, Any]]] = {}
        for mode, raw in rows:
            try:
                out[mode] = json.loads(raw)
            except Exception:
                pass
        return out

    def save_rank_snapshot(self, mode: str, state: dict[str, dict[str, Any]]) -> None:
        try:
            self._conn.execute(
                "INSERT OR REPLACE INTO rank_snapshots (mode, data_json, updated_at) VALUES (?, ?, ?)",
                (mode, json.dumps(state, separators=(",", ":")), int(time.time())),
            )
            self._conn.commit()
        except Exception:
            pass
