"use strict";

// The "You" screen reuses the existing Add and theme controls.
(() => {
  const byId = (id) => document.getElementById(id);
  const root = document.documentElement;
  const addButton = byId("add-problem");
  const themeToggle = document.querySelector(".theme-toggle");
  const youTheme = byId("you-theme");
  if (!addButton || !youTheme) return;

  const label = () => {
    youTheme.textContent = root.dataset.theme === "dark" ? "Switch to light mode" : "Switch to dark mode";
  };
  byId("you-add").addEventListener("click", () => addButton.click());
  youTheme.addEventListener("click", () => themeToggle?.click());
  new MutationObserver(label).observe(root, { attributes: true, attributeFilter: ["data-theme"] });
  label();

  // Like an app: switching tabs starts each screen at the top.
  document.querySelectorAll(".tab-bar a").forEach((link) => link.addEventListener("click", () => window.scrollTo({ top: 0 })));
})();
