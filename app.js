"use strict";

// History is separate from the bag: going back never consumes a fresh problem.
function createProblemDeck(problems, random = Math.random) {
  let bag = [];
  const history = [];
  let position = -1;

  function refill() {
    bag = problems.map((_, index) => index);
    for (let i = bag.length - 1; i > 0; i -= 1) {
      const j = Math.floor(random() * (i + 1));
      [bag[i], bag[j]] = [bag[j], bag[i]];
    }
    // pop() deals from the end. Swap its first draw to avoid a boundary repeat.
    const last = bag.length - 1;
    if (bag.length > 1 && bag[last] === history[history.length - 1]) {
      const other = Math.floor(random() * last);
      [bag[last], bag[other]] = [bag[other], bag[last]];
    }
  }

  function current() {
    return { problem: problems[history[position]], number: position + 1, canGoBack: position > 0 };
  }

  return {
    next() {
      if (position === history.length - 1) {
        if (!bag.length) refill();
        history.push(bag.pop());
      }
      position += 1;
      return current();
    },
    back() {
      if (position > 0) position -= 1;
      return current();
    }
  };
}

(() => {
  const card = document.getElementById("problem-card");
  const statement = document.getElementById("problem");
  const counter = document.getElementById("counter");
  const spokenCounter = document.getElementById("spoken-counter");
  const nextButton = document.getElementById("next-button");
  const backButton = document.getElementById("back-button");
  let deck = null;
  let loading = false;
  let touchStart = null;

  // Reserve the tallest statement at this width so controls never jump.
  function reserveCardSpace(problems) {
    const measure = document.createElement("p");
    const cardStyle = getComputedStyle(card);
    measure.className = "problem-statement";
    measure.setAttribute("aria-hidden", "true");
    Object.assign(measure.style, {
      position: "fixed", visibility: "hidden", left: "-10000px",
      width: `${card.clientWidth - parseFloat(cardStyle.paddingLeft) - parseFloat(cardStyle.paddingRight)}px`
    });
    document.body.append(measure);
    let height = 0;
    for (const problem of problems) {
      measure.textContent = problem;
      height = Math.max(height, measure.getBoundingClientRect().height);
    }
    measure.remove();
    card.style.setProperty("--problem-height", `${Math.ceil(height)}px`);
  }

  function render(state) {
    statement.textContent = state.problem;
    statement.classList.remove("is-status", "is-entering");
    // Restart the small entrance animation even when navigating quickly.
    void statement.offsetWidth;
    statement.classList.add("is-entering");
    counter.textContent = `No. ${state.number}`;
    spokenCounter.textContent = `Problem number ${state.number}.`;
    backButton.disabled = !state.canGoBack;
  }

  function next() {
    if (deck) render(deck.next());
  }

  function back() {
    if (deck) render(deck.back());
  }

  async function loadProblems() {
    if (loading) return;
    loading = true;
    nextButton.disabled = true;
    card.setAttribute("aria-busy", "true");
    statement.textContent = "Loading…";
    try {
      const response = await fetch("/problems.json");
      if (!response.ok) throw new Error("Problems could not be loaded.");
      const data = await response.json();
      if (!Array.isArray(data) || data.some((line) => typeof line !== "string")) {
        throw new Error("Problems must be an array of strings.");
      }
      const problems = [...new Set(data.map((line) => line.trim()).filter(Boolean))];
      if (!problems.length) {
        statement.textContent = "No problems yet. Which is its own kind of problem.";
        return;
      }
      deck = createProblemDeck(problems);
      reserveCardSpace(problems);
      let width = window.innerWidth;
      window.addEventListener("resize", () => {
        if (width === window.innerWidth) return;
        width = window.innerWidth;
        reserveCardSpace(problems);
      });
      render(deck.next());
    } catch {
      deck = null;
      statement.textContent = "Couldn't load the problems. Refresh to try again.";
      statement.classList.add("is-status");
    } finally {
      loading = false;
      nextButton.disabled = !deck;
      card.setAttribute("aria-busy", "false");
    }
  }

  nextButton.addEventListener("click", next);
  backButton.addEventListener("click", back);

  document.addEventListener("keydown", (event) => {
    if (!deck || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const target = event.target;
    if (target instanceof Element && target.closest("input, textarea, select, [contenteditable]:not([contenteditable='false'])")) return;
    // Native Space activation must remain intact on a focused button.
    if (event.code === "Space" && target instanceof Element && target.closest("button, a[href]")) return;
    if (event.code === "Space" || event.key === "ArrowRight") {
      event.preventDefault();
      if (!event.repeat) next();
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      if (!event.repeat) back();
    }
  });

  card.addEventListener("touchstart", (event) => {
    touchStart = event.touches.length === 1
      ? { x: event.touches[0].clientX, y: event.touches[0].clientY }
      : null;
  }, { passive: true });

  card.addEventListener("touchend", (event) => {
    if (!touchStart || event.changedTouches.length !== 1) return;
    const dx = event.changedTouches[0].clientX - touchStart.x;
    const dy = event.changedTouches[0].clientY - touchStart.y;
    touchStart = null;
    if (Math.abs(dx) < 50 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    if (dx < 0) next();
    else back();
  }, { passive: true });

  card.addEventListener("touchcancel", () => { touchStart = null; }, { passive: true });
  loadProblems();
})();
