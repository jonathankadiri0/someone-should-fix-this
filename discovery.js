"use strict";

// Ranking views and streaks are optional enhancements: a failed request must
// never block the in-memory shuffle or replace real figures with sample data.
function createDiscovery({ request, browserId, onSelect, onSubmit, onDiscover, progress }) {
  const byId = (id) => document.getElementById(id);
  const views = ["discover", "top-problems", "top-spotters", "you"];
  const number = (value) => Math.max(0, Number(value) || 0).toLocaleString(undefined, { maximumFractionDigits: 0 });
  const seen = new Set();
  const seenTexts = new Set();
  const activitySent = new Set();
  let current = null;
  let view = "discover";
  let problemPeriod = "today";
  let spotterPeriod = "week";
  let problemVersion = 0;
  let spotterVersion = 0;
  let activityVersion = 0;
  let hot = [];
  let hotIds = new Set();
  let hotFetchedAt = 0;
  let hotRequest = null;

  function entry(problem) {
    return problem && typeof problem.id === "string" && typeof problem.text === "string" && problem.text.trim();
  }

  function renderActivity(data) {
    if (!data) {
      byId("streak-text").textContent = "—";
      byId("streak-badge").title = "";
      for (const id of ["you-streak", "you-best", "you-today", "you-total"]) byId(id).textContent = "—";
      return;
    }
    if (!Number.isFinite(data.streak)) return;
    byId("streak-badge").hidden = false;
    byId("streak-text").textContent = `${number(data.streak)}-day streak`;
    byId("streak-badge").title = `${number(data.seenToday)} problem${data.seenToday === 1 ? "" : "s"} spotted today · Best ${number(data.best)} day${data.best === 1 ? "" : "s"}`;
    const stats = { "you-streak": data.streak, "you-best": data.best, "you-today": data.seenToday, "you-total": data.seenTotal };
    for (const [id, value] of Object.entries(stats)) if (byId(id) && Number.isFinite(value)) byId(id).textContent = number(value);
  }

  // Cards seen are sent in batches: the first one straight away (so the streak shows),
  // then every 10 cards, after 20 seconds, when the You tab opens or when the page is hidden.
  const BATCH_SIZE = 10;
  const BATCH_DELAY = 20000;
  let pending = [];
  let flushTimer = null;
  let checkedIn = false;

  function flushActivity({ leaving = false } = {}) {
    clearTimeout(flushTimer);
    flushTimer = null;
    if (!pending.length && checkedIn) return Promise.resolve(null);
    const batch = pending;
    pending = [];
    checkedIn = true;
    const body = JSON.stringify(progress ? { browserId, visitOnly: true, seen: activitySent.size } : { browserId, problemIds: batch.map(({ id }) => id) });
    if (leaving) {
      fetch("/api/activity", { method: "POST", body, keepalive: true, credentials: "same-origin", headers: { "Content-Type": "application/json" } }).catch(() => {});
      return Promise.resolve(null);
    }
    const version = ++activityVersion;
    return request("/api/activity", { method: "POST", body }, 5000)
      .then((data) => { if (!progress && version === activityVersion) renderActivity(data); return data; })
      .catch(() => { for (const item of batch) activitySent.delete(item.key); pending = batch.concat(pending); return null; });
  }

  function recordActivity() {
    if (!current || view !== "discover") return;
    seen.add(current.id);
    seenTexts.add(current.text.trim().toLowerCase());
    const key = `${new Date().toISOString().slice(0, 10)}:${current.id}`;
    if (activitySent.has(key)) return;
    activitySent.add(key);
    pending.push({ id: current.id, key });
    if (!checkedIn || pending.length >= BATCH_SIZE) { flushActivity(); return; }
    if (!flushTimer) flushTimer = setTimeout(() => flushActivity(), BATCH_DELAY);
  }

  document.addEventListener?.("visibilitychange", () => { if (document.visibilityState === "hidden" && pending.length) flushActivity({ leaving: true }); });
  window.addEventListener?.("pagehide", () => { if (pending.length) flushActivity({ leaving: true }); });

  async function refreshHot() {
    if (hotRequest || Date.now() - hotFetchedAt < 60000) return hotRequest;
    hotFetchedAt = Date.now();
    hotRequest = request("/api/hot?limit=5", { cache: "default" }, 5000).then((data) => {
      if (!Array.isArray(data?.items)) throw new Error("Invalid hot list");
      hot = data.items.filter((item) => entry(item.problem));
      hotIds = new Set(hot.map((item) => item.problem.id));
      byId("hot-badge").hidden = !current || !hotIds.has(current.id);
    }).catch(() => { /* Keep shuffling normally when hot cards are unavailable. */ })
      .finally(() => { hotRequest = null; });
    return hotRequest;
  }

  function node(tag, className, text) {
    const element = document.createElement(tag);
    element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function selectProblem(problem) {
    location.hash = "discover";
    // Replace the hidden shuffle selection before returning to Discover: the
    // view change records the card the reader actually chose, not the old one.
    onSelect(problem);
    switchView(false);
    const card = byId("problem-card");
    card.tabIndex = -1;
    card.focus({ preventScroll: true });
    card.scrollIntoView({ block: "center" });
  }

  async function loadProblems() {
    const version = ++problemVersion;
    const list = byId("problem-ranking");
    const status = byId("problem-rank-status");
    list.replaceChildren();
    list.setAttribute("aria-busy", "true");
    byId("retry-problems").hidden = true;
    status.textContent = "Finding the problems people care about…";
    try {
      const data = await request(`/api/leaderboard?period=${problemPeriod}&limit=20`, { cache: "default" }, 7000);
      if (version !== problemVersion) return;
      if (!Array.isArray(data?.items)) throw new Error("Invalid ranking");
      const items = data.items.filter((item) => entry(item.problem));
      for (const [index, item] of items.entries()) {
        const row = node("li", "ranking-row");
        const button = node("button", "ranked-problem");
        button.type = "button";
        button.append(node("span", "rank-position", String(index + 1)));
        const copy = node("span", "rank-copy");
        copy.append(node("span", "rank-problem-text", item.problem.text));
        if (typeof item.problem.spottedBy === "string" && item.problem.spottedBy) {
          copy.append(node("span", "rank-meta", `Spotted by ${item.problem.spottedBy}`));
        }
        const reposts = item.counts?.repost;
        copy.append(node("span", "rank-meta", `${number(item.counts?.like)} would pay for a fix · Same here: ${number(item.counts?.haveThisToo)} · ${number(reposts)} ${reposts === 1 ? "repost" : "reposts"}`));
        button.append(copy, node("span", "rank-score", `${number(item.score)} pts`));
        button.addEventListener("click", () => selectProblem(item.problem));
        row.append(button);
        list.append(row);
      }
      status.textContent = items.length ? "Tap a problem to explore it in the shuffle." : "No votes in this window yet. Find a problem and start the conversation.";
    } catch {
      if (version !== problemVersion) return;
      status.textContent = "Couldn’t load the rankings. The shuffle is still ready for you.";
      byId("retry-problems").hidden = false;
    } finally {
      if (version === problemVersion) list.setAttribute("aria-busy", "false");
    }
  }

  async function loadSpotters() {
    const version = ++spotterVersion;
    const list = byId("spotter-ranking");
    const status = byId("spotter-rank-status");
    list.replaceChildren();
    list.setAttribute("aria-busy", "true");
    byId("retry-spotters").hidden = true;
    status.textContent = "Finding the sharpest eyes…";
    try {
      const data = await request(`/api/spotters?period=${spotterPeriod}`, { cache: "default" }, 7000);
      if (version !== spotterVersion) return;
      if (!Array.isArray(data?.items)) throw new Error("Invalid spotters");
      for (const [index, item] of data.items.entries()) {
        const row = node("li", "spotter-row");
        const firstName = typeof item.firstName === "string" ? item.firstName.trim().split(/\s+/)[0] : "Spotter";
        const avatar = item.anonymous === true ? "?" : (firstName || "Spotter").charAt(0).toUpperCase();
        const name = item.anonymous === true ? "Anonymous spotter" : firstName || "Spotter";
        row.append(node("span", "rank-position", String(index + 1)), node("span", "spotter-avatar", avatar), node("span", "spotter-name", name), node("span", "rank-score", `${number(item.points)} pts`));
        list.append(row);
      }
      status.textContent = data.items.length ? "Good problems get noticed. Yours could be next." : "No spotter points yet. Add a problem people want fixed.";
    } catch {
      if (version !== spotterVersion) return;
      status.textContent = "Couldn’t load the spotters. Try again in a moment.";
      byId("retry-spotters").hidden = false;
    } finally {
      if (version === spotterVersion) list.setAttribute("aria-busy", "false");
    }
  }

  function switchView(focus = true) {
    const requested = location.hash.slice(1);
    const nextView = views.includes(requested) ? requested : "discover";
    const changed = nextView !== view;
    view = nextView;
    for (const name of views) byId(`${name}-view`).hidden = name !== view;
    document.querySelector(".intro").hidden = view !== "discover";
    document.querySelectorAll("[data-view]").forEach((link) => {
      if (link.dataset.view === view) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    });
    const titles = { "top-problems": "Top problems", "top-spotters": "Top spotters", you: "You" };
    document.title = view === "discover" ? "Someone Should Fix This" : `${titles[view]} · Someone Should Fix This`;
    if (view === "top-problems") loadProblems();
    else if (view === "top-spotters") loadSpotters();
    else if (view === "you") {
      if (pending.length) flushActivity();
      if (progress) progress.refresh();
      else if (!pending.length) {
        const version = activityVersion;
        request(`/api/activity?browserId=${encodeURIComponent(browserId)}`, {}, 5000)
          .then((data) => { if (version === activityVersion) renderActivity(data); }).catch(() => {});
      }
    }
    else { onDiscover(); recordActivity(); }
    if (focus && changed && view !== "discover") byId(`${view}-title`).focus({ preventScroll: true });
  }

  document.querySelectorAll("[data-period]").forEach((button) => button.addEventListener("click", () => {
    problemPeriod = button.dataset.period;
    document.querySelectorAll("[data-period]").forEach((node) => node.setAttribute("aria-pressed", String(node === button)));
    loadProblems();
  }));
  document.querySelectorAll("[data-spotter-period]").forEach((button) => button.addEventListener("click", () => {
    spotterPeriod = button.dataset.spotterPeriod;
    document.querySelectorAll("[data-spotter-period]").forEach((node) => node.setAttribute("aria-pressed", String(node === button)));
    loadSpotters();
  }));
  byId("retry-problems").addEventListener("click", loadProblems);
  byId("retry-spotters").addEventListener("click", loadSpotters);
  byId("spotter-submit").addEventListener("click", onSubmit);
  window.addEventListener("hashchange", () => switchView());
  switchView(false);
  if (!progress) {
    const initialActivityVersion = activityVersion;
    request(`/api/activity?browserId=${encodeURIComponent(browserId)}`, {}, 5000)
      .then((data) => { if (activityVersion === initialActivityVersion) renderActivity(data); }).catch(() => {});
  }
  refreshHot();

  return {
    get activeView() { return view; },
    openProblem: selectProblem,
    flushActivity,
    renderActivity,
    show(state) {
      current = state.item;
      byId("hot-badge").hidden = !current || !hotIds.has(current.id);
      recordActivity();
    },
    nextHot() {
      refreshHot();
      if (!seen.size || seen.size % 5 !== 4) return null;
      return hot.find((item) => !seen.has(item.problem.id) && !seenTexts.has(item.problem.text.trim().toLowerCase()))?.problem || null;
    }
  };
}
