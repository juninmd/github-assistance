import { icon } from "./dom.js";

const KEY = "ga.theme";
const LIGHT_COLOR = "#f4f3ef";
const DARK_COLOR = "#0d0d0d";
const systemDark = window.matchMedia("(prefers-color-scheme: dark)");

function stored() {
  try { return localStorage.getItem(KEY); } catch { return null; }
}

function current() {
  return document.documentElement.dataset.theme ?? (systemDark.matches ? "dark" : "light");
}

function syncMeta(scheme) {
  const metas = document.querySelectorAll('meta[name="theme-color"]');
  if (!metas.length) return;
  const color = scheme === "dark" ? DARK_COLOR : LIGHT_COLOR;
  metas.forEach((meta) => { meta.content = color; });
  const colorSchemeMeta = document.querySelector('meta[name="color-scheme"]');
  if (colorSchemeMeta) {
    colorSchemeMeta.content = document.documentElement.dataset.theme ?? "light dark";
  }
}

export function initTheme(button) {
  const applyStored = () => {
    const saved = stored();
    if (saved === "light" || saved === "dark") document.documentElement.dataset.theme = saved;
    else delete document.documentElement.dataset.theme;
  };
  applyStored();

  const paint = () => {
    const scheme = current();
    const dark = scheme === "dark";
    button.replaceChildren(icon(dark ? "sun" : "moon"));
    button.setAttribute("aria-label", dark ? "Usar tema claro" : "Usar tema escuro");
    button.title = `${button.getAttribute("aria-label")} (T)`;
    syncMeta(scheme);
  };

  button.addEventListener("click", () => {
    const next = current() === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem(KEY, next); } catch { /* preference stays for this page only */ }
    paint();
  });

  systemDark.addEventListener("change", paint);
  window.addEventListener("storage", (event) => {
    if (event.key !== KEY) return;
    applyStored();
    paint();
  });
  paint();
}
