// SPDX-License-Identifier: AGPL-3.0-or-later
// Entrada de la web: idioma → mensajes del núcleo → proveedores → enrutador.
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { api, queryClient } from "@/core/api";
import { AppProviders } from "@/core/components";
import { detectLocale, initMessages } from "@/core/i18n";
import { router } from "./router";
import "./styles.css";

async function start(): Promise<void> {
  // Solo los textos del núcleo en el idioma activo; los de cada módulo se descargan al
  // abrir un hogar que lo tenga activo.
  await initMessages(detectLocale());
  const root = document.getElementById("root");
  if (!root) throw new Error("falta el elemento #root en index.html");
  createRoot(root).render(
    <StrictMode>
      <AppProviders queryClient={queryClient} api={api}>
        <RouterProvider router={router} />
      </AppProviders>
    </StrictMode>,
  );
}

void start();
