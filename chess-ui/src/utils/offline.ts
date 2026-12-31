import { notify } from "./notices";
import { supportsOfflineGame } from "./wasm";

export async function prepareOfflinePlay() {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator) || !supportsOfflineGame()) return;

  try {
    const registration = await navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" });
    if (registration.active) return;

    const worker = registration.installing ?? registration.waiting;
    if (!worker) return;

    const onStateChange = () => {
      if (worker.state === "activated") {
        notify(messages => messages.offlineReady, { kind: "success" });
      } else if (worker.state !== "redundant") {
        return;
      }
      worker.removeEventListener("statechange", onStateChange);
    };

    worker.addEventListener("statechange", onStateChange);
    onStateChange();
  } catch {
    // Offline installation is optional; the site still works while connected.
  }
}
