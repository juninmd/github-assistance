import { h } from "../dom.js";

const region = document.getElementById("toasts");

export function toast(message, timeoutMs = 3500) {
  const node = h("div", { class: "toast", text: message });
  region.append(node);
  setTimeout(() => {
    node.classList.add("is-leaving");
    const animations = typeof node.getAnimations === "function" ? node.getAnimations() : [];
    if (!animations.length) {
      node.remove();
      return;
    }
    node.addEventListener("animationend", () => node.remove(), { once: true });
    setTimeout(() => node.remove(), 300);
  }, timeoutMs);
}
