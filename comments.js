"use strict";

const COMMENT_MAX = 500;

function cleanCommentBody(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function relativeTime(iso, now = Date.now()) {
  const seconds = Math.max(0, Math.floor((now - Date.parse(iso)) / 1000));
  if (!Number.isFinite(seconds) || seconds < 60) return "now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h`;
  if (seconds < 7 * 86400) return `${Math.floor(seconds / 86400)}d`;
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

// The loaded list, plus comments posted and minus comments removed while it was loading.
function mergeComments(loaded, added, removed) {
  const ids = new Set(loaded.map((comment) => comment.id));
  return [...loaded.filter((comment) => !removed.has(comment.id)),
    ...added.filter((comment) => !ids.has(comment.id) && !removed.has(comment.id))];
}

// Comments sheet: a <dialog> that is a bottom sheet on phones and a centred panel on desktop.
// Bodies and names are only ever rendered with textContent.
function createComments({ request, browserId, onSignIn }) {
  const byId = (id) => document.getElementById(id);
  const button = byId("comments-button");
  const countNode = byId("comments-count");
  const sheet = byId("comments-sheet");
  const header = byId("comments-header");
  const list = byId("comments-list");
  const status = byId("comments-status");
  const message = byId("comments-message");
  const form = byId("comments-form");
  const input = byId("comments-input");
  const counter = byId("comments-counter");
  const submit = byId("comments-submit");
  const signIn = byId("comments-sign-in");
  let storage;
  try { storage = window.localStorage; } catch { storage = { getItem() {}, setItem() {} }; }
  let reported = new Set();
  try { reported = new Set(JSON.parse(storage.getItem("ssft:reported-comments") || "[]")); } catch { /* Keep in memory. */ }
  const counts = new Map();
  const known = new Set();
  let current = null;
  let user = null;
  let signInAvailable = false;
  let unavailable = false;
  let comments = [];
  let added = [];
  let removed = new Set();
  let openFor = null;
  let draftFor = null;
  let loadVersion = 0;
  let loading = false;
  let posting = false;
  let pendingId = 0;
  let inFlight = null;
  let markReady;
  // Counts wait for /api/auth/me to say whether comments are on, so deploys without them make no requests.
  const ready = new Promise((resolve) => { markReady = resolve; setTimeout(resolve, 5000); });

  function disable() {
    unavailable = true;
    button.hidden = true;
    if (sheet.open) sheet.close();
  }

  function unavailableError(error) {
    if (error?.status === 503 && error.code === "storage_unavailable") disable();
  }

  function renderButton() {
    button.disabled = !current || unavailable;
    const count = current ? counts.get(current.id) || 0 : 0;
    countNode.textContent = count > 0 ? count.toLocaleString() : "";
    button.setAttribute("aria-label", count > 0 ? `Comments, ${count.toLocaleString()} ${count === 1 ? "comment" : "comments"}` : "Comments");
  }

  function setCount(id, value) {
    counts.set(id, Math.max(0, value));
    if (current?.id === id) renderButton();
  }

  async function preload(problems) {
    for (const problem of problems) if (problem?.id) known.add(problem.id);
    await ready;
    while (inFlight) await inFlight;
    if (unavailable) return;
    const ids = [...known].filter((id) => !counts.has(id)).slice(0, 20);
    if (!ids.length) return;
    inFlight = request(`/api/comments?ids=${encodeURIComponent(ids.join(","))}`, {}, 5000).then((data) => {
      for (const id of ids) if (Number.isInteger(data?.counts?.[id]) && !counts.has(id)) counts.set(id, data.counts[id]);
      renderButton();
    }, unavailableError).finally(() => { inFlight = null; });
    await inFlight;
  }

  function node(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function renderList() {
    list.replaceChildren();
    const visible = comments.filter((comment) => !reported.has(comment.id));
    for (const comment of visible) {
      const item = node("li", `comment${comment.pending ? " is-pending" : ""}`);
      const meta = node("p", "comment-meta");
      meta.append(node("span", "comment-author", comment.authorName));
      const time = node("time", "comment-time", relativeTime(comment.createdAt));
      time.dateTime = comment.createdAt;
      time.title = new Date(comment.createdAt).toLocaleString();
      meta.append(time);
      item.append(meta, node("p", "comment-body", comment.body));
      if (!comment.pending) {
        const action = node("button", "comment-action", comment.mine ? "Delete" : "Report");
        action.type = "button";
        action.setAttribute("aria-label", comment.mine ? "Delete your comment" : `Report comment by ${comment.authorName}`);
        action.addEventListener("click", () => (comment.mine ? remove(comment, action) : report(comment)));
        item.append(action);
      }
      list.append(item);
    }
    if (status.dataset.state === "ready") status.textContent = visible.length ? "" : "No comments yet. Be the first to say how you’d fix this.";
  }

  function setStatus(state, text) {
    status.dataset.state = state;
    status.textContent = text;
    byId("comments-retry").hidden = state !== "error";
  }

  function renderComposer() {
    form.hidden = !user;
    signIn.hidden = Boolean(user) || !signInAvailable;
    const length = input.value.length;
    counter.textContent = `${length}/${COMMENT_MAX}`;
    submit.disabled = posting || !cleanCommentBody(input.value) || length > COMMENT_MAX;
  }

  async function load() {
    const problem = openFor;
    const version = ++loadVersion;
    loading = true;
    comments = [];
    list.replaceChildren();
    setStatus("loading", "Loading comments…");
    try {
      const data = await request(`/api/comments?problemId=${encodeURIComponent(problem.id)}`, {}, 8000);
      if (version !== loadVersion) return;
      loading = false;
      if (!Array.isArray(data?.comments)) throw new Error("Invalid comments response");
      comments = mergeComments(data.comments, added, removed);
      if (comments.length < 50) setCount(problem.id, comments.filter((comment) => !reported.has(comment.id)).length);
      setStatus("ready", "");
      renderList();
    } catch (error) {
      if (version !== loadVersion) return;
      loading = false;
      unavailableError(error);
      setStatus("error", "Couldn’t load comments.");
    }
  }

  function open() {
    if (!current || unavailable) return;
    openFor = current;
    added = [];
    removed = new Set();
    if (draftFor !== current.id) input.value = "";
    draftFor = current.id;
    message.textContent = "";
    byId("comments-title").textContent = "Comments";
    renderComposer();
    sheet.showModal();
    byId("comments-close").focus();
    load();
  }

  async function post(event) {
    event.preventDefault();
    const text = cleanCommentBody(input.value);
    if (!openFor || !user || posting || !text || text.length > COMMENT_MAX) return;
    const problem = openFor;
    const draft = input.value;
    const temp = { id: `pending-${++pendingId}`, body: text, createdAt: new Date().toISOString(),
      authorName: String(user.name || "").trim().split(/\s+/)[0] || "You", mine: true, pending: true };
    posting = true;
    message.textContent = "";
    comments = [...comments, temp];
    added = [...added, temp];
    input.value = "";
    setStatus("ready", "");
    renderList();
    renderComposer();
    list.lastElementChild?.scrollIntoView?.({ block: "nearest" });
    setCount(problem.id, (counts.get(problem.id) || 0) + 1);
    try {
      const data = await request("/api/comments", { method: "POST", body: JSON.stringify({ problemId: problem.id, body: text }) }, 10000);
      if (!data?.comment?.id) throw new Error("Invalid comment response");
      // A list load that finished first may already hold the saved comment.
      const loaded = comments.some((comment) => comment.id === data.comment.id);
      comments = loaded ? comments.filter((comment) => comment !== temp)
        : comments.map((comment) => (comment === temp ? data.comment : comment));
      added = added.map((comment) => (comment === temp ? data.comment : comment));
      if (!loading && comments.length < 50) setCount(problem.id, comments.filter((comment) => !reported.has(comment.id)).length);
    } catch (error) {
      comments = comments.filter((comment) => comment !== temp);
      added = added.filter((comment) => comment !== temp);
      setCount(problem.id, (counts.get(problem.id) || 1) - 1);
      if (!input.value && draftFor === problem.id) input.value = draft;
      unavailableError(error);
      if (error?.status === 401) { user = null; message.textContent = "Your sign-in expired. Sign in again to comment."; }
      else message.textContent = error?.status === 429 ? "Slow down a sec — try again in a few minutes."
        : error?.code === "invalid_body" ? "Comments can be up to 500 characters." : "Couldn’t post your comment. Try again.";
    } finally {
      posting = false;
      if (openFor?.id === problem.id) { renderList(); renderComposer(); }
    }
  }

  async function remove(comment, action) {
    if (action.dataset.confirm !== "1") {
      action.dataset.confirm = "1";
      action.textContent = "Tap again to delete";
      setTimeout(() => { if (action.isConnected) { action.dataset.confirm = ""; action.textContent = "Delete"; } }, 4000);
      return;
    }
    const problem = openFor;
    const index = comments.indexOf(comment);
    comments = comments.filter((item) => item !== comment);
    removed.add(comment.id);
    renderList();
    setCount(problem.id, (counts.get(problem.id) || 1) - 1);
    message.textContent = "";
    byId("comments-close").focus();
    try {
      await request("/api/comments", { method: "POST", body: JSON.stringify({ action: "delete", commentId: comment.id }) }, 8000);
      message.textContent = "Comment deleted.";
    } catch (error) {
      if (error?.status === 404) { message.textContent = "Comment deleted."; return; }
      removed.delete(comment.id);
      comments.splice(Math.max(0, index), 0, comment);
      setCount(problem.id, (counts.get(problem.id) || 0) + 1);
      if (openFor?.id === problem.id) renderList();
      message.textContent = "Couldn’t delete your comment. Try again.";
    }
  }

  async function report(comment) {
    const problem = openFor;
    try {
      await request("/api/comments", { method: "POST", body: JSON.stringify({ action: "report", commentId: comment.id, browserId }) }, 8000);
      reported.add(comment.id);
      try { storage.setItem("ssft:reported-comments", JSON.stringify([...reported].slice(-200))); } catch { /* Keep in memory. */ }
      setCount(problem.id, (counts.get(problem.id) || 1) - 1);
      message.textContent = "Thanks for reporting. That comment is hidden for you.";
      byId("comments-close").focus();
      if (openFor?.id === problem.id) renderList();
    } catch (error) {
      message.textContent = error?.status === 429 ? "Slow down a sec — try again in a few minutes." : "Couldn’t send your report. Try again.";
    }
  }

  button.addEventListener("click", open);
  form.addEventListener("submit", post);
  input.addEventListener("input", () => { message.textContent = ""; renderComposer(); });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) form.requestSubmit();
  });
  signIn.addEventListener("click", () => { if (openFor) onSignIn(openFor); });
  byId("comments-retry").addEventListener("click", load);
  byId("comments-close").addEventListener("click", () => sheet.close());
  // The panel fills the dialog, so a click on the dialog itself is a click on the backdrop.
  sheet.addEventListener("click", (event) => { if (event.target === sheet) sheet.close(); });
  sheet.addEventListener("close", () => {
    ++loadVersion;
    loading = false;
    openFor = null;
    sheet.style.transform = "";
    if (!button.hidden && !button.disabled) button.focus();
  });
  sheet.addEventListener("keydown", (event) => {
    if (event.key !== "Tab") return;
    const controls = [...sheet.querySelectorAll("button:not(:disabled), textarea:not(:disabled)")]
      .filter((control) => control.getClientRects().length);
    const first = controls[0];
    const last = controls.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  });

  // Swipe the header down to close on touch screens.
  let drag = null;
  header.addEventListener("pointerdown", (event) => {
    if (event.pointerType !== "touch" || !event.isPrimary || event.target.closest("button")) return;
    drag = { y: event.clientY, id: event.pointerId, dy: 0 };
    header.setPointerCapture(event.pointerId);
  });
  header.addEventListener("pointermove", (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    drag.dy = Math.max(0, event.clientY - drag.y);
    sheet.style.transform = `translateY(${drag.dy}px)`;
  });
  const endDrag = (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    const close = event.type === "pointerup" && drag.dy > 80;
    drag = null;
    sheet.style.transform = "";
    if (close) sheet.close();
  };
  header.addEventListener("pointerup", endDrag);
  header.addEventListener("pointercancel", endDrag);

  renderButton();
  return {
    preload,
    open,
    get isOpen() { return sheet.open; },
    setAvailable(available) {
      if (!available) disable();
      markReady();
    },
    setUser(next) {
      user = next;
      renderComposer();
    },
    setSignInAvailable(available) {
      signInAvailable = available;
      renderComposer();
    },
    show(problem) {
      current = problem;
      renderButton();
      preload([problem]);
    },
    pause() {
      current = null;
      renderButton();
    }
  };
}
