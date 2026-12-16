/* Unified dark Apple Liquid Glass theme — no light mode toggle */
export function getResolvedTheme() {
  return "dark";
}

export function initTheme() {
  document.documentElement.setAttribute("data-theme", "dark");
}
