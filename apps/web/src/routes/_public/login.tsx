import { createFileRoute } from "@tanstack/react-router";
import { LoginPage } from "@/core/components";

// Rutas públicas (sin sesión): acceso, alta por invitación, vínculo de dispositivo…
export const Route = createFileRoute("/_public/login")({
  component: LoginPage,
});
