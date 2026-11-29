import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.catalog import CatalogStore, normalize_entry
from app.steam import STEAM_GENRES, SteamStoreClient, sanitize_steam_html


def test_normalize_badges_and_genres() -> None:
    sample = {
        "appid": "5484900",
        "name": "Sinful States of America",
        "added_on": "2026-11-28 04:35:19",
        "downloads": 8,
        "new": True,
        "requires_membership": True,
        "st_file": "5484900.lua",
        "online_supported": "Yes",
        "bypass_supported": "Yes",
        "hypervisor_bypass": 1,
        "primary_genre": "25",
        "content_descriptors": ["1", "3", "4", "5"],
        "size_gb": "4.00 GB",
    }
    norm = normalize_entry(sample)
    assert norm["genre_name"] == "Adventure"
    assert norm["bypass"] is True
    assert norm["denuvo"] is True
    assert norm["hypervisor"] is True
    assert norm["online"] is True
    assert norm["adult"] is True
    assert norm["new"] is True
    assert norm["size_num"] == 4.0

    non_adult_mature = normalize_entry({**sample, "primary_genre": "1", "content_descriptors": ["5"]})
    assert non_adult_mature["adult"] is False
    assert non_adult_mature["genre_name"] == "Action"


def test_sanitize_steam_html() -> None:
    dirty = '<p>Hello <b>World</b></p><script>alert(1)</script><img src=x onerror=alert(2)>'
    clean = sanitize_steam_html(dirty)
    assert "<script>" not in clean
    assert "onerror" not in clean
    assert "<p>Hello <b>World</b></p>" in clean


def test_catalog_query_filters() -> None:
    store = CatalogStore()
    store.items = [
        normalize_entry({
            "appid": "1091500", "name": "Cyberpunk 2077", "primary_genre": "3",
            "downloads": 500, "added_on": "2026-11-27 00:00:00", "size_gb": "70.00 GB",
            "bypass_supported": "Yes", "online_supported": "No", "requires_membership": False, "hypervisor_bypass": 0,
            "content_descriptors": ["5"],
        }),
        normalize_entry({
            "appid": "5484900", "name": "Adult Title", "primary_genre": "25",
            "downloads": 10, "added_on": "2026-11-28 00:00:00", "size_gb": "4.00 GB",
            "bypass_supported": "No", "online_supported": "Yes", "requires_membership": True, "hypervisor_bypass": 1,
            "content_descriptors": ["1", "3"],
        }),
    ]
    store.ready = True

    res_hide_adult = store.query(hide_adult=True)
    assert res_hide_adult["total"] == 1
    assert res_hide_adult["items"][0]["appid"] == "1091500"

    res_hypervisor = store.query(badges=["hypervisor", "denuvo", "online", "adult"])
    assert res_hypervisor["total"] == 1
    assert res_hypervisor["items"][0]["appid"] == "5484900"

    res_search = store.query(q="1091500")
    assert res_search["total"] == 1
    assert res_search["items"][0]["name"] == "Cyberpunk 2077"


def test_steam_genres_taxonomy() -> None:
    assert "57" in STEAM_GENRES and STEAM_GENRES["57"][0] == "Utilities"
    assert "71" in STEAM_GENRES and STEAM_GENRES["71"][0] == "Sexual Content"
    assert "1" in STEAM_GENRES and STEAM_GENRES["1"][1] == "core"


def test_parse_browse_trailers() -> None:
    client = SteamStoreClient(db_path=os.path.join(os.environ.get("TEMP", "/tmp"), "test_steam_cache.db"))
    try:
        parsed = client._parse_browse_item({
            "appid": 2483190,
            "name": "Forza Horizon 6",
            "assets": {"asset_url_format": "steam/apps/2483190/${FILENAME}?t=1", "header": "h/header.jpg"},
            "trailers": {
                "highlights": [
                    {
                        "trailer_name": "Launch Trailer",
                        "trailer_url_format": "steam/apps/${FILENAME}?t=123",
                        "screenshot_medium": "999/movie.jpg",
                        "microtrailer": [{"filename": "2483190/1/micro.mp4", "type": "video/mp4"}],
                        "adaptive_trailers": [{"cdn_path": "2483190/1/hls_264_master.m3u8", "encoding": "hls_h264"}],
                    }
                ]
            },
        })
        assert len(parsed["trailers"]) == 1
        tr = parsed["trailers"][0]
        assert tr["name"] == "Launch Trailer"
        assert tr["hls_url"].endswith("hls_264_master.m3u8?t=123")
        assert tr["microtrailer_mp4"].endswith("micro.mp4?t=123")

        # Steam auto-generated smeared-bottom portrait.png must be skipped in favor of crisp capsule/header
        smeared = client._parse_browse_item({
            "appid": 385830,
            "name": "Burgers",
            "assets": {
                "asset_url_format": "steam/apps/385830/${FILENAME}?t=1605113612",
                "library_capsule": "portrait.png",
                "main_capsule": "capsule_616x353.jpg",
                "header": "header.jpg",
            },
        })
        assert "portrait.png" not in smeared["cover_url"]
        assert smeared["cover_url"].endswith("capsule_616x353.jpg?t=1605113612")
    finally:
        import asyncio
        asyncio.run(client.close())


def test_ranking_deltas() -> None:
    store = CatalogStore()
    a = normalize_entry({"appid": "1", "name": "Game A", "downloads": 100})
    b = normalize_entry({"appid": "2", "name": "Game B", "downloads": 90})
    c = normalize_entry({"appid": "3", "name": "Game C", "downloads": 80})

    # Baseline pass
    rows1 = store.apply_rank_deltas("players:0", [(a, 500), (b, 400)])
    assert rows1[0]["rank"] == 1 and rows1[0]["rank_delta"] == 0

    # Game B climbs over Game A, Game C enters
    rows2 = store.apply_rank_deltas("players:0", [(b, 650), (a, 450), (c, 300)])
    assert rows2[0]["entry"]["appid"] == "2" and rows2[0]["rank_delta"] == 1 and rows2[0]["metric_delta"] == 250
    assert rows2[1]["entry"]["appid"] == "1" and rows2[1]["rank_delta"] == -1 and rows2[1]["metric_delta"] == -50
    assert rows2[2]["entry"]["appid"] == "3" and rows2[2]["is_new_rank"] is True


def test_size_appids_related_and_snapshot_persistence() -> None:
    store = CatalogStore()
    a = normalize_entry({"appid": "10", "name": "Small Indie", "primary_genre": "23", "size_gb": "2.50 GB", "downloads": 50})
    b = normalize_entry({"appid": "20", "name": "Big RPG", "primary_genre": "3", "size_gb": "90.00 GB", "downloads": 200})
    c = normalize_entry({"appid": "30", "name": "Small Indie 2", "primary_genre": "23", "size_gb": "4.00 GB", "downloads": 80})
    store.items = [a, b, c]
    store.ready = True

    xs = store.query(size="xs")
    assert xs["total"] == 2
    lg = store.query(size="lg")
    assert lg["total"] == 1 and lg["items"][0]["appid"] == "20"
    by_ids = store.query(appids=["20"])
    assert by_ids["total"] == 1 and by_ids["items"][0]["appid"] == "20"
    rel = store.related_items(a, limit=5)
    assert len(rel) == 1 and rel[0]["appid"] == "30"
    assert store.random_pick(size="lg")["appid"] == "20"

    db_path = os.path.join(os.environ.get("TEMP", "/tmp"), "test_rank_persist.db")
    client = SteamStoreClient(db_path=db_path)
    try:
        client.save_rank_snapshot("players:0", {"10": {"rank": 1, "metric": 500}})
        loaded = client.load_rank_snapshots()
        assert loaded["players:0"]["10"]["metric"] == 500
    finally:
        import asyncio
        asyncio.run(client.close())


def test_seed_snapshot_load() -> None:
    store = CatalogStore()
    store._load_seed()
    assert store.ready is True
    assert len(store.items) > 30000
    assert "1091500" in store.by_appid


def test_showcase_batch_and_api() -> None:
    store = CatalogStore()
    entries = [
        normalize_entry({"appid": str(100 + i), "name": f"Action Game {i}", "downloads": i * 10})
        for i in range(15)
    ]
    entries.append(
        normalize_entry({
            "appid": "999",
            "name": "Cyber Adult Special",
            "downloads": 500,
            "content_descriptors": ["1", "3"],
        })
    )
    entries.append(
        normalize_entry({
            "appid": "1091500",
            "name": "Cyberpunk 2077",
            "downloads": 9000,
        })
    )
    store._apply_raw_list(
        [
            {"appid": e["appid"], "name": e["name"], "downloads": e["downloads"], "content_descriptors": e["descriptors"]}
            for e in entries
        ]
    )

    # Full catalog pagination with fixed seed produces unique items across pages
    p1 = store.showcase_batch(seed=42, page=1, limit=10)
    p2 = store.showcase_batch(seed=42, page=2, limit=10)
    assert p1["total"] == 17 and p1["total_pages"] == 2
    ids1 = [x["appid"] for x in p1["items"]]
    ids2 = [x["appid"] for x in p2["items"]]
    assert len(ids1) == 10 and len(ids2) == 7
    assert set(ids1).isdisjoint(set(ids2))

    # Search filtering prioritizes exact/prefix match + downloads and keeps adult flag intact
    search_res = store.showcase_batch(q="cyber", seed=42, page=1, limit=10)
    assert search_res["total"] == 2
    assert search_res["items"][0]["appid"] == "1091500"
    assert search_res["items"][1]["appid"] == "999"
    assert search_res["items"][1]["adult"] is True

    # Hide adult filtering works when requested
    hide_adult_res = store.showcase_batch(q="cyber", hide_adult=True, seed=42, page=1, limit=10)
    assert hide_adult_res["total"] == 1
    assert hide_adult_res["items"][0]["appid"] == "1091500"

    # FastAPI /api/showcase integration test with offline hydration stub
    import asyncio
    import httpx
    from app import main
    from app.steam import fallback_steam_meta

    orig_catalog = main.catalog
    orig_hydrate = main.steam.hydrate_batch
    main.catalog = store

    async def fake_hydrate(appids: list[str]):
        return {aid: fallback_steam_meta(aid) for aid in appids}

    main.steam.hydrate_batch = fake_hydrate
    try:
        async def run_api_checks():
            transport = httpx.ASGITransport(app=main.app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
                r_all = await client.get("/api/showcase?seed=7&page=1&limit=8")
                assert r_all.status_code == 200
                body_all = r_all.json()
                assert body_all["ready"] is True
                assert body_all["total"] == 17
                assert len(body_all["items"]) == 8

                r_q = await client.get("/api/showcase?q=cyber&page=1&limit=10")
                assert r_q.status_code == 200
                body_q = r_q.json()
                assert body_q["total"] == 2
                assert body_q["items"][1]["badges"]["adult"] is True

        asyncio.run(run_api_checks())
    finally:
        main.catalog = orig_catalog
        main.steam.hydrate_batch = orig_hydrate


if __name__ == "__main__":
    test_normalize_badges_and_genres()
    test_sanitize_steam_html()
    test_catalog_query_filters()
    test_steam_genres_taxonomy()
    test_parse_browse_trailers()
    test_ranking_deltas()
    test_size_appids_related_and_snapshot_persistence()
    test_seed_snapshot_load()
    test_showcase_batch_and_api()
    print("All unit tests passed!")
