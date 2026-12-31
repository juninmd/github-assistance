// Cost view: estimated LLM tokens per agent from the AI_USAGE_LOG ledger.
import { createBars } from "../charts/bars.js";
import { h } from "../dom.js";
import { compact, num, percent } from "../format.js";

const RANGES = [[24, "24 h"], [48, "48 h"], [168, "7 dias"]];

function statTile(label, value, foot = "") {
  return h("article", { class: "card tile" },
    h("p", { class: "tile-label", text: label }),
    h("p", { class: "tile-value num", text: value }),
    foot ? h("p", { class: "tile-foot", text: foot }) : null);
}

export function createCost(root, { onRange }) {
  let hours = 24;
  const range = h("div", { class: "segmented", role: "group", "aria-label": "Período" },
    RANGES.map(([value, text]) => h("button", { type: "button", text, "aria-pressed": String(value === hours),
      onclick: (event) => {
        hours = value;
        for (const button of range.children) button.setAttribute("aria-pressed", String(button === event.currentTarget));
        onRange(hours);
      } })));
  const stats = h("div", { class: "grid tiles compact-tiles" });
  const bars = createBars({ unit: "tokens", emptyText: "Sem uso de IA no período." });
  const rows = h("tbody");
  const skills = h("tbody");
  const agentEmpty = h("div", { class: "empty", hidden: true }, h("strong", { text: "Sem execuções no período" }));
  const skillEmpty = h("div", { class: "empty", hidden: true }, h("strong", { text: "Nenhuma skill registrada" }));
  const note = h("p", { class: "subtle" });
  const table = (head, body, label, emptyNode) => h("div", { class: "table-wrap", tabindex: "0", role: "region", "aria-label": label },
    h("table", { class: "table table-stack" },
      h("thead", null, h("tr", null, head.map((text, i) => h("th", { scope: "col", class: i ? "end" : "", text })))), body), emptyNode);
  root.replaceChildren(
    h("header", { class: "view-head" }, h("div", null, h("h1", { id: "cost-title", text: "Custo de IA" }),
      h("p", { text: "Tokens estimados por agente e uso de skills, lidos do registro AI_USAGE_LOG." })),
      h("div", { class: "view-tools" }, range)),
    note,
    stats,
    h("article", { class: "card" }, h("div", { class: "card-head" }, h("div", null, h("h2", { text: "Tokens por agente" }))), bars.root),
    h("article", { class: "card" }, h("div", { class: "card-head" }, h("div", null, h("h2", { text: "Detalhe" }))),
      table(["Agente", "Execuções", "Chamadas", "Tokens", "Economia do cache"], rows, "Detalhe de custo por agente", agentEmpty)),
    h("article", { class: "card" }, h("div", { class: "card-head" }, h("div", null, h("h2", { text: "Skills usadas pelo opencode" }))),
      table(["Harness · skill", "Execuções"], skills, "Skills usadas pelo opencode", skillEmpty)));

  const cell = (text, label, end) => h("td", { class: end ? "end" : "", "data-label": label, text });
  function update({ enabled, agents, skills: used }) {
    root.classList.remove("is-stale");
    note.textContent = enabled ? "" : "Registro desligado: defina AI_USAGE_LOG no serviço para acompanhar o custo.";
    const totalTokens = agents.reduce((sum, a) => sum + (a.tokens ?? 0), 0);
    const totalSaved = agents.reduce((sum, a) => sum + (a.tokens_saved ?? 0), 0);
    const totalRuns = agents.reduce((sum, a) => sum + (a.runs ?? 0), 0);
    const totalCalls = agents.reduce((sum, a) => sum + (a.calls ?? 0), 0);
    const ratio = totalTokens + totalSaved > 0 ? totalSaved / (totalTokens + totalSaved) : null;
    stats.replaceChildren(
      statTile("Tokens estimados", compact(totalTokens), `${num(totalCalls)} chamadas`),
      statTile("Execuções", num(totalRuns), `${num(agents.length)} agente(s)`),
      statTile("Economia do cache", compact(totalSaved), ratio != null ? `${percent(ratio)} poupado` : "sem hits ainda"),
      statTile("Skills ativas", num(used.length), "opencode"),
    );
    bars.update(agents.map((a) => ({ label: a.agent, value: a.tokens })));
    rows.replaceChildren(...agents.map((a) => h("tr", null,
      cell(a.agent, "Agente"), cell(num(a.runs), "Execuções", true), cell(num(a.calls), "Chamadas", true),
      cell(compact(a.tokens), "Tokens", true), cell(`${compact(a.tokens_saved)} · ${num(a.cache_hits)} acertos`, "Economia", true))));
    agentEmpty.hidden = agents.length > 0;
    skills.replaceChildren(...used.map((s) => h("tr", null,
      cell(`${s.harness} · ${s.skill}`, "Harness · skill"), cell(num(s.runs), "Execuções", true))));
    skillEmpty.hidden = used.length > 0;
  }
  return { update, hours: () => hours, stale: () => root.classList.add("is-stale"), clearStale: () => root.classList.remove("is-stale") };
}
