// Keyboard shortcuts and PWA status modal.
import { h, icon } from "../dom.js";
import { applyUpdate, getPwaState, promptInstall } from "../pwa.js";

const SHORTCUTS = [
  ["1 – 7", "Navegar entre seções"],
  ["/", "Focar busca da tela atual"],
  ["R", "Atualizar dados agora"],
  ["T", "Alternar tema claro/escuro"],
  ["?", "Abrir este painel de atalhos"],
  ["Esc", "Fechar gaveta ou diálogo"],
];

const SW_LABELS = {
  active: "Ativo (cache offline pronto)",
  installing: "Instalando…",
  "update-ready": "Nova versão aguardando",
  unavailable: "Indisponível neste contexto",
  unsupported: "Não suportado pelo navegador",
  inactive: "Inativo",
};

export function createShortcutsDialog(dialog) {
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });

  function render() {
    const pwa = getPwaState();
    const close = h("button", { class: "icon-button", type: "button", "aria-label": "Fechar", onclick: () => dialog.close() }, icon("close"));
    const install = pwa.canInstall
      ? h("button", {
        class: "button primary",
        type: "button",
        onclick: async () => { await promptInstall(); render(); },
      }, icon("download"), "Instalar app")
      : null;
    const update = pwa.updateReady
      ? h("button", { class: "button primary", type: "button", onclick: () => applyUpdate() }, icon("retry"), "Atualizar agora")
      : null;

    dialog.replaceChildren(
      h("header", { class: "dialog-head" },
        h("h2", { id: "shortcuts-title", text: "Atalhos e status do app" }),
        close),
      h("div", { class: "dialog-body" },
        h("section", { class: "block" },
          h("h3", { text: "Navegação por teclado" }),
          h("dl", { class: "shortcuts-list" },
            SHORTCUTS.map(([keys, desc]) => h("div", { class: "shortcut-row" },
              h("dt", null, h("kbd", { text: keys })),
              h("dd", { text: desc }))))),
        h("section", { class: "block" },
          h("h3", { text: "Progressive Web App (PWA)" }),
          h("dl", { class: "facts" },
            h("div", null, h("dt", { text: "Conexão" }), h("dd", null,
              h("span", { class: "pill", "data-tone": pwa.online ? "good" : "critical" },
                icon(pwa.online ? "check" : "wifi-off"), pwa.online ? "Online" : "Offline"))),
            h("div", null, h("dt", { text: "Modo de exibição" }), h("dd", { text: pwa.standalone ? "App instalado" : "Navegador" })),
            h("div", null, h("dt", { text: "Service Worker" }), h("dd", { text: SW_LABELS[pwa.swStatus] ?? pwa.swStatus }))),
          (install || update) ? h("div", { class: "dialog-actions" }, install, update) : null)));
  }

  return {
    open() {
      render();
      if (!dialog.open) dialog.showModal();
    },
    refreshIfOpen() {
      if (dialog.open) render();
    },
  };
}
