import { createFileRoute } from "@tanstack/react-router";
import { ForgotPasswordPage } from "@/core/components";

// «He olvidado la contraseña»: pide un enlace por correo (RF-NUC-13). Pública.
export const Route = createFileRoute("/_public/forgot-password")({
  component: ForgotPasswordPage,
});
