// Bootstrap: auth, hash routing with view transitions, PWA lifecycle, shortcuts, and refresh loop.
import { ApiError, api, token } from "./api.js";
import { promptToken } from "./components/auth.js";
import { createShortcutsDialog } from "./components/shortcuts.js";
import { toast } from "./components/toast.js";
import { icon } from "./dom.js";
import { transition } from "./motion.js";
import { initPwa } from "./pwa.js";
import { initTheme } from "./theme.js";
import { createCost } from "./views/cost.js";
import { createDecisions } from "./views/decisions.js";
import { createFleet } from "./views/fleet.js";
import { createJobs } from "./views/jobs.js";
import { createOverview } from "./views/overview.js";
import { createPrs } from "./views/prs.js";
import { createRepos } from "./views/repos.js";

const VIEWS = ["overview", "jobs", "prs", "repos", "decisions", "fleet", "cost"];
const $ = (id) => document.getElementById(id);
const live = $("live");
const banner = $("banner");
const interval = $("refresh-interval");
const pauseBtn = $("pause");
let controller = null;
let timer = null;
let lastSuccess = 0;
let isOffline = !navigator.onLine;

const overview = createOverview($("view-overview"), {
  onRange: () => { overview.stale(); refresh(); },
  onStatus: (status) => { jobs.filterBy(status); location.hash = "#jobs"; },
});
const jobs = createJobs($("view-jobs"));
const prs = createPrs($("view-prs"));
const repos = createRepos($("view-repos"));
const decisions = createDecisions($("view-decisions"));
const fleet = createFleet($("view-fleet"));
const cost = createCost($("view-cost"), { onRange: () => { cost.stale(); refresh(); } });
const shortcuts = createShortcutsDialog($("shortcuts-dialog"));

const currentView = () => (VIEWS.includes(location.hash.slice(1)) ? location.hash.slice(1) : "overview");

function showView() {
  const active = currentView();
  for (const name of VIEWS) $(`view-${name}`).hidden = name !== active;
  for (const tab of document.querySelectorAll(".tab")) {
    if (tab.dataset.view === active) tab.setAttribute("aria-current", "page");
    else tab.removeAttribute("aria-current");
  }
}

function paintService(service) {
  const badge = $("mode-badge");
  const autonomous = service.mode === "autonomous";
  badge.hidden = false;
  badge.dataset.tone = service.simulation ? "warning" : autonomous ? "good" : "";
  badge.textContent = service.simulation ? "Simulação" : autonomous ? "Autônomo" : "Observação";
  badge.title = `AUTOMATION_MODE=${service.mode}${service.simulation ? " · SIMULATION_MODE=true" : ""}`;
  pauseBtn.hidden = false;
  pauseBtn.dataset.until = service.paused_until ?? "";
  if (service.paused_until) {
    const at = new Date(service.paused_until).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
    badge.dataset.tone = "warning";
    badge.textContent = `Pausado até ${at}`;
    pauseBtn.textContent = "Retomar agora";
  } else pauseBtn.textContent = "Pausar 1 h";
}

function showOffline(offline) {
  isOffline = offline;
  if (offline) {
    clearTimeout(timer);
    live.dataset.state = "error";
    $("live-text").textContent = "Offline";
    banner.hidden = false;
    banner.dataset.tone = "warning";
    banner.replaceChildren(icon("wifi-off"), "Você está offline. Exibindo o shell em cache; os dados serão atualizados ao reconectar.");
  } else {
    banner.hidden = true;
    delete banner.dataset.tone;
    refresh();
  }
}

async function load(signal) {
  const view = currentView();
  if (view === "overview") {
    const data = await api(`/overview?hours=${overview.hours()}`, { signal });
    paintService(data.service);
    overview.update(data);
    return;
  }
  if (view === "jobs") {
    const service = await jobs.load(signal);
    if (service) paintService(service);
    return;
  }
  const chrome = api("/overview?hours=1", { signal }).then((data) => paintService(data.service));
  const update = async () => {
    if (view === "repos") return repos.update(await api("/repos", { signal }));
    if (view === "decisions") return decisions.update(await api("/decisions?limit=100", { signal }));
    if (view === "fleet") return fleet.update(await api("/agents", { signal }));
    if (view === "prs") return prs.update(await api("/prs", { signal }));
    if (view === "cost") return cost.update(await api(`/cost?hours=${cost.hours()}`, { signal }));
  };
  await Promise.all([update(), chrome]);
}

function fail(error) {
  overview.clearStale?.();
  cost.clearStale?.();
  live.dataset.state = "error";
  $("live-text").textContent = "Sem atualização";
  const disabled = error.status === 403;
  banner.hidden = false;
  delete banner.dataset.tone;
  const retry = !disabled ? document.createElement("button") : null;
  if (retry) {
    retry.className = "button";
    retry.type = "button";
    retry.textContent = "Tentar novamente";
    retry.addEventListener("click", refresh);
  }
  banner.replaceChildren(icon("info"), disabled
    ? "A API de administração está desativada: defina ADMIN_API_TOKEN no serviço."
    : `Não foi possível atualizar: ${error.message}`, ...(retry ? [retry] : []));
}

async function refresh() {
  if (isOffline) return;
  controller?.abort();
  const active = new AbortController();
  controller = active;
  live.dataset.busy = "true";
  try {
    await load(active.signal);
    lastSuccess = Date.now();
    live.dataset.state = "ok";
    banner.hidden = true;
    delete banner.dataset.tone;
    $("sign-out").hidden = false;
    if ($("auth-dialog").open) $("auth-dialog").close();
  } catch (error) {
    if (error.name === "AbortError" || active !== controller) return;
    if (error instanceof ApiError && error.status === 401) {
      live.dataset.busy = "false";
      await promptToken(token.get() ? "Token inválido. Tente novamente." : "");
      return refresh();
    }
    fail(error);
  } finally {
    if (active === controller) {
      live.dataset.busy = "false";
      schedule();
    }
  }
}

function schedule() {
  clearTimeout(timer);
  const seconds = Number(interval.value);
  if (seconds > 0 && !isOffline) timer = setTimeout(() => (document.hidden ? schedule() : refresh()), seconds * 1000);
}

function tick() {
  if (document.hidden || isOffline || !lastSuccess || live.dataset.state !== "ok") return;
  const seconds = Math.round((Date.now() - lastSuccess) / 1000);
  $("live-text").textContent = seconds < 5 ? "Atualizado agora" : `Atualizado há ${seconds} s`;
}

initTheme($("theme-toggle"));
$("sign-out").append(icon("logout"));
$("sign-out").addEventListener("click", () => { token.clear(); location.reload(); });
$("shortcuts-btn").append(icon("keyboard"));
$("shortcuts-btn").addEventListener("click", () => shortcuts.open());
$("install-app").append(icon("download"), "Instalar");
pauseBtn.addEventListener("click", async (event) => {
  const resuming = Boolean(event.currentTarget.dataset.until);
  pauseBtn.disabled = true;
  try {
    await api(resuming ? "/pause/resume" : "/pause?hours=1", { method: "POST" });
    toast(resuming ? "Automação retomada" : "Automação pausada por 1 hora");
  } catch (error) { fail(error); return; } finally { pauseBtn.disabled = false; }
  refresh();
});
live.addEventListener("click", refresh);
interval.addEventListener("change", schedule);
document.addEventListener("visibilitychange", () => { if (!document.hidden && !isOffline) { tick(); refresh(); } });
window.addEventListener("hashchange", () => transition(() => { showView(); window.scrollTo({ top: 0 }); refresh(); }));
document.addEventListener("keydown", (event) => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName ?? "");
  if (typing || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.key >= "1" && event.key <= String(VIEWS.length)) {
    const target = VIEWS[Number(event.key) - 1];
    if (target && currentView() !== target) { event.preventDefault(); location.hash = `#${target}`; }
  } else if (event.key === "r" || event.key === "R") {
    event.preventDefault(); refresh();
  } else if (event.key === "t" || event.key === "T") {
    event.preventDefault(); $("theme-toggle").click();
  } else if (event.key === "?") {
    event.preventDefault(); shortcuts.open();
  }
});
setInterval(tick, 1000);
initPwa({
  installButton: $("install-app"),
  onConnectivity: showOffline,
  onStateChange: () => shortcuts.refreshIfOpen(),
});
showView();
if (isOffline) showOffline(true);
else refresh();
