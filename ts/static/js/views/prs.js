// PR board: open PRs grouped by situation; the reason loads on demand from the explain endpoint.
import { api } from "../api.js";
import { toast } from "../components/toast.js";
import { h, icon } from "../dom.js";
import { ago, num } from "../format.js";

const GROUPS = [["all", "Todos"], ["hold", "Seguros"], ["blocked", "Bloqueados"], ["waiting", "Aguardando"], ["running", "Na fila"], ["draft", "Rascunho"]];

const explained = new Map(); // survives the auto-refresh repaint

function paintReasons(pr, slot, reasons) {
  slot.replaceChildren(h("ul", { class: "reasons" }, (reasons.length ? reasons : ["Nenhum impedimento encontrado."]).map((reason) => h("li", null, icon("info"), h("span", { text: reason })))));
}

async function explain(pr, slot, button) {
  const [repo, number] = pr.pr_ref.split("#");
  button.disabled = true;
  try {
    const result = await api(`/prs/${repo}/${number}/explain`);
    const reasons = [...(result.reasons ?? [])];
    if (pr.job?.last_error) reasons.push(`última falha da fila: ${pr.job.last_error}`);
    explained.set(pr.pr_ref, reasons);
    paintReasons(pr, slot, reasons);
  } catch (error) {
    toast(`Não foi possível explicar: ${error.message}`);
  } finally {
    button.disabled = false;
  }
}

function row(pr, index) {
  const slot = h("div");
  if (explained.has(pr.pr_ref)) paintReasons(pr, slot, explained.get(pr.pr_ref));
  const button = h("button", { class: "button", type: "button" }, icon("info"), "Explicar");
  button.addEventListener("click", () => explain(pr, slot, button));
  const link = h("a", { class: "button", href: pr.url, target: "_blank", rel: "noopener noreferrer" }, icon("external"), "Abrir");
  return h("article", { class: "card", style: { "--order": String(Math.min(index, 12)) } },
    h("div", { class: "card-head" },
      h("div", null, h("h2", { text: `${pr.pr_ref} · ${pr.title}` }),
        h("p", { text: `${pr.labels.join(", ") || "sem rótulos"} · atualizado ${ago(Date.parse(pr.updated_at) / 1000)}` })),
      h("div", { class: "card-tools" }, button, link)),
    slot);
}

export function createPrs(root) {
  let prs = [], group = "all";
  const chips = h("div", { class: "chips", role: "group", "aria-label": "Filtrar por situação" });
  const list = h("div", { class: "grid" });
  const summary = h("p");
  root.replaceChildren(h("header", { class: "view-head" }, h("div", null, h("h1", { id: "prs-title", text: "PRs abertos" }), summary)), chips, list);

  function paint() {
    const shown = prs.filter((pr) => group === "all" || pr.group === group);
    chips.replaceChildren(...GROUPS.map(([key, label]) => {
      const count = key === "all" ? prs.length : prs.filter((pr) => pr.group === key).length;
      return h("button", { class: "chip", type: "button", "aria-pressed": String(key === group), onclick: () => { group = key; paint(); } }, label, h("span", { class: "count", text: num(count) }));
    }));
    list.replaceChildren(...(shown.length ? shown.map(row) : [h("p", { class: "empty", text: "Nenhum PR nesta situação." })]));
  }

  function update({ prs: next }) {
    prs = next;
    summary.textContent = `${num(prs.length)} PRs abertos nas contas monitoradas. Toque em "Explicar" para ver o que impede o merge.`;
    paint();
  }
  return { update };
}
