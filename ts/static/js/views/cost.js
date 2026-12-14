// Cost view: estimated LLM tokens per agent from the AI_USAGE_LOG ledger.
import { createBars } from "../charts/bars.js";
import { h } from "../dom.js";
import { compact, num } from "../format.js";

const RANGES = [[24, "24 h"], [48, "48 h"], [168, "7 dias"]];

export function createCost(root, { onRange }) {
  let hours = 24;
  const range = h("div", { class: "segmented", role: "group", "aria-label": "Período" },
    RANGES.map(([value, text]) => h("button", { type: "button", text, "aria-pressed": String(value === hours),
      onclick: (event) => {
        hours = value;
        for (const button of range.children) button.setAttribute("aria-pressed", String(button === event.currentTarget));
        onRange(hours);
      } })));
  const bars = createBars({ unit: "tokens", emptyText: "Sem uso de IA no período." });
  const rows = h("tbody");
  const skills = h("tbody");
  const note = h("p", { class: "subtle" });
  const table = (head, body) => h("div", { class: "table-wrap" }, h("table", { class: "table" },
    h("thead", null, h("tr", null, head.map((text, i) => h("th", { class: i ? "end" : "", text })))), body));
  root.replaceChildren(
    h("header", { class: "view-head" }, h("div", null, h("h1", { id: "cost-title", text: "Custo de IA" }),
      h("p", { text: "Tokens estimados por agente e uso de skills, lidos do registro AI_USAGE_LOG." })),
      h("div", { class: "view-tools" }, range)),
    note,
    h("article", { class: "card" }, h("div", { class: "card-head" }, h("div", null, h("h2", { text: "Tokens por agente" }))), bars.root),
    h("article", { class: "card" }, h("div", { class: "card-head" }, h("div", null, h("h2", { text: "Detalhe" }))),
      table(["Agente", "Execuções", "Chamadas", "Tokens", "Economia do cache"], rows)),
    h("article", { class: "card" }, h("div", { class: "card-head" }, h("div", null, h("h2", { text: "Skills usadas pelo opencode" }))),
      table(["Harness · skill", "Execuções"], skills)));

  const cell = (text, end) => h("td", { class: end ? "end" : "", text });
  function update({ enabled, agents, skills: used }) {
    note.textContent = enabled ? "" : "Registro desligado: defina AI_USAGE_LOG no serviço para acompanhar o custo.";
    bars.update(agents.map((a) => ({ label: a.agent, value: a.tokens })));
    rows.replaceChildren(...agents.map((a) => h("tr", null, cell(a.agent), cell(num(a.runs), true), cell(num(a.calls), true),
      cell(compact(a.tokens), true), cell(`${compact(a.tokens_saved)} · ${num(a.cache_hits)} acertos`, true))));
    skills.replaceChildren(...used.map((s) => h("tr", null, cell(`${s.harness} · ${s.skill}`), cell(num(s.runs), true))));
  }
  return { update, hours: () => hours };
}
