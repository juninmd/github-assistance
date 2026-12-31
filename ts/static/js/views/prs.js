// PR board: open PRs grouped by situation with live search and toggleable "explain".
import { api } from "../api.js";
import { toast } from "../components/toast.js";
import { h, icon } from "../dom.js";
import { ago, num } from "../format.js";

const GROUPS = [
  ["all", "Todos"], ["hold", "Seguros"], ["blocked", "Bloqueados"],
  ["waiting", "Aguardando"], ["running", "Na fila"], ["draft", "Rascunho"],
];
const GROUP_META = {
  hold: { label: "Seguro", tone: "warning", icon: "clock" },
  blocked: { label: "Bloqueado", tone: "critical", icon: "block" },
  waiting: { label: "Aguardando", tone: "", icon: "clock" },
  running: { label: "Na fila", tone: "warning", icon: "play" },
  draft: { label: "Rascunho", tone: "", icon: "info" },
};

const explained = new Map();
const expanded = new Set();

function paintReasons(slot, reasons) {
  slot.replaceChildren(h("ul", { class: "reasons" }, (reasons.length ? reasons : ["Nenhum impedimento encontrado."])
    .map((reason) => h("li", null, icon("info"), h("span", { text: reason })))));
}

async function copyRef(ref) {
  try {
    await navigator.clipboard.writeText(ref);
    toast("Referência copiada");
  } catch {
    toast(ref);
  }
}

async function explain(pr, slot, button) {
  if (expanded.has(pr.pr_ref)) {
    expanded.delete(pr.pr_ref);
    slot.replaceChildren();
    button.replaceChildren(icon("info"), "Explicar");
    return;
  }
  if (explained.has(pr.pr_ref)) {
    expanded.add(pr.pr_ref);
    paintReasons(slot, explained.get(pr.pr_ref));
    button.replaceChildren(icon("info"), "Ocultar");
    return;
  }
  const [repo, number] = pr.pr_ref.split("#");
  const safeRepo = repo.split("/").map(encodeURIComponent).join("/");
  button.disabled = true;
  try {
    const result = await api(`/prs/${safeRepo}/${encodeURIComponent(number)}/explain`);
    const reasons = [...(result.reasons ?? [])];
    if (pr.job?.last_error) reasons.push(`última falha da fila: ${pr.job.last_error}`);
    explained.set(pr.pr_ref, reasons);
    expanded.add(pr.pr_ref);
    paintReasons(slot, reasons);
    button.replaceChildren(icon("info"), "Ocultar");
  } catch (error) {
    toast(`Não foi possível explicar: ${error.message}`);
  } finally {
    button.disabled = false;
  }
}

function row(pr, index) {
  const slot = h("div");
  const isOpen = expanded.has(pr.pr_ref) && explained.has(pr.pr_ref);
  if (isOpen) paintReasons(slot, explained.get(pr.pr_ref));
  const meta = GROUP_META[pr.group] ?? { label: pr.group, tone: "", icon: "info" };
  const button = h("button", { class: "button", type: "button" }, icon("info"), isOpen ? "Ocultar" : "Explicar");
  button.addEventListener("click", () => explain(pr, slot, button));
  const copy = h("button", { class: "icon-button", type: "button", "aria-label": `Copiar ${pr.pr_ref}`, title: "Copiar referência", onclick: () => copyRef(pr.pr_ref) }, icon("copy"));
  const link = h("a", { class: "button", href: pr.url, target: "_blank", rel: "noopener noreferrer" }, icon("external"), "Abrir");
  return h("article", { class: "card", style: { "--order": String(Math.min(index, 12)) } },
    h("div", { class: "card-head" },
      h("div", null,
        h("h2", { text: `${pr.pr_ref} · ${pr.title}` }),
        h("p", { text: `${pr.labels.join(", ") || "sem rótulos"} · atualizado ${ago(Date.parse(pr.updated_at) / 1000)}` })),
      h("div", { class: "card-tools" },
        h("span", { class: "pill", "data-tone": meta.tone }, icon(meta.icon), meta.label),
        copy, button, link)),
    slot);
}

export function createPrs(root) {
  let prs = [], group = "all", q = "";
  const chips = h("div", { class: "chips", role: "group", "aria-label": "Filtrar por situação" });
  const list = h("div", { class: "grid" });
  const summary = h("p");
  const search = h("input", { type: "search", placeholder: "Buscar PR ou label — tecla /", "aria-label": "Buscar PR aberto" });
  search.addEventListener("input", () => { q = search.value.trim().toLowerCase(); paint(); });
  root.replaceChildren(
    h("header", { class: "view-head" },
      h("div", null, h("h1", { id: "prs-title", text: "PRs abertos" }), summary),
      h("div", { class: "view-tools" }, h("label", { class: "search" }, icon("search"), search))),
    chips, list);

  function clearFilters() {
    group = "all"; q = ""; search.value = ""; paint();
  }

  function paint() {
    const matches = (pr) => !q || pr.pr_ref.toLowerCase().includes(q) || pr.title.toLowerCase().includes(q) || pr.labels.some((l) => l.toLowerCase().includes(q));
    const filtered = prs.filter(matches);
    const shown = filtered.filter((pr) => group === "all" || pr.group === group);
    chips.replaceChildren(...GROUPS.map(([key, label]) => {
      const count = key === "all" ? filtered.length : filtered.filter((pr) => pr.group === key).length;
      return h("button", { class: "chip", type: "button", "aria-pressed": String(key === group), onclick: () => { group = key; paint(); } },
        label, h("span", { class: "count", text: num(count) }));
    }));
    const hasFilter = group !== "all" || Boolean(q);
    list.replaceChildren(...(shown.length ? shown.map(row) : [
      h("div", { class: "card empty" },
        h("strong", { text: "Nenhum PR nesta situação" }),
        h("p", { text: hasFilter ? "Ajuste a busca ou escolha outro filtro." : "Nenhum PR aberto nas contas monitoradas." }),
        hasFilter ? h("button", { class: "button", type: "button", text: "Limpar filtros", onclick: clearFilters }) : null),
    ]));
  }

  function update({ prs: next }) {
    prs = next;
    summary.textContent = `${num(prs.length)} PRs abertos nas contas monitoradas. Toque em "Explicar" para ver o que impede o merge.`;
    paint();
  }

  document.addEventListener("keydown", (event) => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName ?? "");
    if (event.key === "/" && !typing && !root.hidden) { event.preventDefault(); search.focus(); }
  });
  return { update };
}
