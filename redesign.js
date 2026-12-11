// Side panel for big screens: "What is this?" on a first visit, your streak after that,
// and the top problems today.
(() => {
  const byId = (id) => document.getElementById(id);
  const panel = document.querySelector(".side-panel");
  if (!panel) return;

  let returning = false;
  try {
    returning = localStorage.getItem("ssft:seen-side-panel") === "1";
    localStorage.setItem("ssft:seen-side-panel", "1");
  } catch { /* Storage can be blocked; treat as a first visit. */ }

  const what = byId("side-what");
  const streak = byId("side-streak");
  const streakText = byId("streak-text");
  const streakCount = byId("side-streak-count");
  function syncStreak() {
    const text = streakText?.textContent?.trim() || "";
    const days = Number.parseInt(text, 10);
    const hasStreak = returning && Number.isFinite(days) && days > 0;
    streak.hidden = !hasStreak;
    what.hidden = hasStreak;
    if (hasStreak) streakCount.textContent = `${days} ${days === 1 ? "day" : "days"}`;
  }
  if (streakText) new MutationObserver(syncStreak).observe(streakText, { childList: true, characterData: true, subtree: true });
  syncStreak();

  const list = byId("side-top");
  const number = (n) => (typeof n === "number" && Number.isFinite(n) ? n : 0).toLocaleString();
  async function loadTop() {
    if (!window.matchMedia("(min-width: 1000px)").matches) return;
    try {
      const response = await fetch("/api/leaderboard?period=today&limit=3", { credentials: "same-origin" });
      if (!response.ok) throw new Error("Top problems failed");
      const data = await response.json();
      const items = Array.isArray(data?.items) ? data.items.filter((item) => typeof item?.problem?.text === "string") : [];
      list.replaceChildren();
      if (!items.length) {
        const empty = document.createElement("li");
        empty.className = "side-top-status";
        empty.textContent = "No votes yet today. Be the first.";
        list.append(empty);
        return;
      }
      for (const item of items) {
        const li = document.createElement("li");
        const copy = document.createElement("span");
        copy.textContent = item.problem.text;
        const meta = document.createElement("span");
        meta.className = "side-meta";
        meta.textContent = `${number(item.counts?.like)} would pay`;
        copy.append(meta);
        li.append(copy);
        list.append(li);
      }
    } catch {
      list.replaceChildren();
      const failed = document.createElement("li");
      failed.className = "side-top-status";
      failed.textContent = "Couldn’t load the top problems.";
      list.append(failed);
    }
  }
  loadTop();
  window.matchMedia("(min-width: 1000px)").addEventListener?.("change", (event) => { if (event.matches) loadTop(); });
})();
