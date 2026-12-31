import { h, icon } from "../dom.js";
import { num } from "../format.js";
import { toast } from "../components/toast.js";

const PRIORITIES = [["critical", "Crítica · segurança"], ["high", "Alta · PRs e CI"], ["medium", "Média"], ["low", "Baixa"]];
const FILTERS = [["all", "Todos"], ["runnable", "Aptos"], ["blocked", "Parados"], ["ai", "Com IA"]];
const TAGS = [["requires_ai", "IA"], ["notifies_telegram", "Telegram"], ["accepts_pr_ref", "--pr"]];

function agentCard(agent, index) {
  const command = `bun run run-agent ${agent.name}`;
  const copy = h("button", { class: "icon-button", type: "button", "aria-label": `Copiar comando de ${agent.name}`, title: command }, icon("copy"));
  copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(command);
      toast("Comando copiado");
    } catch {
      toast(command);
    }
  });
  const stages = Array.isArray(agent.stages) ? agent.stages : [];
  return h("article", { class: "card agent", "data-runnable": String(agent.runnable), style: { "--order": String(Math.min(index, 12)) } },
    h("div", { class: "agent-head" },
      h("span", { class: "agent-emoji", "aria-hidden": "true", text: agent.emoji }),
      h("div", null, h("p", { class: "agent-name", text: agent.name }),
        h("span", { class: "pill", "data-tone": agent.runnable ? "good" : "warning" },
          icon(agent.runnable ? "check" : "info"), agent.runnable ? "Apto a rodar" : `Parado · ${agent.blocked_reason}`)),
      h("div", { class: "card-tools" }, copy)),
    h("p", { class: "subtle", text: agent.summary }),
    h("div", { class: "agent-tags" },
      TAGS.filter(([key]) => agent[key]).map(([, label]) => h("span", { class: "tag", text: label })),
      agent.in_batch ? null : h("span", { class: "tag", text: "fora do all" }),
      agent.depends_on.map((name) => h("span", { class: "tag", text: `depois de ${name}` }))),
    stages.length ? h("div", { class: "agent-tags", "aria-label": "Etapas" },
      stages.map((st) => h("span", { class: "pill", "data-tone": st.enabled ? "good" : "warning", title: st.toggle_env || "" },
        icon(st.enabled ? "check" : "info"), `etapa: ${st.name}${st.requires_ai ? " · IA" : ""}`))) : null);
}

export function createFleet(root) {
  let agents = [], filter = "all", q = "";
  const summary = h("p");
  const chips = h("div", { class: "chips", role: "group", "aria-label": "Filtrar agentes" });
  const groups = h("div", { class: "grid" });
  const search = h("input", { type: "search", placeholder: "Buscar agente — tecla /", "aria-label": "Buscar agente" });
  search.addEventListener("input", () => { q = search.value.trim().toLowerCase(); paint(); });
  root.replaceChildren(
    h("header", { class: "view-head" },
      h("div", null, h("h1", { id: "fleet-title", text: "Frota" }), summary),
      h("div", { class: "view-tools" }, h("label", { class: "search" }, icon("search"), search))),
    chips, groups);

  function clearFilters() {
    filter = "all"; q = ""; search.value = ""; paint();
  }

  function paint() {
    const matches = (a) => !q || a.name.toLowerCase().includes(q) || (a.summary ?? "").toLowerCase().includes(q);
    const filtered = agents.filter(matches);
    const counts = {
      all: filtered.length,
      runnable: filtered.filter((a) => a.runnable).length,
      blocked: filtered.filter((a) => !a.runnable).length,
      ai: filtered.filter((a) => a.requires_ai).length,
    };
    const shown = filtered.filter((a) => {
      if (filter === "runnable") return a.runnable;
      if (filter === "blocked") return !a.runnable;
      if (filter === "ai") return a.requires_ai;
      return true;
    });
    chips.replaceChildren(...FILTERS.map(([key, label]) => h("button", { class: "chip", type: "button", "aria-pressed": String(key === filter), onclick: () => { filter = key; paint(); } },
      label, h("span", { class: "count", text: num(counts[key]) }))));
    const blocks = PRIORITIES.flatMap(([priority, title]) => {
      const members = shown.filter((agent) => agent.priority === priority);
      if (!members.length) return [];
      return [
        h("h2", { class: "group-title" }, title, h("span", { class: "tag", text: num(members.length) })),
        h("div", { class: "grid cards" }, members.map(agentCard)),
      ];
    });
    const hasFilter = filter !== "all" || Boolean(q);
    groups.replaceChildren(...(blocks.length ? blocks : [
      h("div", { class: "card empty" },
        h("strong", { text: "Nenhum agente encontrado" }),
        hasFilter ? h("button", { class: "button", type: "button", text: "Limpar filtros", onclick: clearFilters }) : null),
    ]));
  }

  function update({ agents: next, ai, owner }) {
    agents = next;
    const runnable = agents.filter((agent) => agent.runnable).length;
    const stopped = agents.length - runnable;
    summary.textContent = `${num(agents.length)} agentes cuidando de ${owner} · ${num(runnable)} aptos${stopped ? ` · ${num(stopped)} parados` : ""} · IA ${ai.enabled ? `ligada (${ai.provider} / ${ai.model})` : "desligada"}.`;
    paint();
  }

  document.addEventListener("keydown", (event) => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName ?? "");
    if (event.key === "/" && !typing && !root.hidden) { event.preventDefault(); search.focus(); }
  });
  return { update };
}
