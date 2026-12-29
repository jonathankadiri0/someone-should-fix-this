"use strict";

function localDay(now = new Date()) {
  return Math.floor(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 86400000);
}

function summarizeProgress(sources, today) {
  const days = new Map();
  const ranges = [];
  const history = [];
  const reactions = new Set();
  let seenTotal = 0, best = 0;
  for (const source of sources) {
    seenTotal += source.total;
    for (const [day, count] of Object.entries(source.days)) {
      const date = Number(day);
      days.set(date, (days.get(date) || 0) + count);
    }
    for (const reaction of source.reactions) reactions.add(reaction);
    if (source.legacy) history.push(source.legacy);
  }
  const swipeDays = [...days.keys()].sort((a, b) => a - b);
  for (const { last, otherLast = last, importedOn, streak, best: previousBest } of history) {
    best = Math.max(best, previousBest);
    const earliest = Math.min(last, otherLast);
    const latest = Math.max(last, otherLast);
    const firstSwipe = swipeDays.find((day) => day >= importedOn && day <= today);
    // Use an adjacent interpretation if possible; otherwise overlapping days count once.
    const end = Math.max(earliest, Math.min(latest, firstSwipe === undefined ? today : firstSwipe - 1));
    if (streak) ranges.push([end - streak + 1, end]);
  }
  for (const day of swipeDays) ranges.push([day, day]);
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
  const load = (key, unavailable = null) => {
    try { return JSON.parse(storage.getItem(key) ?? null); } catch { return unavailable; }
  };
  const save = (key, value) => {
    try { storage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
  };
  const remove = (key) => {
    try { storage.removeItem(key); } catch { /* An acknowledged snapshot can safely be replayed. */ }
  };
  const fresh = () => ({ id: makeId(), revision: 0, total: 0, days: {}, reactions: [] });
  const storageUnavailable = Symbol();
  function loadProgress(key) {
    const value = load(key, storageUnavailable);
    if (value === storageUnavailable) return value;
    return typeof value?.id === "string" && Number.isSafeInteger(value.revision) && Number.isSafeInteger(value.total)
      && value.days && typeof value.days === "object" && Array.isArray(value.reactions) ? value : null;
  }
  const initial = loadProgress(progressKey);
  let anonymousOnDisk = Boolean(initial && initial !== storageUnavailable);
  let anonymous = anonymousOnDisk ? initial : fresh();
  let legacy = null;
  let legacyKey;
  const readPrompts = () => {
    const value = load(promptsKey);
    return Number.isSafeInteger(value?.total) && [0, 5, 8, 25].includes(value.shown) ? value : null;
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
    if (legacy && load(legacyKey) === true) legacy = null;
    const latest = loadProgress(progressKey);
    if (latest === null && anonymousOnDisk) {
      anonymous = fresh();
      anonymousOnDisk = false;
    } else if (latest && latest !== storageUnavailable && !latest.owner) {
      if (anonymous.id !== latest.id || anonymous.revision < latest.revision) anonymous = latest;
      anonymousOnDisk = true;
    }
    const latestPrompts = readPrompts();
    if (latestPrompts && latestPrompts.total >= prompts.total && latestPrompts.shown >= prompts.shown
      && (!prompts.dismissed || latestPrompts.dismissed || latestPrompts.shown > prompts.shown)) prompts = latestPrompts;
  }

  function write(snapshot, expected) {
    return request(endpoint, { method: "POST", keepalive: true,
      body: JSON.stringify({ owner: expected, localDay: now(), snapshot }) }, 5000);
  }

  const pendingKey = (id) => `ssft:pending-progress:${id}`;
  function pendingFor(id) {
    const stored = load(pendingKey(id));
    const pending = new Map((Array.isArray(stored) ? stored : []).map((entry) => [entry.id, entry]));
    for (const entry of retries.get(id) || []) {
      if ((pending.get(entry.id)?.revision ?? 0) < entry.revision) pending.set(entry.id, entry);
    }
    return pending;
  }

  function savePending(id, pending) {
    if (pending.size) {
      const entries = [...pending.values()];
      retries.set(id, entries);
      return save(pendingKey(id), entries);
    }
    retries.delete(id);
    remove(pendingKey(id));
  }

  function queue(id, snapshot) {
    const pending = pendingFor(id);
    if ((pending.get(snapshot.id)?.revision ?? 0) < snapshot.revision) pending.set(snapshot.id, snapshot);
    return savePending(id, pending);
  }

  async function sync() {
    clearTimeout(timer);
    if (legacy && load(legacyKey) === true) legacy = null;
    if (!owner) {
      refreshAnonymous();
      return report();
    }
    const expected = owner;
    const operation = ++version;
    try {
      let data;
      if (legacy) queue(expected, legacy);
      if (anonymous.revision && (!anonymous.owner || anonymous.owner === expected)) {
        const snapshot = { ...anonymous, owner: expected };
        if (queue(expected, snapshot)) {
          const stored = loadProgress(progressKey);
          if (stored?.id === snapshot.id && stored.revision <= snapshot.revision) remove(progressKey);
          for (const key of legacyKeys) remove(key);
        }
        anonymous = fresh();
        anonymousOnDisk = false;
      }
      for (const snapshot of pendingFor(expected).values()) {
        data = await write(snapshot, expected);
        if (snapshot.legacy && legacyKey === `ssft:legacy-activity:${snapshot.id}`) {
          if (legacy?.id === snapshot.id) legacy = null;
          save(legacyKey, true);
        }
        const pending = pendingFor(expected);
        if (pending.get(snapshot.id)?.revision === snapshot.revision) {
          pending.delete(snapshot.id);
          savePending(expected, pending);
        }
        const stored = loadProgress(progressKey);
        if (stored?.id === snapshot.id && stored.revision <= snapshot.revision) {
          remove(progressKey);
          for (const key of legacyKeys) remove(key);
        }
        if (expected !== owner || version !== operation) return;
      }
      if (expected !== owner || version !== operation) return;
      if (!data) data = await request(`${endpoint}&localDay=${now()}`, {}, 5000);
      if (expected !== owner || version !== operation) return;
      account = data;
      report();
    } catch { /* Keep unsynced progress and retry on the next action or You tab visit. */ }
  }

  function changed() {
    if (owner) {
      queue(owner, { ...signed, days: { ...signed.days }, reactions: [...signed.reactions] });
      clearTimeout(timer);
      timer = setTimeout(sync, 300);
    } else {
      if (save(progressKey, anonymous)) anonymousOnDisk = true;
      report();
    }
  }

  return {
    refresh: sync,
    async importBrowserActivity(browserId) {
      legacyKey = `ssft:legacy-activity:${browserId}`;
      const stored = load(legacyKey);
      if (stored === true) return;
      if (stored?.legacy) {
        legacy = stored;
        return sync();
      }
      try {
        const data = await request(`/api/activity?browserId=${encodeURIComponent(browserId)}&legacy=1`, {}, 5000);
        const cached = load(legacyKey);
        if (cached === true) return;
        if (cached?.legacy) legacy = cached;
        else {
          if (!data?.legacy?.best) return;
          const { last } = data.legacy;
          const first = localDay(new Date(last * 86400000));
          const otherLast = first !== last ? first : localDay(new Date((last + 1) * 86400000 - 1));
          legacy = { id: browserId, revision: 1, total: 0, days: {}, reactions: [],
            legacy: { ...data.legacy, otherLast, importedOn: now() } };
          save(legacyKey, legacy);
        }
        await sync();
      } catch { /* The existing browser streak is optional when unavailable. */ }
    },
    setOwner(id) {
      if (id === owner) return;
      if (!owner) refreshAnonymous();
      ++version;
      owner = id;
      signed = id ? fresh() : null;
      account = null;
      report();
      sync();
    },
    flush() {
      if (owner && pendingFor(owner).size) sync();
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
    hasSwiped: () => Boolean(owner || anonymous.total || prompts.total),
    // How many of their first 8 swipes a new visitor has done, or null once they aren't new.
    firstSwipes: () => (owner || prompts.shown || prompts.total >= 8 ? null : prompts.total),
    availablePrompt() {
      if (owner) return 0;
      if (prompts.shown && !prompts.dismissed) return prompts.shown;
      if (!prompts.shown && prompts.total >= 8) return 8;
      return (prompts.shown === 5 || prompts.shown === 8) && prompts.total >= 25 ? 25 : 0;
    },
    shown(milestone) {
      prompts = { ...prompts, shown: milestone, dismissed: false };
      save(promptsKey, prompts);
    },
    dismiss() {
      prompts.dismissed = true;
      save(promptsKey, prompts);
    },
    liked() {
      const votes = owner ? [...signed.reactions, ...(account?.reactions || [])] : anonymous.reactions;
      return [...new Set(votes.filter((vote) => vote.endsWith(":like")).map((vote) => vote.split(":")[0]))];
    },
    hasReaction(vote) {
      return owner
        ? signed.reactions.includes(vote) || account?.reactions?.includes(vote)
          || [...pendingFor(owner).values()].some((entry) => entry.reactions.includes(vote))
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
