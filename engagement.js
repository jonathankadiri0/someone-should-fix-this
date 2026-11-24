"use strict";

function createBrowserId(random = globalThis.crypto) {
  if (random.randomUUID) return random.randomUUID();
  // getRandomValues is also available on non-secure LAN development origins.
  const bytes = random.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// Storage is best-effort: browsing and the server's duplicate protection still
// work when a browser blocks localStorage. No account or personal data needed.
function createReactionClient(request, storage, makeId) {
  let browserId;
  let votes = new Set();
  try {
    browserId = storage.getItem("ssft:browser-id");
    const saved = JSON.parse(storage.getItem("ssft:reactions") || "[]");
    if (Array.isArray(saved)) votes = new Set(saved.filter((value) => typeof value === "string"));
  } catch { /* Private browsing or invalid saved state. */ }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(browserId || "")) {
    browserId = makeId();
    try { storage.setItem("ssft:browser-id", browserId); } catch { /* Session-only identity. */ }
  }
  const counts = new Map();
  const pending = new Set();
  const revisions = new Map();
  const key = (id, reaction) => `${id}:${reaction}`;
  function voted(id, reaction) {
    const voteKey = key(id, reaction);
    try {
      if (storage.getItem(`ssft:reaction:${voteKey}`) === "1") votes.add(voteKey);
      // Keep likes saved by the original "I'd pay" control selected after upgrade.
      if (reaction === "like" && storage.getItem(`ssft:reaction:${key(id, "wouldPay")}`) === "1") votes.add(voteKey);
    } catch { /* Keep in-memory markers when storage is blocked. */ }
    if (reaction === "like" && votes.has(key(id, "wouldPay"))) votes.add(voteKey);
    return votes.has(voteKey);
  }
  function clean(value) {
    return {
      haveThisToo: Math.max(0, Number(value?.haveThisToo) || 0),
      like: Math.max(0, Number(value?.like ?? value?.wouldPay) || 0),
      repost: Math.max(0, Number(value?.repost) || 0),
      score: typeof value?.score === "number" && Number.isFinite(value.score) ? Math.max(0, value.score) : null
    };
  }
  function saveCounts(id, value) {
    const previous = counts.get(id);
    const incoming = clean(value);
    const isCurrent = !previous || ["haveThisToo", "like", "repost"].every((name) => incoming[name] >= previous[name]);
    counts.set(id, {
      haveThisToo: Math.max(previous?.haveThisToo || 0, incoming.haveThisToo),
      like: Math.max(previous?.like || 0, incoming.like),
      repost: Math.max(previous?.repost || 0, incoming.repost),
      score: isCurrent ? incoming.score : previous.score
    });
  }
  return {
    browserId,
    counts,
    voted,
    pending: (id, reaction) => pending.has(key(id, reaction)),
    async preload(problems) {
      const ids = [...new Set(problems.map((problem) => problem.id))].filter((id) => !counts.has(id)).slice(0, 20);
      if (!ids.length) return;
      const versions = new Map(ids.map((id) => [id, revisions.get(id)]));
      const data = await request(`/api/reactions?ids=${encodeURIComponent(ids.join(","))}`, {}, 5000);
      for (const id of ids) {
        if (data?.counts?.[id] && versions.get(id) === revisions.get(id)) saveCounts(id, data.counts[id]);
      }
    },
    async react(id, reaction) {
      const voteKey = key(id, reaction);
      if (voted(id, reaction) || pending.has(voteKey)) return;
      pending.add(voteKey);
      revisions.set(id, (revisions.get(id) || 0) + 1);
      try {
        const data = await request("/api/reactions", {
          method: "POST", body: JSON.stringify({ problemId: id, reaction, browserId })
        }, 8000);
        if (typeof data?.counted !== "boolean" || !data.counts) throw new Error("Invalid reaction response");
        saveCounts(id, { ...data.counts, score: data.score ?? data.counts.score });
        votes.add(voteKey); // counted:false means this browser already voted.
        revisions.set(id, (revisions.get(id) || 0) + 1);
        // Independent keys avoid two tabs overwriting one another's markers.
        try { storage.setItem(`ssft:reaction:${voteKey}`, "1"); } catch { /* Keep in memory. */ }
        return data;
      } finally {
        pending.delete(voteKey);
      }
    }
  };
}

function createEngagement({ request, showProblem }) {
  const byId = (id) => document.getElementById(id);
  let storage;
  try { storage = window.localStorage; } catch { storage = { getItem() {}, setItem() {} }; }
  const client = createReactionClient(request, storage, createBrowserId);
  const reactions = { haveThisToo: byId("have-this-too"), like: byId("would-pay") };
  const countNodes = { haveThisToo: byId("have-this-too-count"), like: byId("would-pay-count") };
  const message = byId("engagement-message");
  const shareButton = byId("share-problem");
  const milestone = byId("milestone");
  const topButton = byId("show-top-problem");
  let current = null;
  let highWater = 0;
  let lastMilestone = 0;
  let topProblem = null;
  let milestoneVersion = 0;

  function render() {
    if (!current) {
      Object.values(reactions).forEach((button) => { button.disabled = true; });
      shareButton.disabled = true;
      return;
    }
    const counts = client.counts.get(current.id);
    for (const [reaction, button] of Object.entries(reactions)) {
      const pending = client.pending(current.id, reaction);
      const voted = client.voted(current.id, reaction);
      button.disabled = pending || voted;
      button.setAttribute("aria-pressed", String(voted));
      button.setAttribute("aria-busy", String(pending));
      const count = counts ? counts[reaction] + (pending ? 1 : 0) : null;
      countNodes[reaction].textContent = pending && count === null ? "…" : count === null ? "—" : count.toLocaleString();
      const label = reaction === "like" ? "I’d pay for a fix" : "Same here — I have this problem too";
      const countLabel = reaction === "like" ? "would pay for a fix" : count === 1 ? "has this problem too" : "have this problem too";
      button.setAttribute("aria-label", `${label}${count === null ? "" : `, ${count.toLocaleString()} ${countLabel}`}${voted ? ", saved" : ""}`);
    }
    byId("repost-count").textContent = counts ? counts.repost.toLocaleString() : "—";
    const score = counts?.score;
    byId("problem-score").textContent = score == null ? "Score —" : `Score: ${score.toLocaleString(undefined, { maximumFractionDigits: 1 })}`;
    shareButton.setAttribute("aria-label", `Repost this problem${counts ? `, ${counts.repost.toLocaleString()} ${counts.repost === 1 ? "repost" : "reposts"}` : ""}`);
    shareButton.classList.toggle("is-reposted", client.voted(current.id, "repost"));
    shareButton.disabled = false;
  }
  window.addEventListener("storage", render);

  async function preload(problems) {
    try { await client.preload(problems); render(); }
    catch { /* Counts can retry on the next card; do not interrupt reading. */ }
  }

  for (const [reaction, button] of Object.entries(reactions)) {
    button.addEventListener("animationend", () => button.classList.remove("is-reacting"));
    button.addEventListener("click", async () => {
      if (!current || client.voted(current.id, reaction) || client.pending(current.id, reaction)) return;
      const problem = current;
      message.textContent = "";
      const action = client.react(problem.id, reaction);
      render();
      try {
        await action;
        if (current?.id === problem.id) {
          button.classList.add("is-reacting");
          message.textContent = reaction === "haveThisToo"
            ? "You’re not the only one. Saved." : "Saved. You’d pay for a fix — no payment taken.";
        }
      } catch (error) {
        if (current?.id === problem.id) message.textContent = error.status === 429
          ? "A few too many taps. Try again in a minute." : "Couldn’t save your vote. Tap again to retry.";
      }
      render();
    });
  }

  async function recordRepost(problem) {
    try { await client.react(problem.id, "repost"); }
    catch { if (current?.id === problem.id) message.textContent = "Your share is ready, but its repost count couldn’t be saved."; }
    render();
  }
  for (const id of ["share-whatsapp", "share-x"]) {
    byId(id).addEventListener("click", () => { if (current) recordRepost(current); });
  }

  shareButton.addEventListener("click", async () => {
    if (!current) return;
    const problem = current;
    const url = `${location.origin}/p/${encodeURIComponent(problem.id)}`;
    const text = `${problem.text}\nSomeone Should Fix This`;
    if (navigator.share) {
      try { await navigator.share({ title: "Someone Should Fix This", text, url }); await recordRepost(problem); return; }
      catch (error) { if (error.name === "AbortError") return; }
    }
    if (current?.id !== problem.id) return;
    byId("share-panel").hidden = false;
    const input = byId("share-link");
    input.value = url;
    byId("share-whatsapp").href = `https://wa.me/?text=${encodeURIComponent(`${text}\n${url}`)}`;
    byId("share-x").href = `https://twitter.com/intent/tweet?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}`;
    try {
      await navigator.clipboard.writeText(url);
      if (current?.id === problem.id) message.textContent = "Link copied. Repost it wherever your people are.";
      await recordRepost(problem);
    } catch {
      if (current?.id === problem.id) { input.focus(); input.select(); message.textContent = "Copy this link to share the card."; }
    }
  });

  async function celebrate(number) {
    const version = ++milestoneVersion;
    milestone.hidden = false;
    byId("milestone-title").textContent = `You’ve seen ${number} problems.`;
    byId("milestone-description").textContent = "A little perspective goes a long way. Finding the community’s top-voted problem…";
    topProblem = null;
    topButton.hidden = true;
    try {
      const data = await request("/api/reactions/top", {}, 5000);
      if (version !== milestoneVersion) return;
      if (!data?.problem?.id || !data.problem.text) throw new Error("No top problem");
      topProblem = data.problem;
      byId("milestone-description").textContent = `The community’s top-voted problem: ${Number(data.counts?.haveThisToo || 0).toLocaleString()} same here · ${Number(data.counts?.like ?? data.counts?.wouldPay ?? 0).toLocaleString()} would pay for a fix.`;
      topButton.hidden = false;
    } catch {
      if (version === milestoneVersion) byId("milestone-description").textContent = "A little perspective goes a long way. Keep exploring — the next one might be yours to fix.";
    }
  }
  byId("dismiss-milestone").addEventListener("click", () => { milestone.hidden = true; ++milestoneVersion; });
  topButton.addEventListener("click", () => {
    if (topProblem) { milestone.hidden = true; showProblem(topProblem); }
  });
  return {
    browserId: client.browserId,
    preload,
    pause() {
      current = null;
      message.textContent = "";
      byId("share-panel").hidden = true;
      render();
    },
    show(state) {
      current = state.item;
      Object.values(reactions).forEach((button) => button.classList.remove("is-reacting"));
      message.textContent = "";
      byId("share-panel").hidden = true;
      render();
      preload([current]);
      highWater = Math.max(highWater, state.number);
      const reached = Math.floor(highWater / 25) * 25;
      if (reached > lastMilestone) { lastMilestone = reached; celebrate(reached); }
    }
  };
}
