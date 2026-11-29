"""FastAPI entrypoint serving the Steam Cyberpunk Vault API and static web interface."""

from __future__ import annotations

from contextlib import asynccontextmanager
import os
import time
from typing import Any

from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from app.catalog import CatalogStore
from app.steam import SteamStoreClient

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STATIC_DIR = os.path.join(BASE_DIR, "static")

catalog = CatalogStore()
steam = SteamStoreClient()
STARTED_AT = int(time.time())


@asynccontextmanager
async def lifespan(_: FastAPI):
    catalog._rank_state = steam.load_rank_snapshots()
    catalog.on_rank_save = steam.save_rank_snapshot
    await catalog.start()
    import asyncio

    asyncio.create_task(steam.ensure_tags_loaded())
    asyncio.create_task(_seed_ranking_baseline())
    try:
        yield
    finally:
        await catalog.stop()
        await steam.close()


async def _seed_ranking_baseline() -> None:
    import asyncio

    for _ in range(40):
        if catalog.ready:
            break
        await asyncio.sleep(0.5)
    if not catalog.ready:
        return
    try:
        cands = catalog.ranking_candidates("players", hide_adult=False)
        counts = await steam.get_live_player_counts([c["appid"] for c in cands], ttl_seconds=20)
        ordered_players = sorted(
            ((c, counts.get(c["appid"], 0)) for c in cands),
            key=lambda p: (p[1], p[0]["downloads"]),
            reverse=True,
        )
        catalog.apply_rank_deltas("players:0", ordered_players)
        catalog.apply_rank_deltas("downloads:0", [(c, c["downloads"]) for c in cands])
    except Exception:
        pass


app = FastAPI(title="CyberSteam Vault", version="1.0.0", lifespan=lifespan)
app.add_middleware(GZipMiddleware, minimum_size=1024)


def _merge_card_payload(entry: dict[str, Any], meta: dict[str, Any]) -> dict[str, Any]:
    return {
        "appid": entry["appid"],
        "name": entry["name"],
        "added_on": entry["added_on"],
        "downloads": entry["downloads"],
        "new": entry["new"],
        "size_gb": entry["size_gb"],
        "genre_id": entry["genre_id"],
        "genre_name": entry["genre_name"],
        "genre_group": entry["genre_group"],
        "badges": {
            "bypass": entry["bypass"],
            "denuvo": entry["denuvo"],
            "hypervisor": entry["hypervisor"],
            "online": entry["online"],
            "adult": entry["adult"],
        },
        "st_file": entry["st_file"],
        "cover_url": meta.get("cover_url"),
        "header_url": meta.get("header_url"),
        "hero_url": meta.get("hero_url"),
        "short_description": meta.get("short_description") or "",
        "developers": meta.get("developers") or [],
        "publishers": meta.get("publishers") or [],
        "tags": meta.get("tags") or [],
        "screenshots": meta.get("screenshots") or [],
        "trailers": meta.get("trailers") or [],
        "review_label": meta.get("review_label") or "",
        "review_pct": meta.get("review_pct"),
        "review_count": meta.get("review_count"),
        "price": meta.get("price") or "",
        "final_price": meta.get("final_price") or "",
        "discount_pct": meta.get("discount_pct") or 0,
        "steam_deck": meta.get("steam_deck") or 0,
        "platforms": meta.get("platforms") or [],
        "release_ts": meta.get("release_ts"),
    }


@app.get("/healthz")
@app.head("/healthz")
async def healthz() -> dict[str, Any]:
    return {
        "status": "ok",
        "ready": catalog.ready,
        "total": len(catalog.items),
        "uptime_s": int(time.time()) - STARTED_AT,
    }


@app.get("/api/catalog/meta")
async def catalog_meta() -> dict[str, Any]:
    return {
        "ready": catalog.ready,
        "total": len(catalog.items),
        "genres": catalog.genre_counts,
        "badges": catalog.badge_counts,
    }


@app.get("/api/featured")
async def featured() -> dict[str, Any]:
    picks = catalog.featured_picks(limit=6)
    hydrated = await steam.hydrate_batch([p["appid"] for p in picks])
    return {
        "ready": catalog.ready,
        "items": [_merge_card_payload(p, hydrated.get(p["appid"], {})) for p in picks],
    }


@app.get("/api/ranking")
async def live_ranking(
    mode: str = Query(default="players"),
    hide_adult: bool = Query(default=False),
) -> dict[str, Any]:
    mode_clean = mode if mode in {"players", "downloads", "rising"} else "players"
    if not catalog.ready:
        return {"ready": False, "mode": mode_clean, "updated_at": int(time.time()), "items": []}

    if mode_clean in {"downloads", "rising"}:
        await catalog.refresh_if_stale(max_age=60)

    candidates = catalog.ranking_candidates(mode_clean, hide_adult=hide_adult)
    candidate_ids = [c["appid"] for c in candidates]
    player_counts = await steam.get_live_player_counts(candidate_ids, ttl_seconds=20)

    if mode_clean == "players":
        ordered = sorted(
            ((c, player_counts.get(c["appid"], 0)) for c in candidates),
            key=lambda pair: (pair[1], pair[0]["downloads"]),
            reverse=True,
        )
    else:
        ordered = [(c, c["downloads"]) for c in candidates]

    ranked_rows = catalog.apply_rank_deltas(f"{mode_clean}:{'1' if hide_adult else '0'}", ordered)
    hydrated = await steam.hydrate_batch([r["entry"]["appid"] for r in ranked_rows])

    items: list[dict[str, Any]] = []
    for r in ranked_rows:
        entry = r["entry"]
        merged = _merge_card_payload(entry, hydrated.get(entry["appid"], {}))
        merged["rank"] = r["rank"]
        merged["prev_rank"] = r["prev_rank"]
        merged["rank_delta"] = r["rank_delta"]
        merged["is_new_rank"] = r["is_new_rank"]
        merged["metric_value"] = r["metric"]
        merged["metric_delta"] = r["metric_delta"]
        merged["current_players"] = player_counts.get(entry["appid"], 0)
        items.append(merged)

    return {
        "ready": True,
        "mode": mode_clean,
        "updated_at": int(time.time()),
        "items": items,
    }


@app.get("/api/games")
async def list_games(
    q: str = Query(default="", max_length=120),
    search_name: bool = Query(default=True),
    search_appid: bool = Query(default=True),
    genres: str = Query(default=""),
    badges: str = Query(default=""),
    hide_adult: bool = Query(default=False),
    size: str = Query(default=""),
    appids: str = Query(default=""),
    sort: str = Query(default="newest"),
    page: int = Query(default=1, ge=1),
    limit: int = Query(default=20, ge=1, le=60),
) -> dict[str, Any]:
    genre_list = [g.strip() for g in genres.split(",") if g.strip()] if genres else None
    badge_list = [b.strip() for b in badges.split(",") if b.strip()] if badges else None
    appid_list = [a.strip() for a in appids.split(",") if a.strip()] if appids else None

    result = catalog.query(
        q=q,
        search_name=search_name,
        search_appid=search_appid,
        genres=genre_list,
        badges=badge_list,
        hide_adult=hide_adult,
        size=size.strip(),
        appids=appid_list,
        sort=sort,
        page=page,
        limit=limit,
    )
    hydrated = await steam.hydrate_batch([x["appid"] for x in result["items"]])
    result["items"] = [_merge_card_payload(x, hydrated.get(x["appid"], {})) for x in result["items"]]
    return result


@app.get("/api/showcase")
async def showcase_games(
    q: str = Query(default="", max_length=120),
    search_name: bool = Query(default=True),
    search_appid: bool = Query(default=True),
    genres: str = Query(default=""),
    badges: str = Query(default=""),
    hide_adult: bool = Query(default=False),
    size: str = Query(default=""),
    appids: str = Query(default=""),
    seed: int | None = Query(default=None),
    page: int = Query(default=1, ge=1),
    limit: int = Query(default=30, ge=1, le=40),
) -> dict[str, Any]:
    genre_list = [g.strip() for g in genres.split(",") if g.strip()] if genres else None
    badge_list = [b.strip() for b in badges.split(",") if b.strip()] if badges else None
    appid_list = [a.strip() for a in appids.split(",") if a.strip()] if appids else None

    result = catalog.showcase_batch(
        q=q,
        search_name=search_name,
        search_appid=search_appid,
        genres=genre_list,
        badges=badge_list,
        hide_adult=hide_adult,
        size=size.strip(),
        appids=appid_list,
        seed=seed,
        page=page,
        limit=limit,
    )
    if not result["ready"] or not result["items"]:
        return result
    hydrated = await steam.hydrate_batch([x["appid"] for x in result["items"]])
    result["items"] = [_merge_card_payload(x, hydrated.get(x["appid"], {})) for x in result["items"]]
    return result


@app.get("/api/random")
async def random_game(
    genres: str = Query(default=""),
    badges: str = Query(default=""),
    hide_adult: bool = Query(default=False),
    size: str = Query(default=""),
) -> dict[str, Any]:
    genre_list = [g.strip() for g in genres.split(",") if g.strip()] if genres else None
    badge_list = [b.strip() for b in badges.split(",") if b.strip()] if badges else None
    pick = catalog.random_pick(genres=genre_list, badges=badge_list, hide_adult=hide_adult, size=size.strip())
    if not pick:
        raise HTTPException(status_code=404, detail="No matching title available")
    return {"appid": pick["appid"], "name": pick["name"]}


@app.get("/api/games/{appid}")
async def game_detail(appid: str) -> dict[str, Any]:
    if not catalog.ready:
        raise HTTPException(status_code=503, detail="Catalog syncing, retry shortly")
    entry = catalog.by_appid.get(appid)
    if not entry:
        raise HTTPException(status_code=404, detail="Game not found in catalog")

    related_entries = catalog.related_items(entry, limit=6)
    batch_meta, full_details = await _fetch_detail_pair(appid, [r["appid"] for r in related_entries])
    payload = _merge_card_payload(entry, batch_meta.get(appid, {}))
    payload["details"] = full_details
    payload["related"] = [_merge_card_payload(r, batch_meta.get(r["appid"], {})) for r in related_entries]
    return payload


async def _fetch_detail_pair(appid: str, extra_ids: list[str] | None = None) -> tuple[dict[str, Any], dict[str, Any]]:
    import asyncio

    ids = [appid] + (extra_ids or [])
    meta_map, details = await asyncio.gather(
        steam.hydrate_batch(ids),
        steam.get_app_details(appid),
    )
    return meta_map, details


app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")


@app.get("/favicon.ico")
async def favicon() -> FileResponse:
    return FileResponse(os.path.join(STATIC_DIR, "favicon.ico"), media_type="image/x-icon")


@app.get("/")
async def index() -> FileResponse:
    return FileResponse(os.path.join(STATIC_DIR, "index.html"))
