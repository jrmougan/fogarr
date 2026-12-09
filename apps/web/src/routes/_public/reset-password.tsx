import { createFileRoute } from "@tanstack/react-router";
import { ResetPasswordPage } from "@/core/components";

// Restablecer la contraseña con un enlace de un solo uso (RF-NUC-13). Pública: quien llega
// aquí ha perdido el acceso. El token va en el fragmento de la URL, no en la ruta.
export const Route = createFileRoute("/_public/reset-password")({
  component: ResetPasswordPage,
});
