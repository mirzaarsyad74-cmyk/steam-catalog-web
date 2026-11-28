import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.catalog import CatalogStore, normalize_entry
from app.steam import STEAM_GENRES, sanitize_steam_html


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


if __name__ == "__main__":
    test_normalize_badges_and_genres()
    test_sanitize_steam_html()
    test_catalog_query_filters()
    test_steam_genres_taxonomy()
    print("All unit tests passed!")
