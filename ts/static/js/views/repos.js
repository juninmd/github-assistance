// Repository health: one card per repo with KPI strip, search, and semantic status pills.
import { toast } from "../components/toast.js";
import { h, icon } from "../dom.js";
import { num } from "../format.js";

const FILTERS = [["all", "Todos"], ["attention", "Com problema"], ["healthy", "Saudáveis"]];
const CI = { ok: "verde", failing: "falhando", none: "sem execuções", unknown: "não verificado" };
const yesNo = (value) => (value === null ? "não verificado" : value ? "presente" : "ausente");

function statTile(label, value, tone = "") {
  return h("article", { class: "card tile" },
    h("p", { class: "tile-label", text: label }),
    h("p", { class: "tile-value num", "data-tone": tone || null, text: num(value) }));
}

function card(repo, index) {
  const bad = repo.problems.length > 0;
  const ciTone = repo.ci === "ok" ? "good" : repo.ci === "failing" ? "critical" : "";
  const copy = h("button", {
    class: "icon-button", type: "button", "aria-label": `Copiar ${repo.repo}`, title: "Copiar nome",
    onclick: async () => {
      try { await navigator.clipboard.writeText(repo.repo); toast("Repositório copiado"); } catch { toast(repo.repo); }
    },
  }, icon("copy"));
  const facts = h("dl", { class: "facts" },
    [["AGENTS.md", yesNo(repo.agents_md)],
      ["README", repo.readme_score === null ? "não verificado" : `${repo.readme_score}/100`],
      ["CI", CI[repo.ci] ?? repo.ci],
      ["PRs abertos", `${num(repo.open_prs)} (${num(repo.stale_prs)} parados)`]]
      .map(([label, value]) => h("div", null, h("dt", { text: label }),
        label === "CI" && ciTone
          ? h("dd", null, h("span", { class: "pill", "data-tone": ciTone, text: value }))
          : h("dd", { text: value }))));
  return h("article", { class: "card", style: { "--order": String(Math.min(index, 12)) } },
    h("div", { class: "card-head" },
      h("div", null, h("h2", { text: repo.repo.split("/").pop(), title: repo.repo }),
        h("p", { text: bad ? `${repo.problems.length} ponto(s) de atenção` : "Tudo certo" })),
      h("div", { class: "card-tools" },
        h("span", { class: "pill", "data-tone": bad ? "warning" : "good" }, icon(bad ? "block" : "check"), bad ? "Atenção" : "Saudável"),
        copy,
        h("a", { class: "button", href: `https://github.com/${repo.repo}`, target: "_blank", rel: "noopener noreferrer" }, icon("external"), "Abrir"))),
    facts,
    bad ? h("ul", { class: "reasons" }, repo.problems.map((text) => h("li", null, icon("info"), h("span", { text })))) : null);
}

export function createRepos(root) {
  let repos = [], filter = "all", q = "";
  const stats = h("div", { class: "grid tiles compact-tiles" });
  const chips = h("div", { class: "chips", role: "group", "aria-label": "Filtrar repositórios" });
  const list = h("div", { class: "grid repos" });
  const summary = h("p");
  const search = h("input", { type: "search", placeholder: "Buscar repositório — tecla /", "aria-label": "Buscar repositório" });
  search.addEventListener("input", () => { q = search.value.trim().toLowerCase(); paint(); });
  root.replaceChildren(
    h("header", { class: "view-head" },
      h("div", null, h("h1", { id: "repos-title", text: "Repositórios" }), summary),
      h("div", { class: "view-tools" }, h("label", { class: "search" }, icon("search"), search))),
    stats, chips, list);

  function clearFilters() {
    filter = "all"; q = ""; search.value = ""; paint();
  }

  function paint() {
    const attentionAll = repos.filter((repo) => repo.problems.length);
    const ciFailing = repos.filter((repo) => repo.ci === "failing").length;
    const noAgents = repos.filter((repo) => repo.agents_md === false).length;
    stats.replaceChildren(
      statTile("Monitorados", repos.length),
      statTile("Saudáveis", repos.length - attentionAll.length),
      statTile("Com atenção", attentionAll.length),
      statTile("CI falhando", ciFailing),
      statTile("Sem AGENTS.md", noAgents),
    );
    const matches = (repo) => !q || repo.repo.toLowerCase().includes(q) || repo.problems.some((p) => p.toLowerCase().includes(q));
    const filtered = repos.filter(matches);
    const counts = {
      all: filtered.length,
      attention: filtered.filter((repo) => repo.problems.length).length,
      healthy: filtered.filter((repo) => !repo.problems.length).length,
    };
    const shown = filtered.filter((repo) => filter === "all" || (filter === "attention" ? repo.problems.length : !repo.problems.length));
    chips.replaceChildren(...FILTERS.map(([key, label]) => h("button", { class: "chip", type: "button", "aria-pressed": String(key === filter), onclick: () => { filter = key; paint(); } },
      label, h("span", { class: "count", text: num(counts[key]) }))));
    const hasFilter = filter !== "all" || Boolean(q);
    list.replaceChildren(...(shown.length ? shown.map(card) : [
      h("div", { class: "card empty" },
        h("strong", { text: "Nenhum repositório nesta situação" }),
        hasFilter ? h("button", { class: "button", type: "button", text: "Limpar filtros", onclick: clearFilters }) : null),
    ]));
  }

  function update({ repos: next }) {
    repos = next;
    summary.textContent = `${num(repos.length)} repositórios monitorados. Dados do GitHub, atualizados a cada 5 minutos.`;
    paint();
  }

  document.addEventListener("keydown", (event) => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName ?? "");
    if (event.key === "/" && !typing && !root.hidden) { event.preventDefault(); search.focus(); }
  });
  return { update };
}
