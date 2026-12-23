import { createFileRoute, redirect } from "@tanstack/react-router";
import { loadSession, loginSearch } from "@/core/auth";
import { LoginPage } from "@/core/components";

// Rutas públicas (sin sesión): acceso, alta por invitación, vínculo de dispositivo…
export const Route = createFileRoute("/_public/login")({
  // `?redirect=` solo admite rutas internas; `twoFactor` y `ssoError` los pone la vuelta del SSO.
  validateSearch: loginSearch,
  beforeLoad: async ({ context, search }) => {
    // Con la sesión ya abierta no hay nada que hacer aquí.
    if (await loadSession(context)) throw redirect({ href: search.redirect ?? "/", replace: true });
  },
  component: LoginRoute,
});

function LoginRoute() {
  const { redirect: redirectTo, twoFactor, ssoError, accountDeleted } = Route.useSearch();
  return <LoginPage redirectTo={redirectTo ?? null} secondStep={twoFactor === 1} ssoError={ssoError ?? null} accountDeleted={accountDeleted === 1} />;
}
