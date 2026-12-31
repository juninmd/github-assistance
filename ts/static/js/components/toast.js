import { h } from "../dom.js";

const region = document.getElementById("toasts");

export function toast(message, options = 3500) {
  const { timeoutMs = 3500, action = null } = typeof options === "number" ? { timeoutMs: options } : options;
  let timer;
  const dismiss = () => {
    clearTimeout(timer);
    if (!node.isConnected || node.classList.contains("is-leaving")) return;
    node.classList.add("is-leaving");
    const animations = typeof node.getAnimations === "function" ? node.getAnimations() : [];
    if (!animations.length) {
      node.remove();
      return;
    }
    node.addEventListener("animationend", () => node.remove(), { once: true });
    setTimeout(() => node.remove(), 300);
  };

  const actionButton = action
    ? h("button", {
      class: "toast-action",
      type: "button",
      text: action.label,
      onclick: () => {
        action.onClick?.();
        dismiss();
      },
    })
    : null;

  const node = h("div", { class: "toast" }, h("span", { text: message }), actionButton);
  region.append(node);
  if (timeoutMs > 0) timer = setTimeout(dismiss, timeoutMs);
  return dismiss;
}
