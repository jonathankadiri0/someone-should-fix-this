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
function createReactionClient(request, storage, makeId, activity) {
  let browserId;
  let votes = new Set();
  try {
    browserId = storage.getItem("ssft:browser-id");
    if (!activity) {
      const saved = JSON.parse(storage.getItem("ssft:reactions") || "[]");
      if (Array.isArray(saved)) votes = new Set(saved.filter((value) => typeof value === "string"));
    }
  } catch { /* Private browsing or invalid saved state. */ }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(browserId || "")) {
    browserId = makeId();
    try { storage.setItem("ssft:browser-id", browserId); } catch { /* Session-only identity. */ }
  }
  const counts = new Map();
  const building = new Map();
  const pending = new Set();
  const revisions = new Map();
  const key = (id, reaction) => `${id}:${reaction}`;
  function voted(id, reaction) {
    const voteKey = key(id, reaction);
    if (activity) return activity.hasReaction(voteKey);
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
    building,
    voted,
    pending: (id, reaction) => pending.has(key(id, reaction)),
    async preload(problems) {
      const ids = [...new Set(problems.map((problem) => problem.id))].filter((id) => !counts.has(id)).slice(0, 20);
      if (!ids.length) return;
      const versions = new Map(ids.map((id) => [id, revisions.get(id)]));
      const data = await request(`/api/reactions?ids=${encodeURIComponent(ids.join(","))}`, {}, 5000);
      for (const id of ids) {
        if (data?.building?.[id]) building.set(id, data.building[id]);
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
        if (activity) activity.react(voteKey);
        else votes.add(voteKey); // counted:false means this browser already voted.
        revisions.set(id, (revisions.get(id) || 0) + 1);
        // Independent keys avoid two tabs overwriting one another's markers.
        if (!activity) {
          try { storage.setItem(`ssft:reaction:${voteKey}`, "1"); } catch { /* Keep in memory. */ }
        }
        return data;
      } finally {
        pending.delete(voteKey);
      }
    }
  };
}

function createEngagement({ request, showProblem, onPreload, activity, onPay }) {
  const byId = (id) => document.getElementById(id);
  let storage;
  try { storage = window.localStorage; } catch { storage = { getItem() {}, setItem() {} }; }
  const client = createReactionClient(request, storage, createBrowserId, activity);
  const reactions = { haveThisToo: byId("have-this-too"), like: byId("would-pay") };
  const countNodes = { haveThisToo: byId("have-this-too-count"), like: byId("would-pay-count") };
  const message = byId("engagement-message");
  const likeLabel = byId("would-pay-label");
  const compact = (n) => n >= 1000 ? new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(n) : n.toLocaleString();
  const shareButton = byId("share-problem");
  const milestone = byId("milestone");
  const topButton = byId("show-top-problem");
  let current = null;
  let highWater = 0;
  let lastMilestone = 0;
  let topProblem = null;
  let milestoneVersion = 0;

  function render() {
    const buildButton = byId("build-button");
    const buildLink = byId("build-link");
    buildButton.hidden = !current;
    buildLink.hidden = true;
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
      // No numbers on the buttons until you react, then "You + 11 others" (Instagram style).
      countNodes[reaction].textContent = "";
      if (reaction === "like") {
        const others = voted && count !== null ? count - 1 : 0;
        likeLabel.textContent = !voted ? "I’d pay for a fix" : others > 0 ? `You + ${compact(others)} ${others === 1 ? "other" : "others"}` : "You’d pay for this";
      }
      const label = reaction === "like"
        ? `I’d pay for a fix${count === null ? "" : `, ${count.toLocaleString()} would pay for a fix`}`
        : `Same here${count === null ? "" : `: ${count.toLocaleString()}`}`;
      button.setAttribute("aria-label", `${label}${voted ? ", saved" : ""}`);
    }
    byId("repost-count").textContent = "";
    // The card says how many people would pay; "New" until someone does.
    const wouldPay = counts ? counts.like + (client.pending(current.id, "like") ? 1 : 0) : null;
    const demand = byId("demand-badge");
    demand.hidden = wouldPay === null;
    demand.textContent = wouldPay ? `${compact(wouldPay)} would pay` : "New";
    const build = client.building.get(current.id);
    if (build && /^https:\/\//.test(build.link)) {
      buildLink.hidden = false;
      buildLink.href = build.link;
      buildLink.setAttribute("aria-label", `See the fix ${build.count > 1 ? `${build.count} people are` : "someone is"} building (opens in a new tab)`);
    }
    const score = counts?.score;
    byId("problem-score").textContent = `${score == null ? "—" : score.toLocaleString(undefined, { maximumFractionDigits: 0 })} pts`;
    shareButton.setAttribute("aria-label", `Share this problem${counts ? `, ${counts.repost.toLocaleString()} ${counts.repost === 1 ? "share" : "shares"}` : ""}`);
    shareButton.classList.toggle("is-reposted", client.voted(current.id, "repost"));
    shareButton.disabled = false;
  }
  window.addEventListener("storage", render);

  // Every card the deck has loaded, so a card without counts fetches the next uncounted
  // cards with it in one call, not one call per card.
  const known = new Map();
  let inFlight = null;
  async function preload(problems) {
    onPreload?.(problems);
    for (const problem of problems) if (problem?.id) known.set(problem.id, problem);
    if (inFlight) await inFlight.catch(() => {});
    const batch = problems.concat([...known.values()].filter((problem) => !client.counts.has(problem.id)));
    inFlight = client.preload(batch);
    try { await inFlight; render(); }
    catch { /* Counts can retry on the next card; do not interrupt reading. */ }
    finally { inFlight = null; }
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
          const others = (client.counts.get(problem.id)?.[reaction] ?? 1) - 1;
          message.textContent = reaction === "haveThisToo"
            ? (others > 0 ? `Same here: you and ${compact(others)} ${others === 1 ? "other" : "others"} have this problem.` : "Same here: you’re the first to say so.")
            : "Saved. No payment taken, it just shows a fix is wanted.";
          if (reaction === "like") onPay?.(problem, message);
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
  for (const id of ["share-whatsapp", "share-linkedin", "share-x"]) {
    byId(id).addEventListener("click", () => { if (current) recordRepost(current); });
  }

  // Sharing is phone first: the panel shows a 9:16 card image that can go straight to a story
  // or chat. The image loads when the panel opens, so the "Share image" tap can call the share
  // sheet straight away (phones only allow it immediately after a tap).
  let storyFile = null;
  let storyVersion = 0;
  const theme = () => (document.documentElement.dataset.theme === "dark" ? "dark" : "light");
  const storyUrl = (problem) => `/api/og?id=${encodeURIComponent(problem.id)}&format=story&theme=${theme()}`;
  const shareText = (problem) => `Someone should fix this: ${problem.text}`;
  const shareUrl = (problem) => `${location.origin}/p/${encodeURIComponent(problem.id)}`;

  // Instagram Stories is happiest with a plain JPEG and nothing else in the share,
  // so the card is flattened to JPEG here, before the tap that opens the share sheet.
  async function toJpeg(blob) {
    try {
      const bitmap = await createImageBitmap(blob);
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      canvas.getContext("2d").drawImage(bitmap, 0, 0);
      const jpeg = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
      return jpeg || blob;
    } catch { return blob; }
  }

  async function loadStory(problem) {
    const version = ++storyVersion;
    storyFile = null;
    byId("share-image").hidden = true;
    try {
      const response = await fetch(storyUrl(problem));
      if (!response.ok) throw new Error("Story card failed");
      const blob = await toJpeg(await response.blob());
      if (version !== storyVersion) return;
      const jpeg = blob.type === "image/jpeg";
      const file = new File([blob], `someone-should-fix-this.${jpeg ? "jpg" : "png"}`, { type: jpeg ? "image/jpeg" : "image/png" });
      if (navigator.canShare?.({ files: [file] })) { storyFile = file; byId("share-image").hidden = false; }
    } catch { /* Save image and the link options still work. */ }
  }

  shareButton.addEventListener("click", () => {
    if (!current) return;
    const problem = current;
    const panel = byId("share-panel");
    if (!panel.hidden) { panel.hidden = true; return; }
    const url = shareUrl(problem);
    const text = shareText(problem);
    panel.hidden = false;
    byId("share-link").value = url;
    byId("share-story-preview").src = storyUrl(problem);
    byId("save-image").href = storyUrl(problem);
    byId("share-whatsapp").href = `https://wa.me/?text=${encodeURIComponent(`${text}\n${url}`)}`;
    byId("share-linkedin").href = `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(url)}`;
    byId("share-x").href = `https://twitter.com/intent/tweet?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}`;
    byId("share-more").hidden = !navigator.share;
    message.textContent = "";
    loadStory(problem);
    panel.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
  });

  byId("share-image").addEventListener("click", async () => {
    if (!current || !storyFile) return;
    const problem = current;
    // Copy the link in the same tap (not awaited, so the share sheet still opens straight away),
    // then share the image on its own: text alongside it makes Instagram Stories fail.
    const copied = navigator.clipboard?.writeText(shareUrl(problem)).then(() => true, () => false) ?? Promise.resolve(false);
    try {
      await navigator.share({ files: [storyFile] });
      await recordRepost(problem);
      if (current?.id === problem.id && await copied) message.textContent = "Link copied. In your story, add a link sticker and paste it.";
    } catch (error) {
      if (error.name !== "AbortError" && current?.id === problem.id) message.textContent = "Couldn’t open sharing. Try Save image instead.";
    }
  });

  byId("save-image").addEventListener("click", () => { if (current) recordRepost(current); });

  byId("share-more").addEventListener("click", async () => {
    if (!current) return;
    const problem = current;
    try { await navigator.share({ title: "Someone Should Fix This", text: shareText(problem), url: shareUrl(problem) }); await recordRepost(problem); }
    catch { /* Cancelled. */ }
  });

  byId("share-copy").addEventListener("click", async () => {
    if (!current) return;
    const problem = current;
    const input = byId("share-link");
    try {
      await navigator.clipboard.writeText(input.value);
      if (current?.id === problem.id) message.textContent = "Link copied. Send it to someone who could fix it.";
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
      const data = await request("/api/reactions/top", { cache: "default" }, 5000);
      if (version !== milestoneVersion) return;
      if (!data?.problem?.id || !data.problem.text) throw new Error("No top problem");
      topProblem = data.problem;
      byId("milestone-description").textContent = `The community’s top-voted problem — Same here: ${Number(data.counts?.haveThisToo || 0).toLocaleString()} · ${Number(data.counts?.like ?? data.counts?.wouldPay ?? 0).toLocaleString()} would pay for a fix.`;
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
    refresh: render,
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
