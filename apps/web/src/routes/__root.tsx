import { createRootRouteWithContext, Outlet, redirect } from "@tanstack/react-router";
import { loadSetupStatus } from "@/core/auth";
import { ErrorPage, NotFoundPage } from "@/core/components";
import type { RouterContext } from "@/core/household";

export const Route = createRootRouteWithContext<RouterContext>()({
  // Sin ningún usuario, TODA ruta lleva al asistente de instalación (RF-NUC-02). Lo decide
  // la web con `GET /api/v1/setup`: el servidor entrega la misma carcasa a cualquier ruta.
  beforeLoad: async ({ context, location }) => {
    const setup = await loadSetupStatus(context);
    if (setup.required && location.pathname !== "/setup") throw redirect({ to: "/setup", replace: true });
    return { setupRequired: setup.required, setupTokenRequired: setup.tokenRequired ?? false };
  },
  component: Outlet,
  notFoundComponent: NotFoundPage,
  errorComponent: ErrorPage,
});
