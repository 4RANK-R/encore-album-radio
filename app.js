(() => {
  "use strict";

  const ALBUMS = Array.isArray(window.AOTY_ALBUMS) ? window.AOTY_ALBUMS : [];
  const COVER_OVERRIDES =
    window.ENCORE_COVER_OVERRIDES && typeof window.ENCORE_COVER_OVERRIDES === "object"
      ? window.ENCORE_COVER_OVERRIDES
      : {};
  function applyDeveloperCoverOverride(album) {
    const override = COVER_OVERRIDES[album?.i];
    if (typeof override === "string" && override.startsWith("./covers/")) album.c = override;
    return album;
  }
  ALBUMS.forEach(applyDeveloperCoverOverride);
  const STATIC_MODE = Boolean(window.ENCORE_STATIC);
  const ALBUM_BY_ID = new Map(ALBUMS.map((album) => [album.i, album]));
  const YEAR_MIN = 1955;
  const LIVE_YEAR = new Date().getFullYear();
  const YEAR_MAX = Math.max(2024, LIVE_YEAR);
  const STATE_KEY = "encore.state.v1";
  const FILTER_KEY = "encore.filters.v1";
  const ROUND_KEY = "encore.round.v1";
  const RESULT_KEY = "encore.current.v1";
  const LIVE_CACHE_KEY = "encore.live.v1";
  const ENRICH_PREFIX = "encore.enrich.v1.";
  const MAX_HISTORY = 200;
  const ENRICH_TTL = 1000 * 60 * 60 * 24 * 90;
  const NEGATIVE_TTL = 1000 * 60 * 60 * 24;

  const GROUPS = [
    { id: "all", label: "全部", color: "#d8ff52" },
    { id: "rock", label: "摇滚", color: "#ff633c" },
    { id: "pop", label: "流行", color: "#ff83c0" },
    { id: "hiphop", label: "嘻哈", color: "#ffd34e" },
    { id: "soul", label: "灵魂 / R&B", color: "#ff9d57" },
    { id: "electronic", label: "电子", color: "#5274ff" },
    { id: "folk", label: "民谣 / 唱作", color: "#78c86b" },
    { id: "jazz", label: "爵士 / 蓝调", color: "#b28aff" },
    { id: "metal", label: "金属", color: "#777b86" },
    { id: "punk", label: "朋克", color: "#ef4b4b" },
    { id: "experimental", label: "实验 / 氛围", color: "#34d6bd" },
    { id: "classical", label: "古典 / 现代作曲", color: "#d8c8a7" },
    { id: "country", label: "乡村 / 美式", color: "#c9914e" },
    { id: "world", label: "世界音乐", color: "#36b57c" },
    { id: "other", label: "其他", color: "#c8c4ba" },
  ];
  const GROUP_BY_ID = new Map(GROUPS.map((group) => [group.id, group]));
  const DECADES = [1950, 1960, 1970, 1980, 1990, 2000, 2010, 2020];
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const numberFormat = new Intl.NumberFormat("zh-CN");

  const $ = (id) => document.getElementById(id);
  const dom = {};
  let filters;
  let library;
  let roundDrawn = [];
  let eligiblePool = ALBUMS.slice();
  let currentAlbum = null;
  let currentEnrichment = null;
  let currentPreviewMeta = null;
  let isDrawing = false;
  let drawSequence = 0;
  let previewToken = 0;
  let previewLoading = false;
  let previewPlaying = false;
  let activeDrawerTab = "wishlist";
  let drawerOpen = false;
  let lastFocusedBeforeDrawer = null;
  let spinTimer = null;
  let revealTimer = null;
  let genreSearchMatches = [];
  let genreSearchActiveIndex = -1;
  let liveState = "idle";
  let liveGeneratedAt = null;
  let currentArtworkUrl = "";
  let shareObjectUrl = "";
  let shareBlob = null;
  let shareFile = null;
  let shareCaptionText = "";
  let noteAlbum = null;
  let noteRating = 0;
  let activeModal = null;
  let lastFocusedBeforeModal = null;

  function defaultFilters() {
    return {
      yearMin: YEAR_MIN,
      yearMax: YEAR_MAX,
      decade: "all",
      scope: "all",
      group: "all",
      subgenre: "",
      artist: "",
      minScore: 0,
      mustHear: false,
      skipListened: true,
      noRepeat: true,
    };
  }

  function safeParse(storage, key, fallback) {
    try {
      const raw = storage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function safeSet(storage, key, value) {
    try {
      storage.setItem(key, JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  }

  function cleanAlbumIds(input) {
    if (!Array.isArray(input)) return [];
    const seen = new Set();
    const output = [];
    for (const value of input) {
      const id = Number(value);
      if (ALBUM_BY_ID.has(id) && !seen.has(id)) {
        seen.add(id);
        output.push(id);
      }
    }
    return output;
  }

  function cleanNotes(input) {
    const output = {};
    if (!input || typeof input !== "object" || Array.isArray(input)) return output;
    for (const [rawId, rawNote] of Object.entries(input)) {
      const id = Number(rawId);
      if (!ALBUM_BY_ID.has(id) || !rawNote || typeof rawNote !== "object") continue;
      const text = String(rawNote.text || "").slice(0, 600).trim();
      const rating = Math.max(0, Math.min(5, Math.round(Number(rawNote.rating) || 0)));
      if (!text && !rating) continue;
      output[id] = {
        text,
        rating,
        updatedAt: Number(rawNote.updatedAt) || Date.now(),
      };
    }
    return output;
  }

  function loadLibrary() {
    const raw = safeParse(localStorage, STATE_KEY, {});
    const history = Array.isArray(raw.history)
      ? raw.history
          .map((entry) => {
            if (typeof entry === "number") return { id: Number(entry), at: 0 };
            if (entry && typeof entry === "object") {
              return { id: Number(entry.id), at: Number(entry.at) || 0 };
            }
            return null;
          })
          .filter((entry) => entry && ALBUM_BY_ID.has(entry.id))
          .slice(0, MAX_HISTORY)
      : [];
    return {
      wishlist: cleanAlbumIds(raw.wishlist),
      listened: cleanAlbumIds(raw.listened),
      history,
      notes: cleanNotes(raw.notes),
    };
  }

  function loadFilters() {
    const raw = safeParse(localStorage, FILTER_KEY, {});
    const hadScope = ["all", "signal", "live"].includes(raw.scope);
    const base = defaultFilters();
    const min = Number(raw.yearMin);
    const max = Number(raw.yearMax);
    base.yearMin = Number.isFinite(min) ? Math.max(YEAR_MIN, Math.min(YEAR_MAX, Math.round(min))) : YEAR_MIN;
    base.yearMax = Number.isFinite(max) ? Math.max(YEAR_MIN, Math.min(YEAR_MAX, Math.round(max))) : YEAR_MAX;
    if (base.yearMin > base.yearMax) {
      [base.yearMin, base.yearMax] = [base.yearMax, base.yearMin];
    }
    if (!hadScope && base.yearMin === YEAR_MIN && base.yearMax === 2024 && (raw.decade === undefined || raw.decade === "all")) {
      base.yearMax = YEAR_MAX;
    }
    base.group = GROUP_BY_ID.has(raw.group) ? raw.group : "all";
    // Kept only as an internal legacy field; the UI now uses one combined pool.
    base.scope = "all";
    base.subgenre = typeof raw.subgenre === "string" ? raw.subgenre : "";
    base.artist = typeof raw.artist === "string" && raw.artist.length <= 160 ? raw.artist : "";
    base.decade = decadeFromRange(base.yearMin, base.yearMax);
    base.minScore = [0, 80, 85, 90].includes(Number(raw.minScore)) ? Number(raw.minScore) : 0;
    base.mustHear = Boolean(raw.mustHear);
    base.skipListened = raw.skipListened !== false;
    base.noRepeat = raw.noRepeat !== false;
    return base;
  }

  function loadRound() {
    return cleanAlbumIds(safeParse(sessionStorage, ROUND_KEY, []));
  }

  function saveLibrary() {
    safeSet(localStorage, STATE_KEY, library);
  }

  function saveFilters() {
    safeSet(localStorage, FILTER_KEY, filters);
  }

  function saveRound() {
    safeSet(sessionStorage, ROUND_KEY, roundDrawn);
  }

  function decadeFromRange(min, max) {
    if (min === YEAR_MIN && max === YEAR_MAX) return "all";
    for (const decade of DECADES) {
      const low = Math.max(YEAR_MIN, decade);
      const high = Math.min(YEAR_MAX, decade + 9);
      if (min === low && max === high) return decade;
    }
    return null;
  }

  function decadeLabel(decade) {
    return decade === "all" ? "全部年代" : `${String(decade).slice(2)}s`;
  }

  function createEl(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function formatDuration(minutes) {
    if (!minutes) return "";
    const total = Math.round(minutes);
    const hours = Math.floor(total / 60);
    const mins = total % 60;
    return hours ? `${hours} 小时 ${mins} 分` : `${mins} 分钟`;
  }

  function formatClock(seconds) {
    const safe = Math.max(0, Math.floor(seconds || 0));
    const mins = Math.floor(safe / 60);
    const secs = String(safe % 60).padStart(2, "0");
    return `${mins}:${secs}`;
  }

  function cacheDom() {
    const ids = [
      "stageCard",
      "deck",
      "vinyl",
      "coverCard",
      "coverArt",
      "coverQuestion",
      "mustSticker",
      "coverLoading",
      "drawCounter",
      "resultEmpty",
      "resultContent",
      "resultKicker",
      "resultArtist",
      "resultTitle",
      "resultScore",
      "resultScoreLabel",
      "resultMeta",
      "resultGenres",
      "aotyLink",
      "previewBtn",
      "previewLabel",
      "previewPlayer",
      "previewCaption",
      "previewTime",
      "previewProgress",
      "previewAudio",
      "appleLink",
      "wishToggle",
      "listenToggle",
      "noteBtn",
      "shareResultBtn",
      "ratingCount",
      "drawBtn",
      "drawKicker",
      "drawLabel",
      "redrawBtn",
      "drawHint",
      "decadeChips",
      "genreChips",
      "scopeHint",
      "scopeNote",
      "unifiedLiveCount",
      "unifiedSignalCount",
      "unifiedAotyCount",
      "genreSearchInput",
      "genreSearchClear",
      "genreSearchResults",
      "genreSelected",
      "genreSelectedLabel",
      "genreSelectedClear",
      "artistSelected",
      "artistSelectedLabel",
      "artistSelectedClear",
      "genreSearchHint",
      "yearMinInput",
      "yearMaxInput",
      "yearRangeOutput",
      "rangeFill",
      "scoreSelect",
      "mustHearToggle",
      "skipListenedToggle",
      "noRepeatToggle",
      "resetFiltersBtn",
      "resetRoundBtn",
      "poolCount",
      "poolBar",
      "poolCopy",
      "factAlbums",
      "factYears",
      "factGenres",
      "mapStatAlbums",
      "mapStatMustHear",
      "mapStatYears",
      "mapYearRange",
      "mapStatGenres",
      "decadeChart",
      "genreMapGrid",
      "openLibraryBtn",
      "wishCount",
      "drawerBackdrop",
      "libraryDrawer",
      "closeLibraryBtn",
      "drawerBody",
      "drawerList",
      "drawerFootnote",
      "clearActiveTabBtn",
      "exportBackupBtn",
      "importBackupBtn",
      "importBackupInput",
      "shareBackdrop",
      "shareModal",
      "closeShareBtn",
      "sharePreviewImage",
      "shareCaption",
      "downloadShareBtn",
      "nativeShareBtn",
      "copyShareBtn",
      "noteBackdrop",
      "noteModal",
      "closeNoteBtn",
      "noteAlbumSummary",
      "noteRatingStars",
      "noteRatingLabel",
      "noteTextInput",
      "noteCounter",
      "noteUpdatedAt",
      "saveNoteBtn",
      "deleteNoteBtn",
      "wishTab",
      "listenedTab",
      "historyTab",
      "wishTabCount",
      "listenedTabCount",
      "historyTabCount",
      "toastRegion",
      "mobileDrawBtn",
      "mobileDrawLabel",
      "mobilePoolCount",
      "sourcePillText",
      "deckArchiveChip",
    ];
    for (const id of ids) dom[id] = $(id);
  }

  function init() {
    cacheDom();
    if (!ALBUMS.length) {
      dom.drawHint.textContent = "片库数据没有加载成功，请刷新页面重试。";
      dom.drawBtn.disabled = true;
      dom.mobileDrawBtn.disabled = true;
      return;
    }

    const query = new URLSearchParams(window.location.search);
    if (query.has("reset")) {
      try {
        for (const key of [STATE_KEY, FILTER_KEY, RESULT_KEY, LIVE_CACHE_KEY]) localStorage.removeItem(key);
        sessionStorage.removeItem(ROUND_KEY);
      } catch {
        // Private browsing can disable storage; the in-memory defaults still work.
      }
      window.history.replaceState({}, "", window.location.pathname);
    }

    filters = loadFilters();
    const cachedLive = safeParse(localStorage, LIVE_CACHE_KEY, []);
    if (Array.isArray(cachedLive) && cachedLive.length) mergeLiveAlbums(cachedLive);
    library = loadLibrary();
    roundDrawn = loadRound();

    refreshCatalogMetrics();
    dom.yearMinInput.max = String(YEAR_MAX);
    dom.yearMaxInput.max = String(YEAR_MAX);

    bindStaticEvents();
    renderDecadeChart();
    renderGenreMap();
    renderFilterControls();
    renderInitialCover();
    syncFiltersAndPool({ save: false });
    syncLibraryUi();
    updateDrawButtons();
    restoreLastAlbum();
    if (STATIC_MODE) {
      liveState = "static";
      syncScopeTabs();
      updateDrawButtons();
    } else {
      loadLiveCatalog();
    }
  }

  function bindStaticEvents() {
    dom.drawBtn.addEventListener("click", () => drawAlbum());
    dom.redrawBtn.addEventListener("click", () => drawAlbum());
    dom.mobileDrawBtn.addEventListener("click", () => drawAlbum());
    dom.previewBtn.addEventListener("click", togglePreview);
    dom.wishToggle.addEventListener("click", () => toggleWishlist(currentAlbum?.i));
    dom.listenToggle.addEventListener("click", () => toggleListened(currentAlbum?.i));
    dom.resetFiltersBtn.addEventListener("click", resetFilters);
    dom.resetRoundBtn.addEventListener("click", resetRound);
    dom.yearMinInput.addEventListener("input", handleYearInput);
    dom.yearMaxInput.addEventListener("input", handleYearInput);
    dom.genreSearchInput.addEventListener("focus", () => {
      openGenreSearch(dom.genreSearchInput.value);
    });
    dom.genreSearchInput.addEventListener("input", () => {
      openGenreSearch(dom.genreSearchInput.value);
    });
    dom.genreSearchInput.addEventListener("keydown", handleGenreSearchKeydown);
    dom.genreSearchClear.addEventListener("click", clearGenreSearchInput);
    dom.genreSelectedClear.addEventListener("click", () => {
      filters.subgenre = "";
      syncFiltersAndPool();
      syncGenreSearchUi();
      dom.genreSearchInput.focus();
    });
    dom.artistSelectedClear.addEventListener("click", () => {
      filters.artist = "";
      syncFiltersAndPool();
      syncGenreSearchUi();
      dom.genreSearchInput.focus();
    });
    document.addEventListener("click", (event) => {
      if (!event.target.closest?.(".genre-search-wrap")) closeGenreSearch();
    });
    dom.scoreSelect.addEventListener("change", () => {
      filters.minScore = Number(dom.scoreSelect.value) || 0;
      syncFiltersAndPool();
    });
    dom.mustHearToggle.addEventListener("change", () => {
      filters.mustHear = dom.mustHearToggle.checked;
      syncFiltersAndPool();
    });
    dom.skipListenedToggle.addEventListener("change", () => {
      filters.skipListened = dom.skipListenedToggle.checked;
      syncFiltersAndPool();
    });
    dom.noRepeatToggle.addEventListener("change", () => {
      filters.noRepeat = dom.noRepeatToggle.checked;
      syncFiltersAndPool();
    });

    dom.openLibraryBtn.addEventListener("click", openDrawer);
    dom.closeLibraryBtn.addEventListener("click", closeDrawer);
    dom.drawerBackdrop.addEventListener("click", closeDrawer);
    dom.wishTab.addEventListener("click", () => switchDrawerTab("wishlist"));
    dom.listenedTab.addEventListener("click", () => switchDrawerTab("listened"));
    dom.historyTab.addEventListener("click", () => switchDrawerTab("history"));
    dom.clearActiveTabBtn.addEventListener("click", clearActiveTab);
    dom.exportBackupBtn.addEventListener("click", exportBackup);
    dom.importBackupBtn.addEventListener("click", () => dom.importBackupInput.click());
    dom.importBackupInput.addEventListener("change", handleImportBackup);
    dom.noteBtn.addEventListener("click", () => openNoteEditor(currentAlbum));
    dom.shareResultBtn.addEventListener("click", openShareModal);
    dom.closeShareBtn.addEventListener("click", closeShareModal);
    dom.shareBackdrop.addEventListener("click", closeShareModal);
    dom.downloadShareBtn.addEventListener("click", downloadShareImage);
    dom.copyShareBtn.addEventListener("click", copyShareCaption);
    dom.nativeShareBtn.addEventListener("click", nativeShareImage);
    dom.closeNoteBtn.addEventListener("click", closeNoteModal);
    dom.noteBackdrop.addEventListener("click", closeNoteModal);
    dom.noteTextInput.addEventListener("input", updateNoteCounter);
    dom.noteRatingStars.addEventListener("click", (event) => {
      const button = event.target.closest("button[data-rating]");
      if (!button) return;
      const value = Number(button.dataset.rating);
      noteRating = noteRating === value ? 0 : value;
      syncNoteRatingUi();
    });
    dom.saveNoteBtn.addEventListener("click", saveCurrentNote);
    dom.deleteNoteBtn.addEventListener("click", deleteCurrentNote);

    dom.previewAudio.addEventListener("playing", handleAudioPlaying);
    dom.previewAudio.addEventListener("pause", handleAudioPause);
    dom.previewAudio.addEventListener("ended", handleAudioEnded);
    dom.previewAudio.addEventListener("timeupdate", handleAudioTimeUpdate);
    dom.previewAudio.addEventListener("error", () => {
      if (!dom.previewAudio.getAttribute("src")) return;
      previewPlaying = false;
      previewLoading = false;
      dom.stageCard.classList.remove("is-playing");
      dom.previewBtn.classList.remove("is-playing", "is-loading");
      dom.previewLabel.textContent = "试听 30 秒";
      showToast("试听加载失败，去 AOTY 或 Apple Music 听全曲吧。");
    });

    document.addEventListener("keydown", handleGlobalKeydown);
  }

  function handleGlobalKeydown(event) {
    if (activeModal) {
      if (event.key === "Escape") {
        event.preventDefault();
        if (activeModal === "share") closeShareModal();
        else closeNoteModal();
        return;
      }
      if (event.key === "Tab") trapModalFocus(event);
      return;
    }
    if (drawerOpen) {
      if (event.key === "Escape") {
        event.preventDefault();
        closeDrawer();
        return;
      }
      if (event.key === "Tab") {
        trapDrawerFocus(event);
      }
      return;
    }

    const target = event.target;
    const interactive = target instanceof Element && target.closest("button, a, input, select, textarea, [contenteditable='true']");
    if (event.code === "Space" && !interactive && !event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      if (!dom.drawBtn.disabled) drawAlbum();
    }
  }

  function trapModalFocus(event) {
    const modal = activeModal === "share" ? dom.shareModal : dom.noteModal;
    const focusable = Array.from(
      modal.querySelectorAll(
        "button:not([disabled]):not([hidden]), a[href]:not([hidden]), textarea:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex='-1'])",
      ),
    ).filter((node) => node.offsetParent !== null);
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  function trapDrawerFocus(event) {
    const focusable = Array.from(
      dom.libraryDrawer.querySelectorAll(
        "button:not([disabled]):not([hidden]), a[href]:not([hidden]), select:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex='-1'])",
      ),
    ).filter((node) => node.offsetParent !== null);
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  // ---------- Filters ----------

  const GENRE_ALIASES = {
    自赏: ["shoegaze"],
    盯鞋: ["shoegaze"],
    后摇: ["post-rock"],
    氛围: ["ambient", "ambient pop"],
    梦幻流行: ["dream pop"],
    艺术流行: ["art pop"],
    超流行: ["hyperpop"],
    地下: ["digicore", "hyperpop", "plugg", "pluggnb", "hexd", "glitch"],
    说唱: ["hip hop", "rap"],
    嘻哈: ["hip hop", "rap"],
    节奏布鲁斯: ["r&b", "alternative r&b"],
    灵魂: ["soul"],
    放克: ["funk"],
    电子: ["electronic", "electropop", "electronica"],
    合成器: ["synthpop", "synth"],
    民谣: ["folk"],
    唱作: ["singer-songwriter"],
    爵士: ["jazz"],
    蓝调: ["blues"],
    金属: ["metal"],
    朋克: ["punk"],
    实验: ["experimental", "avant"],
    古典: ["classical", "modern classical"],
    现代作曲: ["modern classical", "composition"],
    乡村: ["country"],
    美式: ["americana"],
    世界音乐: ["world", "latin", "afro"],
    雷鬼: ["reggae", "dub"],
    拉丁: ["latin", "salsa", "bossa"],
    城市流行: ["city pop"],
    日本: ["j-pop", "j-rock", "kayōkyoku", "shoegaze"],
    韩语: ["k-pop"],
    另类: ["alternative"],
    慢核: ["slowcore"],
    黑瞪: ["blackgaze"],
    故障: ["glitch", "glitch pop", "glitchcore"],
    碎拍: ["breakcore", "breakbeat"],
    鼓打贝斯: ["drum and bass", "drum & bass", "jungle"],
    云说唱: ["cloud rap"],
    插头: ["plugg", "pluggnb"],
    工业: ["industrial", "industrial hip hop"],
    梦核: ["dream pop", "hypnagogic pop"],
  };

  function normalizeSearch(value) {
    return String(value || "")
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/&/g, " and ")
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function inActiveScope(album) {
    return Boolean(album);
  }

  function renderFilterControls() {
    dom.yearMinInput.value = String(filters.yearMin);
    dom.yearMaxInput.value = String(filters.yearMax);
    dom.scoreSelect.value = String(filters.minScore);
    dom.mustHearToggle.checked = filters.mustHear;
    dom.skipListenedToggle.checked = filters.skipListened;
    dom.noRepeatToggle.checked = filters.noRepeat;
    updateYearRangeUi();
    renderDecadeChips();
    renderGenreChips();
    syncScopeTabs();
    syncGenreSearchUi();
  }

  function syncScopeTabs() {
    const liveCount = ALBUMS.filter((album) => album.live).length;
    const signalCount = ALBUMS.filter((album) => album.signal).length;
    const aotyCount = ALBUMS.filter((album) => album.k).length;
    dom.unifiedLiveCount.textContent = numberFormat.format(liveCount);
    dom.unifiedSignalCount.textContent = numberFormat.format(signalCount);
    dom.unifiedAotyCount.textContent = numberFormat.format(aotyCount);
    dom.scoreSelect.disabled = false;
    dom.mustHearToggle.disabled = false;
    dom.scoreSelect.closest(".score-filter")?.classList.remove("is-disabled");
    dom.mustHearToggle.closest(".toggle-row")?.classList.remove("is-disabled");
    const connecting = ["idle", "loading"].includes(liveState) && liveCount === 0;
    dom.scopeHint.textContent = connecting
      ? "历史榜与地下片库已可用，正在接入实时新作…"
      : `同一个池子 · ${numberFormat.format(ALBUMS.length)} 张 · 来源只作标记`;
    dom.scopeNote.textContent = connecting
      ? "LIVE 正在接入；现在就可以直接抽，连接完成后池子会自动扩充。"
      : "LIVE、SIGNAL+ 与 AOTY 年度榜已合并；年份、曲风、艺人搜索直接作用于全部唱片。";
  }

  function updateYearRangeUi() {
    const min = Number(dom.yearMinInput.value);
    const max = Number(dom.yearMaxInput.value);
    dom.yearRangeOutput.textContent = `${min} — ${max}`;
    const total = YEAR_MAX - YEAR_MIN;
    const left = ((min - YEAR_MIN) / total) * 100;
    const right = ((max - YEAR_MIN) / total) * 100;
    dom.rangeFill.style.left = `${left}%`;
    dom.rangeFill.style.width = `${Math.max(0, right - left)}%`;
    dom.yearMinInput.style.zIndex = min === max ? "4" : "2";
    dom.yearMaxInput.style.zIndex = "3";
  }

  function renderDecadeChips() {
    dom.decadeChips.replaceChildren();
    const options = [{ value: "all", label: "全部年代" }].concat(
      DECADES.map((decade) => ({ value: String(decade), label: decadeLabel(decade) })),
    );
    for (const option of options) {
      const button = createEl("button", "filter-chip decade-chip", option.label);
      button.type = "button";
      button.dataset.decade = option.value;
      const active = String(filters.decade) === option.value;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", String(active));
      button.addEventListener("click", () => setDecade(option.value));
      dom.decadeChips.append(button);
    }
  }

  function renderGenreChips() {
    dom.genreChips.replaceChildren();
    for (const group of GROUPS) {
      const button = createEl("button", "filter-chip genre-chip");
      button.type = "button";
      button.dataset.group = group.id;
      const dot = createEl("i", "genre-dot");
      dot.style.setProperty("--dot-color", group.color);
      dot.setAttribute("aria-hidden", "true");
      button.append(dot, document.createTextNode(group.label));
      const active = filters.group === group.id;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", String(active));
      button.addEventListener("click", () => {
        if (filters.group === group.id) return;
        filters.group = group.id;
        filters.subgenre = "";
        filters.artist = "";
        renderGenreChips();
        syncFiltersAndPool();
        syncGenreSearchUi();
        closeGenreSearch();
      });
      dom.genreChips.append(button);
    }
  }

  function genreUniverse() {
    const counts = new Map();
    const groups = new Map();
    const canonicalTags = new Map();
    for (const album of ALBUMS) {
      if (!inActiveScope(album)) continue;
      if (album.y < filters.yearMin || album.y > filters.yearMax) continue;
      if (filters.group !== "all" && !album.gr.includes(filters.group)) continue;
      for (const tag of album.g || []) {
        const tagKey = normalizeSearch(tag);
        if (!canonicalTags.has(tagKey)) canonicalTags.set(tagKey, tag);
        const displayTag = canonicalTags.get(tagKey);
        counts.set(displayTag, (counts.get(displayTag) || 0) + 1);
        if (!groups.has(displayTag)) groups.set(displayTag, new Set());
        const groupSet = groups.get(displayTag);
        for (const group of album.gr || []) groupSet.add(group);
      }
    }
    return { counts, groups };
  }

  function searchGenreCandidates(query) {
    const rawQuery = normalizeSearch(query);
    const { counts, groups } = genreUniverse();
    const results = [];

    const aliasTargets = new Set();
    for (const [alias, targets] of Object.entries(GENRE_ALIASES)) {
      const normalizedAlias = normalizeSearch(alias);
      if (rawQuery && (normalizedAlias.includes(rawQuery) || rawQuery.includes(normalizedAlias))) {
        for (const target of targets) aliasTargets.add(normalizeSearch(target));
      }
    }
    const terms = [rawQuery, ...aliasTargets].filter(Boolean);

    if (!rawQuery) {
      for (const group of GROUPS) {
        if (group.id === "all") continue;
        const count = ALBUMS.filter(
          (album) =>
            inActiveScope(album)
            && album.y >= filters.yearMin
            && album.y <= filters.yearMax
            && album.gr.includes(group.id),
        ).length;
        results.push({
          type: "group",
          id: group.id,
          name: group.label,
          meta: `曲风大类 · ${group.id}`,
          count,
          score: 20 + count / Math.max(1, ALBUMS.length),
        });
      }
    } else {
      for (const group of GROUPS) {
        if (group.id === "all") continue;
        const haystacks = [normalizeSearch(group.id), normalizeSearch(group.label)];
        for (const [alias, targets] of Object.entries(GENRE_ALIASES)) {
          if (targets.some((target) => {
            const targetGroups = {
              "jazz": ["jazz"], "blues": ["jazz"], "metal": ["metal"], "punk": ["punk"],
              "electronic": ["electronic"], "electropop": ["pop", "electronic"], "synthpop": ["pop"],
              "shoegaze": ["rock"], "slowcore": ["rock"], "post-rock": ["rock"], "blackgaze": ["metal"],
              "hip hop": ["hiphop"], "rap": ["hiphop"], "r&b": ["soul"], "soul": ["soul"],
              "folk": ["folk"], "singer-songwriter": ["folk"], "country": ["country"],
              "classical": ["classical"], "ambient": ["experimental"], "experimental": ["experimental"],
              "hyperpop": ["pop"], "digicore": ["electronic"], "k-pop": ["pop"], "j-pop": ["pop"],
            };
            return (targetGroups[normalizeSearch(target)] || []).includes(group.id);
          })) {
            haystacks.push(normalizeSearch(alias));
          }
        }
        if (haystacks.some((value) => value.includes(rawQuery) || rawQuery.includes(value))) {
          const count = results.find((item) => item.type === "group" && item.id === group.id)?.count
            ?? ALBUMS.filter(
              (album) =>
                inActiveScope(album)
                && album.y >= filters.yearMin
                && album.y <= filters.yearMax
                && album.gr.includes(group.id),
            ).length;
          results.push({
            type: "group",
            id: group.id,
            name: group.label,
            meta: `曲风大类 · ${group.id}`,
            count,
            score: 10 + (normalizeSearch(group.label).startsWith(rawQuery) ? 3 : 0),
          });
        }
      }
    }

    for (const [tag, count] of counts.entries()) {
      const normalizedTag = normalizeSearch(tag);
      let matched = !rawQuery;
      if (rawQuery) {
        matched = terms.some((term) => normalizedTag.includes(term));
        if (!matched) {
          for (const [alias, targets] of Object.entries(GENRE_ALIASES)) {
            if (!normalizeSearch(alias).includes(rawQuery)) continue;
            matched = targets.some((target) => normalizedTag.includes(normalizeSearch(target)));
            if (matched) break;
          }
        }
      }
      if (!matched) continue;
      const groupIds = Array.from(groups.get(tag) || []);
      const groupLabel = filters.group !== "all"
        ? GROUPS.find((group) => group.id === filters.group)?.label
        : groupIds.slice(0, 2).map((id) => GROUP_BY_ID.get(id)?.label).filter(Boolean).join(" / ");
      let score = count / Math.max(1, ALBUMS.length);
      if (rawQuery && normalizedTag === rawQuery) score += 30;
      else if (rawQuery && normalizedTag.startsWith(rawQuery)) score += 18;
      else if (rawQuery && normalizedTag.includes(rawQuery)) score += 10;
      results.push({
        type: "subgenre",
        id: tag,
        name: tag,
        meta: groupLabel ? `细分风格 · ${groupLabel}` : "细分风格",
        count,
        score,
      });
    }

    if (rawQuery.length >= 2) {
      const artistMap = new Map();
      for (const album of ALBUMS) {
        const key = normalizeArtist(album.a);
        if (!key || !key.includes(rawQuery)) continue;
        if (!artistMap.has(key)) {
          artistMap.set(key, { name: album.a, count: 0, signal: false, live: false });
        }
        const entry = artistMap.get(key);
        entry.count += 1;
        entry.signal = entry.signal || Boolean(album.signal);
        entry.live = entry.live || Boolean(album.live);
      }
      for (const [key, entry] of artistMap.entries()) {
        let score = 40 + entry.count / 100;
        if (key === rawQuery) score = 100;
        else if (key.startsWith(rawQuery)) score = 72;
        else if (key.split(" ").some((word) => word.startsWith(rawQuery))) score = 56;
        if (entry.signal) score += 3;
        const scopeLabel = entry.signal ? "SIGNAL+" : entry.live ? "LIVE" : "完整片库";
        results.push({
          type: "artist",
          id: entry.name,
          name: entry.name,
          meta: `艺人 · ${entry.count} 张 · ${scopeLabel}`,
          count: entry.count,
          hasSignal: entry.signal,
          hasLive: entry.live,
          score,
        });
      }
    }
    return results.sort((a, b) => b.score - a.score || b.count - a.count || a.name.localeCompare(b.name, "en")).slice(0, 28);
  }

  function searchArtistCandidates(query) {
    const rawQuery = normalizeSearch(query);
    const artistMap = new Map();
    for (const album of ALBUMS) {
      const key = normalizeArtist(album.a);
      if (!key) continue;
      if (!artistMap.has(key)) {
        artistMap.set(key, { name: album.a, count: 0, signal: false, live: false });
      }
      const entry = artistMap.get(key);
      entry.count += 1;
      entry.signal = entry.signal || Boolean(album.signal);
      entry.live = entry.live || Boolean(album.live);
    }

    const results = [];
    for (const [key, entry] of artistMap.entries()) {
      let score = 0;
      if (!rawQuery) {
        score = (entry.signal ? 120 : 0) + (entry.live ? 20 : 0) + entry.count;
      } else {
        if (!key.includes(rawQuery)) continue;
        score = 40 + entry.count / 100;
        if (key === rawQuery) score = 100;
        else if (key.startsWith(rawQuery)) score = 72;
        else if (key.split(" ").some((word) => word.startsWith(rawQuery))) score = 56;
        if (entry.signal) score += 3;
      }
      const scopeLabel = entry.signal ? "SIGNAL+" : entry.live ? "LIVE" : "AOTY";
      results.push({
        type: "artist",
        id: entry.name,
        name: entry.name,
        meta: `歌手 · ${entry.count} 张 · ${scopeLabel}`,
        count: entry.count,
        score,
      });
    }
    return results.sort((a, b) => b.score - a.score || b.count - a.count || a.name.localeCompare(b.name, "en")).slice(0, 28);
  }

  function openGenreSearch(query) {
    dom.genreSearchClear.hidden = !String(query || "").trim();
    genreSearchMatches = searchArtistCandidates(query);
    genreSearchActiveIndex = -1;
    dom.genreSearchResults.replaceChildren();
    if (!genreSearchMatches.length) {
      dom.genreSearchResults.append(
        createEl("div", "genre-result-empty", `没有找到“${query.trim()}”。试试英文风格名，或只输入两个字。`),
      );
    } else {
      genreSearchMatches.forEach((result, index) => {
        const button = createEl("button", "genre-result");
        button.type = "button";
        button.setAttribute("role", "option");
        button.dataset.index = String(index);
        const main = createEl("span", "genre-result-main");
        main.append(createEl("span", "genre-result-name", result.name), createEl("span", "genre-result-meta", result.meta));
        button.append(main, createEl("span", "genre-result-count", numberFormat.format(result.count)));
        button.addEventListener("mousedown", (event) => event.preventDefault());
        button.addEventListener("click", () => selectGenreSearchResult(result));
        dom.genreSearchResults.append(button);
      });
    }
    dom.genreSearchResults.hidden = false;
    dom.genreSearchInput.setAttribute("aria-expanded", "true");
  }

  function closeGenreSearch() {
    dom.genreSearchResults.hidden = true;
    dom.genreSearchInput.setAttribute("aria-expanded", "false");
    genreSearchActiveIndex = -1;
  }

  function handleGenreSearchKeydown(event) {
    if (event.key === "Escape") {
      closeGenreSearch();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Enter"].includes(event.key)) return;
    if (dom.genreSearchResults.hidden) openGenreSearch(dom.genreSearchInput.value);
    if (!genreSearchMatches.length) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      genreSearchActiveIndex = (genreSearchActiveIndex + 1) % genreSearchMatches.length;
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      genreSearchActiveIndex = (genreSearchActiveIndex - 1 + genreSearchMatches.length) % genreSearchMatches.length;
    } else {
      event.preventDefault();
      selectGenreSearchResult(genreSearchMatches[Math.max(0, genreSearchActiveIndex)]);
      return;
    }
    const buttons = dom.genreSearchResults.querySelectorAll(".genre-result");
    buttons.forEach((button, index) => {
      const active = index === genreSearchActiveIndex;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-selected", String(active));
      if (active) button.scrollIntoView({ block: "nearest" });
    });
  }

  function selectGenreSearchResult(result) {
    if (!result) return;
    if (result.type === "artist") {
      filters.artist = result.id;
      filters.group = "all";
      filters.subgenre = "";
      filters.yearMin = YEAR_MIN;
      filters.yearMax = YEAR_MAX;
      filters.decade = "all";
      filters.minScore = 0;
      filters.mustHear = false;
      dom.scoreSelect.value = "0";
      dom.mustHearToggle.checked = false;
      dom.yearMinInput.value = String(YEAR_MIN);
      dom.yearMaxInput.value = String(YEAR_MAX);
      syncScopeTabs();
      updateYearRangeUi();
      renderDecadeChips();
      renderDecadeChart();
      renderGenreMap();
      renderGenreChips();
    } else if (result.type === "group") {
      filters.artist = "";
      filters.group = result.id;
      filters.subgenre = "";
    } else {
      filters.artist = "";
      const universe = genreUniverse();
      filters.group = filters.group !== "all" && universe.counts.has(result.id) ? filters.group : "all";
      filters.subgenre = result.id;
    }
    dom.genreSearchInput.value = "";
    dom.genreSearchClear.hidden = true;
    renderGenreChips();
    syncFiltersAndPool();
    syncGenreSearchUi();
    closeGenreSearch();
    if (result.type === "artist") {
      showToast(`已锁定歌手：${result.name} · ${numberFormat.format(eligiblePool.length)} 张`);
    } else {
      const label = result.type === "group" ? result.name : `「${result.name}」`;
      showToast(`声音类型已选：${label} · ${numberFormat.format(eligiblePool.length)} 张`);
    }
  }

  function clearGenreSearchInput() {
    dom.genreSearchInput.value = "";
    dom.genreSearchClear.hidden = true;
    syncGenreSearchUi();
    openGenreSearch("");
    dom.genreSearchInput.focus();
  }

  function syncGenreSearchUi() {
    const hasQuery = Boolean(dom.genreSearchInput.value.trim());
    dom.genreSearchClear.hidden = !hasQuery;
    dom.genreSelected.hidden = !filters.subgenre;
    dom.artistSelected.hidden = !filters.artist;
    if (filters.artist) {
      dom.artistSelectedLabel.textContent = `已选歌手：${filters.artist}`;
      dom.genreSearchHint.textContent = "已锁定歌手；点上面的 × 可以清除。";
    } else if (filters.subgenre) {
      dom.genreSelectedLabel.textContent = `已选：${filters.subgenre}`;
      dom.genreSearchHint.textContent = "已锁定细分风格；点上面的 × 可以清除。";
    } else if (filters.group !== "all") {
      const label = GROUP_BY_ID.get(filters.group)?.label || filters.group;
      dom.genreSearchHint.textContent = `当前在「${label}」中；可在上方搜索歌手锁定艺人。`;
    } else {
      dom.genreSearchHint.textContent = "输入歌手名查找；选中后会列出该歌手的全部专辑。";
    }
    if (filters.subgenre) dom.genreSelectedLabel.textContent = `已选：${filters.subgenre}`;
  }

  function setDecade(value) {
    if (value === "all") {
      filters.yearMin = YEAR_MIN;
      filters.yearMax = YEAR_MAX;
    } else {
      const decade = Number(value);
      filters.yearMin = Math.max(YEAR_MIN, decade);
      filters.yearMax = Math.min(YEAR_MAX, decade + 9);
    }
    filters.decade = value === "all" ? "all" : Number(value);
    dom.yearMinInput.value = String(filters.yearMin);
    dom.yearMaxInput.value = String(filters.yearMax);
    updateYearRangeUi();
    renderDecadeChips();
    syncDecadeChartActive();
    syncFiltersAndPool();
  }

  function handleYearInput(event) {
    let min = Number(dom.yearMinInput.value);
    let max = Number(dom.yearMaxInput.value);
    if (min > max) {
      if (event.currentTarget === dom.yearMinInput) {
        max = min;
        dom.yearMaxInput.value = String(max);
      } else {
        min = max;
        dom.yearMinInput.value = String(min);
      }
    }
    filters.yearMin = min;
    filters.yearMax = max;
    filters.decade = decadeFromRange(min, max);
    updateYearRangeUi();
    renderDecadeChips();
    syncDecadeChartActive();
    syncFiltersAndPool();
  }

  function resetFilters() {
    filters = defaultFilters();
    dom.genreSearchInput.value = "";
    renderFilterControls();
    renderDecadeChart();
    renderGenreMap();
    syncFiltersAndPool();
    syncDecadeChartActive();
    syncGenreMapActive();
    closeGenreSearch();
    showToast("筛选已重置，当前抽取范围为全部唱片。");
  }

  function resetRound() {
    roundDrawn = [];
    saveRound();
    syncFiltersAndPool();
    showToast("本轮已重置，抽过的唱片都回来了。");
  }

  function matchesWithoutRound(album, listenedSet) {
    if (!inActiveScope(album)) return false;
    if (album.y < filters.yearMin || album.y > filters.yearMax) return false;
    if (filters.group !== "all" && !album.gr.includes(filters.group)) return false;
    if (filters.subgenre && !(album.g || []).some((tag) => normalizeSearch(tag) === normalizeSearch(filters.subgenre))) return false;
    if (filters.artist && normalizeArtist(album.a) !== normalizeArtist(filters.artist)) return false;
    if (filters.minScore > 0 && (album.s == null || album.s < filters.minScore)) return false;
    if (filters.mustHear && !album.h) return false;
    if (filters.skipListened && listenedSet.has(album.i)) return false;
    return true;
  }

  function syncFiltersAndPool(options = {}) {
    const listenedSet = new Set(library.listened);
    const roundSet = new Set(roundDrawn);
    let withoutRoundCount = 0;
    eligiblePool = [];
    for (const album of ALBUMS) {
      if (!matchesWithoutRound(album, listenedSet)) continue;
      withoutRoundCount += 1;
      if (filters.noRepeat && roundSet.has(album.i)) continue;
      eligiblePool.push(album);
    }

    const poolCount = eligiblePool.length;
    const ratio = ALBUMS.length ? poolCount / ALBUMS.length : 0;
    dom.poolCount.textContent = numberFormat.format(poolCount);
    dom.mobilePoolCount.textContent = numberFormat.format(poolCount);
    dom.poolBar.style.width = `${Math.max(poolCount ? 2 : 0, Math.min(100, ratio * 100))}%`;
    const removedByRound = Math.max(0, withoutRoundCount - poolCount);
    if (filters.noRepeat && removedByRound > 0) {
      dom.poolCopy.textContent = `本轮已移出 ${removedByRound} 张`;
      dom.resetRoundBtn.hidden = false;
    } else {
      dom.poolCopy.textContent = `占整个片库 ${(ratio * 100).toFixed(ratio < 0.1 && ratio > 0 ? 1 : 0)}%`;
      dom.resetRoundBtn.hidden = !(filters.noRepeat && roundDrawn.length > 0);
    }
    dom.resetRoundBtn.hidden = !(filters.noRepeat && roundDrawn.length > 0);
    updateDrawButtons();
    if (options.save !== false) saveFilters();
  }

  function updateDrawButtons() {
    const unavailable = isDrawing || eligiblePool.length === 0;
    dom.drawBtn.disabled = unavailable;
    dom.mobileDrawBtn.disabled = unavailable;

    if (isDrawing) {
      dom.drawLabel.textContent = "正在搜索信号…";
      dom.drawKicker.textContent = "SEARCHING SIGNAL";
      dom.mobileDrawLabel.textContent = "接收中…";
    } else if (eligiblePool.length === 0) {
      dom.drawLabel.textContent = "这个频率没有信号";
      dom.drawKicker.textContent = "NO SIGNAL";
      dom.mobileDrawLabel.textContent = "没有信号";
    } else if (currentAlbum) {
      dom.drawLabel.textContent = "再抽一张";
      dom.drawKicker.textContent = "ONE MORE TRANSMISSION";
      dom.mobileDrawLabel.textContent = "再抽一张";
    } else {
      dom.drawLabel.textContent = "抽一张，就听它";
      dom.drawKicker.textContent = "TRANSMIT / SHUFFLE";
      dom.mobileDrawLabel.textContent = "抽一张";
    }

    if (eligiblePool.length === 0) {
      dom.drawHint.textContent = filters.noRepeat && roundDrawn.length
        ? "这个频率本轮已经抽完了。放宽范围，或者点右侧“重置本轮”。"
        : "这个频率暂时没有唱片。放宽年代、风格或口碑条件再试试。";
    } else if (currentAlbum) {
      dom.drawHint.textContent = "抽到就听。试听只是让你提前认识它。";
    } else {
      dom.drawHint.textContent = "每次只抽一张。先调好频率，再把播放键交出去。";
    }
  }

  // ---------- Library map ----------

  function renderDecadeChart() {
    const counts = new Map(DECADES.map((decade) => [decade, 0]));
    for (const album of ALBUMS) {
      if (!inActiveScope(album)) continue;
      const decade = Math.floor(album.y / 10) * 10;
      if (counts.has(decade)) counts.set(decade, counts.get(decade) + 1);
    }
    const max = Math.max(...counts.values(), 1);
    dom.decadeChart.replaceChildren();
    for (const decade of DECADES) {
      const count = counts.get(decade);
      const button = createEl("button", "decade-column");
      button.type = "button";
      button.dataset.decade = String(decade);
      button.setAttribute("aria-label", `${decade} 年代，${count} 张专辑，点击筛选`);
      const strong = createEl("strong", "", numberFormat.format(count));
      const track = createEl("span", "decade-column-track");
      const bar = createEl("i");
      bar.style.setProperty("--bar-height", `${Math.max(6, (count / max) * 100)}%`);
      track.append(bar);
      const label = createEl("span", "", `${String(decade).slice(2)}s`);
      button.append(strong, track, label);
      button.addEventListener("click", () => {
        setDecade(String(decade));
        scrollToRoulette();
        showToast(`已切到 ${decade === 2020 ? "2020s" : `${decade} 年代`} · 范围内 ${numberFormat.format(eligiblePool.length)} 张`);
      });
      dom.decadeChart.append(button);
    }
    syncDecadeChartActive();
  }

  function syncDecadeChartActive() {
    for (const button of dom.decadeChart.querySelectorAll(".decade-column")) {
      button.classList.toggle("is-active", String(filters.decade) === button.dataset.decade);
    }
  }

  function renderGenreMap() {
    dom.genreMapGrid.replaceChildren();
    const counts = new Map();
    for (const group of GROUPS) {
      if (group.id === "all") continue;
      let count = 0;
      for (const album of ALBUMS) {
        if (!inActiveScope(album)) continue;
        if (album.gr.includes(group.id)) count += 1;
      }
      counts.set(group.id, count);
    }
    for (const group of GROUPS) {
      if (group.id === "all") continue;
      const button = createEl("button", "genre-map-item");
      button.type = "button";
      button.dataset.group = group.id;
      button.style.setProperty("--dot-color", group.color);
      const dot = createEl("i");
      const label = createEl("span", "", group.label);
      const count = createEl("b", "", numberFormat.format(counts.get(group.id)));
      button.append(dot, label, count);
      button.addEventListener("click", () => {
        filters.group = group.id;
        filters.subgenre = "";
        filters.artist = "";
        renderGenreChips();
        syncFiltersAndPool();
        syncGenreSearchUi();
        closeGenreSearch();
        syncGenreMapActive();
        scrollToRoulette();
        showToast(`已切到「${group.label}」 · 范围内 ${numberFormat.format(eligiblePool.length)} 张`);
      });
      dom.genreMapGrid.append(button);
    }
    syncGenreMapActive();
  }

  function syncGenreMapActive() {
    for (const button of dom.genreMapGrid.querySelectorAll(".genre-map-item")) {
      button.classList.toggle("is-active", filters.group === button.dataset.group);
    }
  }

  function scrollToRoulette() {
    const section = $("roulette");
    if (section) section.scrollIntoView({ behavior: reduceMotion.matches ? "auto" : "smooth", block: "start" });
  }

  // ---------- Live current-year layer ----------

  function inferGroupsClient(tags) {
    const rules = [
      ["hiphop", /hip.?hop|\brap\b|trap|drill|plugg|cloud rap/i],
      ["metal", /metal|metalcore|deathcore|grindcore|djent|sludge|blackgaze/i],
      ["punk", /punk|hardcore|screamo|emo|crust|powerviolence/i],
      ["jazz", /jazz|bop|blues|swing|big band/i],
      ["classical", /classical|orchestr|symphony|concerto|opera|baroque|ambient chamber/i],
      ["soul", /soul|r&b|funk|motown|neo.?soul/i],
      ["country", /country|americana|bluegrass/i],
      ["world", /latin|samba|bossa|reggae|dub|afro|k-pop|j-pop|cantopop|mandopop|city pop/i],
      ["folk", /folk|singer.?songwriter|acoustic|indie folk/i],
      ["pop", /pop|hyperpop|glitchcore/i],
      ["electronic", /electronic|electronica|techno|house|trance|ambient|drone|idm|glitch|breakcore|drum and bass|jungle|dubstep|digicore|hexd|dariacore|club|deconstructed/i],
      ["experimental", /experimental|avant|noise|industrial|sound collage/i],
      ["rock", /rock|shoegaze|slowcore|grunge|metal.*gaze|nu.?gaze|krautrock/i],
    ];
    const groups = [];
    for (const tag of tags || []) {
      for (const [group, pattern] of rules) {
        if (pattern.test(tag) && !groups.includes(group)) groups.push(group);
      }
    }
    return groups.length ? groups : ["other"];
  }

  function liveAlbumKey(album) {
    return `${normalizeArtist(album.a)}|${normalizeMatchText(album.t)}`;
  }

  function refreshCatalogMetrics() {
    const mustHearCount = ALBUMS.filter((album) => album.h).length;
    const signalCount = ALBUMS.filter((album) => album.signal).length;
    const liveCount = ALBUMS.filter((album) => album.live).length;
    const genreCount = new Set(ALBUMS.flatMap((album) => album.g || [])).size;
    const minYear = Math.min(...ALBUMS.map((album) => album.y));
    const maxYear = Math.max(...ALBUMS.map((album) => album.y));
    const spanYears = maxYear - minYear + 1;
    dom.factAlbums.textContent = numberFormat.format(ALBUMS.length);
    dom.factYears.textContent = String(spanYears);
    dom.factGenres.textContent = numberFormat.format(genreCount);
    dom.mapStatAlbums.textContent = numberFormat.format(ALBUMS.length);
    dom.mapStatMustHear.textContent = numberFormat.format(mustHearCount);
    dom.mapStatYears.textContent = String(spanYears);
    dom.mapYearRange.textContent = `年 · ${minYear}—${maxYear}`;
    dom.mapStatGenres.textContent = numberFormat.format(genreCount);
    dom.unifiedLiveCount.textContent = numberFormat.format(liveCount);
    dom.unifiedSignalCount.textContent = numberFormat.format(signalCount);
    dom.unifiedAotyCount.textContent = numberFormat.format(ALBUMS.filter((album) => album.k).length);
    dom.sourcePillText.textContent = `RECEIVER ON · AOTY + SIGNAL+ 1955—${Math.max(maxYear, LIVE_YEAR)}`;
    dom.deckArchiveChip.textContent = `ARCHIVE / ${numberFormat.format(ALBUMS.length)}`;
  }

  function mergeLiveAlbums(items) {
    const byKey = new Map(ALBUMS.map((album) => [liveAlbumKey(album), album]));
    let added = 0;
    let upgraded = 0;
    for (const item of items || []) {
      const title = String(item.t || "").trim();
      const artist = String(item.a || "").trim();
      const year = Number(item.y);
      if (!title || !artist || !Number.isFinite(year)) continue;
      const genres = [];
      const genreKeys = new Set();
      for (const rawTag of item.g || []) {
        const tag = String(rawTag).trim();
        const tagKey = normalizeSearch(tag);
        if (tag && tagKey && !genreKeys.has(tagKey)) {
          genreKeys.add(tagKey);
          genres.push(tag);
        }
      }
      const groups = Array.from(new Set(item.gr?.length ? item.gr : inferGroupsClient(genres)));
      const key = `${normalizeArtist(artist)}|${normalizeMatchText(title)}`;
      const existing = byKey.get(key);
      if (existing) {
        existing.live = true;
        // LIVE feeds only contain albums issued in the requested year. When a
        // static/upgraded entry referred to the same record, the live year is
        // authoritative (e.g. Lucy Bedroque's "C" is a 2026 album).
        existing.y = year;
        existing.src = item.src || existing.src || "Live";
        existing.liveAt = item.liveAt || existing.liveAt;
        if (!existing.c && item.c) existing.c = item.c;
        if (!existing.ap && item.ap) existing.ap = item.ap;
        if (!existing.cid && item.cid) existing.cid = item.cid;
        existing.g = [...(existing.g || [])];
        const existingTagKeys = new Set(existing.g.map((tag) => normalizeSearch(tag)));
        for (const tag of genres) {
          const tagKey = normalizeSearch(tag);
          if (!existingTagKeys.has(tagKey)) {
            existingTagKeys.add(tagKey);
            existing.g.push(tag);
          }
        }
        existing.gr = Array.from(new Set([...(existing.gr || []), ...groups]));
        upgraded += 1;
        continue;
      }

      let id = Number(item.i);
      if (!Number.isFinite(id)) id = 4_000_000 + ALBUMS.length + added + 1;
      while (ALBUM_BY_ID.has(id)) id += 1;
      const album = {
        i: id,
        t: title,
        a: artist,
        y: year,
        s: null,
        r: 0,
        g: genres,
        gr: groups,
        h: false,
        k: null,
        signal: false,
        live: true,
        src: item.src || "Live",
        liveAt: item.liveAt || new Date().toISOString(),
        u: item.u || `https://www.albumoftheyear.org/search/?q=${encodeURIComponent(`${artist} ${title}`)}`,
      };
      if (item.c) album.c = item.c;
      if (item.ap) album.ap = item.ap;
      if (item.cid) album.cid = Number(item.cid);
      if (item.n) album.n = Number(item.n);
      ALBUMS.push(applyDeveloperCoverOverride(album));
      ALBUM_BY_ID.set(id, album);
      byKey.set(key, album);
      added += 1;
    }
    return { added, upgraded };
  }

  async function loadLiveCatalog() {
    if (liveState === "loading" || liveState === "ready") return;
    liveState = "loading";
    syncScopeTabs();
    updateDrawButtons();
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 35000);
    try {
      const response = await fetch(`/api/live?year=${LIVE_YEAR}`, {
        signal: controller.signal,
        cache: "no-store",
        headers: { Accept: "application/json" },
      });
      if (!response.ok) throw new Error(`Live endpoint returned ${response.status}`);
      const payload = await response.json();
      if (!Array.isArray(payload.albums) || !payload.albums.length) throw new Error("Live catalog is empty");
      liveGeneratedAt = payload.generatedAt || new Date().toISOString();
      const changes = mergeLiveAlbums(payload.albums);
      safeSet(localStorage, LIVE_CACHE_KEY, payload.albums.slice(0, 450));
      liveState = "ready";
      refreshCatalogMetrics();
      renderDecadeChart();
      renderGenreMap();
      renderDecadeChips();
      renderGenreChips();
      syncScopeTabs();
      syncFiltersAndPool({ save: false });
      syncGenreSearchUi();
      if (!currentAlbum) restoreLastAlbum();
      else if (currentAlbum.live) {
        renderAlbum(currentAlbum, { animate: false, recordCounter: Math.max(1, library.history.length) });
      }
      updateDrawButtons();
      showToast(`LIVE ${LIVE_YEAR} 已并入总池：新增/更新 ${changes.added + changes.upgraded} 张。`);
    } catch {
      liveState = "error";
      syncScopeTabs();
      updateDrawButtons();
      showToast("LIVE 实时源暂时不可用；历史榜与 SIGNAL+ 仍可直接抽取。");
    } finally {
      window.clearTimeout(timer);
    }
  }

  // ---------- Covers ----------

  function hashNumber(album) {
    let hash = (album.i * 2654435761) >>> 0;
    hash ^= hash >>> 15;
    hash = Math.imul(hash, 2246822519);
    hash ^= hash >>> 13;
    return hash >>> 0;
  }

  function xmlEscape(value) {
    return String(value)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&apos;");
  }

  function wrapCoverText(input, maxUnits, maxLines) {
    const text = String(input || "").replace(/\s+/g, " ").trim();
    if (!text) return [""];
    const tokens = text.includes(" ") ? text.split(" ") : Array.from(text);
    const lines = [];
    let line = "";
    const units = (value) => Array.from(value).reduce((sum, char) => sum + (/[\u2e80-\u9fff\uf900-\ufaff]/.test(char) ? 1.75 : 0.62), 0);
    for (const token of tokens) {
      const joiner = text.includes(" ") ? " " : "";
      const next = line ? `${line}${joiner}${token}` : token;
      if (units(next) <= maxUnits || !line) {
        line = next;
      } else {
        lines.push(line);
        line = token;
      }
      if (lines.length === maxLines) break;
    }
    if (lines.length < maxLines && line) lines.push(line);
    if (lines.length === 0) lines.push(text.slice(0, 8));
    if (lines.join(" ").length < text.length) {
      const last = lines[maxLines - 1];
      lines[maxLines - 1] = `${last.slice(0, Math.max(1, last.length - 1))}…`;
    }
    return lines;
  }

  function makeGeneratedCover(album) {
    const palettes = [
      ["#f0ede6", "#11110f", "#dc2626", "#d7d2c9"],
      ["#151513", "#f2efe8", "#e23636", "#2b2a26"],
      ["#dedbd3", "#11110f", "#dc2626", "#bdb8ae"],
      ["#25231f", "#f2efe8", "#e54940", "#89847a"],
      ["#ebe8e0", "#11110f", "#dc2626", "#a29c92"],
      ["#1b1b18", "#f4f1ea", "#d83a35", "#777268"],
    ];
    const hash = hashNumber(album);
    const [bg, ink, red, soft] = palettes[hash % palettes.length];
    const variant = Math.floor(hash / 7) % 6;
    const year = String(album.y);
    const artist = xmlEscape(wrapCoverText(album.a.toUpperCase(), 25, 1)[0]);
    const titleLines = wrapCoverText(album.t, 13.4, 3).map((line) => xmlEscape(line));
    const titleSize = titleLines.length >= 3 ? 55 : titleLines.length === 2 ? 64 : 72;
    const titleStart = 590 - (titleLines.length - 1) * titleSize * 0.94;
    const titleMarkup = titleLines
      .map(
        (line, index) =>
          `<text x="40" y="${(titleStart + index * titleSize * 0.94).toFixed(1)}" font-family="Manrope,'Microsoft YaHei','PingFang SC',sans-serif" font-size="${titleSize}" font-weight="800" letter-spacing="-3.2" fill="${ink}">${line}</text>`,
      )
      .join("");
    const catalog = String((album.i % 900) + 100).padStart(3, "0");
    const commonDefs = `
      <pattern id="dots" width="8" height="8" patternUnits="userSpaceOnUse">
        <circle cx="2" cy="2" r="1.35" fill="${ink}" opacity=".24"/>
      </pattern>
      <pattern id="lines" width="7" height="7" patternUnits="userSpaceOnUse">
        <path d="M0 7 7 0" stroke="${ink}" stroke-width="1" opacity=".17"/>
      </pattern>
    `;
    let shapes = "";
    if (variant === 0) {
      shapes = `
        <rect x="0" y="0" width="640" height="252" fill="url(#dots)" opacity=".7"/>
        <g fill="none" stroke="${ink}" stroke-width="2">
          <circle cx="495" cy="157" r="185" opacity=".85"/>
          <circle cx="495" cy="157" r="142" opacity=".62"/>
          <circle cx="495" cy="157" r="98" opacity=".42"/>
          <circle cx="495" cy="157" r="54" opacity=".28"/>
        </g>
        <circle cx="495" cy="157" r="12" fill="${red}"/>
        <path d="M498 8v300" stroke="${ink}" stroke-width="2" opacity=".68"/>
        <rect x="36" y="142" width="122" height="26" fill="${red}"/>
        <text x="97" y="160" text-anchor="middle" font-family="'DM Mono',monospace" font-size="11" letter-spacing="2" fill="${bg}">ON AIR</text>
      `;
    } else if (variant === 1) {
      shapes = `
        <rect x="0" y="0" width="640" height="238" fill="${soft}"/>
        <rect x="0" y="0" width="640" height="238" fill="url(#lines)" opacity=".55"/>
        <text x="34" y="208" font-family="Georgia,serif" font-size="198" font-style="italic" font-weight="500" letter-spacing="-11" fill="${ink}">${xmlEscape(album.a.slice(0, 1).toUpperCase())}</text>
        <text x="548" y="177" text-anchor="end" font-family="'DM Mono',monospace" font-size="58" font-weight="500" letter-spacing="-3" fill="${ink}">${catalog}</text>
        <rect x="546" y="196" width="58" height="16" fill="${red}"/>
      `;
    } else if (variant === 2) {
      shapes = `
        <rect x="0" y="0" width="640" height="238" fill="url(#dots)" opacity=".75"/>
        <g fill="${ink}">
          <rect x="34" y="38" width="168" height="16"/>
          <rect x="34" y="68" width="566" height="4"/>
          <rect x="34" y="92" width="566" height="4"/>
          <rect x="34" y="116" width="566" height="4"/>
          <rect x="34" y="140" width="566" height="4"/>
        </g>
        <rect x="384" y="34" width="150" height="150" fill="${bg}" stroke="${ink}" stroke-width="2"/>
        <circle cx="459" cy="109" r="48" fill="${ink}"/>
        <circle cx="459" cy="109" r="11" fill="${red}"/>
        <text x="36" y="213" font-family="'DM Mono',monospace" font-size="11" letter-spacing="3.5" fill="${ink}">RECEIVER / TRANSMITTER</text>
      `;
    } else if (variant === 3) {
      shapes = `
        <rect x="0" y="0" width="640" height="240" fill="${soft}"/>
        <path d="M0 232C110 184 182 193 275 163c112-36 157-79 365-105v182H0Z" fill="${bg}" opacity=".7"/>
        <g fill="none" stroke="${ink}" stroke-width="1.6" opacity=".72">
          <path d="M-20 95c124-39 207-4 311-31S462 15 665 41"/>
          <path d="M-20 115c126-38 218 5 328-27s187-42 362-26"/>
          <path d="M-20 143c132-28 226 11 343-20s194-30 337-23"/>
        </g>
        <rect x="425" y="165" width="176" height="34" fill="${red}"/>
        <text x="513" y="187" text-anchor="middle" font-family="'DM Mono',monospace" font-size="11" letter-spacing="2.4" fill="${bg}">NO SIGNAL</text>
      `;
    } else if (variant === 4) {
      shapes = `
        <circle cx="440" cy="118" r="208" fill="${soft}"/>
        <circle cx="440" cy="118" r="165" fill="none" stroke="${ink}" stroke-width="20" opacity=".86"/>
        <circle cx="440" cy="118" r="112" fill="none" stroke="${ink}" stroke-width="20" opacity=".75"/>
        <circle cx="440" cy="118" r="59" fill="none" stroke="${ink}" stroke-width="20" opacity=".68"/>
        <circle cx="440" cy="118" r="17" fill="${red}"/>
        <path d="M44 58h186M44 70h120" stroke="${ink}" stroke-width="2"/>
        <text x="44" y="106" font-family="Georgia,serif" font-size="57" font-style="italic" font-weight="500" fill="${ink}">static</text>
        <text x="46" y="137" font-family="'DM Mono',monospace" font-size="9" letter-spacing="3" fill="${ink}">IS A FREQUENCY TOO</text>
      `;
    } else {
      shapes = `
        <rect x="0" y="0" width="640" height="246" fill="${ink}"/>
        <rect x="0" y="0" width="640" height="246" fill="url(#dots)" opacity=".44"/>
        <g fill="${bg}">
          <circle cx="500" cy="118" r="176"/>
          <circle cx="500" cy="118" r="139" fill="none" stroke="${ink}" stroke-width="1.6" opacity=".55"/>
          <circle cx="500" cy="118" r="102" fill="none" stroke="${ink}" stroke-width="1.6" opacity=".55"/>
          <circle cx="500" cy="118" r="65" fill="none" stroke="${ink}" stroke-width="1.6" opacity=".55"/>
        </g>
        <circle cx="500" cy="118" r="15" fill="${red}"/>
        <text x="38" y="72" font-family="'DM Mono',monospace" font-size="10" letter-spacing="3.2" fill="${bg}">ENCRYPTED BROADCAST</text>
        <text x="36" y="164" font-family="Georgia,serif" font-size="116" font-style="italic" font-weight="500" letter-spacing="-5" fill="${bg}">dead air</text>
        <rect x="38" y="190" width="74" height="18" fill="${red}"/>
      `;
    }
    const svg = `
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 640">
        <defs>${commonDefs}</defs>
        <rect width="640" height="640" fill="${bg}"/>
        ${shapes}
        <rect x="0" y="0" width="640" height="640" fill="none" stroke="${ink}" stroke-opacity=".17" stroke-width="2"/>
        <text x="40" y="47" font-family="'DM Mono',monospace" font-size="11" font-weight="500" letter-spacing="2.2" fill="${ink}">ENCORE ARCHIVE / ${catalog}</text>
        <text x="600" y="47" text-anchor="end" font-family="'DM Mono',monospace" font-size="11" letter-spacing="2.2" fill="${ink}">${year}</text>
        <line x1="40" y1="342" x2="600" y2="342" stroke="${ink}" stroke-width="1" opacity=".32"/>
        <text x="40" y="381" font-family="Manrope,'Microsoft YaHei',sans-serif" font-size="16" font-weight="700" letter-spacing="2.1" fill="${ink}">${artist}</text>
        ${titleMarkup}
        <line x1="40" y1="611" x2="600" y2="611" stroke="${ink}" stroke-width="1" opacity=".32"/>
        <text x="40" y="627" font-family="'DM Mono',monospace" font-size="8.5" letter-spacing="2.1" fill="${ink}">TRANSMISSION ${catalog} · SIDE A · MONO</text>
        <circle cx="596" cy="624" r="4" fill="${red}"/>
      </svg>
    `;
    return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
  }

  function makePlaceholderCover() {
    const svg = `
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 640">
        <defs>
          <pattern id="p-dots" width="8" height="8" patternUnits="userSpaceOnUse">
            <circle cx="2" cy="2" r="1.2" fill="#f6f3ee" opacity=".2"/>
          </pattern>
        </defs>
        <rect width="640" height="640" fill="#141412"/>
        <rect width="640" height="640" fill="url(#p-dots)" opacity=".52"/>
        <g fill="none" stroke="#f2efe8" opacity=".28">
          <circle cx="544" cy="78" r="188" stroke-width="1.2"/>
          <circle cx="544" cy="78" r="143" stroke-width="1.2"/>
          <circle cx="544" cy="78" r="98" stroke-width="1.2"/>
          <circle cx="544" cy="78" r="53" stroke-width="1.2"/>
        </g>
        <circle cx="544" cy="78" r="9" fill="#dc2626"/>
        <text x="38" y="53" font-family="'DM Mono',monospace" font-size="11" letter-spacing="2.5" fill="#f2efe8">ENCORE / RECEIVER 001</text>
        <text x="38" y="82" font-family="'DM Mono',monospace" font-size="9" letter-spacing="2" fill="#f2efe8" opacity=".5">WAITING FOR TRANSMISSION</text>
        <line x1="40" y1="527" x2="600" y2="527" stroke="#f2efe8" opacity=".3"/>
        <text x="40" y="587" font-family="Georgia,serif" font-size="54" font-style="italic" font-weight="500" fill="#f2efe8">stay tuned.</text>
        <text x="42" y="615" font-family="'DM Mono',monospace" font-size="9" letter-spacing="2.2" fill="#f2efe8" opacity=".6">RANDOM IS A FEATURE · NO SKIP</text>
        <rect x="584" y="475" width="18" height="18" fill="#dc2626"/>
      </svg>
    `;
    return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
  }

  function setCoverBackground(dataUri, label) {
    dom.coverArt.style.backgroundImage = `url("${dataUri}")`;
    dom.coverArt.replaceChildren();
    dom.coverCard.setAttribute("aria-label", label);
  }

  function renderInitialCover() {
    currentArtworkUrl = "";
    setCoverBackground(makePlaceholderCover(), "等待抽取的专辑封面");
    dom.coverQuestion.hidden = false;
    dom.mustSticker.hidden = true;
    dom.coverLoading.hidden = true;
  }

  function showGeneratedCover(album, label) {
    currentArtworkUrl = "";
    setCoverBackground(
      makeGeneratedCover(album),
      label || `${album.a}《${album.t}》的生成式备用封面`,
    );
  }

  function showArtwork(album, url) {
    currentArtworkUrl = url;
    dom.coverLoading.hidden = false;
    dom.coverArt.replaceChildren();
    dom.coverArt.style.backgroundImage = `url("${makeGeneratedCover(album)}")`;
    const image = new Image();
    image.alt = "";
    image.decoding = "async";
    image.referrerPolicy = "no-referrer";
    image.addEventListener(
      "load",
      () => {
        if (currentAlbum?.i !== album.i) return;
        dom.coverLoading.hidden = true;
      },
      { once: true },
    );
    image.addEventListener(
      "error",
      () => {
        if (currentAlbum?.i === album.i) dom.coverLoading.hidden = true;
        image.remove();
      },
      { once: true },
    );
    image.src = url;
    dom.coverArt.append(image);
    dom.coverCard.setAttribute("aria-label", `${album.a}《${album.t}》专辑封面`);
  }

  // ---------- Drawing ----------

  function secureRandomInt(max) {
    if (!Number.isInteger(max) || max <= 0) return 0;
    if (max === 1) return 0;
    const cryptoApi = window.crypto || window.msCrypto;
    if (!cryptoApi?.getRandomValues) return Math.floor(Math.random() * max);
    const limit = Math.floor(0x100000000 / max) * max;
    const buffer = new Uint32Array(1);
    do {
      cryptoApi.getRandomValues(buffer);
    } while (buffer[0] >= limit);
    return buffer[0] % max;
  }

  function pauseAudio() {
    previewToken += 1;
    previewLoading = false;
    previewPlaying = false;
    dom.previewAudio.pause();
    dom.previewAudio.removeAttribute("src");
    try {
      dom.previewAudio.load();
    } catch {
      // Ignoring load failures is safe here; the src is already cleared.
    }
    dom.stageCard.classList.remove("is-playing");
    dom.previewBtn.classList.remove("is-playing", "is-loading");
    dom.previewPlayer.hidden = true;
    dom.previewProgress.style.width = "0%";
    dom.previewTime.textContent = "0:00 / 0:30";
    dom.previewLabel.textContent = currentEnrichment?.matched === false && currentEnrichment?.status === "ok"
      ? "暂无试听"
      : "试听 30 秒";
  }

  async function drawAlbum() {
    if (isDrawing || eligiblePool.length === 0) return;
    const roundPool = eligiblePool.slice();
    let candidates = roundPool;
    if (currentAlbum && roundPool.length > 1) {
      const withoutCurrent = roundPool.filter((album) => album.i !== currentAlbum.i);
      if (withoutCurrent.length) candidates = withoutCurrent;
    }

    isDrawing = true;
    drawSequence += 1;
    const sequence = drawSequence;
    pauseAudio();
    clearInterval(spinTimer);
    clearTimeout(revealTimer);
    dom.stageCard.classList.remove("is-revealing", "is-playing");
    dom.stageCard.classList.add("is-drawing");
    dom.resultEmpty.hidden = true;
    dom.resultContent.hidden = false;
    dom.coverQuestion.hidden = true;
    dom.coverLoading.hidden = true;
    updateDrawButtons();
    dom.drawLabel.textContent = "正在搜索信号…";
    dom.mobileDrawLabel.textContent = "接收中…";

    const spinDuration = reduceMotion.matches ? 60 : 980;
    const startedAt = performance.now();
    let previewIndex = secureRandomInt(candidates.length);
    showGeneratedCover(candidates[previewIndex]);
    dom.resultKicker.textContent = "SEARCHING THE ARCHIVE";
    dom.resultArtist.textContent = "正在调频…";
    dom.resultTitle.textContent = "等一段新的信号靠近";
    dom.resultMeta.replaceChildren();
    dom.resultGenres.replaceChildren();
    if (!reduceMotion.matches) {
      spinTimer = window.setInterval(() => {
        previewIndex = (previewIndex + 1 + secureRandomInt(Math.max(1, candidates.length - 1))) % candidates.length;
        showGeneratedCover(candidates[previewIndex]);
        dom.coverCard.setAttribute("aria-label", "接收机正在搜索唱片");
      }, 88);
    }

    const remaining = Math.max(0, spinDuration - (performance.now() - startedAt));
    await new Promise((resolve) => window.setTimeout(resolve, remaining));
    clearInterval(spinTimer);
    if (sequence !== drawSequence) return;

    const chosen = candidates[secureRandomInt(candidates.length)];
    isDrawing = false;
    dom.stageCard.classList.remove("is-drawing");
    library.history.unshift({ id: chosen.i, at: Date.now() });
    library.history = library.history.slice(0, MAX_HISTORY);
    if (filters.noRepeat && !roundDrawn.includes(chosen.i)) {
      roundDrawn.unshift(chosen.i);
      roundDrawn = roundDrawn.slice(0, MAX_HISTORY);
    }
    saveLibrary();
    saveRound();
    renderAlbum(chosen, { animate: true, recordCounter: library.history.length });
    syncLibraryUi();
    syncFiltersAndPool();
  }

  function renderAlbum(album, options = {}) {
    currentAlbum = album;
    currentEnrichment = null;
    currentPreviewMeta = null;
    pauseAudio();
    safeSet(localStorage, RESULT_KEY, { id: album.i, at: Date.now() });

    const counter = options.recordCounter ?? Math.max(1, library.history.length);
    dom.drawCounter.textContent = `NO. ${String(counter).padStart(3, "0")}`;
    dom.coverQuestion.hidden = true;
    const sticker = album.live
      ? `LIVE<br>${album.y}`
      : album.sig === "deadAir"
        ? "deadAir"
        : album.signal
          ? "SIGNAL+"
          : album.h
            ? "MUST<br>HEAR"
            : "";
    dom.mustSticker.hidden = !sticker;
    if (sticker) dom.mustSticker.innerHTML = sticker;
    dom.resultEmpty.hidden = true;
    dom.resultContent.hidden = false;
    dom.resultKicker.textContent = album.live
      ? `LIVE ${album.y} · ${album.src || "CURRENT RELEASE"}`
      : album.sig === "deadAir"
        ? `deadAir ${album.cat || "CATALOG"} · SIGNAL+`
        : album.signal
          ? `SIGNAL+ · UNDERGROUND RECEPTION · ${album.y}`
          : `${album.h ? "AOTY MUST HEAR" : "RANDOM RECEPTION"} · ${album.y} 年度榜 #${album.k}`;
    dom.resultArtist.textContent = album.a;
    dom.resultTitle.textContent = album.t;
    dom.resultScore.textContent = album.s != null ? String(album.s) : album.live ? "NEW" : "S+";
    dom.resultScoreLabel.innerHTML = album.s != null
      ? "AOTY<br>用户均分"
      : album.live
        ? "LIVE<br>实时新作"
        : "SIGNAL+<br>地下精选";
    dom.aotyLink.href = album.u;
    dom.aotyLink.querySelector("span").textContent = album.k ? "去 AOTY 看详情" : "去 AOTY 搜索";
    dom.aotyLink.setAttribute("aria-label", `在 Album of the Year 搜索 ${album.a} 的《${album.t}》`);
    dom.appleLink.hidden = true;
    dom.appleLink.href = "#";
    dom.previewBtn.classList.remove("is-playing", "is-loading", "is-unavailable");
    dom.previewBtn.removeAttribute("aria-disabled");
    dom.previewLabel.textContent = "试听 30 秒";
    dom.previewCaption.textContent = "正在寻找 30 秒试听…";
    dom.ratingCount.textContent = album.r
      ? `${numberFormat.format(album.r)} 人参与评分`
      : album.live
        ? `LIVE · ${album.src || "实时新发行"}`
        : "SIGNAL+ · 暂无 AOTY 评分";
    dom.coverLoading.hidden = false;

    dom.resultMeta.replaceChildren();
    const metaItems = [`${album.y} 年发行`];
    if (album.k) metaItems.push(`${album.y} 年度用户榜 #${album.k}`);
    else metaItems.push(album.live ? `LIVE ${album.y} · 实时入库` : "SIGNAL+ 地下精选");
    if (album.n) metaItems.push(`${album.n} 首`);
    if (album.l) metaItems.push(formatDuration(album.l));
    for (const item of metaItems) dom.resultMeta.append(createEl("span", "", item));

    dom.resultGenres.replaceChildren();
    const albumGenres = album.g || [];
    const visibleGenres = albumGenres.slice(0, 5);
    for (const genre of visibleGenres) dom.resultGenres.append(createEl("span", "genre-tag", genre));
    if (albumGenres.length > visibleGenres.length) {
      dom.resultGenres.append(createEl("span", "genre-tag is-more", `+${albumGenres.length - visibleGenres.length}`));
    }
    if (!albumGenres.length) dom.resultGenres.append(createEl("span", "genre-tag is-more", "暂未标注细分风格"));

    dom.redrawBtn.hidden = false;
    syncResultButtons();
    showGeneratedCover(album);
    dom.stageCard.classList.remove("is-revealing");
    if (options.animate !== false) {
      void dom.stageCard.offsetWidth;
      dom.stageCard.classList.add("is-revealing");
      revealTimer = window.setTimeout(() => dom.stageCard.classList.remove("is-revealing"), 760);
    }
    updateDrawButtons();
    hydrateAlbum(album, drawSequence);
  }

  function showAlbumFromLibrary(album) {
    if (!album) return;
    drawSequence += 1;
    closeDrawer();
    renderAlbum(album, { animate: true });
    scrollToRoulette();
  }

  function restoreLastAlbum() {
    const saved = safeParse(localStorage, RESULT_KEY, null);
    const id = Number(typeof saved === "object" && saved ? saved.id : saved);
    const album = ALBUM_BY_ID.get(id);
    if (!album) return false;
    drawSequence += 1;
    renderAlbum(album, { animate: false, recordCounter: Math.max(1, library.history.length) });
    return true;
  }

  // ---------- iTunes enrichment ----------

  function normalizeMatchText(value) {
    return String(value || "")
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/&/g, " and ")
      .replace(/\b(feat|featuring|ft\.?)\b.*$/i, " ")
      .replace(
        /\b(deluxe|expanded|special|anniversary|remaster(?:ed)?|edition|version|bonus|explicit|clean|mono|stereo|collectors?)\b/g,
        " ",
      )
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function normalizeArtist(value) {
    return normalizeMatchText(value).replace(/^the /, "").trim();
  }

  function bigramCounts(value) {
    const counts = new Map();
    const compact = value.replace(/\s+/g, " ");
    for (let index = 0; index < compact.length - 1; index += 1) {
      const pair = compact.slice(index, index + 2);
      counts.set(pair, (counts.get(pair) || 0) + 1);
    }
    return { counts, total: Math.max(0, compact.length - 1) };
  }

  function diceSimilarity(a, b) {
    if (!a || !b) return 0;
    if (a === b) return 1;
    const aTokens = new Set(a.split(" ").filter(Boolean));
    const bTokens = new Set(b.split(" ").filter(Boolean));
    let tokenIntersection = 0;
    for (const token of aTokens) if (bTokens.has(token)) tokenIntersection += 1;
    const tokenScore = (2 * tokenIntersection) / Math.max(1, aTokens.size + bTokens.size);
    const ga = bigramCounts(a);
    const gb = bigramCounts(b);
    let overlap = 0;
    for (const [pair, count] of ga.counts) overlap += Math.min(count, gb.counts.get(pair) || 0);
    const bigramScore = ga.total + gb.total ? (2 * overlap) / (ga.total + gb.total) : 0;
    const containment = a.includes(b) || b.includes(a) ? 0.86 : 0;
    return Math.max(tokenScore * 0.58 + bigramScore * 0.42, containment);
  }

  function candidateYear(candidate) {
    const match = String(candidate.releaseDate || "").match(/(\d{4})/);
    return match ? Number(match[1]) : null;
  }

  function scoreCandidate(album, candidate) {
    const targetTitle = normalizeMatchText(album.t);
    const targetArtist = normalizeArtist(album.a);
    const title = normalizeMatchText(candidate.collectionName);
    const artist = normalizeArtist(candidate.artistName);
    const titleSimilarity = diceSimilarity(targetTitle, title);
    let artistSimilarity = diceSimilarity(targetArtist, artist);
    if (artist.includes(targetArtist) || targetArtist.includes(artist)) {
      artistSimilarity = Math.max(artistSimilarity, 0.9);
    }
    const year = candidateYear(candidate);
    const yearSimilarity = year ? Math.max(0, 1 - Math.abs(year - album.y) / 6) : 0.45;
    const total = titleSimilarity * 0.58 + artistSimilarity * 0.35 + yearSimilarity * 0.07;
    const yearAcceptable = !year || Math.abs(year - album.y) <= 3;
    const accepted =
      (titleSimilarity >= 0.86 && artistSimilarity >= 0.42 && yearAcceptable) ||
      (titleSimilarity >= 0.72 && artistSimilarity >= 0.64) ||
      (titleSimilarity >= 0.95 && artistSimilarity >= 0.28 && yearAcceptable);
    return { total, accepted, titleSimilarity, artistSimilarity, yearSimilarity };
  }

  function upscaleArtwork(url) {
    return String(url || "").replace(/\/\d+x\d+bb(-\d+)?\.(jpg|png)$/i, "/600x600bb$1.$2");
  }

  async function fetchJson(url, timeout = 9000) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeout);
    try {
      const response = await fetch(url, { signal: controller.signal, headers: { Accept: "application/json" } });
      if (!response.ok) throw new Error(`Request failed: ${response.status}`);
      return await response.json();
    } finally {
      window.clearTimeout(timer);
    }
  }

  function readEnrichment(albumId) {
    const cached = safeParse(localStorage, `${ENRICH_PREFIX}${albumId}`, null);
    if (!cached || typeof cached !== "object") return null;
    if (Number(cached.expiresAt) < Date.now()) {
      try {
        localStorage.removeItem(`${ENRICH_PREFIX}${albumId}`);
      } catch {
        // Ignore storage cleanup failures.
      }
      return null;
    }
    return cached;
  }

  function writeEnrichment(albumId, data) {
    const record = { ...data, expiresAt: Date.now() + (data.matched ? ENRICH_TTL : NEGATIVE_TTL) };
    safeSet(localStorage, `${ENRICH_PREFIX}${albumId}`, record);
    return record;
  }

  async function lookupEnrichment(album) {
    const query = `${album.a} ${album.t}`.slice(0, 150);
    const params = new URLSearchParams({
      term: query,
      entity: "album",
      limit: "12",
      country: "US",
    });
    const payload = await fetchJson(`https://itunes.apple.com/search?${params.toString()}`);
    const results = Array.isArray(payload?.results) ? payload.results : [];
    let best = null;
    let bestScore = null;
    for (const candidate of results) {
      const score = scoreCandidate(album, candidate);
      if (score.accepted && (!bestScore || score.total > bestScore.total)) {
        best = candidate;
        bestScore = score;
      }
    }
    if (!best) {
      return writeEnrichment(album.i, {
        status: "ok",
        matched: !STATIC_MODE,
        artwork: STATIC_MODE
          ? ""
          : `/api/topsters-cover?${new URLSearchParams({ artist: album.a, title: album.t }).toString()}`,
        appleUrl: "",
        collectionId: null,
        matchedTitle: album.t,
        matchedArtist: album.a,
        previewUrl: "",
        previewTrack: "",
        previewArtist: "",
      });
    }
    return writeEnrichment(album.i, {
      status: "ok",
      matched: true,
      artwork: upscaleArtwork(best.artworkUrl100),
      appleUrl: best.collectionViewUrl || "",
      collectionId: best.collectionId || null,
      matchedTitle: best.collectionName || "",
      matchedArtist: best.artistName || "",
      previewUrl: "",
      previewTrack: "",
      previewArtist: "",
    });
  }

  async function hydrateAlbum(album, sequence) {
    const cached = readEnrichment(album.i);
    if (album.c) {
      const direct = {
        ...(cached || {}),
        status: "ok",
        matched: true,
        artwork: album.c,
        appleUrl: album.ap || cached?.appleUrl || "",
        collectionId: album.cid || cached?.collectionId || null,
      };
      if (currentAlbum?.i === album.i && sequence === drawSequence) applyEnrichment(album, direct);
      if (album.cid || cached?.previewUrl || cached?.status === "ok") return;
    } else if (cached) {
      if (currentAlbum?.i === album.i && sequence === drawSequence) applyEnrichment(album, cached);
      return;
    }
    try {
      const data = await lookupEnrichment(album);
      if (currentAlbum?.i === album.i && sequence === drawSequence) applyEnrichment(album, data);
    } catch {
      if (currentAlbum?.i === album.i && sequence === drawSequence) {
        applyEnrichment(album, {
          status: "error",
          matched: false,
          artwork: "",
          appleUrl: "",
          collectionId: null,
        });
      }
    }
  }

  function applyEnrichment(album, data) {
    currentEnrichment = data;
    if (data.status === "ok" && data.matched && data.artwork) {
      showArtwork(album, data.artwork);
      if (data.appleUrl) {
        dom.appleLink.href = data.appleUrl;
        dom.appleLink.hidden = false;
      }
      if (data.collectionId) {
        dom.previewBtn.classList.remove("is-unavailable");
        dom.previewBtn.removeAttribute("aria-disabled");
      } else {
        dom.previewBtn.classList.add("is-unavailable");
        dom.previewBtn.setAttribute("aria-disabled", "true");
        dom.previewLabel.textContent = "暂无试听";
      }
    } else {
      dom.coverLoading.hidden = true;
      dom.appleLink.hidden = true;
      if (data.status === "ok") {
        dom.previewBtn.classList.add("is-unavailable");
        dom.previewBtn.setAttribute("aria-disabled", "true");
        dom.previewLabel.textContent = "暂无试听";
      }
    }
  }

  // ---------- Preview ----------

  async function togglePreview() {
    if (!currentAlbum || previewLoading) return;
    const album = currentAlbum;
    const enrichment = currentEnrichment;

    if (previewPlaying) {
      dom.previewAudio.pause();
      return;
    }
    if (dom.previewAudio.getAttribute("src") && previewPlaying === false && dom.previewAudio.currentTime > 0) {
      try {
        await dom.previewAudio.play();
      } catch {
        showToast("浏览器拦截了播放，请再点一次试听。");
      }
      return;
    }
    if (!enrichment || enrichment.status === "error") {
      showToast("试听源刚才没连上，可以点 AOTY 查看专辑信息。");
      return;
    }
    if (!enrichment.matched || !enrichment.collectionId) {
      showToast("Apple 曲库暂时没匹配到这张专辑的试听，去 AOTY 看看吧。");
      return;
    }

    const token = ++previewToken;
    previewLoading = true;
    dom.previewBtn.classList.add("is-loading");
    dom.previewBtn.setAttribute("aria-disabled", "true");
    dom.previewLabel.textContent = "正在找试听…";
    dom.previewPlayer.hidden = false;
    dom.previewCaption.textContent = "正在寻找 30 秒试听…";
    dom.previewTime.textContent = "0:00 / 0:30";
    dom.previewProgress.style.width = "0%";

    try {
      let previewUrl = enrichment.previewUrl;
      let previewTrack = enrichment.previewTrack;
      let previewArtist = enrichment.previewArtist;
      if (!previewUrl) {
        const params = new URLSearchParams({
          id: String(enrichment.collectionId),
          entity: "song",
          limit: "8",
          country: "US",
        });
        const payload = await fetchJson(`https://itunes.apple.com/lookup?${params.toString()}`);
        const tracks = Array.isArray(payload?.results)
          ? payload.results.filter((item) => item.wrapperType === "track" && item.previewUrl)
          : [];
        const track = tracks.find((item) => !item.collectionName?.toLowerCase().includes("deluxe")) || tracks[0];
        if (!track) {
          previewLoading = false;
          dom.previewBtn.classList.remove("is-loading");
          dom.previewBtn.removeAttribute("aria-disabled");
          dom.previewPlayer.hidden = true;
          dom.previewLabel.textContent = "暂无试听";
          dom.previewBtn.classList.add("is-unavailable");
          showToast("这张专辑暂时没有可用的 30 秒试听。");
          return;
        }
        previewUrl = track.previewUrl;
        previewTrack = track.trackName || "试听片段";
        previewArtist = track.artistName || album.a;
        const merged = writeEnrichment(album.i, {
          ...enrichment,
          previewUrl,
          previewTrack,
          previewArtist,
        });
        if (currentAlbum?.i === album.i) currentEnrichment = merged;
      }
      if (token !== previewToken || currentAlbum?.i !== album.i) return;
      previewLoading = false;
      dom.previewBtn.classList.remove("is-loading");
      dom.previewBtn.removeAttribute("aria-disabled");
      currentPreviewMeta = { previewUrl, previewTrack, previewArtist };
      dom.previewCaption.textContent = `试听 · ${previewTrack} — ${previewArtist}`;
      dom.previewAudio.src = previewUrl;
      previewLoading = false;
      try {
        await dom.previewAudio.play();
      } catch {
        dom.previewLabel.textContent = "继续试听";
        showToast("试听已就绪，再点一次“继续试听”即可播放。");
      }
    } catch {
      if (token !== previewToken) return;
      previewLoading = false;
      dom.previewBtn.classList.remove("is-loading");
      dom.previewBtn.removeAttribute("aria-disabled");
      dom.previewPlayer.hidden = true;
      dom.previewLabel.textContent = "重试试听";
      showToast("试听加载失败，请稍后再试或前往 AOTY。");
    }
  }

  function handleAudioPlaying() {
    previewLoading = false;
    previewPlaying = true;
    dom.stageCard.classList.add("is-playing");
    dom.previewBtn.classList.remove("is-loading");
    dom.previewBtn.removeAttribute("aria-disabled");
    dom.previewBtn.classList.add("is-playing");
    dom.previewLabel.textContent = "暂停试听";
  }

  function handleAudioPause() {
    previewPlaying = false;
    dom.stageCard.classList.remove("is-playing");
    dom.previewBtn.classList.remove("is-playing");
    if (dom.previewAudio.getAttribute("src") && dom.previewAudio.currentTime > 0 && !dom.previewAudio.ended) {
      dom.previewLabel.textContent = "继续试听";
    }
  }

  function handleAudioEnded() {
    previewPlaying = false;
    dom.stageCard.classList.remove("is-playing");
    dom.previewBtn.classList.remove("is-playing");
    dom.previewLabel.textContent = "再听一遍";
    dom.previewProgress.style.width = "100%";
  }

  function handleAudioTimeUpdate() {
    const current = dom.previewAudio.currentTime || 0;
    const duration = Number.isFinite(dom.previewAudio.duration) && dom.previewAudio.duration > 0
      ? Math.min(30, dom.previewAudio.duration)
      : 30;
    const clamped = Math.min(current, duration);
    dom.previewProgress.style.width = `${Math.min(100, (clamped / duration) * 100)}%`;
    dom.previewTime.textContent = `${formatClock(clamped)} / ${formatClock(duration)}`;
  }

  // ---------- Library ----------

  function syncLibraryUi() {
    dom.wishCount.textContent = String(library.wishlist.length);
    dom.wishTabCount.textContent = String(library.wishlist.length);
    dom.listenedTabCount.textContent = String(library.listened.length);
    dom.historyTabCount.textContent = String(library.history.length);
    syncResultButtons();
    if (drawerOpen) renderDrawer();
  }

  function syncResultButtons() {
    if (!currentAlbum) return;
    const id = currentAlbum.i;
    const wished = library.wishlist.includes(id);
    const listened = library.listened.includes(id);
    dom.wishToggle.setAttribute("aria-pressed", String(wished));
    dom.wishToggle.querySelector("span").textContent = wished ? "已在待补" : "加入待补";
    dom.listenToggle.setAttribute("aria-pressed", String(listened));
    dom.listenToggle.querySelector("span").textContent = listened ? "已经听过" : "标记已听";
    const hasNote = Boolean(library.notes?.[id]);
    dom.noteBtn.classList.toggle("has-note", hasNote);
    dom.noteBtn.querySelector("span").textContent = hasNote ? "编辑补听笔记" : "补听笔记";
  }

  function toggleWishlist(id) {
    if (!id || !ALBUM_BY_ID.has(id)) return;
    const album = ALBUM_BY_ID.get(id);
    if (library.wishlist.includes(id)) {
      library.wishlist = library.wishlist.filter((item) => item !== id);
      showToast(`已把《${album.t}》移出待补。`);
    } else {
      library.wishlist.unshift(id);
      showToast(`已把《${album.t}》加入待补。`);
    }
    saveLibrary();
    syncLibraryUi();
  }

  function toggleListened(id) {
    if (!id || !ALBUM_BY_ID.has(id)) return;
    const album = ALBUM_BY_ID.get(id);
    if (library.listened.includes(id)) {
      library.listened = library.listened.filter((item) => item !== id);
      showToast(`已取消《${album.t}》的“已听”标记。`);
    } else {
      library.listened.unshift(id);
      library.wishlist = library.wishlist.filter((item) => item !== id);
      showToast(`《${album.t}》已听完，移入“已听”。`);
    }
    saveLibrary();
    syncLibraryUi();
    syncFiltersAndPool();
  }

  function openDrawer() {
    if (drawerOpen) return;
    drawerOpen = true;
    lastFocusedBeforeDrawer = document.activeElement;
    dom.drawerBackdrop.hidden = false;
    dom.libraryDrawer.classList.add("is-open");
    dom.libraryDrawer.setAttribute("aria-hidden", "false");
    document.body.classList.add("drawer-open");
    setBackgroundInert(true);
    renderDrawer();
    window.requestAnimationFrame(() => {
      dom.drawerBackdrop.classList.add("is-visible");
      dom.closeLibraryBtn.focus();
    });
  }

  function closeDrawer() {
    if (!drawerOpen) return;
    drawerOpen = false;
    dom.libraryDrawer.classList.remove("is-open");
    dom.libraryDrawer.setAttribute("aria-hidden", "true");
    dom.drawerBackdrop.classList.remove("is-visible");
    document.body.classList.remove("drawer-open");
    setBackgroundInert(false);
    window.setTimeout(() => {
      if (!drawerOpen) dom.drawerBackdrop.hidden = true;
    }, 240);
    if (lastFocusedBeforeDrawer instanceof HTMLElement) lastFocusedBeforeDrawer.focus();
  }

  function setBackgroundInert(inert) {
    const nodes = document.querySelectorAll(".site-header, main, .site-footer, .mobile-dock");
    for (const node of nodes) node.inert = inert;
  }

  function switchDrawerTab(tab) {
    activeDrawerTab = tab;
    const tabs = [
      ["wishlist", dom.wishTab],
      ["listened", dom.listenedTab],
      ["history", dom.historyTab],
    ];
    for (const [name, button] of tabs) {
      const active = name === tab;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-selected", String(active));
    }
    renderDrawer();
  }

  function drawerEntriesForActiveTab() {
    if (activeDrawerTab === "history") {
      return library.history.map((entry) => ({ album: ALBUM_BY_ID.get(entry.id), entry }));
    }
    const ids = activeDrawerTab === "wishlist" ? library.wishlist : library.listened;
    return ids.map((id) => ({ album: ALBUM_BY_ID.get(id), entry: null }));
  }

  function renderDrawer() {
    const entries = drawerEntriesForActiveTab().filter((item) => item.album);
    dom.drawerList.replaceChildren();
    dom.wishTabCount.textContent = String(library.wishlist.length);
    dom.listenedTabCount.textContent = String(library.listened.length);
    dom.historyTabCount.textContent = String(library.history.length);

    if (!entries.length) {
      const empty = createEl("div", "drawer-empty");
      const copy = createEl("div");
      const titleMap = {
        wishlist: "待补清单还是空的",
        listened: "还没有听完的记录",
        history: "还没有抽过专辑",
      };
      const textMap = {
        wishlist: "抽到一张想留着的唱片，就点“加入待补”。",
        listened: "听完一张就点“标记已听”，下次会自动跳过它。",
        history: "回到接收机抽第一张，这里会自动记下每一次信号。",
      };
      copy.append(createEl("strong", "", titleMap[activeDrawerTab]), createEl("p", "", textMap[activeDrawerTab]));
      empty.append(copy);
      dom.drawerList.append(empty);
    } else {
      for (const { album, entry } of entries) {
        dom.drawerList.append(createDrawerItem(album, entry));
      }
    }

    const labels = { wishlist: "待补", listened: "已听", history: "抽取记录" };
    dom.drawerFootnote.textContent = entries.length
      ? `${entries.length} 张${labels[activeDrawerTab]} · 记录只留在这台设备上`
      : "记录只留在这台设备上。";
    dom.clearActiveTabBtn.hidden = entries.length === 0;
    dom.clearActiveTabBtn.textContent = activeDrawerTab === "history" ? "清空抽取记录" : `清空${labels[activeDrawerTab]}`;
  }

  function createDrawerItem(album, historyEntry) {
    const item = createEl("article", "drawer-item");
    const thumb = createEl("div", "drawer-thumb");
    thumb.style.backgroundImage = `url("${makeGeneratedCover(album)}")`;
    const cached = readEnrichment(album.i);
    const fallbackArtwork = cached?.matched && cached.artwork ? cached.artwork : "";
    const thumbArtwork = album.c || fallbackArtwork;
    if (thumbArtwork) {
      const image = new Image();
      image.alt = "";
      image.loading = "lazy";
      image.referrerPolicy = "no-referrer";
      image.src = thumbArtwork;
      let usedFallback = thumbArtwork === fallbackArtwork;
      image.addEventListener("error", () => {
        if (!usedFallback && fallbackArtwork) {
          usedFallback = true;
          image.src = fallbackArtwork;
        } else {
          image.remove();
        }
      });
      thumb.append(image);
    }

    const info = createEl("button", "drawer-info");
    info.type = "button";
    info.setAttribute("aria-label", `查看 ${album.a} 的《${album.t}》`);
    const subtitle = album.s != null
      ? `${album.a} · ${album.y} · AOTY ${album.s}`
      : album.live
        ? `${album.a} · ${album.y} · LIVE ${album.src || "新发行"}`
        : `${album.a} · ${album.y} · SIGNAL+`;
    info.append(createEl("strong", "", album.t), createEl("span", "", subtitle));
    const savedNote = library.notes?.[album.i];
    if (savedNote) {
      const stars = savedNote.rating ? `${"★".repeat(savedNote.rating)}${"☆".repeat(5 - savedNote.rating)} ` : "";
      const previewText = savedNote.text || "已评分，暂无文字笔记";
      info.append(createEl("span", "drawer-note-preview", `${stars}${previewText}`));
    }
    info.addEventListener("click", () => showAlbumFromLibrary(album));

    const actions = createEl("div", "drawer-item-actions");
    const noteAction = createMiniAction("note", "编辑补听笔记", '<path d="M5 19.5 6.1 15l9.8-9.8 3 3L9 18l-4 1.5ZM14.5 6.5l3 3"/>');
    noteAction.addEventListener("click", () => {
      closeDrawer();
      window.setTimeout(() => openNoteEditor(album), 360);
    });
    if (activeDrawerTab === "wishlist") {
      const listened = createMiniAction("mark", "标记已听", '<path d="m5 12.5 4.2 4.2L19 7"/>');
      listened.addEventListener("click", () => {
        toggleListened(album.i);
        renderDrawer();
      });
      const remove = createMiniAction("remove", "移出待补", '<path d="M6 6l12 12M18 6 6 18"/>');
      remove.addEventListener("click", () => {
        toggleWishlist(album.i);
        renderDrawer();
      });
      actions.append(noteAction, listened, remove);
    } else if (activeDrawerTab === "listened") {
      const wished = library.wishlist.includes(album.i);
      const wish = createMiniAction("mark", wished ? "已在待补" : "加入待补", '<path d="M12 5v14M5 12h14"/>');
      wish.addEventListener("click", () => {
        toggleWishlist(album.i);
        renderDrawer();
      });
      const remove = createMiniAction("remove", "取消已听", '<path d="M6 6l12 12M18 6 6 18"/>');
      remove.addEventListener("click", () => {
        toggleListened(album.i);
        renderDrawer();
      });
      actions.append(noteAction, wish, remove);
    } else {
      const wished = library.wishlist.includes(album.i);
      const wish = createMiniAction("mark", wished ? "移出待补" : "加入待补", wished ? '<path d="M5 12h14"/>' : '<path d="M12 5v14M5 12h14"/>');
      wish.addEventListener("click", () => {
        toggleWishlist(album.i);
        renderDrawer();
      });
      const remove = createMiniAction("remove", "删除这条抽取记录", '<path d="M6 6l12 12M18 6 6 18"/>');
      remove.addEventListener("click", () => {
        library.history = library.history.filter((entry) => entry !== historyEntry);
        saveLibrary();
        syncLibraryUi();
        renderDrawer();
      });
      actions.append(noteAction, wish, remove);
    }
    item.append(thumb, info, actions);
    return item;
  }

  function createMiniAction(kind, label, pathMarkup) {
    const button = createEl("button", `mini-action ${kind === "remove" ? "is-remove" : "is-mark"}`);
    button.type = "button";
    button.setAttribute("aria-label", label);
    button.title = label;
    button.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${pathMarkup}</svg>`;
    return button;
  }

  function clearActiveTab() {
    const labels = { wishlist: "待补清单", listened: "已听记录", history: "全部抽取记录" };
    if (!window.confirm(`确定清空${labels[activeDrawerTab]}吗？这一步不能撤销。`)) return;
    if (activeDrawerTab === "wishlist") library.wishlist = [];
    if (activeDrawerTab === "listened") library.listened = [];
    if (activeDrawerTab === "history") library.history = [];
    saveLibrary();
    syncLibraryUi();
    syncFiltersAndPool();
    renderDrawer();
    showToast(`已清空${labels[activeDrawerTab]}。`);
  }

  // ---------- Share & listening notes ----------

  function setModalBackgroundInert(inert) {
    const nodes = document.querySelectorAll(".site-header, main, .site-footer, .mobile-dock, .library-drawer, .drawer-backdrop");
    for (const node of nodes) node.inert = inert;
  }

  function showModal(kind) {
    activeModal = kind;
    lastFocusedBeforeModal = document.activeElement;
    const modal = kind === "share" ? dom.shareModal : dom.noteModal;
    const backdrop = kind === "share" ? dom.shareBackdrop : dom.noteBackdrop;
    backdrop.hidden = false;
    modal.hidden = false;
    document.body.classList.add("modal-open");
    setModalBackgroundInert(true);
    window.requestAnimationFrame(() => {
      backdrop.classList.add("is-visible");
      modal.classList.add("is-visible");
    });
  }

  function hideModal(kind) {
    const modal = kind === "share" ? dom.shareModal : dom.noteModal;
    const backdrop = kind === "share" ? dom.shareBackdrop : dom.noteBackdrop;
    modal.classList.remove("is-visible");
    backdrop.classList.remove("is-visible");
    activeModal = null;
    document.body.classList.remove("modal-open");
    setModalBackgroundInert(false);
    window.setTimeout(() => {
      if (!activeModal || activeModal !== kind) {
        modal.hidden = true;
        backdrop.hidden = true;
      }
    }, 190);
    if (lastFocusedBeforeModal instanceof HTMLElement) lastFocusedBeforeModal.focus();
  }

  function openNoteEditor(album) {
    if (!album) return;
    noteAlbum = album;
    const saved = library.notes?.[album.i];
    noteRating = saved?.rating || 0;
    dom.noteTextInput.value = saved?.text || "";
    dom.noteAlbumSummary.replaceChildren();
    const thumb = createEl("div", "note-album-thumb");
    thumb.style.backgroundImage = `url("${makeGeneratedCover(album)}")`;
    const cached = readEnrichment(album.i);
    const thumbArtwork = album.c || (cached?.matched ? cached.artwork : "");
    if (thumbArtwork) {
      const image = new Image();
      image.alt = "";
      image.referrerPolicy = "no-referrer";
      image.src = thumbArtwork;
      image.addEventListener("error", () => image.remove(), { once: true });
      thumb.append(image);
    }
    const copy = createEl("div", "note-album-copy");
    copy.append(
      createEl("strong", "", album.t),
      createEl("span", "", `${album.a} · ${album.y}`),
    );
    dom.noteAlbumSummary.append(thumb, copy);
    dom.noteUpdatedAt.textContent = saved ? `上次编辑 ${new Date(saved.updatedAt).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}` : "";
    dom.deleteNoteBtn.hidden = !saved;
    dom.saveNoteBtn.textContent = saved ? "保存修改并标为已听" : "保存笔记并标为已听";
    updateNoteCounter();
    syncNoteRatingUi();
    showModal("note");
    window.setTimeout(() => dom.noteTextInput.focus(), 120);
  }

  function closeNoteModal() {
    if (activeModal !== "note") return;
    hideModal("note");
    noteAlbum = null;
    noteRating = 0;
  }

  function syncNoteRatingUi() {
    const labels = ["未评分", "1 星 · 不太合拍", "2 星 · 有待重听", "3 星 · 还不错", "4 星 · 很喜欢", "5 星 · 神作"];
    dom.noteRatingLabel.textContent = labels[noteRating] || labels[0];
    for (const button of dom.noteRatingStars.querySelectorAll("button[data-rating]")) {
      const value = Number(button.dataset.rating);
      const active = value <= noteRating;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", String(active));
    }
  }

  function updateNoteCounter() {
    dom.noteCounter.textContent = `${dom.noteTextInput.value.length} / 600`;
  }

  function saveCurrentNote() {
    if (!noteAlbum) return;
    const text = dom.noteTextInput.value.trim().slice(0, 600);
    if (!text && !noteRating) {
      showToast("至少写一句，或者点一下星级，再保存笔记。");
      dom.noteTextInput.focus();
      return;
    }
    library.notes ||= {};
    library.notes[noteAlbum.i] = {
      text,
      rating: noteRating,
      updatedAt: Date.now(),
    };
    if (!library.listened.includes(noteAlbum.i)) library.listened.unshift(noteAlbum.i);
    library.wishlist = library.wishlist.filter((id) => id !== noteAlbum.i);
    saveLibrary();
    const title = noteAlbum.t;
    syncLibraryUi();
    syncFiltersAndPool();
    closeNoteModal();
    showToast(`《${title}》的补听笔记已保存，并标为已听。`);
  }

  function deleteCurrentNote() {
    if (!noteAlbum || !library.notes?.[noteAlbum.i]) return;
    const title = noteAlbum.t;
    delete library.notes[noteAlbum.i];
    saveLibrary();
    syncLibraryUi();
    closeNoteModal();
    showToast(`已删除《${title}》的补听笔记。`);
  }

  function wrapCanvasText(ctx, text, maxWidth, maxLines) {
    const chars = Array.from(String(text || "").replace(/\s+/g, " ").trim());
    const lines = [];
    let line = "";
    for (const char of chars) {
      const next = `${line}${char}`;
      if (ctx.measureText(next).width <= maxWidth || !line) {
        line = next;
      } else {
        lines.push(line.trimEnd());
        line = char.trimStart();
      }
      if (lines.length === maxLines) break;
    }
    if (lines.length < maxLines && line) lines.push(line.trimEnd());
    if (lines.join("").length < chars.join("").length && lines.length) {
      let last = lines[lines.length - 1];
      while (last && ctx.measureText(`${last}…`).width > maxWidth) last = last.slice(0, -1);
      lines[lines.length - 1] = `${last}…`;
    }
    return lines.length ? lines : [""];
  }

  function loadCanvasImage(url, anonymous = false) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      if (anonymous) image.crossOrigin = "anonymous";
      image.decoding = "async";
      image.referrerPolicy = "no-referrer";
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error("Image load failed"));
      image.src = url;
    });
  }

  async function loadShareCover(album) {
    if (currentAlbum?.i === album.i && currentArtworkUrl) {
      try {
        const isRemote = /^https?:/i.test(currentArtworkUrl) && !currentArtworkUrl.startsWith(window.location.origin);
        return await loadCanvasImage(currentArtworkUrl, isRemote);
      } catch {
        // Remote images without CORS are replaced by the deterministic archive cover.
      }
    }
    return loadCanvasImage(makeGeneratedCover(album));
  }

  function shareScoreText(album) {
    if (album.s != null) return `AOTY 用户均分 ${album.s}`;
    if (album.live) return `LIVE ${album.y} 新作`;
    return "SIGNAL+ 地下精选";
  }

  function buildShareCaption(album) {
    const genres = (album.g || []).slice(0, 4).join(" / ");
    return [
      `今天抽到：${album.a} —《${album.t}》（${album.y}）`,
      shareScoreText(album),
      genres ? `声音：${genres}` : "",
      "抽到就听。随机是功能，不是缺陷。",
      `${window.location.origin}/`,
    ].filter(Boolean).join("\n");
  }

  async function renderShareCard(album) {
    if (document.fonts?.ready) {
      try {
        await document.fonts.ready;
      } catch {
        // Fall back to system fonts.
      }
    }
    const canvas = document.createElement("canvas");
    canvas.width = 1080;
    canvas.height = 1350;
    const ctx = canvas.getContext("2d");
    const paper = "#f6f3ee";
    const ink = "#11110f";
    const muted = "#77736b";
    const red = "#dc2626";

    ctx.fillStyle = paper;
    ctx.fillRect(0, 0, 1080, 1350);
    ctx.fillStyle = "rgba(17,17,15,.055)";
    for (let y = 6; y < 1350; y += 9) {
      for (let x = 6; x < 1080; x += 9) ctx.fillRect(x, y, 1.3, 1.3);
    }

    ctx.fillStyle = ink;
    ctx.fillRect(0, 0, 1080, 94);
    ctx.fillStyle = red;
    ctx.beginPath();
    ctx.arc(36, 47, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = paper;
    ctx.font = "800 29px Manrope, 'Microsoft YaHei', sans-serif";
    ctx.fillText("ENCORE", 54, 56);
    ctx.font = "italic 23px 'Cormorant Garamond', Georgia, serif";
    ctx.fillText("fm", 176, 55);
    ctx.textAlign = "right";
    ctx.fillStyle = "rgba(246,243,238,.62)";
    ctx.font = "500 13px 'DM Mono', Consolas, monospace";
    ctx.fillText("RANDOM RECEPTION / SHARE CARD", 1040, 52);
    ctx.textAlign = "left";

    ctx.save();
    ctx.fillStyle = "#0b0b0a";
    ctx.beginPath();
    ctx.arc(812, 492, 286, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,.12)";
    ctx.lineWidth = 2;
    for (let radius = 82; radius < 280; radius += 18) {
      ctx.beginPath();
      ctx.arc(812, 492, radius, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.fillStyle = paper;
    ctx.beginPath();
    ctx.arc(812, 492, 66, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = red;
    ctx.beginPath();
    ctx.arc(812, 492, 14, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    const coverX = 48;
    const coverY = 140;
    const coverSize = 682;
    ctx.fillStyle = "rgba(0,0,0,.52)";
    ctx.fillRect(coverX + 18, coverY + 22, coverSize, coverSize);
    try {
      const cover = await loadShareCover(album);
      const scale = Math.max(coverSize / cover.naturalWidth, coverSize / cover.naturalHeight);
      const drawWidth = cover.naturalWidth * scale;
      const drawHeight = cover.naturalHeight * scale;
      ctx.save();
      ctx.beginPath();
      ctx.rect(coverX, coverY, coverSize, coverSize);
      ctx.clip();
      ctx.drawImage(
        cover,
        coverX + (coverSize - drawWidth) / 2,
        coverY + (coverSize - drawHeight) / 2,
        drawWidth,
        drawHeight,
      );
      ctx.restore();
    } catch {
      ctx.fillStyle = ink;
      ctx.fillRect(coverX, coverY, coverSize, coverSize);
      ctx.fillStyle = paper;
      ctx.font = "italic 240px Georgia, serif";
      ctx.fillText("?", coverX + 245, coverY + 420);
    }
    ctx.strokeStyle = ink;
    ctx.lineWidth = 5;
    ctx.strokeRect(coverX, coverY, coverSize, coverSize);

    const kicker = album.live
      ? `LIVE ${album.y} / ${album.src || "CURRENT RELEASE"}`
      : album.sig === "deadAir"
        ? `deadAir ${album.cat || "CATALOG"} / SIGNAL+`
        : album.signal
          ? `SIGNAL+ / UNDERGROUND / ${album.y}`
          : `AOTY ${album.y} / ANNUAL CHART #${album.k}`;
    ctx.fillStyle = muted;
    ctx.font = "500 17px 'DM Mono', Consolas, monospace";
    ctx.fillText(kicker.toUpperCase(), 54, 884);
    ctx.fillStyle = ink;
    ctx.font = "800 25px Manrope, 'Microsoft YaHei', sans-serif";
    ctx.fillText(album.a.toUpperCase(), 54, 925);

    let titleSize = 68;
    let titleLines;
    do {
      ctx.font = `800 ${titleSize}px Manrope, 'Microsoft YaHei', 'PingFang SC', sans-serif`;
      titleLines = wrapCanvasText(ctx, album.t, 720, 3);
      if (titleLines.length <= 2 || titleSize <= 48) break;
      titleSize -= 5;
    } while (titleSize >= 48);
    ctx.fillStyle = ink;
    let titleY = 1002;
    for (const line of titleLines) {
      ctx.fillText(line, 52, titleY);
      titleY += titleSize * 1.02;
    }

    const stampX = 818;
    const stampY = 900;
    ctx.strokeStyle = ink;
    ctx.lineWidth = 3;
    ctx.strokeRect(stampX, stampY, 208, 118);
    ctx.fillStyle = red;
    ctx.beginPath();
    ctx.arc(stampX + 208, stampY, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = ink;
    ctx.textAlign = "left";
    if (album.s != null) {
      ctx.font = "500 78px 'Cormorant Garamond', Georgia, serif";
      ctx.fillText(String(album.s), stampX + 20, stampY + 84);
      ctx.font = "500 12px 'DM Mono', Consolas, monospace";
      ctx.fillText("AOTY", stampX + 132, stampY + 57);
      ctx.fillText("USER SCORE", stampX + 132, stampY + 78);
    } else {
      const stamp = album.live ? "NEW" : "S+";
      ctx.font = `${album.live ? 48 : 68}px 'Cormorant Garamond', Georgia, serif`;
      ctx.fillText(stamp, stampX + 20, stampY + 80);
      ctx.font = "500 11px 'DM Mono', Consolas, monospace";
      ctx.fillText(album.live ? "LIVE" : "SIGNAL+", stampX + 134, stampY + 62);
      ctx.fillText("PICK", stampX + 134, stampY + 80);
    }

    const tagsY = Math.max(titleY + 14, 1136);
    let tagX = 54;
    ctx.font = "600 18px Manrope, 'Microsoft YaHei', sans-serif";
    for (const tag of (album.g || []).slice(0, 4)) {
      const width = Math.min(240, ctx.measureText(tag).width + 30);
      if (tagX + width > 1026) break;
      ctx.strokeStyle = "rgba(17,17,15,.42)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(tagX, tagsY - 25, width, 38, 19);
      ctx.stroke();
      ctx.fillStyle = "#302f2b";
      ctx.fillText(tag, tagX + 15, tagsY + 1);
      tagX += width + 10;
    }

    ctx.strokeStyle = "rgba(17,17,15,.36)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(54, 1238);
    ctx.lineTo(1026, 1238);
    ctx.stroke();
    ctx.fillStyle = ink;
    ctx.font = "italic 34px 'Cormorant Garamond', Georgia, serif";
    ctx.fillText("抽到就听。", 54, 1291);
    ctx.fillStyle = muted;
    ctx.font = "500 13px 'DM Mono', Consolas, monospace";
    ctx.textAlign = "right";
    const localPreview = ["127.0.0.1", "localhost"].includes(window.location.hostname);
    ctx.fillText(localPreview ? "ENCORE.FM / RANDOM RECEIVER" : window.location.host.toUpperCase(), 1026, 1290);
    ctx.fillStyle = red;
    ctx.beginPath();
    ctx.arc(1019, 1314, 5, 0, Math.PI * 2);
    ctx.fill();
    return canvas;
  }

  async function openShareModal() {
    if (!currentAlbum) return;
    dom.shareResultBtn.disabled = true;
    try {
      const album = currentAlbum;
      const canvas = await renderShareCard(album);
      shareBlob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
      if (!shareBlob) throw new Error("Canvas export failed");
      if (shareObjectUrl) URL.revokeObjectURL(shareObjectUrl);
      shareObjectUrl = URL.createObjectURL(shareBlob);
      const safeName = `${album.a}-${album.t}`.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 64) || "album";
      shareFile = new File([shareBlob], `encore-${safeName}.png`, { type: "image/png" });
      shareCaptionText = buildShareCaption(album);
      dom.sharePreviewImage.src = shareObjectUrl;
      dom.shareCaption.textContent = shareCaptionText;
      dom.nativeShareBtn.hidden = !(navigator.share && navigator.canShare?.({ files: [shareFile] }));
      dom.downloadShareBtn.disabled = false;
      showModal("share");
    } catch {
      showToast("分享图生成失败，请再试一次。");
    } finally {
      dom.shareResultBtn.disabled = false;
    }
  }

  function closeShareModal() {
    if (activeModal !== "share") return;
    hideModal("share");
    if (shareObjectUrl) URL.revokeObjectURL(shareObjectUrl);
    shareObjectUrl = "";
    shareBlob = null;
    shareFile = null;
    dom.sharePreviewImage.removeAttribute("src");
  }

  function downloadShareImage() {
    if (!shareBlob || !currentAlbum) return;
    const url = URL.createObjectURL(shareBlob);
    const link = document.createElement("a");
    link.href = url;
    link.download = shareFile?.name || "encore-result.png";
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast("分享图已下载。");
  }

  async function copyShareCaption() {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(shareCaptionText);
      } else {
        const helper = document.createElement("textarea");
        helper.value = shareCaptionText;
        helper.style.position = "fixed";
        helper.style.opacity = "0";
        document.body.append(helper);
        helper.select();
        document.execCommand("copy");
        helper.remove();
      }
      showToast("分享文案已复制。");
    } catch {
      showToast("复制失败，请手动选择文案。");
    }
  }

  async function nativeShareImage() {
    if (!shareFile || !navigator.share) return;
    try {
      await navigator.share({
        files: [shareFile],
        title: currentAlbum ? `${currentAlbum.a} — ${currentAlbum.t}` : "ENCORE 抽中结果",
        text: shareCaptionText,
      });
    } catch (error) {
      if (error?.name !== "AbortError") showToast("系统分享失败，可以改为下载图片。");
    }
  }

  // ---------- Portable backups ----------

  function exportBackup() {
    const ids = new Set([
      ...library.wishlist,
      ...library.listened,
      ...library.history.map((entry) => entry.id),
      ...Object.keys(library.notes || {}).map(Number),
    ]);
    const snapshots = [];
    for (const id of ids) {
      const album = ALBUM_BY_ID.get(id);
      if (album) snapshots.push(JSON.parse(JSON.stringify(album)));
    }
    const payload = {
      app: "ENCORE",
      version: 2,
      exportedAt: new Date().toISOString(),
      albums: {
        wishlist: library.wishlist,
        listened: library.listened,
        history: library.history,
        notes: library.notes || {},
      },
      albumSnapshots: snapshots,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `encore-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(`已导出 ${ids.size} 张专辑的收藏、已听与历史记录。`);
  }

  async function handleImportBackup(event) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      showToast("备份文件超过 5 MB，不像是 ENCORE 记录备份。");
      return;
    }
    try {
      const parsed = JSON.parse(await file.text());
      const albums = parsed?.albums || parsed;
      if (!albums || !Array.isArray(albums.wishlist) || !Array.isArray(albums.listened)) {
        throw new Error("missing album lists");
      }
      if (!window.confirm("导入会替换当前浏览器里的收藏、已听与抽取历史，确定继续吗？")) return;

      let catalogChanged = false;
      for (const snapshot of Array.isArray(parsed.albumSnapshots) ? parsed.albumSnapshots : []) {
        const id = Number(snapshot?.i);
        if (!Number.isFinite(id) || !snapshot?.t || !snapshot?.a || ALBUM_BY_ID.has(id)) continue;
        const tags = Array.from(new Set((snapshot.g || []).map((tag) => String(tag).trim()).filter(Boolean)));
        const album = {
          ...snapshot,
          i: id,
          y: Number(snapshot.y) || YEAR_MIN,
          g: tags,
          gr: Array.from(new Set(snapshot.gr?.length ? snapshot.gr : inferGroupsClient(tags))),
          h: Boolean(snapshot.h),
          s: snapshot.s == null ? null : Number(snapshot.s),
          r: Number(snapshot.r) || 0,
          k: snapshot.k == null ? null : Number(snapshot.k),
        };
        ALBUMS.push(album);
        ALBUM_BY_ID.set(id, album);
        catalogChanged = true;
      }

      if (catalogChanged) {
        refreshCatalogMetrics();
        renderDecadeChart();
        renderGenreMap();
        renderDecadeChips();
        renderGenreChips();
        syncScopeTabs();
      }

      const history = Array.isArray(albums.history)
        ? albums.history
            .map((entry) => typeof entry === "number"
              ? { id: Number(entry), at: 0 }
              : { id: Number(entry?.id), at: Number(entry?.at) || 0 })
            .filter((entry) => ALBUM_BY_ID.has(entry.id))
            .slice(0, MAX_HISTORY)
        : [];
      library = {
        wishlist: cleanAlbumIds(albums.wishlist),
        listened: cleanAlbumIds(albums.listened),
        history,
        notes: cleanNotes(albums.notes),
      };
      saveLibrary();
      syncLibraryUi();
      syncFiltersAndPool();
      renderDrawer();
      showToast(`已导入备份：${library.wishlist.length} 张待补、${library.listened.length} 张已听、${Object.keys(library.notes).length} 条笔记。`);
    } catch {
      showToast("导入失败：文件不是有效的 ENCORE JSON 备份。");
    }
  }

  // ---------- Misc UI ----------

  function showToast(message) {
    const toast = createEl("div", "toast", message);
    dom.toastRegion.append(toast);
    while (dom.toastRegion.children.length > 3) dom.toastRegion.firstElementChild.remove();
    window.setTimeout(() => {
      toast.classList.add("is-leaving");
      window.setTimeout(() => toast.remove(), 220);
    }, 3100);
  }

  init();
})();
