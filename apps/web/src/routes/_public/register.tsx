import { createFileRoute, redirect } from "@tanstack/react-router";
import { loadSession } from "@/core/auth";
import { RegisterPage } from "@/core/components";

// Registro abierto (RF-NUC-10). Con la sesión ya abierta no hay nada que hacer aquí.
export const Route = createFileRoute("/_public/register")({
  beforeLoad: async ({ context }) => {
    if (await loadSession(context)) throw redirect({ to: "/", replace: true });
  },
  component: RegisterPage,
});
