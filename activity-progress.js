"use strict";

function localDay(now = new Date()) {
  return Math.floor(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 86400000);
}

function summarizeProgress(sources, today) {
  const days = new Map();
  const ranges = [];
  const reactions = new Set();
  let seenTotal = 0, best = 0;
  for (const source of sources) {
    seenTotal += source.total;
    for (const [day, count] of Object.entries(source.days)) {
      const date = Number(day);
      days.set(date, (days.get(date) || 0) + count);
    }
    for (const reaction of source.reactions) reactions.add(reaction);
    if (source.legacy) {
      const { last, streak, best: previousBest } = source.legacy;
      best = Math.max(best, previousBest);
      if (streak) ranges.push([last - streak + 1, last]);
    }
  }
  for (const day of days.keys()) ranges.push([day, day]);
  let streak = 0, start, end = -Infinity;
  for (const [first, last] of ranges.sort((a, b) => a[0] - b[0])) {
    if (first > today) break;
    if (first > end + 1) start = first;
    end = Math.max(end, Math.min(last, today));
    const run = end - start + 1;
    best = Math.max(best, run);
    if (end >= today - 1) streak = run;
  }
  return { streak, best, seenToday: days.get(today) || 0, seenTotal, reactions: [...reactions] };
}

function createActivityProgress({ storage, request, makeId, onChange, now = localDay }) {
  const progressKey = "ssft:anonymous-progress";
  const promptsKey = "ssft:signup-card";
  const validVote = /^[a-f0-9]{16}:(haveThisToo|like|repost)$/;
  const endpoint = "/api/activity?mode=progress";
  const load = (key) => {
    try { return JSON.parse(storage.getItem(key)); } catch { return null; }
  };
  const save = (key, value) => {
    try { storage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
  };
  const remove = (key) => {
    try { storage.removeItem(key); } catch { /* An acknowledged snapshot can safely be replayed. */ }
  };
  const fresh = () => ({ id: makeId(), revision: 0, total: 0, days: {}, reactions: [] });
  function loadProgress(key) {
    const value = load(key);
    return typeof value?.id === "string" && Number.isSafeInteger(value.revision) && Number.isSafeInteger(value.total)
      && value.days && typeof value.days === "object" && Array.isArray(value.reactions) ? value : null;
  }
  let anonymous = loadProgress(progressKey) || fresh();
  let legacy = null;
  let legacyKey;
  const readPrompts = () => {
    const value = load(promptsKey);
    return Number.isSafeInteger(value?.total) && [0, 5, 25].includes(value.shown) ? value : null;
  };
  let prompts = readPrompts() || { total: 0, shown: 0, dismissed: false };
  const retries = new Map();
  let owner = null;
  let signed = null;
  let account = null;
  let timer;
  let version = 0;
  const legacyKeys = [];
  try {
    const votes = load("ssft:reactions");
    const legacyVotes = Array.isArray(votes) ? [...votes] : [];
    legacyKeys.push("ssft:reactions");
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (key?.startsWith("ssft:reaction:") && storage.getItem(key) === "1") {
        legacyKeys.push(key);
        legacyVotes.push(key.slice("ssft:reaction:".length));
      }
    }
    for (const entry of legacyVotes) {
      if (typeof entry !== "string") continue;
      const vote = entry.replace(/:wouldPay$/, ":like");
      if (validVote.test(vote) && !anonymous.reactions.includes(vote)) {
        anonymous.reactions.push(vote);
        anonymous.revision++;
      }
    }
  } catch { /* Legacy reactions are optional. */ }

  function report() {
    onChange(owner ? account : summarizeProgress(legacy ? [anonymous, legacy] : [anonymous], now()));
  }

  function refreshAnonymous() {
    const latest = loadProgress(progressKey);
    if (latest && !latest.owner && (anonymous.id !== latest.id || anonymous.revision < latest.revision)) anonymous = latest;
    const latestPrompts = readPrompts();
    if (latestPrompts && latestPrompts.total >= prompts.total && latestPrompts.shown >= prompts.shown
      && (!prompts.dismissed || latestPrompts.dismissed || latestPrompts.shown > prompts.shown)) prompts = latestPrompts;
  }

  function write(snapshot, expected) {
    return request(endpoint, { method: "POST", keepalive: true,
      body: JSON.stringify({ owner: expected, localDay: now(), snapshot }) }, 5000);
  }

  async function sync() {
    clearTimeout(timer);
    if (!owner) {
      refreshAnonymous();
      return report();
    }
    const expected = owner;
    const operation = ++version;
    try {
      let data;
      const key = `ssft:pending-progress:${expected}`;
      const stored = load(key);
      const pending = retries.get(expected) || (Array.isArray(stored) ? stored : []);
      if (legacy) {
        if (!pending.some((entry) => entry.id === legacy.id)) pending.push(legacy);
        retries.set(expected, pending);
      }
      if (anonymous.revision && (!anonymous.owner || anonymous.owner === expected)) {
        const snapshot = { ...anonymous, owner: expected };
        if (!pending.some((entry) => entry.id === snapshot.id)) pending.push(snapshot);
        retries.set(expected, pending);
        if (save(key, pending)) {
          remove(progressKey);
          for (const key of legacyKeys) remove(key);
        }
        anonymous = fresh();
      }
      for (const snapshot of [...pending]) {
        data = await write(snapshot, expected);
        if (legacyKey && snapshot.legacy) {
          if (legacy?.id === snapshot.id) legacy = null;
          save(legacyKey, true);
        }
        const index = pending.indexOf(snapshot);
        if (index !== -1) pending.splice(index, 1);
        if (pending.length) save(key, pending);
        else {
          retries.delete(expected);
          remove(key);
          if (loadProgress(progressKey)?.id === snapshot.id) remove(progressKey);
          for (const key of legacyKeys) remove(key);
        }
      }
      if (expected !== owner || version !== operation) return;
      if (signed.revision) data = await write(signed, expected);
      else if (!data) data = await request(`${endpoint}&localDay=${now()}`, {}, 5000);
      if (expected !== owner || version !== operation) return;
      account = data;
      report();
    } catch { /* Keep unsynced progress and retry on the next action or You tab visit. */ }
  }

  function changed() {
    if (owner) {
      clearTimeout(timer);
      timer = setTimeout(sync, 300);
    } else {
      save(progressKey, anonymous);
      report();
    }
  }

  return {
    refresh: sync,
    async importBrowserActivity(browserId) {
      legacyKey = `ssft:legacy-activity:${browserId}`;
      if (load(legacyKey)) return;
      try {
        const data = await request(`/api/activity?browserId=${encodeURIComponent(browserId)}&legacy=1`, {}, 5000);
        if (!data?.legacy || !data.legacy.best || load(legacyKey)) return;
        legacy = { id: browserId, revision: 1, total: 0, days: {}, reactions: [], legacy: data.legacy };
        await sync();
      } catch { /* The existing browser streak is optional when unavailable. */ }
    },
    setOwner(id) {
      if (id === owner) return;
      ++version;
      owner = id;
      signed = id ? fresh() : null;
      account = null;
      report();
      sync();
    },
    flush() {
      if (owner && signed.revision) write(signed, owner).catch(() => {});
    },
    swipe() {
      if (!owner) refreshAnonymous();
      const entry = owner ? signed : anonymous;
      const today = now();
      entry.days[today] = (entry.days[today] || 0) + 1;
      entry.total++;
      entry.revision++;
      if (!owner) {
        prompts.total++;
        save(promptsKey, prompts);
      }
      changed();
    },
    availablePrompt() {
      if (owner) return 0;
      if (prompts.shown && !prompts.dismissed) return prompts.shown;
      if (!prompts.shown && prompts.total >= 5) return 5;
      return prompts.shown === 5 && prompts.total >= 25 ? 25 : 0;
    },
    shown(milestone) {
      prompts = { ...prompts, shown: milestone, dismissed: false };
      save(promptsKey, prompts);
    },
    dismiss() {
      prompts.dismissed = true;
      save(promptsKey, prompts);
    },
    hasReaction(vote) {
      return owner
        ? signed.reactions.includes(vote) || account?.reactions?.includes(vote)
          || retries.get(owner)?.some((entry) => entry.reactions.includes(vote))
          || anonymous.reactions.includes(vote)
        : anonymous.reactions.includes(vote);
    },
    react(vote) {
      if (!owner) refreshAnonymous();
      const entry = owner ? signed : anonymous;
      if (validVote.test(vote) && !entry.reactions.includes(vote)) {
        entry.reactions.push(vote);
        entry.revision++;
        changed();
      }
    }
  };
}

if (typeof module !== "undefined") module.exports = { localDay, summarizeProgress, createActivityProgress };
