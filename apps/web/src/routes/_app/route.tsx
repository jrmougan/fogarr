import { createFileRoute, redirect } from "@tanstack/react-router";
import { loadSession } from "@/core/auth";
import { adoptUserLocale } from "@/core/i18n";

// Guarda de sesión de toda la zona autenticada. La protección REAL está en la API: esto
// solo evita enseñar una carcasa vacía a quien no ha iniciado sesión.
export const Route = createFileRoute("/_app")({
  beforeLoad: async ({ context, location }) => {
    const session = await loadSession(context);
    if (!session) throw redirect({ to: "/login", search: { redirect: location.href }, replace: true });
    // Con sesión manda el idioma de la cuenta, por delante del de este navegador (RF-NUC-12).
    await adoptUserLocale(session.locale);
    return { session };
  },
});
