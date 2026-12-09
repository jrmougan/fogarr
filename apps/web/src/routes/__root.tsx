import { createRootRouteWithContext, Outlet, redirect } from "@tanstack/react-router";
import { loadSetupRequired } from "@/core/auth";
import { ErrorPage, NotFoundPage } from "@/core/components";
import type { RouterContext } from "@/core/household";

export const Route = createRootRouteWithContext<RouterContext>()({
  // Sin ningún usuario, TODA ruta lleva al asistente de instalación (RF-NUC-02). Lo decide
  // la web con `GET /api/v1/setup`: el servidor entrega la misma carcasa a cualquier ruta.
  beforeLoad: async ({ context, location }) => {
    const setupRequired = await loadSetupRequired(context);
    if (setupRequired && location.pathname !== "/setup") throw redirect({ to: "/setup", replace: true });
    return { setupRequired };
  },
  component: Outlet,
  notFoundComponent: NotFoundPage,
  errorComponent: ErrorPage,
});
