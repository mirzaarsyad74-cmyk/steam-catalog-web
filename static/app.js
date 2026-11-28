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
  const candidates = preferHeader
    ? [
        game.header_url,
        `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appid}/header.jpg`,
        game.cover_url,
        FALLBACK_SVG,
      ]
    : [
        game.cover_url,
        `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appid}/library_600x900_2x.jpg`,
        game.header_url,
        `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appid}/header.jpg`,
        FALLBACK_SVG,
      ];
  const unique = [...new Set(candidates.filter(Boolean))];
  let idx = 0;
  img.src = unique[idx] || FALLBACK_SVG;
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
  if (state.activeSection === "ranking") {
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
  if (state.activeSection === "ranking") targetPreset = "ranking";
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
    chip.onclick = () => {
      state.q = "";
      document.getElementById("searchInput").value = "";
      document.getElementById("searchClearBtn").classList.remove("visible");
      state.page = 1;
      syncSidebarActiveStates();
      loadGames();
    };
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
  body.innerHTML = "";

  // Banner
  const banner = el("div", "modal-hero-banner");
  const bannerImg = el("img");
  bannerImg.alt = game.name;
  bannerImg.src = game.hero_url || details.background || game.header_url || FALLBACK_SVG;
  banner.appendChild(bannerImg);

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
        const vWrap = el("div", "modal-video-wrap");
        const video = el("video", "modal-video");
        video.controls = true;
        video.playsInline = true;
        video.preload = "metadata";
        video.poster = item.thumb;
        vWrap.appendChild(video);
        stageBox.appendChild(vWrap);

        const cap = el("div", "trailer-caption-bar");
        cap.appendChild(el("span", "", `▶ ${item.name}`));
        cap.appendChild(el("span", "", item.hls_url ? "STEAM HLS STREAM" : "PREVIEW CLIP"));
        stageBox.appendChild(cap);

        attachVideoStream(video, item, idx > 0);
      } else {
        const mainShot = el("img", "modal-shot-main");
        mainShot.src = item.full;
        mainShot.alt = `${game.name} screenshot`;
        stageBox.appendChild(mainShot);
      }
    };

    mediaItems.forEach((m, idx) => {
      const wrap = el("div", "modal-shot-thumb-wrap" + (idx === 0 ? " active" : ""));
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
  const headerImg = el("img", "modal-header-img");
  headerImg.alt = game.name;
  attachImageWithFallback(headerImg, { ...game, header_url: details.header_image || game.header_url }, true);
  sideCard.appendChild(headerImg);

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
      const rc = el("div", "related-card");
      const rImg = el("img");
      rImg.alt = rel.name;
      rImg.loading = "lazy";
      attachImageWithFallback(rImg, rel, true);
      rc.appendChild(rImg);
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

function wireEvents() {
  const searchInput = document.getElementById("searchInput");
  const clearBtn = document.getElementById("searchClearBtn");
  let debounceTimer = null;

  searchInput.addEventListener("input", () => {
    state.q = searchInput.value;
    clearBtn.classList.toggle("visible", state.q.length > 0);
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      if (state.activeSection === "ranking") showSection("catalog");
      state.page = 1;
      syncSidebarActiveStates();
      loadGames();
    }, 240);
  });

  searchInput.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && state.q) {
      searchInput.value = "";
      state.q = "";
      clearBtn.classList.remove("visible");
      state.page = 1;
      syncSidebarActiveStates();
      loadGames();
    } else if (e.key === "Enter") {
      clearTimeout(debounceTimer);
      if (state.activeSection === "ranking") showSection("catalog");
      state.page = 1;
      syncSidebarActiveStates();
      loadGames();
    }
  });

  clearBtn.addEventListener("click", () => {
    searchInput.value = "";
    state.q = "";
    clearBtn.classList.remove("visible");
    state.page = 1;
    syncSidebarActiveStates();
    loadGames();
  });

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
      document.querySelectorAll(".gnav-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      const preset = btn.dataset.preset;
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
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeDetailModal();
  });
}

loadStateFromUrl();
wireEvents();
syncSidebarActiveStates();
fetchMeta();
if (state.activeSection === "ranking") {
  showSection("ranking");
} else {
  loadGames();
}
