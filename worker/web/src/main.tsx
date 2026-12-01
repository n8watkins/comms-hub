import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { httpApi, type Api } from "./api/client";
import { App } from "./app/App";
import { HubProvider } from "./app/hub";
import { watchForAudioUnlock } from "./calling/sound";
import type { CallingEngine } from "./calling/types";
import "./styles/tokens.css";
import "./styles/app.css";

async function boot(): Promise<void> {
  let api: Api;
  let engine: CallingEngine;
  if (__PREVIEW__) {
    // The single-file preview: recorded data and simulated calling, nothing leaves the page.
    const [{ fakeApi }, { DemoEngine }] = await Promise.all([import("./preview/fake"), import("./calling/demo")]);
    api = fakeApi;
    engine = new DemoEngine();
    document.documentElement.style.setProperty("--ribbon", "22px");
    // The host frame pads the page by the safe-area insets and wants side gutters (see app.css).
    document.documentElement.classList.add("preview-host");
    (window as unknown as { __hubDemo?: CallingEngine }).__hubDemo = engine;
  } else {
    const { TelnyxEngine } = await import("./calling/telnyx");
    api = httpApi;
    engine = new TelnyxEngine(api);
    if ("serviceWorker" in navigator && import.meta.env.PROD) {
      void navigator.serviceWorker.register("/sw.js").catch(() => undefined);
    }
  }
  watchForAudioUnlock();
  const root = document.getElementById("root");
  if (!root) return;
  createRoot(root).render(
    <StrictMode>
      <HubProvider api={api} engine={engine}>
        <App />
      </HubProvider>
    </StrictMode>,
  );
}

void boot();
