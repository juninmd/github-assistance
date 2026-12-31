// PWA lifecycle: service worker updates, install prompt, and online/offline awareness.
import { toast } from "./components/toast.js";

let deferredPrompt = null;
let waitingWorker = null;
let swStatus = "inactive";

export function getPwaState() {
  const standalone = window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  return {
    online: navigator.onLine,
    standalone,
    canInstall: Boolean(deferredPrompt),
    updateReady: Boolean(waitingWorker),
    swStatus,
  };
}

export async function promptInstall() {
  if (!deferredPrompt) return false;
  const event = deferredPrompt;
  deferredPrompt = null;
  try {
    await event.prompt();
    const choice = await event.userChoice;
    return choice?.outcome === "accepted";
  } catch {
    return false;
  }
}

export function applyUpdate() {
  if (waitingWorker) waitingWorker.postMessage({ type: "SKIP_WAITING" });
}

export function initPwa({ installButton, onConnectivity, onStateChange }) {
  const notify = () => onStateChange?.(getPwaState());

  const syncInstallButton = () => {
    if (!installButton) return;
    installButton.hidden = !deferredPrompt || getPwaState().standalone;
  };

  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferredPrompt = event;
    syncInstallButton();
    notify();
  });

  window.addEventListener("appinstalled", () => {
    deferredPrompt = null;
    syncInstallButton();
    toast("Aplicativo instalado");
    notify();
  });

  installButton?.addEventListener("click", async () => {
    const accepted = await promptInstall();
    syncInstallButton();
    notify();
    if (accepted) toast("Instalação iniciada");
  });

  window.addEventListener("online", () => {
    onConnectivity?.(true);
    notify();
  });
  window.addEventListener("offline", () => {
    onConnectivity?.(false);
    notify();
  });

  if ("serviceWorker" in navigator) {
    let reloading = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (reloading) return;
      reloading = true;
      location.reload();
    });

    const offerUpdate = (worker) => {
      waitingWorker = worker;
      swStatus = "update-ready";
      notify();
      toast("Nova versão do painel disponível", {
        timeoutMs: 12000,
        action: { label: "Atualizar", onClick: () => applyUpdate() },
      });
    };

    window.addEventListener("load", () => {
      navigator.serviceWorker.register("sw.js", { scope: "./" })
        .then((registration) => {
          swStatus = registration.active ? "active" : "installing";
          if (registration.waiting) offerUpdate(registration.waiting);
          registration.addEventListener("updatefound", () => {
            const installing = registration.installing;
            if (!installing) return;
            installing.addEventListener("statechange", () => {
              if (installing.state === "installed" && navigator.serviceWorker.controller) {
                offerUpdate(installing);
              } else if (installing.state === "activated") {
                swStatus = "active";
                notify();
              }
            });
          });
          notify();
        })
        .catch(() => {
          swStatus = "unavailable";
          notify();
        });
    });
  } else {
    swStatus = "unsupported";
  }

  syncInstallButton();
  notify();
}
