// Merge decisions: which PRs the bot merged, waived without review or merged under a billing block, and why.
import { h } from "../dom.js";
import { dateTime, num } from "../format.js";

const KINDS = [["waived", "Sem revisão"], ["merged", "Mergeadas"], ["billing_blocked", "Billing"], ["all", "Todas"]];
const LABEL = Object.fromEntries(KINDS);

export function createDecisions(root) {
  let rows = [], kind = "waived";
  const chips = h("div", { class: "chips", role: "group", "aria-label": "Filtrar decisões" });
  const list = h("div", { class: "grid" });
  const summary = h("p");
  root.replaceChildren(h("header", { class: "view-head" }, h("div", null, h("h1", { id: "decisions-title", text: "Decisões" }), summary)), chips, list);

  function row(d, index) {
    const link = d.pr_ref ? d.pr_ref.replace("#", "/pull/") : null;
    return h("article", { class: "card", style: { "--order": String(Math.min(index, 12)) } },
      h("div", { class: "card-head" }, h("div", null,
        h("h2", { text: d.pr_ref ?? "PR não registrado" }),
        h("p", { text: `${dateTime(d.ts / 1000)} · ${d.reason ?? "motivo não registrado"}` })),
      h("div", { class: "card-tools" }, h("span", { class: "badge", text: LABEL[d.kind] ?? d.kind }),
        link ? h("a", { class: "button", href: `https://github.com/${link}`, target: "_blank", rel: "noopener noreferrer", text: "Abrir" }) : null)));
  }

  function paint() {
    chips.replaceChildren(...KINDS.map(([key, label]) => h("button", { class: "chip", type: "button", "aria-pressed": String(key === kind), onclick: () => { kind = key; paint(); } }, label)));
    const shown = kind === "all" ? rows : rows.filter((d) => d.kind === kind);
    list.replaceChildren(...(shown.length ? shown.map(row) : [h("p", { class: "empty", text: "Nenhuma decisão nesta situação." })]));
  }

  function update({ decisions }) {
    rows = decisions;
    summary.textContent = `${num(rows.length)} decisões dos últimos 7 dias. Registros antigos não têm PR nem motivo.`;
    paint();
  }
  return { update };
}
