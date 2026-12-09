import { createFileRoute, redirect } from "@tanstack/react-router";
import { loadSession, safeRedirect } from "@/core/auth";
import { LoginPage } from "@/core/components";

// Rutas públicas (sin sesión): acceso, alta por invitación, vínculo de dispositivo…
export const Route = createFileRoute("/_public/login")({
  // `?redirect=` solo admite rutas internas: cualquier otra cosa se descarta al leerla.
  validateSearch: (search: Record<string, unknown>): { redirect?: string } => {
    const target = safeRedirect(search["redirect"]);
    return target ? { redirect: target } : {};
  },
  beforeLoad: async ({ context, search }) => {
    // Con la sesión ya abierta no hay nada que hacer aquí.
    if (await loadSession(context)) throw redirect({ href: search.redirect ?? "/", replace: true });
  },
  component: LoginRoute,
});

function LoginRoute() {
  const { redirect: redirectTo } = Route.useSearch();
  return <LoginPage redirectTo={redirectTo ?? null} />;
}
