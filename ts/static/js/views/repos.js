// Repository health: one card per repo with the signals that decide whether the bot can work there.
import { h, icon } from "../dom.js";
import { num } from "../format.js";

const FILTERS = [["all", "Todos"], ["attention", "Com problema"]];
const CI = { ok: "verde", failing: "falhando", none: "sem execuções", unknown: "não verificado" };
const yesNo = (value) => (value === null ? "não verificado" : value ? "presente" : "ausente");

function card(repo, index) {
  const bad = repo.problems.length > 0;
  const facts = h("dl", { class: "facts" },
    [["AGENTS.md", yesNo(repo.agents_md)],
      ["README", repo.readme_score === null ? "não verificado" : `${repo.readme_score}/100`],
      ["CI", CI[repo.ci] ?? repo.ci],
      ["PRs abertos", `${num(repo.open_prs)} (${num(repo.stale_prs)} parados)`]]
      .map(([label, value]) => h("div", null, h("dt", { text: label }), h("dd", { text: value }))));
  return h("article", { class: "card", style: { "--order": String(Math.min(index, 12)) } },
    h("div", { class: "card-head" },
      h("div", null, h("h2", { text: repo.repo.split("/").pop(), title: repo.repo }), h("p", { text: bad ? `${repo.problems.length} ponto(s) de atenção` : "Tudo certo" })),
      h("div", { class: "card-tools" }, h("span", { class: "badge" }, icon(bad ? "block" : "check"), bad ? "Atenção" : "Saudável"),
        h("a", { class: "button", href: `https://github.com/${repo.repo}`, target: "_blank", rel: "noopener noreferrer" }, icon("external"), "Abrir"))),
    facts,
    bad ? h("ul", { class: "reasons" }, repo.problems.map((text) => h("li", null, icon("info"), h("span", { text })))) : null);
}

export function createRepos(root) {
  let repos = [], filter = "all";
  const chips = h("div", { class: "chips", role: "group", "aria-label": "Filtrar repositórios" });
  const list = h("div", { class: "grid repos" });
  const summary = h("p");
  root.replaceChildren(h("header", { class: "view-head" }, h("div", null, h("h1", { id: "repos-title", text: "Repositórios" }), summary)), chips, list);

  function paint() {
    const attention = repos.filter((repo) => repo.problems.length);
    const shown = filter === "all" ? repos : attention;
    chips.replaceChildren(...FILTERS.map(([key, label]) => h("button", { class: "chip", type: "button", "aria-pressed": String(key === filter), onclick: () => { filter = key; paint(); } },
      label, h("span", { class: "count", text: num(key === "all" ? repos.length : attention.length) }))));
    list.replaceChildren(...(shown.length ? shown.map(card) : [h("p", { class: "empty", text: "Nenhum repositório nesta situação." })]));
  }

  function update({ repos: next }) {
    repos = next;
    summary.textContent = `${num(repos.length)} repositórios monitorados. Dados do GitHub, atualizados a cada 5 minutos.`;
    paint();
  }
  return { update };
}
