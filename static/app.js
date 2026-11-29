const FALLBACK_SVG =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 600">' +
      '<rect width="400" height="600" fill="#101524"/>' +
      '<rect x="16" y="16" width="368" height="568" fill="none" stroke="#f068c8" stroke-opacity="0.55" stroke-width="2"/>' +
      '<text x="200" y="295" text-anchor="middle" fill="#98c0e8" font-family="monospace" font-size="20">NO STEAM ART</text>' +
      '<text x="200" y="325" text-anchor="middle" fill="#f068c8" font-family="monospace" font-size="13">STEAM CATALOG</text>' +
    "</svg>"
  );

const BADGE_DEFS = [
  { key: "bypass", label: "BYPASS", cls: "badge-bypass" },
  { key: "denuvo", label: "DENUVO", cls: "badge-denuvo" },
  { key: "hypervisor", label: "HYPERVISOR", cls: "badge-hypervisor" },
  { key: "online", label: "ONLINE", cls: "badge-online" },
  { key: "adult", label: "ADULT 18+", cls: "badge-adult" },
];

const SAVED_STORAGE_KEY = "steam_vault_saved_v1";

function loadSavedSet() {
  try {
    const raw = JSON.parse(localStorage.getItem(SAVED_STORAGE_KEY) || "[]");
    return new Set(Array.isArray(raw) ? raw.map(String) : []);
  } catch {
    return new Set();
  }
}

const state = {
  q: "",
  searchName: true,
  searchAppId: true,
  genres: new Set(),
  badges: new Set(),
  size: "",
  sort: "newest",
  page: 1,
  view: "grid",
  adultMode: "blur",
  genresExpanded: false,
  genreFilterText: "",
  meta: null,
  lastItems: [],
  activeHls: null,
  activeSection: "catalog",
  savedOnly: false,
  savedIds: loadSavedSet(),
  rankMode: "players",
  rankPollTimer: null,
  rankTickTimer: null,
  rankCountdown: 20,
};

const showcase = {
  active: false,
  playing: true,
  pausedByModal: false,
  scrollSpeedPx: 44,
  seed: Math.floor(Math.random() * 2147483647) + 1,
  page: 0,
  totalPages: 1,
  total: 0,
  limit: 40,
  q: "",
  badges: new Set(),
  loadedItems: [],
  loadedIds: new Set(),
  gridEl: null,
  footerEl: null,
  loadingMore: false,
  retryAfter: 0,
  rafId: null,
  lastFrameTs: 0,
  scrollY: 0,
  userScrollPauseUntil: 0,
  bottomPauseUntil: 0,
  ambientSampleAt: 0,
  searchCollapseTimer: null,
  searchDebounce: null,
  fetchSeq: 0,
};

let catalogSearchDebounce = null;

function destroyActiveHls() {
  if (state.activeHls) {
    state.activeHls.destroy();
    state.activeHls = null;
  }
}

function attachVideoStream(videoEl, trailer, autoplay = false) {
  destroyActiveHls();
  const hlsUrl = trailer.hls_url || "";
  const fallbackMp4 = trailer.microtrailer_mp4 || trailer.microtrailer_webm || "";

  const tryStart = () => {
    if (autoplay) videoEl.play().catch(() => {});
  };

  if (hlsUrl && videoEl.canPlayType("application/vnd.apple.mpegurl")) {
    videoEl.src = hlsUrl;
    tryStart();
    return;
  }
  if (hlsUrl && window.Hls && window.Hls.isSupported()) {
    const hls = new window.Hls({ maxBufferLength: 20 });
    state.activeHls = hls;
    hls.on(window.Hls.Events.ERROR, (_, data) => {
      if (data.fatal && fallbackMp4) {
        destroyActiveHls();
        videoEl.src = fallbackMp4;
        tryStart();
      }
    });
    hls.loadSource(hlsUrl);
    hls.attachMedia(videoEl);
    hls.on(window.Hls.Events.MANIFEST_PARSED, tryStart);
    return;
  }
  if (fallbackMp4) {
    videoEl.src = fallbackMp4;
    tryStart();
  }
}

const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
};

async function apiFetchJson(url, attempt = 0) {
  const pill = document.getElementById("telemetryPill");
  try {
    const resp = await fetch(url);
    if ([502, 503, 504].includes(resp.status) && attempt < 5) {
      if (pill) pill.textContent = `WAKING KOYEB NODE (${attempt + 1}/5)...`;
      await new Promise((r) => setTimeout(r, 1500 + attempt * 1000));
      return apiFetchJson(url, attempt + 1);
    }
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}`);
    }
    return await resp.json();
  } catch (err) {
    if (attempt < 5) {
      if (pill) pill.textContent = `WAKING KOYEB NODE (${attempt + 1}/5)...`;
      await new Promise((r) => setTimeout(r, 1500 + attempt * 1000));
      return apiFetchJson(url, attempt + 1);
    }
    throw err;
  }
}

function showToast(msg) {
  const toast = document.getElementById("cyberToast");
  toast.textContent = msg;
  toast.classList.add("show");
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => toast.classList.remove("show"), 1800);
}

function attachImageWithFallback(img, game, preferHeader = false) {
  const appid = game.appid;
  const isBrokenPortrait = (u) => /\/portrait\.png(\?|$)/i.test(String(u || ""));
  const candidates = preferHeader
    ? [
        game.header_url,
        `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appid}/header.jpg`,
        game.cover_url,
        FALLBACK_SVG,
      ]
    : [
        isBrokenPortrait(game.cover_url) ? null : game.cover_url,
        `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appid}/library_600x900_2x.jpg`,
        game.header_url,
        `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appid}/header.jpg`,
        FALLBACK_SVG,
      ];
  const unique = [...new Set(candidates.filter(Boolean))];
  let idx = 0;
  img.src = unique[idx] || FALLBACK_SVG;
  img.onload = () => {
    if (preferHeader) return;
    const wallCard = img.closest(".wall-card");
    if (!wallCard) return;
    const isLandscape = img.naturalWidth > 0 && img.naturalHeight > 0 && img.naturalWidth > img.naturalHeight * 1.15;
    wallCard.classList.toggle("is-landscape-cover", isLandscape);
  };
  img.onerror = () => {
    idx += 1;
    if (idx < unique.length) {
      img.src = unique[idx];
    } else {
      img.onerror = null;
    }
  };
}

function renderBadgeRow(game, includeNew = true) {
  const row = el("div", "badges-row");
  if (includeNew && game.new) {
    row.appendChild(el("span", "cyber-badge badge-new", "NEW"));
  }
  const flags = game.badges || {};
  for (const b of BADGE_DEFS) {
    if (flags[b.key]) {
      row.appendChild(el("span", `cyber-badge ${b.cls}`, b.label));
    }
  }
  return row;
}

function syncSavedCount() {
  const navCount = document.getElementById("savedNavCount");
  if (navCount) navCount.textContent = String(state.savedIds.size);
  const bannerText = document.getElementById("savedBannerText");
  if (bannerText) bannerText.textContent = `Saved Titles (${state.savedIds.size})`;
}

function toggleSavedId(appid, btn) {
  const id = String(appid);
  if (state.savedIds.has(id)) {
    state.savedIds.delete(id);
    showToast(`Removed AppID ${id} from My List`);
  } else {
    state.savedIds.add(id);
    showToast(`Saved AppID ${id} to My List`);
  }
  try {
    localStorage.setItem(SAVED_STORAGE_KEY, JSON.stringify([...state.savedIds]));
  } catch {}
  syncSavedCount();
  if (btn) {
    const saved = state.savedIds.has(id);
    btn.classList.toggle("saved", saved);
    if (btn.dataset.fullLabel) btn.textContent = saved ? "★ SAVED IN MY LIST" : "☆ SAVE TO MY LIST";
    else btn.textContent = saved ? "★" : "☆";
  }
  if (state.savedOnly) loadGames();
}

function renderSteamSignals(game) {
  const wrap = el("div", "steam-signals-row");
  if (game.review_label) {
    const lc = game.review_label.toLowerCase();
    const tone = lc.includes("negative") ? " negative" : lc.includes("mixed") ? " mixed" : "";
    const pct = game.review_pct != null ? ` (${game.review_pct}%)` : "";
    wrap.appendChild(el("span", `review-pill${tone}`, `${game.review_label}${pct}`));
  }
  const priceText = game.final_price || game.price;
  if (priceText) {
    const disc = game.discount_pct > 0 ? `-${game.discount_pct}% ` : "";
    wrap.appendChild(el("span", "price-pill", `${disc}${priceText}`));
  }
  if (game.steam_deck === 3) {
    wrap.appendChild(el("span", "deck-pill", "DECK VERIFIED"));
  } else if (game.steam_deck === 2) {
    wrap.appendChild(el("span", "deck-pill", "DECK PLAYABLE"));
  }
  return wrap;
}

function copyAppId(appid, btn) {
  navigator.clipboard.writeText(String(appid)).then(() => {
    showToast(`Copied AppID ${appid}`);
    if (btn) {
      const prev = btn.textContent;
      btn.textContent = "COPIED";
      setTimeout(() => { btn.textContent = prev; }, 1100);
    }
  });
}

function syncUrl() {
  const p = new URLSearchParams();
  if (showcase.active) {
    p.set("tab", "showcase");
    if (showcase.q.trim()) p.set("sq", showcase.q.trim());
    if (showcase.badges.size) p.set("sbadges", [...showcase.badges].join(","));
  } else if (state.activeSection === "ranking") {
    p.set("tab", "ranking");
    if (state.rankMode !== "players") p.set("rmode", state.rankMode);
  } else {
    if (state.savedOnly) p.set("tab", "saved");
    if (state.q) p.set("q", state.q);
    if (state.genres.size) p.set("genres", [...state.genres].join(","));
    if (state.badges.size) p.set("badges", [...state.badges].join(","));
    if (state.size) p.set("size", state.size);
    if (state.sort !== "newest") p.set("sort", state.sort);
    if (state.page > 1) p.set("page", String(state.page));
    if (state.view !== "grid") p.set("view", state.view);
  }
  if (state.adultMode !== "blur") p.set("adult", state.adultMode);
  const qs = p.toString();
  history.replaceState(null, "", qs ? `?${qs}` : "/");
}

function loadStateFromUrl() {
  const p = new URLSearchParams(window.location.search);
  const tab = p.get("tab") || "";
  state.activeSection = tab === "ranking" ? "ranking" : "catalog";
  state.savedOnly = tab === "saved";
  state.startInShowcase = tab === "showcase";
  showcase.q = p.get("sq") || "";
  if (p.get("sbadges")) showcase.badges = new Set(p.get("sbadges").split(",").filter(Boolean));
  state.rankMode = ["players", "downloads", "rising"].includes(p.get("rmode")) ? p.get("rmode") : "players";
  state.q = p.get("q") || "";
  if (p.get("genres")) state.genres = new Set(p.get("genres").split(",").filter(Boolean));
  if (p.get("badges")) state.badges = new Set(p.get("badges").split(",").filter(Boolean));
  state.size = ["xs", "sm", "md", "lg"].includes(p.get("size")) ? p.get("size") : "";
  state.sort = p.get("sort") || "newest";
  state.page = Math.max(1, parseInt(p.get("page") || "1", 10) || 1);
  state.view = p.get("view") === "list" ? "list" : "grid";
  state.adultMode = ["blur", "show", "hide"].includes(p.get("adult")) ? p.get("adult") : "blur";

  document.getElementById("searchInput").value = state.q;
  document.getElementById("sortSelect").value = state.sort;
  document.getElementById("adultModeSelect").value = state.adultMode;
  document.getElementById("searchClearBtn").classList.toggle("visible", state.q.length > 0);
  document.querySelectorAll(".view-btn").forEach((b) => b.classList.toggle("active", b.dataset.view === state.view));
  document.querySelectorAll(".rmode-btn").forEach((b) => b.classList.toggle("active", b.dataset.rmode === state.rankMode));
  document.querySelectorAll(".size-filter-btn").forEach((b) => b.classList.toggle("active", b.dataset.size === state.size));
  if (state.activeSection === "ranking") {
    document.querySelectorAll(".gnav-btn").forEach((b) => b.classList.toggle("active", b.dataset.preset === "ranking"));
  } else if (state.savedOnly) {
    document.querySelectorAll(".gnav-btn").forEach((b) => b.classList.toggle("active", b.dataset.preset === "saved"));
  }
  syncSavedCount();
}

async function fetchMeta() {
  const data = await apiFetchJson("/api/catalog/meta");
  if (!data.ready) {
    setTimeout(fetchMeta, 900);
    return;
  }
  state.meta = data;
  document.getElementById("telemetryPill").textContent = `${data.total.toLocaleString()} TITLES ONLINE`;

  for (const key of ["bypass", "denuvo", "hypervisor", "online", "adult", "new"]) {
    const node = document.getElementById(`count-${key}`);
    if (node) node.textContent = (data.badges[key] || 0).toLocaleString();
  }

  renderGenreSidebar(data.genres || []);
}

function renderGenreSidebar(genres) {
  const coreWrap = document.getElementById("coreGenreList");
  const expWrap = document.getElementById("expandedGenreList");
  const expandBtn = document.getElementById("expandGenresBtn");
  const needle = (state.genreFilterText || "").trim().toLowerCase();
  coreWrap.innerHTML = "";
  expWrap.innerHTML = "";

  let extraCount = 0;
  let visibleExtra = 0;
  for (const g of genres) {
    if (g.group !== "core") extraCount += 1;
    if (needle && !g.name.toLowerCase().includes(needle)) continue;

    const btn = el("button", "genre-filter-btn");
    btn.type = "button";
    btn.dataset.genreId = g.id;
    btn.classList.toggle("active", state.genres.has(g.id));

    btn.appendChild(el("span", "bf-label", g.name));
    btn.appendChild(el("span", "bf-count", g.count.toLocaleString()));
    btn.addEventListener("click", () => {
      if (state.genres.has(g.id)) state.genres.delete(g.id);
      else state.genres.add(g.id);
      state.page = 1;
      syncSidebarActiveStates();
      loadGames();
    });

    if (g.group === "core") {
      coreWrap.appendChild(btn);
    } else {
      visibleExtra += 1;
      expWrap.appendChild(btn);
    }
  }

  // Auto-reveal matching extended genres while user types in "Find a genre..."
  expWrap.classList.toggle("collapsed", !state.genresExpanded && !(needle && visibleExtra > 0));
  expandBtn.style.display = needle ? "none" : "";
  expandBtn.textContent = state.genresExpanded
    ? "− COLLAPSE EXTRA STEAM GENRES"
    : `+ EXPAND ALL STEAM GENRES (+${extraCount})`;
}

function hasAnyFilterActive() {
  return Boolean(
    state.q.trim() || state.genres.size || state.badges.size || state.size || state.savedOnly || state.sort !== "newest"
  );
}

function resetAllFilters({ keepSearch = false } = {}) {
  if (!keepSearch) {
    state.q = "";
    const si = document.getElementById("searchInput");
    const cb = document.getElementById("searchClearBtn");
    if (si) si.value = "";
    if (cb) cb.classList.remove("visible");
  }
  state.genres.clear();
  state.badges.clear();
  state.size = "";
  state.savedOnly = false;
  state.sort = "newest";
  state.page = 1;
  state.genreFilterText = "";
  const gf = document.getElementById("genreQuickFilter");
  if (gf) gf.value = "";
  if (state.meta?.genres) renderGenreSidebar(state.meta.genres);
  const ss = document.getElementById("sortSelect");
  if (ss) ss.value = "newest";
  if (state.activeSection === "ranking") showSection("catalog");
  syncSidebarActiveStates();
  loadGames();
}

function syncNavbarActiveState() {
  let targetPreset = "all";
  if (showcase.active) targetPreset = "showcase";
  else if (state.activeSection === "ranking") targetPreset = "ranking";
  else if (state.savedOnly) targetPreset = "saved";
  else if (!state.genres.size && !state.size && !state.q.trim()) {
    if (state.badges.size === 1) {
      const only = [...state.badges][0];
      if (["new", "online", "bypass", "denuvo", "hypervisor"].includes(only)) targetPreset = only;
    } else if (!state.badges.size && state.sort === "downloads") {
      targetPreset = "popular";
    }
  }
  document.querySelectorAll(".gnav-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.preset === targetPreset);
  });
}

function syncSidebarActiveStates() {
  document.querySelectorAll(".badge-filter-btn").forEach((btn) => {
    btn.classList.toggle("active", state.badges.has(btn.dataset.badge));
  });
  document.querySelectorAll(".genre-filter-btn").forEach((btn) => {
    btn.classList.toggle("active", state.genres.has(btn.dataset.genreId));
  });
  document.querySelectorAll(".qgenre-btn[data-genre]").forEach((btn) => {
    const gid = btn.dataset.genre;
    btn.classList.toggle("active", gid === "" ? state.genres.size === 0 : state.genres.has(gid));
  });
  document.querySelectorAll(".size-filter-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.size === state.size);
  });
  const clearGenresBtn = document.getElementById("clearGenresBtn");
  if (clearGenresBtn) clearGenresBtn.hidden = state.genres.size === 0;

  const topResetBtn = document.getElementById("topResetBtn");
  if (topResetBtn) topResetBtn.hidden = !hasAnyFilterActive();

  const filterTotal = state.badges.size + state.genres.size + (state.size ? 1 : 0);
  const countBadge = document.getElementById("mobileFilterCount");
  if (countBadge) {
    countBadge.hidden = filterTotal === 0;
    countBadge.textContent = String(filterTotal);
  }
  syncNavbarActiveState();
  renderActiveChips();
}

function renderActiveChips() {
  const wrap = document.getElementById("activeChips");
  wrap.innerHTML = "";
  const genreLookup = new Map((state.meta?.genres || []).map((g) => [g.id, g.name]));
  const sizeLabels = { xs: "< 5 GB", sm: "5–25 GB", md: "25–80 GB", lg: "80+ GB" };

  if (state.q.trim()) {
    const chip = el("button", "chip-remove", `Search: "${state.q.trim()}" ×`);
    chip.type = "button";
    chip.onclick = () => clearCatalogSearch();
    wrap.appendChild(chip);
  }

  for (const b of state.badges) {
    const chip = el("button", "chip-remove", `${b.toUpperCase()} ×`);
    chip.type = "button";
    chip.onclick = () => {
      state.badges.delete(b);
      state.page = 1;
      syncSidebarActiveStates();
      loadGames();
    };
    wrap.appendChild(chip);
  }
  if (state.size) {
    const chip = el("button", "chip-remove", `Size: ${sizeLabels[state.size] || state.size} ×`);
    chip.type = "button";
    chip.onclick = () => {
      state.size = "";
      state.page = 1;
      syncSidebarActiveStates();
      loadGames();
    };
    wrap.appendChild(chip);
  }
  for (const gid of state.genres) {
    const chip = el("button", "chip-remove", `${genreLookup.get(gid) || gid} ×`);
    chip.type = "button";
    chip.onclick = () => {
      state.genres.delete(gid);
      state.page = 1;
      syncSidebarActiveStates();
      loadGames();
    };
    wrap.appendChild(chip);
  }
  if (wrap.childElementCount > 1 || hasAnyFilterActive()) {
    const resetChip = el("button", "chip-reset-all", "↺ RESET ALL");
    resetChip.type = "button";
    resetChip.onclick = () => resetAllFilters();
    wrap.appendChild(resetChip);
  }
}

function renderSkeletons() {
  const grid = document.getElementById("catalogGrid");
  grid.className = "catalog-grid view-grid";
  grid.innerHTML = "";
  for (let i = 0; i < 12; i += 1) {
    grid.appendChild(el("div", "skeleton-card"));
  }
}

async function loadGames() {
  syncUrl();
  const savedBanner = document.getElementById("savedBanner");
  if (savedBanner) {
    savedBanner.hidden = !state.savedOnly;
    syncSavedCount();
  }
  if (state.savedOnly && state.savedIds.size === 0) {
    state.lastItems = [];
    document.getElementById("resultsCount").textContent = "0 saved games";
    const grid = document.getElementById("catalogGrid");
    grid.className = `catalog-grid view-${state.view}`;
    grid.innerHTML = '<div class="results-toolbar">Your My List is empty. Click ☆ on any game card or detail view to save it here.</div>';
    document.getElementById("paginationBar").innerHTML = "";
    return;
  }

  renderSkeletons();
  const params = new URLSearchParams({
    q: state.q,
    search_name: String(state.searchName),
    search_appid: String(state.searchAppId),
    genres: [...state.genres].join(","),
    badges: [...state.badges].join(","),
    size: state.size,
    hide_adult: String(state.adultMode === "hide"),
    sort: state.sort,
    page: String(state.page),
    limit: "20",
  });
  if (state.savedOnly) {
    params.set("appids", [...state.savedIds].join(","));
  }

  const data = await apiFetchJson(`/api/games?${params.toString()}`);
  if (!data.ready) {
    document.getElementById("resultsCount").textContent = "Syncing 33,000+ titles from upstream...";
    setTimeout(loadGames, 900);
    return;
  }
  state.lastItems = data.items || [];
  state.page = data.page;

  const start = data.total ? (data.page - 1) * data.limit + 1 : 0;
  const end = Math.min(data.total, data.page * data.limit);
  document.getElementById("resultsCount").textContent =
    `Showing ${start.toLocaleString()}–${end.toLocaleString()} of ${data.total.toLocaleString()} games`;

  renderCatalogItems(state.lastItems);
  renderPagination(data.page, data.total_pages);
}

function renderCatalogItems(items) {
  const grid = document.getElementById("catalogGrid");
  grid.className = `catalog-grid view-${state.view}`;
  grid.innerHTML = "";

  if (!items.length) {
    const empty = el("div", "empty-state-box");
    const msg = state.q.trim()
      ? `No games found matching "${state.q.trim()}".`
      : "No games match your selected filters.";
    empty.appendChild(el("div", "", msg));

    const actions = el("div", "empty-state-actions");
    if (state.q.trim() && (state.badges.size || state.genres.size || state.size || state.savedOnly)) {
      const searchEverywhereBtn = el("button", "cyber-btn cyber-btn-primary", `Search "${state.q.trim()}" in All Titles`);
      searchEverywhereBtn.type = "button";
      searchEverywhereBtn.onclick = () => resetAllFilters({ keepSearch: true });
      actions.appendChild(searchEverywhereBtn);
    }
    const resetBtn = el("button", "cyber-btn cyber-btn-secondary", "↺ Reset All Filters");
    resetBtn.type = "button";
    resetBtn.onclick = () => resetAllFilters();
    actions.appendChild(resetBtn);
    empty.appendChild(actions);
    grid.appendChild(empty);
    return;
  }

  for (const game of items) {
    const isBlurredAdult = state.adultMode === "blur" && game.badges?.adult;
    if (state.view === "list") {
      grid.appendChild(buildListRow(game, isBlurredAdult));
    } else {
      grid.appendChild(buildGridCard(game, isBlurredAdult));
    }
  }
}

function buildGridCard(game, isBlurredAdult) {
  const card = el("article", "game-card" + (isBlurredAdult ? " adult-blurred" : ""));
  card.onclick = () => openDetailModal(game.appid);

  const artWrap = el("div", "card-art-wrap");
  const img = el("img", "card-art");
  img.alt = game.name;
  img.loading = "lazy";
  attachImageWithFallback(img, game, false);
  artWrap.appendChild(img);

  if (isBlurredAdult) {
    artWrap.appendChild(el("div", "adult-veil", "18+ ADULT"));
  }

  const overlay = el("div", "card-top-overlay");
  overlay.appendChild(el("span", "genre-pill", game.genre_name));
  const topRight = el("div", "");
  topRight.style.display = "flex";
  topRight.style.gap = "4px";
  if (game.trailers?.length) topRight.appendChild(el("span", "trailer-chip", "▶ TRAILER"));
  if (game.new) topRight.appendChild(el("span", "cyber-badge badge-new", "NEW"));
  if (topRight.childElementCount) overlay.appendChild(topRight);
  artWrap.appendChild(overlay);

  const body = el("div", "card-body");
  body.appendChild(el("h3", "card-title", game.name));
  body.appendChild(renderBadgeRow(game, false));
  const sig = renderSteamSignals(game);
  if (sig.childElementCount) body.appendChild(sig);
  body.appendChild(
    el("p", "card-desc", game.short_description || `Steam AppID ${game.appid} • ${game.genre_name}`)
  );

  if (game.tags?.length) {
    const tags = el("div", "tags-row");
    game.tags.slice(0, 3).forEach((t) => tags.appendChild(el("span", "tag-chip", t)));
    body.appendChild(tags);
  }

  const footer = el("div", "card-footer");
  footer.appendChild(el("span", "", `${game.size_gb} • ↓ ${game.downloads.toLocaleString()}`));
  const footerActions = el("div", "card-footer-actions");
  const isSaved = state.savedIds.has(String(game.appid));
  const saveBtn = el("button", "save-star-btn" + (isSaved ? " saved" : ""), isSaved ? "★" : "☆");
  saveBtn.type = "button";
  saveBtn.title = "Save to My List";
  saveBtn.onclick = (e) => {
    e.stopPropagation();
    toggleSavedId(game.appid, saveBtn);
  };
  const copyBtn = el("button", "appid-copy-btn", game.appid);
  copyBtn.type = "button";
  copyBtn.title = "Copy AppID";
  copyBtn.onclick = (e) => {
    e.stopPropagation();
    copyAppId(game.appid, copyBtn);
  };
  footerActions.appendChild(saveBtn);
  footerActions.appendChild(copyBtn);
  footer.appendChild(footerActions);
  body.appendChild(footer);

  card.appendChild(artWrap);
  card.appendChild(body);
  return card;
}

function buildListRow(game, isBlurredAdult) {
  const row = el("article", "game-row" + (isBlurredAdult ? " adult-blurred" : ""));
  row.onclick = () => openDetailModal(game.appid);

  const artWrap = el("div", "list-art-wrap");
  const img = el("img", "list-art");
  img.alt = game.name;
  img.loading = "lazy";
  attachImageWithFallback(img, game, true);
  artWrap.appendChild(img);
  if (isBlurredAdult) artWrap.appendChild(el("div", "adult-veil", "18+"));

  const center = el("div", "row-center");
  const titleLine = el("div", "");
  titleLine.style.display = "flex";
  titleLine.style.alignItems = "center";
  titleLine.style.gap = "8px";
  titleLine.style.flexWrap = "wrap";
  titleLine.appendChild(el("h3", "card-title", game.name));
  titleLine.appendChild(el("span", "genre-pill", game.genre_name));
  center.appendChild(titleLine);
  center.appendChild(renderBadgeRow(game, true));
  const sig = renderSteamSignals(game);
  if (sig.childElementCount) center.appendChild(sig);
  center.appendChild(el("p", "card-desc", game.short_description || `Steam AppID ${game.appid}`));
  if (game.tags?.length) {
    const tags = el("div", "tags-row");
    game.tags.slice(0, 5).forEach((t) => tags.appendChild(el("span", "tag-chip", t)));
    center.appendChild(tags);
  }

  const right = el("div", "row-right");
  right.appendChild(el("span", "", game.size_gb));
  right.appendChild(el("span", "", `↓ ${game.downloads.toLocaleString()}`));
  const copyBtn = el("button", "appid-copy-btn", `ID: ${game.appid}`);
  copyBtn.type = "button";
  copyBtn.onclick = (e) => {
    e.stopPropagation();
    copyAppId(game.appid, copyBtn);
  };
  right.appendChild(copyBtn);

  row.appendChild(artWrap);
  row.appendChild(center);
  row.appendChild(right);
  return row;
}

function renderPagination(page, totalPages) {
  const bar = document.getElementById("paginationBar");
  bar.innerHTML = "";
  if (totalPages <= 1) return;

  const go = (p) => {
    state.page = p;
    loadGames();
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const addBtn = (label, target, disabled = false, active = false) => {
    const b = el("button", "page-btn" + (active ? " active" : ""), label);
    b.type = "button";
    b.disabled = disabled;
    b.onclick = () => go(target);
    bar.appendChild(b);
  };

  addBtn("FIRST", 1, page === 1);
  addBtn("PREV", page - 1, page === 1);

  let start = Math.max(1, page - 2);
  let end = Math.min(totalPages, start + 4);
  if (end - start < 4) start = Math.max(1, end - 4);
  for (let p = start; p <= end; p += 1) {
    addBtn(String(p), p, false, p === page);
  }

  addBtn("NEXT", page + 1, page === totalPages);
  addBtn("LAST", totalPages, page === totalPages);

  const jump = el("input", "page-jump");
  jump.type = "number";
  jump.min = "1";
  jump.max = String(totalPages);
  jump.placeholder = `${page}/${totalPages}`;
  jump.onkeydown = (e) => {
    if (e.key === "Enter") {
      const val = parseInt(jump.value, 10);
      if (val >= 1 && val <= totalPages) go(val);
    }
  };
  bar.appendChild(jump);
}

async function openDetailModal(appid) {
  if (showcase.active) {
    showcase.pausedByModal = showcase.playing;
    if (showcase.playing) pauseShowcasePlayback(false);
  }
  const modal = document.getElementById("detailModal");
  const body = document.getElementById("modalBody");
  modal.classList.add("open");
  modal.setAttribute("aria-hidden", "false");
  body.innerHTML = '<div class="hero-skeleton">LOADING STEAM STORE INTEL...</div>';

  let game;
  try {
    game = await apiFetchJson(`/api/games/${encodeURIComponent(appid)}`);
  } catch {
    body.innerHTML = '<div class="hero-skeleton">Failed to load title details.</div>';
    return;
  }
  const details = game.details || {};
  const forceShowcaseAdultBlur = showcase.active && Boolean(game.badges?.adult);
  body.innerHTML = "";

  // Banner
  const banner = el("div", "modal-hero-banner" + (forceShowcaseAdultBlur ? " showcase-adult-blurred" : ""));
  const bannerImg = el("img");
  bannerImg.alt = game.name;
  bannerImg.src = game.hero_url || details.background || game.header_url || FALLBACK_SVG;
  banner.appendChild(bannerImg);
  if (forceShowcaseAdultBlur) {
    banner.appendChild(el("div", "showcase-adult-veil", "18+ ADULT BLURRED IN SHOWCASE"));
  }

  const heroOverlay = el("div", "modal-hero-content");
  const titleEl = el("h2", "", details.name || game.name);
  titleEl.id = "modalTitle";
  heroOverlay.appendChild(titleEl);
  heroOverlay.appendChild(renderBadgeRow(game, true));
  banner.appendChild(heroOverlay);
  body.appendChild(banner);

  // Content grid
  const grid = el("div", "modal-grid");
  const leftCol = el("div");

  const shots = details.screenshots?.length
    ? details.screenshots.map((s) => ({ type: "image", thumb: s.thumb || s.full, full: s.full }))
    : (game.screenshots || []).map((u) => ({ type: "image", thumb: u, full: u }));

  // Merge Steam HLS trailers (appdetails movies + GetItems trailers)
  const movies = [];
  const seenTrailers = new Set();
  const microFallback = game.trailers?.[0]?.microtrailer_mp4 || game.trailers?.[0]?.microtrailer_webm || "";
  for (const m of details.movies || []) {
    if (!m.hls_url || seenTrailers.has(m.name)) continue;
    seenTrailers.add(m.name);
    movies.push({
      type: "video",
      name: m.name || "Trailer",
      thumb: m.thumbnail || game.header_url || FALLBACK_SVG,
      hls_url: m.hls_url,
      microtrailer_mp4: microFallback,
    });
  }
  for (const t of game.trailers || []) {
    const key = t.name || t.hls_url || t.microtrailer_mp4;
    if (!key || seenTrailers.has(t.name)) continue;
    seenTrailers.add(t.name);
    movies.push({
      type: "video",
      name: t.name || "Trailer",
      thumb: t.thumbnail || game.header_url || FALLBACK_SVG,
      hls_url: t.hls_url || "",
      microtrailer_mp4: t.microtrailer_mp4 || "",
      microtrailer_webm: t.microtrailer_webm || "",
    });
  }

  const mediaItems = [...movies, ...shots];
  if (mediaItems.length) {
    const stageBox = el("div", "");
    leftCol.appendChild(stageBox);

    const strip = el("div", "modal-shot-strip");
    const renderStageMedia = (idx) => {
      destroyActiveHls();
      stageBox.innerHTML = "";
      const item = mediaItems[idx];
      strip.querySelectorAll(".modal-shot-thumb-wrap").forEach((n, i) => {
        n.classList.toggle("active", i === idx);
      });

      if (item.type === "video") {
        const vWrap = el("div", "modal-video-wrap" + (forceShowcaseAdultBlur ? " showcase-adult-blurred" : ""));
        const video = el("video", "modal-video");
        video.controls = !forceShowcaseAdultBlur;
        video.playsInline = true;
        video.preload = "metadata";
        video.poster = item.thumb;
        vWrap.appendChild(video);
        if (forceShowcaseAdultBlur) {
          vWrap.appendChild(el("div", "showcase-adult-veil", "18+ ADULT BLURRED"));
        }
        stageBox.appendChild(vWrap);

        const cap = el("div", "trailer-caption-bar");
        cap.appendChild(el("span", "", `▶ ${item.name}`));
        cap.appendChild(el("span", "", item.hls_url ? "STEAM HLS STREAM" : "PREVIEW CLIP"));
        stageBox.appendChild(cap);

        if (!forceShowcaseAdultBlur) attachVideoStream(video, item, idx > 0);
      } else {
        const shotWrap = el("div", forceShowcaseAdultBlur ? "showcase-adult-blurred" : "");
        shotWrap.style.position = "relative";
        const mainShot = el("img", "modal-shot-main");
        mainShot.src = item.full;
        mainShot.alt = `${game.name} screenshot`;
        shotWrap.appendChild(mainShot);
        if (forceShowcaseAdultBlur) {
          shotWrap.appendChild(el("div", "showcase-adult-veil", "18+ ADULT BLURRED"));
        }
        stageBox.appendChild(shotWrap);
      }
    };

    mediaItems.forEach((m, idx) => {
      const wrap = el(
        "div",
        "modal-shot-thumb-wrap" + (idx === 0 ? " active" : "") + (forceShowcaseAdultBlur ? " showcase-adult-blurred" : "")
      );
      const th = el("img", "modal-shot-thumb");
      th.src = m.thumb;
      th.alt = m.type === "video" ? `Trailer: ${m.name}` : `Screenshot ${idx + 1}`;
      wrap.appendChild(th);
      if (m.type === "video") {
        wrap.appendChild(el("div", "thumb-play-badge", "▶"));
      }
      wrap.onclick = () => renderStageMedia(idx);
      strip.appendChild(wrap);
    });

    leftCol.appendChild(strip);
    renderStageMedia(0);
  }

  leftCol.appendChild(el("div", "modal-section-title", "ABOUT THIS GAME (STEAM)"));
  const aboutBox = el("div", "steam-rich-html");
  if (details.about_html) {
    aboutBox.innerHTML = details.about_html;
  } else {
    aboutBox.textContent = game.short_description || "No Steam Store description available for this entry.";
  }
  leftCol.appendChild(aboutBox);

  if (details.pc_minimum || details.pc_recommended) {
    leftCol.appendChild(el("div", "modal-section-title", "SYSTEM REQUIREMENTS"));
    if (details.pc_minimum) {
      const minEl = el("div", "steam-rich-html");
      minEl.innerHTML = details.pc_minimum;
      leftCol.appendChild(minEl);
    }
    if (details.pc_recommended) {
      const recEl = el("div", "steam-rich-html");
      recEl.style.marginTop = "10px";
      recEl.innerHTML = details.pc_recommended;
      leftCol.appendChild(recEl);
    }
  }

  // Right Steam-style metadata sidebar
  const rightCol = el("div");
  const sideCard = el("div", "modal-sidebar-card");
  const sideHeaderWrap = el("div", forceShowcaseAdultBlur ? "showcase-adult-blurred" : "");
  sideHeaderWrap.style.position = "relative";
  sideHeaderWrap.style.overflow = "hidden";
  const headerImg = el("img", "modal-header-img");
  headerImg.alt = game.name;
  attachImageWithFallback(headerImg, { ...game, header_url: details.header_image || game.header_url }, true);
  sideHeaderWrap.appendChild(headerImg);
  if (forceShowcaseAdultBlur) {
    sideHeaderWrap.appendChild(el("div", "showcase-adult-veil compact", "18+"));
  }
  sideCard.appendChild(sideHeaderWrap);

  sideCard.appendChild(
    el("p", "card-desc", details.short_description || game.short_description || "No summary available.")
  );

  const steamGenres = details.genres?.length ? details.genres : [game.genre_name];
  const genreTags = el("div", "tags-row");
  steamGenres.forEach((gn) => genreTags.appendChild(el("span", "genre-pill", gn)));
  (game.tags || []).forEach((tg) => genreTags.appendChild(el("span", "tag-chip", tg)));
  sideCard.appendChild(genreTags);

  const modalSig = renderSteamSignals(game);
  if (modalSig.childElementCount) sideCard.appendChild(modalSig);

  if (details.categories?.length) {
    const catsWrap = el("div", "tags-row");
    details.categories.slice(0, 6).forEach((ct) => catsWrap.appendChild(el("span", "tag-chip", ct)));
    sideCard.appendChild(catsWrap);
  }

  const kvRows = [
    ["AppID", game.appid],
    ["Lua Manifest", game.st_file],
    ["Package Size", game.size_gb],
    ["Downloads", game.downloads.toLocaleString()],
    ["Added On", game.added_on || "—"],
    ["Release Date", details.release_date || "—"],
    ["Platforms", (game.platforms || []).join(" / ") || "WIN"],
    ["Developer", (details.developers || game.developers || []).join(", ") || "—"],
    ["Publisher", (details.publishers || game.publishers || []).join(", ") || "—"],
  ];
  if (details.metacritic) kvRows.push(["Metacritic", String(details.metacritic)]);

  for (const [k, v] of kvRows) {
    const row = el("div", "meta-kv");
    row.appendChild(el("span", "meta-k", k));
    row.appendChild(el("span", "meta-v", v));
    sideCard.appendChild(row);
  }

  const copyBtn = el("button", "cyber-btn cyber-btn-primary", `COPY APPID (${game.appid})`);
  copyBtn.type = "button";
  copyBtn.onclick = () => copyAppId(game.appid, copyBtn);
  sideCard.appendChild(copyBtn);

  const isSavedModal = state.savedIds.has(String(game.appid));
  const saveModalBtn = el(
    "button",
    "cyber-btn cyber-btn-secondary" + (isSavedModal ? " saved" : ""),
    isSavedModal ? "★ SAVED IN MY LIST" : "☆ SAVE TO MY LIST"
  );
  saveModalBtn.type = "button";
  saveModalBtn.dataset.fullLabel = "1";
  saveModalBtn.onclick = () => toggleSavedId(game.appid, saveModalBtn);
  sideCard.appendChild(saveModalBtn);

  const steamLink = el("a", "cyber-btn cyber-btn-secondary", "OPEN ON STEAM STORE ↗");
  steamLink.href = `https://store.steampowered.com/app/${encodeURIComponent(game.appid)}/`;
  steamLink.target = "_blank";
  steamLink.rel = "noopener noreferrer";
  sideCard.appendChild(steamLink);

  rightCol.appendChild(sideCard);
  grid.appendChild(leftCol);
  grid.appendChild(rightCol);
  body.appendChild(grid);

  if (game.related?.length) {
    const relSec = el("div", "modal-related-section");
    relSec.appendChild(el("div", "modal-section-title", `MORE LIKE THIS (${game.genre_name})`));
    const relGrid = el("div", "modal-related-grid");
    for (const rel of game.related) {
      const relAdultBlur = showcase.active && Boolean(rel.badges?.adult);
      const rc = el("div", "related-card" + (relAdultBlur ? " showcase-adult-blurred" : ""));
      rc.style.position = "relative";
      const rImg = el("img");
      rImg.alt = rel.name;
      rImg.loading = "lazy";
      attachImageWithFallback(rImg, rel, true);
      rc.appendChild(rImg);
      if (relAdultBlur) rc.appendChild(el("div", "showcase-adult-veil compact", "18+"));
      rc.appendChild(el("div", "related-card-info", rel.name));
      rc.onclick = () => openDetailModal(rel.appid);
      relGrid.appendChild(rc);
    }
    relSec.appendChild(relGrid);
    body.appendChild(relSec);
  }
}

function closeDetailModal() {
  destroyActiveHls();
  const modal = document.getElementById("detailModal");
  modal.querySelectorAll("video").forEach((v) => {
    v.pause();
    v.removeAttribute("src");
  });
  modal.classList.remove("open");
  modal.setAttribute("aria-hidden", "true");
  if (showcase.active && showcase.pausedByModal) {
    showcase.pausedByModal = false;
    resumeShowcasePlayback();
  }
}

function showSection(section) {
  state.activeSection = section;
  const cat = document.querySelector(".catalog-layout");
  const rankSec = document.getElementById("rankingSection");
  const isRank = section === "ranking";
  if (cat) cat.style.display = isRank ? "none" : "";
  if (rankSec) rankSec.hidden = !isRank;
  if (isRank) {
    loadRanking(true);
    startRankingPolling();
  } else {
    stopRankingPolling();
  }
}

function stopRankingPolling() {
  clearInterval(state.rankPollTimer);
  clearInterval(state.rankTickTimer);
  state.rankPollTimer = null;
  state.rankTickTimer = null;
}

function startRankingPolling() {
  stopRankingPolling();
  state.rankCountdown = 20;
  const label = document.getElementById("rankingSyncText");
  state.rankTickTimer = setInterval(() => {
    state.rankCountdown -= 1;
    if (state.rankCountdown <= 0) state.rankCountdown = 20;
    if (label) label.textContent = `LIVE • ${state.rankCountdown}s`;
  }, 1000);
  state.rankPollTimer = setInterval(() => {
    state.rankCountdown = 20;
    loadRanking(false);
  }, 20000);
}

async function loadRanking(showSkeleton = false) {
  syncUrl();
  const board = document.getElementById("rankingBoard");
  if (showSkeleton && !board.childElementCount) {
    board.innerHTML = '<div class="hero-skeleton">SYNCING LIVE TOP 30 LEADERBOARD...</div>';
  }
  const params = new URLSearchParams({
    mode: state.rankMode,
    hide_adult: String(state.adultMode === "hide"),
  });
  const data = await apiFetchJson(`/api/ranking?${params.toString()}`);
  if (!data.ready) {
    setTimeout(() => loadRanking(showSkeleton), 900);
    return;
  }
  renderRankingRows(data.items || [], data.mode);
}

function renderRankingRows(items, mode) {
  const board = document.getElementById("rankingBoard");
  const prevTops = new Map();
  board.querySelectorAll(".rank-row[data-appid]").forEach((row) => {
    prevTops.set(row.dataset.appid, row.getBoundingClientRect().top);
  });

  board.innerHTML = "";
  const isPlayersMode = mode === "players";

  for (const item of items) {
    const isBlurredAdult = state.adultMode === "blur" && item.badges?.adult;
    const topCls = item.rank <= 3 ? ` rank-top-${item.rank}` : "";
    const row = el("article", `rank-row${topCls}${isBlurredAdult ? " adult-blurred" : ""}`);
    row.dataset.appid = item.appid;
    row.onclick = () => openDetailModal(item.appid);

    const posCol = el("div", "rank-pos-col");
    posCol.appendChild(el("span", "rank-num", `#${item.rank}`));
    if (item.is_new_rank) {
      posCol.appendChild(el("span", "rank-move new-entry", "★ NEW"));
    } else if (item.rank_delta > 0) {
      posCol.appendChild(el("span", "rank-move up", `▲ +${item.rank_delta}`));
    } else if (item.rank_delta < 0) {
      posCol.appendChild(el("span", "rank-move down", `▼ ${item.rank_delta}`));
    } else {
      posCol.appendChild(el("span", "rank-move flat", "•"));
    }

    const artWrap = el("div", "rank-art-wrap");
    const img = el("img", "rank-art");
    img.alt = item.name;
    img.loading = "lazy";
    attachImageWithFallback(img, item, true);
    artWrap.appendChild(img);
    if (isBlurredAdult) artWrap.appendChild(el("div", "adult-veil", "18+"));

    const infoCol = el("div", "rank-info-col");
    const titleLine = el("div", "");
    titleLine.style.display = "flex";
    titleLine.style.alignItems = "center";
    titleLine.style.gap = "8px";
    titleLine.style.flexWrap = "wrap";
    titleLine.appendChild(el("h3", "card-title", item.name));
    titleLine.appendChild(el("span", "genre-pill", item.genre_name));
    if (item.trailers?.length) titleLine.appendChild(el("span", "trailer-chip", "▶ TRAILER"));
    infoCol.appendChild(titleLine);
    infoCol.appendChild(renderBadgeRow(item, true));
    infoCol.appendChild(el("p", "card-desc", item.short_description || `Steam AppID ${item.appid}`));

    const statsCol = el("div", "rank-stats-col");
    const primaryLabel = isPlayersMode
      ? `${(item.current_players || 0).toLocaleString()} PLAYING`
      : `${(item.downloads || 0).toLocaleString()} DL`;
    statsCol.appendChild(el("div", "rank-primary-stat", primaryLabel));

    if (item.metric_delta) {
      const sign = item.metric_delta > 0 ? "+" : "";
      const cls = item.metric_delta > 0 ? "pos" : "neg";
      const unit = isPlayersMode ? "players" : "dl";
      statsCol.appendChild(el("span", `rank-delta-pill ${cls}`, `${sign}${item.metric_delta.toLocaleString()} ${unit}`));
    }

    const secondaryLabel = isPlayersMode
      ? `${(item.downloads || 0).toLocaleString()} DL • ${item.size_gb}`
      : `${(item.current_players || 0).toLocaleString()} playing • ${item.size_gb}`;
    statsCol.appendChild(el("div", "rank-secondary-stat", secondaryLabel));

    row.appendChild(posCol);
    row.appendChild(artWrap);
    row.appendChild(infoCol);
    row.appendChild(statsCol);
    board.appendChild(row);
  }

  // FLIP smooth vertical glide animation for rows changing positions
  if (prevTops.size) {
    board.querySelectorAll(".rank-row[data-appid]").forEach((row) => {
      const oldTop = prevTops.get(row.dataset.appid);
      if (oldTop === undefined) {
        row.classList.add("row-entered");
        return;
      }
      const dy = oldTop - row.getBoundingClientRect().top;
      if (Math.abs(dy) > 2) {
        row.style.transition = "none";
        row.style.transform = `translateY(${dy}px)`;
        row.getBoundingClientRect();
        row.style.transition = "transform 0.58s cubic-bezier(0.22, 1, 0.36, 1)";
        row.style.transform = "translateY(0)";
        row.classList.add(dy > 0 ? "row-moved-up" : "row-moved-down");
        setTimeout(() => {
          row.style.transition = "";
          row.style.transform = "";
          row.classList.remove("row-moved-up", "row-moved-down");
        }, 1800);
      }
    });
  }
}

function clearCatalogSearch() {
  clearTimeout(catalogSearchDebounce);
  const searchInput = document.getElementById("searchInput");
  const clearBtn = document.getElementById("searchClearBtn");
  state.q = "";
  if (searchInput) searchInput.value = "";
  if (clearBtn) clearBtn.classList.remove("visible");
  state.page = 1;
  syncSidebarActiveStates();
  loadGames();
}

function isEditableTarget(target) {
  const tag = target?.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || Boolean(target?.isContentEditable);
}

function isClearSearchHotkey(e) {
  const key = (e.key || "").toLowerCase();
  if (e.altKey && !e.ctrlKey && !e.metaKey && key === "x") return true;
  if (e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && key === "x") return true;
  if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && e.key === "Delete" && !isEditableTarget(e.target)) {
    return true;
  }
  return false;
}

function wireEvents() {
  const searchInput = document.getElementById("searchInput");
  const clearBtn = document.getElementById("searchClearBtn");

  searchInput.addEventListener("input", () => {
    state.q = searchInput.value;
    clearBtn.classList.toggle("visible", state.q.length > 0);
    clearTimeout(catalogSearchDebounce);
    catalogSearchDebounce = setTimeout(() => {
      if (state.activeSection === "ranking") showSection("catalog");
      state.page = 1;
      syncSidebarActiveStates();
      loadGames();
    }, 240);
  });

  searchInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      clearTimeout(catalogSearchDebounce);
      if (state.activeSection === "ranking") showSection("catalog");
      state.page = 1;
      syncSidebarActiveStates();
      loadGames();
    }
  });

  clearBtn.addEventListener("click", () => clearCatalogSearch());

  const pillName = document.getElementById("pillSearchName");
  const pillAppId = document.getElementById("pillSearchAppId");
  const updateSearchPills = (toggledName) => {
    if (toggledName) state.searchName = !state.searchName;
    else state.searchAppId = !state.searchAppId;
    if (!state.searchName && !state.searchAppId) state.searchName = true;
    pillName.classList.toggle("active", state.searchName);
    pillAppId.classList.toggle("active", state.searchAppId);
    if (state.q.trim()) {
      state.page = 1;
      loadGames();
    }
  };
  pillName.addEventListener("click", () => updateSearchPills(true));
  pillAppId.addEventListener("click", () => updateSearchPills(false));

  const topReset = document.getElementById("topResetBtn");
  if (topReset) topReset.addEventListener("click", () => resetAllFilters());

  // Badge filters
  document.querySelectorAll(".badge-filter-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.badge;
      if (state.badges.has(key)) state.badges.delete(key);
      else state.badges.add(key);
      state.page = 1;
      syncSidebarActiveStates();
      loadGames();
    });
  });

  // Expand Steam genres
  document.getElementById("expandGenresBtn").addEventListener("click", () => {
    state.genresExpanded = !state.genresExpanded;
    document.getElementById("expandedGenreList").classList.toggle("collapsed", !state.genresExpanded);
    if (state.meta?.genres) renderGenreSidebar(state.meta.genres);
  });

  // Sidebar genre instant filter + quick clear
  const genreQuickFilter = document.getElementById("genreQuickFilter");
  if (genreQuickFilter) {
    genreQuickFilter.addEventListener("input", () => {
      state.genreFilterText = genreQuickFilter.value;
      if (state.meta?.genres) renderGenreSidebar(state.meta.genres);
    });
  }
  const clearGenresBtn = document.getElementById("clearGenresBtn");
  if (clearGenresBtn) {
    clearGenresBtn.addEventListener("click", () => {
      state.genres.clear();
      state.page = 1;
      syncSidebarActiveStates();
      loadGames();
    });
  }

  // Quick genres subnav (synchronized multi-select + "All Genres" clear)
  document.querySelectorAll(".qgenre-btn[data-genre]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (state.activeSection === "ranking") showSection("catalog");
      state.savedOnly = false;
      const gid = btn.dataset.genre;
      if (gid === "") {
        state.genres.clear();
      } else if (state.genres.has(gid)) {
        state.genres.delete(gid);
      } else {
        state.genres.add(gid);
      }
      state.page = 1;
      syncSidebarActiveStates();
      loadGames();
    });
  });

  // Random pick button
  const randomBtn = document.getElementById("randomPickBtn");
  if (randomBtn) {
    randomBtn.addEventListener("click", async () => {
      const params = new URLSearchParams({
        genres: [...state.genres].join(","),
        badges: [...state.badges].join(","),
        size: state.size,
        hide_adult: String(state.adultMode === "hide"),
      });
      try {
        const pick = await apiFetchJson(`/api/random?${params.toString()}`);
        if (pick?.appid) openDetailModal(pick.appid);
      } catch {
        showToast("No matching title available");
      }
    });
  }

  // Size filters
  document.querySelectorAll(".size-filter-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.size = btn.dataset.size;
      state.page = 1;
      syncSidebarActiveStates();
      loadGames();
    });
  });

  // Global header presets
  document.querySelectorAll(".gnav-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const preset = btn.dataset.preset;
      if (preset === "showcase") {
        enterShowcaseMode("");
        return;
      }
      if (showcase.active) exitShowcaseMode({ skipLoad: true });
      document.querySelectorAll(".gnav-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      if (preset === "ranking") {
        state.savedOnly = false;
        showSection("ranking");
        return;
      }
      showSection("catalog");
      state.savedOnly = preset === "saved";
      state.badges.clear();
      state.genres.clear();
      state.size = "";
      state.sort = "newest";
      if (preset === "new") state.badges.add("new");
      else if (preset === "popular") state.sort = "downloads";
      else if (preset === "online") state.badges.add("online");
      else if (preset === "bypass") state.badges.add("bypass");
      else if (preset === "denuvo") state.badges.add("denuvo");
      else if (preset === "hypervisor") state.badges.add("hypervisor");
      document.getElementById("sortSelect").value = state.sort;
      state.page = 1;
      syncSidebarActiveStates();
      loadGames();
    });
  });

  // Saved list actions
  const copyAllSaved = document.getElementById("copyAllSavedBtn");
  if (copyAllSaved) {
    copyAllSaved.addEventListener("click", () => {
      if (!state.savedIds.size) return;
      const text = [...state.savedIds].join(", ");
      navigator.clipboard.writeText(text).then(() => showToast(`Copied ${state.savedIds.size} AppIDs`));
    });
  }
  const clearSavedBtn = document.getElementById("clearSavedBtn");
  if (clearSavedBtn) {
    clearSavedBtn.addEventListener("click", () => {
      state.savedIds.clear();
      localStorage.removeItem(SAVED_STORAGE_KEY);
      syncSavedCount();
      if (state.savedOnly) loadGames();
      else renderCatalogItems(state.lastItems);
    });
  }

  // Ranking mode tabs & manual refresh
  document.querySelectorAll(".rmode-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.rankMode = btn.dataset.rmode;
      document.querySelectorAll(".rmode-btn").forEach((b) => b.classList.toggle("active", b === btn));
      state.rankCountdown = 20;
      loadRanking(true);
    });
  });
  document.getElementById("rankingRefreshBtn").addEventListener("click", () => {
    state.rankCountdown = 20;
    loadRanking(false);
  });

  document.getElementById("clearAllFilters").addEventListener("click", () => resetAllFilters());

  document.getElementById("sortSelect").addEventListener("change", (e) => {
    state.sort = e.target.value;
    state.page = 1;
    syncSidebarActiveStates();
    loadGames();
  });

  document.getElementById("adultModeSelect").addEventListener("change", (e) => {
    const prev = state.adultMode;
    state.adultMode = e.target.value;
    if (state.activeSection === "ranking") {
      loadRanking(false);
      return;
    }
    if (prev === "hide" || state.adultMode === "hide") {
      state.page = 1;
      loadGames();
    } else {
      syncUrl();
      renderCatalogItems(state.lastItems);
    }
  });

  document.querySelectorAll(".view-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.view = btn.dataset.view;
      document.querySelectorAll(".view-btn").forEach((b) => b.classList.toggle("active", b === btn));
      syncUrl();
      renderCatalogItems(state.lastItems);
    });
  });

  // Back to top button
  const btt = document.getElementById("backToTopBtn");
  if (btt) {
    window.addEventListener("scroll", () => { btt.hidden = window.scrollY < 420; }, { passive: true });
    btt.addEventListener("click", () => window.scrollTo({ top: 0, behavior: "smooth" }));
  }

  // Mobile sidebar drawer
  const sidebar = document.getElementById("filterSidebar");
  const backdrop = document.getElementById("sidebarBackdrop");
  const openDrawer = () => {
    sidebar.classList.add("open");
    backdrop.classList.add("open");
  };
  const closeDrawer = () => {
    sidebar.classList.remove("open");
    backdrop.classList.remove("open");
  };
  document.getElementById("mobileFilterBtn").addEventListener("click", openDrawer);
  const toolbarFilterBtn = document.getElementById("mobileToolbarFilterBtn");
  if (toolbarFilterBtn) toolbarFilterBtn.addEventListener("click", openDrawer);
  const doneBtn = document.getElementById("sidebarDoneBtn");
  if (doneBtn) doneBtn.addEventListener("click", closeDrawer);
  backdrop.addEventListener("click", closeDrawer);

  // Modal close
  document.getElementById("modalCloseBtn").addEventListener("click", closeDetailModal);
  document.getElementById("detailModal").addEventListener("click", (e) => {
    if (e.target.id === "detailModal") closeDetailModal();
  });

  wireShowcaseEvents();

  document.addEventListener("keydown", (e) => {
    const modalOpen = document.getElementById("detailModal").classList.contains("open");
    if (modalOpen) {
      if (e.key === "Escape") closeDetailModal();
      return;
    }

    if (!showcase.active) {
      if (e.key === "Escape" && sidebar.classList.contains("open")) {
        closeDrawer();
        return;
      }
      const catalogHasQuery = Boolean(state.q.trim() || searchInput?.value.trim());
      if ((e.key === "Escape" || isClearSearchHotkey(e)) && catalogHasQuery) {
        e.preventDefault();
        clearCatalogSearch();
        showToast("Search cleared");
        return;
      }
      if (e.key === "Escape") closeDetailModal();
      return;
    }

    const searchPop = document.getElementById("showcaseSearchPop");
    const showcaseInput = document.getElementById("showcaseSearchInput");
    const isTypingInSearch = document.activeElement === showcaseInput;
    const showcaseHasQuery = Boolean(showcase.q.trim() || showcaseInput?.value.trim());

    if (isClearSearchHotkey(e)) {
      if (showcaseHasQuery) {
        e.preventDefault();
        clearShowcaseSearch();
        showToast("Search cleared");
      } else if (e.altKey || e.ctrlKey) {
        e.preventDefault();
      }
      return;
    }

    if (e.key === "Escape") {
      e.preventDefault();
      if (searchPop && !searchPop.hidden && !showcaseHasQuery) {
        hideShowcaseSearchPop();
      } else if (showcaseHasQuery) {
        clearShowcaseSearch();
        showToast("Search cleared");
      } else {
        exitShowcaseMode();
      }
      return;
    }

    if (isTypingInSearch) {
      if (e.key === "Enter") {
        e.preventDefault();
        clearTimeout(showcase.searchDebounce);
        restartShowcaseStream(showcaseInput.value);
        scheduleSearchPopCollapse(400);
      } else {
        scheduleSearchPopCollapse(3200);
      }
      return;
    }

    if (e.key === " " && !["SELECT", "BUTTON", "INPUT", "TEXTAREA"].includes(document.activeElement?.tagName)) {
      e.preventDefault();
      toggleShowcasePlayPause();
      return;
    }

    // Any printable keyboard key opens floating Showcase Auto-Search & continues showcasing results
    if (
      e.key.length === 1 &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      e.key !== " " &&
      showcaseInput
    ) {
      e.preventDefault();
      openShowcaseSearchPop();
      showcaseInput.value = `${showcaseInput.value}${e.key}`;
      handleShowcaseSearchInput();
    }
  });
}

/* ===========================
   SHOWCASE INFINITE COLLAGE ENGINE
   =========================== */

function stopShowcaseAutoScroll() {
  if (showcase.rafId !== null) {
    cancelAnimationFrame(showcase.rafId);
    showcase.rafId = null;
  }
  showcase.lastFrameTs = 0;
}

function startShowcaseAutoScroll() {
  stopShowcaseAutoScroll();
  if (!showcase.active || !showcase.playing) return;
  const stage = document.getElementById("showcaseStage");
  if (stage) showcase.scrollY = stage.scrollTop;
  showcase.rafId = requestAnimationFrame(runShowcaseAutoScroll);
}

function runShowcaseAutoScroll(ts) {
  if (!showcase.active || !showcase.playing) {
    showcase.rafId = null;
    return;
  }
  const dt = showcase.lastFrameTs ? Math.min(0.05, (ts - showcase.lastFrameTs) / 1000) : 0;
  showcase.lastFrameTs = ts;

  const stage = document.getElementById("showcaseStage");
  if (stage) {
    maybeLoadMoreShowcaseGames(stage);
    const maxScroll = Math.max(0, stage.scrollHeight - stage.clientHeight);
    if (maxScroll > 1) {
      if (ts < showcase.userScrollPauseUntil) {
        showcase.scrollY = stage.scrollTop;
      } else {
        if (Math.abs(stage.scrollTop - showcase.scrollY) > 4) {
          showcase.scrollY = stage.scrollTop;
        }
        if (showcase.scrollY >= maxScroll - 1) {
          if (showcase.loadingMore || hasMoreShowcasePages()) {
            maybeLoadMoreShowcaseGames(stage);
          } else {
            if (!showcase.bottomPauseUntil) {
              showcase.bottomPauseUntil = ts + 1500;
            } else if (ts >= showcase.bottomPauseUntil) {
              showcase.bottomPauseUntil = 0;
              showcase.scrollY = 0;
              stage.scrollTop = 0;
            }
          }
        } else {
          showcase.bottomPauseUntil = 0;
          showcase.scrollY = Math.min(maxScroll, showcase.scrollY + showcase.scrollSpeedPx * dt);
          stage.scrollTop = showcase.scrollY;
        }
      }
    }

    if (showcase.loadedItems.length && ts - showcase.ambientSampleAt > 4000) {
      const ratio = stage.scrollHeight > 0 ? (stage.scrollTop + stage.clientHeight * 0.4) / stage.scrollHeight : 0;
      const idx = Math.max(0, Math.min(showcase.loadedItems.length - 1, Math.floor(ratio * showcase.loadedItems.length)));
      setShowcaseAmbientGame(showcase.loadedItems[idx]);
      showcase.ambientSampleAt = ts;
    }
  }

  showcase.rafId = requestAnimationFrame(runShowcaseAutoScroll);
}

function openShowcaseSearchPop() {
  const pop = document.getElementById("showcaseSearchPop");
  const input = document.getElementById("showcaseSearchInput");
  if (pop) pop.hidden = false;
  if (input) input.focus();
  scheduleSearchPopCollapse(3500);
}

function hideShowcaseSearchPop() {
  clearTimeout(showcase.searchCollapseTimer);
  const pop = document.getElementById("showcaseSearchPop");
  const input = document.getElementById("showcaseSearchInput");
  if (input) input.blur();
  if (pop) pop.hidden = true;
}

function scheduleSearchPopCollapse(delayMs = 3000) {
  clearTimeout(showcase.searchCollapseTimer);
  showcase.searchCollapseTimer = setTimeout(() => {
    const input = document.getElementById("showcaseSearchInput");
    if (showcase.active && document.activeElement !== input) {
      hideShowcaseSearchPop();
    } else if (showcase.active) {
      // Collapse once user finishes typing even if focus remains
      if (input) input.blur();
      const pop = document.getElementById("showcaseSearchPop");
      if (pop) pop.hidden = true;
    }
  }, delayMs);
}

function updateShowcasePlayPauseUi() {
  const btn = document.getElementById("showcasePlayPauseBtn");
  if (!btn) return;
  btn.textContent = showcase.playing ? "⏸" : "▶";
  btn.classList.toggle("active", showcase.playing);
}

function setShowcaseAmbientGame(game) {
  const wrap = document.getElementById("showcaseAmbientBg");
  const img = document.getElementById("showcaseAmbientImg");
  if (!wrap || !img || !game) return;
  const isAdult = Boolean(game.badges?.adult);
  wrap.classList.toggle("is-adult", isAdult);
  img.src = game.hero_url || game.header_url || game.cover_url || FALLBACK_SVG;
}

function pauseShowcasePlayback(updateButton = true) {
  showcase.playing = false;
  stopShowcaseAutoScroll();
  if (updateButton) updateShowcasePlayPauseUi();
}

function resumeShowcasePlayback() {
  if (!showcase.active) return;
  showcase.playing = true;
  showcase.bottomPauseUntil = 0;
  updateShowcasePlayPauseUi();
  startShowcaseAutoScroll();
}

function toggleShowcasePlayPause() {
  if (showcase.playing) pauseShowcasePlayback(true);
  else resumeShowcasePlayback();
}

function applyShowcaseAdultBlur(container, isAdult, compact = false) {
  if (!isAdult) return;
  container.classList.add("showcase-adult-blurred");
  container.appendChild(
    el("div", compact ? "showcase-adult-veil compact" : "showcase-adult-veil", compact ? "18+" : "18+ ADULT")
  );
}

function buildWallBadges(game, maxBadges = 5) {
  const row = el("div", "wall-badges");
  const flags = game.badges || {};
  const list = [];
  if (flags.online) list.push({ cls: "online", text: "ONLINE" });
  if (flags.bypass) list.push({ cls: "bypass", text: "BYPASS" });
  if (flags.denuvo) list.push({ cls: "denuvo", text: "DENUVO" });
  if (flags.hypervisor) list.push({ cls: "hypervisor", text: "HV" });
  if (game.new) list.push({ cls: "new", text: "NEW" });

  list.slice(0, maxBadges).forEach((b) => {
    row.appendChild(el("span", `wall-badge ${b.cls}`, b.text));
  });
  return row;
}

function syncShowcaseBadgeButtons() {
  document.querySelectorAll("#showcaseBadgeFilters .showcase-badge-btn").forEach((btn) => {
    btn.classList.toggle("active", showcase.badges.has(btn.dataset.badge));
  });
}

function buildPriceRow(game) {
  const row = el("div", "wall-price-row");
  const finalPrice = game.final_price || game.price || "";
  if (game.discount_pct > 0 && finalPrice) {
    row.appendChild(el("span", "wall-discount", `-${game.discount_pct}%`));
    if (game.price && game.price !== finalPrice) {
      row.appendChild(el("span", "wall-orig-price", game.price));
    }
    row.appendChild(el("span", "wall-final-price", finalPrice));
  } else if (finalPrice) {
    row.appendChild(el("span", "wall-final-price", finalPrice));
  }
  return row;
}

function hasMoreShowcasePages() {
  if (!showcase.total) return false;
  if (showcase.page < showcase.totalPages) return true;
  return !showcase.q.trim() && showcase.total > showcase.limit;
}

function updateShowcaseHud() {
  const status = document.getElementById("showcaseStatusText");
  const clearBtn = document.getElementById("showcaseSearchClearBtn");
  const searchCount = document.getElementById("showcaseSearchCount");
  const queryPill = document.getElementById("showcaseQueryPill");
  const queryPillText = document.getElementById("showcaseQueryPillText");
  const hasQ = Boolean(showcase.q.trim());

  if (clearBtn) clearBtn.hidden = !hasQ;
  if (searchCount) {
    searchCount.textContent = hasQ ? `${showcase.total.toLocaleString()} matches` : "";
  }
  if (queryPill && queryPillText) {
    queryPill.hidden = !hasQ;
    if (hasQ) queryPillText.textContent = `🔍 "${showcase.q.trim()}"`;
  }
  if (status) {
    const unit = showcase.total === 1 ? "game" : "games";
    if (!showcase.total) {
      status.textContent = "0 games";
    } else if (showcase.loadedItems.length < showcase.total) {
      status.textContent = `${showcase.loadedItems.length.toLocaleString()} / ${showcase.total.toLocaleString()} ${unit}`;
    } else if (!hasQ && showcase.total > showcase.limit) {
      status.textContent = `${showcase.total.toLocaleString()} ${unit} • ∞`;
    } else {
      status.textContent = `${showcase.total.toLocaleString()} ${unit}`;
    }
  }
}

function updateShowcaseLoadFooter(errorMsg = "") {
  const footer = showcase.footerEl;
  if (!footer) return;
  if (!showcase.total || (showcase.total <= 10 && !hasMoreShowcasePages())) {
    footer.hidden = true;
    return;
  }
  footer.hidden = false;
  footer.innerHTML = "";

  if (errorMsg) {
    footer.appendChild(el("span", "", errorMsg));
    const retryBtn = el("button", "showcase-load-btn", "RETRY LOAD");
    retryBtn.type = "button";
    retryBtn.onclick = () => loadMoreShowcaseGames(true);
    footer.appendChild(retryBtn);
  } else if (showcase.loadingMore) {
    footer.appendChild(el("span", "", "Loading more games..."));
  } else if (hasMoreShowcasePages()) {
    const btn = el("button", "showcase-load-btn", "LOAD MORE GAMES");
    btn.type = "button";
    btn.onclick = () => loadMoreShowcaseGames(true);
    footer.appendChild(btn);
  } else {
    footer.appendChild(el("span", "", `All ${showcase.total.toLocaleString()} games loaded`));
  }
}

async function fetchShowcasePage(pageNum, seq) {
  const params = new URLSearchParams({
    q: showcase.q.trim(),
    search_name: String(state.searchName),
    search_appid: String(state.searchAppId),
    badges: [...showcase.badges].join(","),
    hide_adult: String(state.adultMode === "hide"),
    seed: String(showcase.seed),
    page: String(pageNum),
    limit: String(showcase.limit),
  });
  const data = await apiFetchJson(`/api/showcase?${params.toString()}`);
  if (seq !== showcase.fetchSeq) return null;
  if (!data.ready) {
    await new Promise((r) => setTimeout(r, 850));
    if (seq !== showcase.fetchSeq || !showcase.active) return null;
    return fetchShowcasePage(pageNum, seq);
  }
  return data;
}

function buildShowcaseWallCard(g) {
  const isAdult = Boolean(g.badges?.adult);
  const likelyLandscape = !isAdult && /\/(capsule_|header|library_hero)/i.test(String(g.cover_url || ""));
  const card = el("article", "wall-card" + (likelyLandscape ? " is-landscape-cover" : ""));
  card.onclick = () => openDetailModal(g.appid);
  card.onmouseenter = () => setShowcaseAmbientGame(g);

  const img = el("img", "wall-poster");
  img.alt = g.name;
  img.loading = "eager";
  attachImageWithFallback(img, g, false);
  card.appendChild(img);
  applyShowcaseAdultBlur(card, isAdult, true);

  const badges = buildWallBadges(g, 5);
  if (badges.childElementCount) card.appendChild(badges);

  const bottom = el("div", "wall-bottom");
  bottom.appendChild(el("div", "wall-title", g.name));
  const priceRow = buildPriceRow(g);
  if (priceRow.childElementCount) bottom.appendChild(priceRow);
  card.appendChild(bottom);
  return card;
}

function appendShowcaseGames(items) {
  if (!showcase.gridEl || !items?.length) return;
  for (const g of items) {
    if (showcase.loadedIds.has(g.appid)) continue;
    showcase.loadedIds.add(g.appid);
    showcase.loadedItems.push(g);
    showcase.gridEl.appendChild(buildShowcaseWallCard(g));
  }
  const fewCls = showcase.total <= 5 && showcase.loadedItems.length <= 5 ? ` few-${showcase.loadedItems.length}` : "";
  showcase.gridEl.className = `showcase-wall-grid${fewCls}`;
  if (showcase.loadedItems.length && showcase.ambientSampleAt === 0) {
    setShowcaseAmbientGame(showcase.loadedItems[0]);
    showcase.ambientSampleAt = performance.now();
  }
}

async function loadMoreShowcaseGames(force = false) {
  if (!showcase.active || showcase.loadingMore || !hasMoreShowcasePages()) return false;
  if (!force && performance.now() < showcase.retryAfter) return false;

  const seq = showcase.fetchSeq;
  showcase.loadingMore = true;
  showcase.retryAfter = 0;
  updateShowcaseLoadFooter();

  let failed = false;
  let nextPage = showcase.page + 1;
  if (showcase.page >= showcase.totalPages) {
    showcase.seed = Math.floor(Math.random() * 2147483647) + 1;
    showcase.loadedIds.clear();
    nextPage = 1;
  }

  try {
    const data = await fetchShowcasePage(nextPage, seq);
    if (!data || seq !== showcase.fetchSeq || !showcase.active) return false;
    showcase.total = data.total;
    showcase.totalPages = data.total_pages;
    showcase.page = data.page;
    showcase.seed = data.seed;
    appendShowcaseGames(data.items || []);
    updateShowcaseHud();
    return true;
  } catch {
    failed = true;
    if (seq === showcase.fetchSeq && showcase.active) {
      showcase.retryAfter = performance.now() + 3000;
      showcase.loadingMore = false;
      updateShowcaseLoadFooter("Connection hiccup while loading games.");
    }
    return false;
  } finally {
    if (seq === showcase.fetchSeq) {
      showcase.loadingMore = false;
      if (!failed) updateShowcaseLoadFooter();
    }
  }
}

function maybeLoadMoreShowcaseGames(stage) {
  if (!stage || !showcase.active || showcase.loadingMore || !hasMoreShowcasePages()) return;
  if (performance.now() < showcase.retryAfter) return;
  if (stage.scrollHeight - (stage.scrollTop + stage.clientHeight) < 950) {
    loadMoreShowcaseGames(false);
  }
}

async function ensureShowcaseScrollRunway(seq) {
  const stage = document.getElementById("showcaseStage");
  let fills = 0;
  while (
    stage &&
    showcase.active &&
    seq === showcase.fetchSeq &&
    hasMoreShowcasePages() &&
    stage.scrollHeight - stage.clientHeight < 650 &&
    fills < 2
  ) {
    fills += 1;
    const ok = await loadMoreShowcaseGames(true);
    if (!ok) break;
  }
}

function renderShowcaseEmptyState() {
  stopShowcaseAutoScroll();
  const stage = document.getElementById("showcaseStage");
  stage.innerHTML = "";
  showcase.gridEl = null;
  showcase.footerEl = null;
  const box = el("div", "showcase-empty");
  box.appendChild(
    el("h3", "", showcase.q.trim() ? `No games found for "${showcase.q.trim()}"` : "Catalog is syncing...")
  );
  box.appendChild(
    el(
      "p",
      "",
      showcase.q.trim()
        ? "Keep typing to refine your search, or press ESC to resume all games."
        : "Waiting for catalog snapshot to finish loading."
    )
  );
  if (showcase.q.trim()) {
    const btn = el("button", "cyber-btn cyber-btn-primary", "CLEAR SEARCH & RESUME");
    btn.type = "button";
    btn.onclick = () => clearShowcaseSearch();
    box.appendChild(btn);
  }
  if (showcase.badges.size) {
    const badgeBtn = el("button", "cyber-btn cyber-btn-secondary", "CLEAR BADGE FILTERS");
    badgeBtn.type = "button";
    badgeBtn.onclick = () => {
      showcase.badges.clear();
      syncShowcaseBadgeButtons();
      restartShowcaseStream(showcase.q);
    };
    box.appendChild(badgeBtn);
  }
  stage.appendChild(box);
  updateShowcaseHud();
}

async function restartShowcaseStream(nextQuery = showcase.q) {
  showcase.q = String(nextQuery || "");
  showcase.fetchSeq += 1;
  const seq = showcase.fetchSeq;

  stopShowcaseAutoScroll();
  showcase.seed = Math.floor(Math.random() * 2147483647) + 1;
  showcase.page = 0;
  showcase.totalPages = 1;
  showcase.total = 0;
  showcase.loadedItems = [];
  showcase.loadedIds.clear();
  showcase.gridEl = null;
  showcase.footerEl = null;
  showcase.loadingMore = false;
  showcase.retryAfter = 0;
  showcase.scrollY = 0;
  showcase.userScrollPauseUntil = 0;
  showcase.bottomPauseUntil = 0;
  showcase.ambientSampleAt = 0;
  showcase.playing = true;
  updateShowcasePlayPauseUi();
  updateShowcaseHud();
  syncUrl();

  const stage = document.getElementById("showcaseStage");
  if (stage) {
    stage.scrollTop = 0;
    stage.innerHTML = '<div class="hero-skeleton">LOADING SHOWCASE...</div>';
  }

  try {
    const data = await fetchShowcasePage(1, seq);
    if (!data || seq !== showcase.fetchSeq || !showcase.active) return;

    showcase.total = data.total;
    showcase.totalPages = data.total_pages;
    showcase.page = data.page;
    showcase.seed = data.seed;

    if (!showcase.total || !data.items?.length) {
      renderShowcaseEmptyState();
      return;
    }

    if (stage) {
      stage.innerHTML = "";
      showcase.gridEl = el("div", "showcase-wall-grid");
      showcase.footerEl = el("div", "showcase-load-footer");
      stage.appendChild(showcase.gridEl);
      stage.appendChild(showcase.footerEl);
    }

    appendShowcaseGames(data.items);
    updateShowcaseHud();
    updateShowcaseLoadFooter();

    if (showcase.playing) startShowcaseAutoScroll();
    await ensureShowcaseScrollRunway(seq);
  } catch {
    if (seq === showcase.fetchSeq && showcase.active) {
      renderShowcaseEmptyState();
    }
  }
}

function handleShowcaseSearchInput() {
  const input = document.getElementById("showcaseSearchInput");
  if (!input) return;
  const val = input.value;
  document.getElementById("showcaseSearchClearBtn").hidden = !val.trim();
  scheduleSearchPopCollapse(3200);
  clearTimeout(showcase.searchDebounce);
  showcase.searchDebounce = setTimeout(() => {
    restartShowcaseStream(val);
  }, 240);
}

function clearShowcaseSearch() {
  const input = document.getElementById("showcaseSearchInput");
  if (input) input.value = "";
  hideShowcaseSearchPop();
  clearTimeout(showcase.searchDebounce);
  restartShowcaseStream("");
}

function enterShowcaseMode(initialQuery = "") {
  showcase.active = true;
  showcase.pausedByModal = false;
  document.documentElement.style.overflow = "hidden";
  document.body.style.overflow = "hidden";
  const overlay = document.getElementById("showcaseOverlay");
  if (overlay) overlay.hidden = false;

  const stage = document.getElementById("showcaseStage");
  if (stage) stage.focus({ preventScroll: true });

  const input = document.getElementById("showcaseSearchInput");
  if (input) input.value = initialQuery;
  hideShowcaseSearchPop();
  syncShowcaseBadgeButtons();
  syncNavbarActiveState();
  restartShowcaseStream(initialQuery);
}

function exitShowcaseMode({ skipLoad = false } = {}) {
  showcase.active = false;
  showcase.pausedByModal = false;
  showcase.fetchSeq += 1;
  stopShowcaseAutoScroll();
  clearTimeout(showcase.searchDebounce);
  hideShowcaseSearchPop();
  document.documentElement.style.overflow = "";
  document.body.style.overflow = "";
  const overlay = document.getElementById("showcaseOverlay");
  if (overlay) overlay.hidden = true;
  syncNavbarActiveState();
  syncUrl();
  if (!skipLoad && !state.lastItems.length && state.activeSection === "catalog") {
    loadGames();
  }
}

function wireShowcaseEvents() {
  const exitBtn = document.getElementById("showcaseExitBtn");
  if (exitBtn) exitBtn.addEventListener("click", () => exitShowcaseMode());

  const playBtn = document.getElementById("showcasePlayPauseBtn");
  if (playBtn) playBtn.addEventListener("click", toggleShowcasePlayPause);

  const searchToggle = document.getElementById("showcaseSearchToggleBtn");
  if (searchToggle) {
    searchToggle.addEventListener("click", () => {
      const pop = document.getElementById("showcaseSearchPop");
      if (pop && !pop.hidden) hideShowcaseSearchPop();
      else openShowcaseSearchPop();
    });
  }

  const queryPill = document.getElementById("showcaseQueryPill");
  if (queryPill) queryPill.addEventListener("click", clearShowcaseSearch);

  const searchInput = document.getElementById("showcaseSearchInput");
  if (searchInput) searchInput.addEventListener("input", handleShowcaseSearchInput);

  const clearBtn = document.getElementById("showcaseSearchClearBtn");
  if (clearBtn) clearBtn.addEventListener("click", clearShowcaseSearch);

  const speedSel = document.getElementById("showcaseSpeedSelect");
  if (speedSel) {
    speedSel.addEventListener("change", (e) => {
      showcase.scrollSpeedPx = parseInt(e.target.value, 10) || 44;
    });
  }

  document.querySelectorAll("#showcaseBadgeFilters .showcase-badge-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.badge;
      if (showcase.badges.has(key)) showcase.badges.delete(key);
      else showcase.badges.add(key);
      syncShowcaseBadgeButtons();
      restartShowcaseStream(showcase.q);
    });
  });

  const stage = document.getElementById("showcaseStage");
  if (stage) {
    const markUserScroll = () => {
      if (showcase.active) showcase.userScrollPauseUntil = performance.now() + 1000;
    };
    stage.addEventListener("wheel", markUserScroll, { passive: true });
    stage.addEventListener("touchmove", markUserScroll, { passive: true });
    stage.addEventListener(
      "scroll",
      () => {
        if (!showcase.active) return;
        if (Math.abs(stage.scrollTop - showcase.scrollY) > 3) {
          showcase.scrollY = stage.scrollTop;
          showcase.userScrollPauseUntil = performance.now() + 1000;
        }
        maybeLoadMoreShowcaseGames(stage);
      },
      { passive: true }
    );
  }
}

loadStateFromUrl();
wireEvents();
syncSidebarActiveStates();
fetchMeta();
if (state.startInShowcase) {
  enterShowcaseMode(showcase.q);
} else if (state.activeSection === "ranking") {
  showSection("ranking");
} else {
  loadGames();
}
