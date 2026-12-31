import { ApiError, api, query, token } from "../api.js";
import { promptToken } from "../components/auth.js";
import { openJob } from "../components/drawer.js";
import { toast } from "../components/toast.js";
import { h, icon } from "../dom.js";
import { ago, dateTime, num } from "../format.js";
import { STATUS, jobState, statusBadge } from "../status.js";

const PAGE = 25;
const FILTERS = ["pending", "running", "succeeded", "blocked"];

// User-triggered loads must not reject unhandled: a 401 asks for the token and retries, other errors show a toast.
async function guarded(action) {
  try {
    await action();
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      await promptToken(token.get() ? "Token inválido. Tente novamente." : "");
      return guarded(action);
    }
    toast(`Não foi possível atualizar: ${error.message}`);
  }
}

export function createJobs(root) {
  const state = { status: null, q: "", offset: 0 };
  let signatures = new Map();
  let debounce;
  const chips = h("div", { class: "chips", role: "group", "aria-label": "Filtrar por estado" });
  const retryErrored = h("button", { class: "button", type: "button", hidden: true, text: "Reprocessar com erro",
    onclick: async () => {
      retryErrored.disabled = true;
      try {
        const { requeued } = await api("/jobs/reprocess-errored", { method: "POST" });
        toast(`${num(requeued)} job(s) voltaram para a fila`);
        await load();
      } catch (error) {
        toast(`Falha ao reprocessar: ${error.message}`);
      } finally {
        retryErrored.disabled = false;
      }
    } });
  const search = h("input", { type: "search", placeholder: "Buscar PR (owner/repo#123) — tecla /", "aria-label": "Buscar PR" });
  search.addEventListener("input", () => {
    clearTimeout(debounce);
    debounce = setTimeout(() => { state.q = search.value.trim(); state.offset = 0; loadFromUser(); }, 250);
  });
  const body = h("tbody");
  const table = h("table", { class: "table table-stack" },
    h("thead", null, h("tr", null,
      h("th", { scope: "col", text: "Pull request" }), h("th", { scope: "col", text: "Estado" }),
      h("th", { scope: "col", text: "Decisão" }), h("th", { scope: "col", class: "optional", text: "Próxima ação" }),
      h("th", { scope: "col", class: "end optional", text: "Tentativas" }), h("th", { scope: "col", class: "end", text: "Atualizado" }))),
    body);
  const empty = h("div", { class: "empty", hidden: true });
  const summary = h("span", { class: "num" });
  const previous = h("button", { class: "button", type: "button", text: "Anterior", onclick: () => page(-1) });
  const next = h("button", { class: "button", type: "button", text: "Próxima", onclick: () => page(1) });
  const panel = h("article", { class: "card" },
    h("div", { class: "table-wrap", tabindex: "0", role: "region", "aria-label": "Tabela de jobs da fila" }, table, empty,
      h("div", { class: "pager" }, summary, h("span", { class: "spacer" }), previous, next)));
  root.replaceChildren(
    h("header", { class: "view-head" }, h("div", null, h("h1", { id: "jobs-title", text: "Fila" }),
      h("p", { text: "Um job por pull request. Abra uma linha para ver o motivo, o payload e reprocessar." })),
      h("div", { class: "view-tools" }, retryErrored, h("label", { class: "search" }, icon("search"), search))),
    chips, panel);

  function page(direction) {
    state.offset = Math.max(0, state.offset + direction * PAGE);
    loadFromUser();
  }

  function clearFilters() {
    state.status = null;
    state.q = "";
    state.offset = 0;
    search.value = "";
    loadFromUser();
  }

  function loadFromUser() {
    return guarded(load);
  }

  function paintChips(totals = {}) {
    const all = Object.values(totals).reduce((sum, value) => sum + value, 0);
    const chip = (key, label, count) => h("button", { class: "chip", type: "button", "aria-pressed": String(state.status === key),
      onclick: () => { state.status = key; state.offset = 0; loadFromUser(); } }, label, h("span", { class: "count", text: num(count) }));
    chips.replaceChildren(chip(null, "Todos", all), ...FILTERS.map((key) => chip(key, STATUS[key].label, totals[key] ?? 0)));
  }

  function row(job, changed) {
    const open = () => openJob(job, { onChange: () => loadFromUser() });
    return h("tr", { tabindex: "0", class: changed ? "changed" : null, onclick: open,
      onkeydown: (event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); open(); } } },
      h("td", { "data-label": "Pull request" }, h("span", { class: "job-key", text: job.key })),
      h("td", { "data-label": "Estado" }, statusBadge(jobState(job))),
      h("td", { "data-label": "Decisão", text: job.decision ?? "—" }),
      h("td", { "data-label": "Próxima ação", class: "optional subtle", text: job.next_action ?? "—" }),
      h("td", { "data-label": "Tentativas", class: "end num optional", text: `${job.attempts}/${job.max_attempts}` }),
      h("td", { "data-label": "Atualizado", class: "end subtle", text: ago(job.updated_at), title: dateTime(job.updated_at) }));
  }

  async function load(signal) {
    const [{ jobs, total }, overview] = await Promise.all([
      api(`/jobs${query({ status: state.status, q: state.q, limit: PAGE, offset: state.offset })}`, { signal }),
      api("/overview?hours=1", { signal }),
    ]);
    paintChips(overview.totals);
    retryErrored.hidden = !(overview.totals?.blocked > 0);
    const seen = signatures;
    signatures = new Map(jobs.map((job) => [job.id, `${job.status}:${job.updated_at}`]));
    body.replaceChildren(...jobs.map((job) => row(job, seen.size > 0 && seen.has(job.id) && seen.get(job.id) !== signatures.get(job.id))));
    table.hidden = jobs.length === 0;
    empty.hidden = jobs.length > 0;
    const filtered = Boolean(state.q || state.status);
    empty.replaceChildren(
      h("strong", { text: filtered ? "Nenhum job para este filtro" : "A fila está vazia" }),
      h("p", { text: filtered ? "Ajuste a busca ou escolha outro estado." : "Os jobs aparecem aqui quando o GitHub envia webhooks de PR." }),
      filtered ? h("button", { class: "button", type: "button", text: "Limpar filtros", onclick: clearFilters }) : null,
    );
    summary.textContent = total ? `${num(state.offset + 1)}–${num(state.offset + jobs.length)} de ${num(total)}` : "0 jobs";
    previous.disabled = state.offset === 0;
    next.disabled = state.offset + jobs.length >= total;
    return overview.service;
  }

  function filterBy(status) {
    state.status = status;
    state.q = "";
    search.value = "";
    state.offset = 0;
  }

  document.addEventListener("keydown", (event) => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName ?? "");
    if (event.key === "/" && !typing && !root.hidden) { event.preventDefault(); search.focus(); }
  });
  paintChips();
  return { load, filterBy };
}
