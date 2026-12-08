import { createFileRoute, redirect } from "@tanstack/react-router";
import { loadSession } from "@/core/auth";

// Guarda de sesión de toda la zona autenticada. La protección REAL está en la API: esto
// solo evita enseñar una carcasa vacía a quien no ha iniciado sesión.
export const Route = createFileRoute("/_app")({
  beforeLoad: async () => {
    const session = await loadSession();
    if (!session) throw redirect({ to: "/login" });
    return { session };
  },
});
