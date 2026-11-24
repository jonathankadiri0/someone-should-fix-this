"use strict";

(() => {
  const root = document.documentElement;
  const button = document.querySelector(".theme-toggle");
  const scheme = document.querySelector('meta[name="color-scheme"]');
  const themeColor = document.querySelector('meta[name="theme-color"]');
  const lightColor = themeColor.dataset.light || themeColor.content;
  const sun = '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4 19 5"/>';
  const moon = '<path d="M20.8 15.3a9 9 0 0 1-12.1-12A9 9 0 1 0 20.8 15.3Z"/>';

  function apply(dark) {
    const theme = dark ? "dark" : "light";
    root.dataset.theme = theme;
    scheme.content = theme;
    themeColor.content = dark ? themeColor.dataset.dark : lightColor;
    button.setAttribute("aria-pressed", String(dark));
    button.innerHTML = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${dark ? sun : moon}</svg>`;
  }

  apply(root.dataset.theme === "dark");
  button.hidden = false;
  button.addEventListener("click", () => {
    const dark = root.dataset.theme !== "dark";
    apply(dark);
    try { localStorage.setItem("ssft:theme", root.dataset.theme); } catch {}
  });
  window.addEventListener("storage", (event) => {
    if (event.key === "ssft:theme") apply(event.newValue === "dark");
  });
})();
