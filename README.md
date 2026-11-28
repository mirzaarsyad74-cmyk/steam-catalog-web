# CyberSteam Vault

Steam-style Cyberpunk game catalog interface enriched with live Steam Store imagery, descriptions, tags, genres, and screenshots, backed by FastAPI + SQLite cache and deployed on Koyeb.

## Features
- **Steam Store Layout + Cyberpunk Theme**: Featured & Recommended spotlight carousel, Storefront sub-navbar, Grid & Steam List capsule views, and Steam-style Detail Modal.
- **Steam Images & Descriptions**: Server-side batch hydration via `IStoreBrowseService/GetItems/v1` (resolving hashed Steam CDN cover/hero/screenshot URLs) and lazy `appdetails` descriptions/requirements with SQLite WAL caching.
- **DRM & Support Badges**: `BYPASS`, `DENUVO`, `HYPERVISOR`, `ONLINE`, `ADULT 18+`, and `NEW` badges with faceted filtering and live counts.
- **Expandable Steam Genres**: Core Steam game genres plus expandable full Steam category/software/content genres.
- **Koyeb Auto Wake-Up**: Scheduled GitHub Actions workflow (`.github/workflows/koyeb-wakeup.yml`) keeps the Koyeb free node warm every 15 minutes, paired with client-side cold-start retry in `static/app.js`.

## Local Run
```bash
pip install -r requirements.txt
uvicorn app.main:app --host 0.0.0.0 --port 8000
```
