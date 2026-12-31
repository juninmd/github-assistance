// Merge decisions: which PRs the bot merged, waived without review or merged under a billing block, and why.
import { h, icon } from "../dom.js";
import { dateTime, num } from "../format.js";

const KINDS = [["all", "Todas"], ["merged", "Mergeadas"], ["waived", "Sem revisão"], ["billing_blocked", "Billing"]];
const META = {
  merged: { label: "Mergeada", tone: "good", icon: "check" },
  waived: { label: "Sem revisão", tone: "warning", icon: "info" },
  billing_blocked: { label: "Billing", tone: "warning", icon: "clock" },
};

export function createDecisions(root) {
  let rows = [], kind = "all", q = "";
  const chips = h("div", { class: "chips", role: "group", "aria-label": "Filtrar decisões" });
  const list = h("div", { class: "grid" });
  const summary = h("p");
  const search = h("input", { type: "search", placeholder: "Buscar PR ou motivo — tecla /", "aria-label": "Buscar decisão" });
  search.addEventListener("input", () => { q = search.value.trim().toLowerCase(); paint(); });
  root.replaceChildren(
    h("header", { class: "view-head" },
      h("div", null, h("h1", { id: "decisions-title", text: "Decisões" }), summary),
      h("div", { class: "view-tools" }, h("label", { class: "search" }, icon("search"), search))),
    chips, list);

  function row(d, index) {
    const link = d.pr_ref ? d.pr_ref.replace("#", "/pull/") : null;
    const meta = META[d.kind] ?? { label: d.kind, tone: "", icon: "info" };
    return h("article", { class: "card", style: { "--order": String(Math.min(index, 12)) } },
      h("div", { class: "card-head" }, h("div", null,
        h("h2", { text: d.pr_ref ?? "PR não registrado" }),
        h("p", { text: `${dateTime(d.ts / 1000)} · ${d.reason ?? "motivo não registrado"}` })),
      h("div", { class: "card-tools" },
        h("span", { class: "pill", "data-tone": meta.tone }, icon(meta.icon), meta.label),
        link ? h("a", { class: "button", href: `https://github.com/${link}`, target: "_blank", rel: "noopener noreferrer" }, icon("external"), "Abrir") : null)));
  }

  function clearFilters() {
    kind = "all"; q = ""; search.value = ""; paint();
  }

  function paint() {
    const matches = (d) => !q || (d.pr_ref ?? "").toLowerCase().includes(q) || (d.reason ?? "").toLowerCase().includes(q);
    const filtered = rows.filter(matches);
    chips.replaceChildren(...KINDS.map(([key, label]) => {
      const count = key === "all" ? filtered.length : filtered.filter((d) => d.kind === key).length;
      return h("button", { class: "chip", type: "button", "aria-pressed": String(key === kind), onclick: () => { kind = key; paint(); } },
        label, h("span", { class: "count", text: num(count) }));
    }));
    const shown = kind === "all" ? filtered : filtered.filter((d) => d.kind === kind);
    const hasFilter = kind !== "all" || Boolean(q);
    list.replaceChildren(...(shown.length ? shown.map(row) : [
      h("div", { class: "card empty" },
        h("strong", { text: "Nenhuma decisão nesta situação" }),
        hasFilter ? h("button", { class: "button", type: "button", text: "Limpar filtros", onclick: clearFilters }) : null),
    ]));
  }

  function update({ decisions }) {
    rows = decisions;
    summary.textContent = `${num(rows.length)} decisões dos últimos 7 dias. Registros antigos não têm PR nem motivo.`;
    paint();
  }

  document.addEventListener("keydown", (event) => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName ?? "");
    if (event.key === "/" && !typing && !root.hidden) { event.preventDefault(); search.focus(); }
  });
  return { update };
}
