// Token prompt. The dialog cannot be dismissed: without a token there is no data.
import { token } from "../api.js";

const dialog = document.getElementById("auth-dialog");
const form = document.getElementById("auth-form");
const input = document.getElementById("auth-token");
const error = document.getElementById("auth-error");

let pendingPrompt = null;

dialog.addEventListener("cancel", (event) => event.preventDefault());

/** Ask for the admin token; deduplicates concurrent callers so only one submit handler runs. */
export function promptToken(message = "") {
  error.textContent = message;
  error.hidden = !message;
  if (pendingPrompt) {
    if (!dialog.open) dialog.showModal();
    input.focus();
    return pendingPrompt;
  }
  input.value = "";
  if (!dialog.open) dialog.showModal();
  input.focus();
  pendingPrompt = new Promise((resolve) => {
    form.addEventListener("submit", () => {
      token.set(input.value.trim());
      pendingPrompt = null;
      resolve();
    }, { once: true });
  });
  return pendingPrompt;
}
