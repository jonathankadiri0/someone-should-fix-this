"use strict";

// The "You" screen reuses the existing controls: the header's Add, theme and sign-out buttons.
(() => {
  const byId = (id) => document.getElementById(id);
  const root = document.documentElement;
  const addButton = byId("add-problem");
  const signOut = byId("sign-out");
  const themeToggle = document.querySelector(".theme-toggle");
  const youTheme = byId("you-theme");
  const youAccount = byId("you-account");
  if (!addButton || !youTheme || !youAccount) return;

  const label = () => {
    youTheme.textContent = root.dataset.theme === "dark" ? "Switch to light mode" : "Switch to dark mode";
    youAccount.textContent = signOut && !signOut.hidden ? "Sign out" : "Sign in with Google";
  };
  byId("you-add").addEventListener("click", () => addButton.click());
  youTheme.addEventListener("click", () => themeToggle?.click());
  youAccount.addEventListener("click", () => (signOut && !signOut.hidden ? signOut.click() : addButton.click()));
  new MutationObserver(label).observe(root, { attributes: true, attributeFilter: ["data-theme"] });
  if (signOut) new MutationObserver(label).observe(signOut, { attributes: true, attributeFilter: ["hidden"] });
  label();

  // Like an app: switching tabs starts each screen at the top.
  document.querySelectorAll(".tab-bar a").forEach((link) => link.addEventListener("click", () => window.scrollTo({ top: 0 })));
})();
