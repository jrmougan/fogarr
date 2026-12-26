import { createRouter } from "@tanstack/react-router";
import { api, onUnauthorized, queryClient } from "@/core/api";
import { resetSession } from "@/core/auth";
import type { RouterContext } from "@/core/household";
import { webRegistry } from "@/modules/registry";
import { routeTree } from "./routeTree.gen";

const context: RouterContext = { queryClient, api, registry: webRegistry };

export const router = createRouter({
  routeTree,
  context,
  defaultPreload: "intent",
  scrollRestoration: true,
});

// Un 401 de la API con la web ya abierta (sesión caducada, cerrada o revocada): se olvida
// lo leído y se vuelve a `/login`, recordando dónde estaba el usuario. `/confirm-email` lo explica ella:
// hay que entrar y volver a abrir el enlace, que aquí se perdería.
onUnauthorized(() => {
  const { pathname, href } = router.state.location;
  if (pathname === "/login" || pathname === "/setup" || pathname === "/confirm-email") return;
  resetSession(context);
  void router.navigate({ to: "/login", search: { redirect: href }, replace: true, ignoreBlocker: true });
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
