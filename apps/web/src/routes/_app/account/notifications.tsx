import { createFileRoute } from "@tanstack/react-router";
import { AccountNotificationsPage } from "@/core/components";

// Qué avisa y por qué canal, por hogar (RF-NUC-94).
export const Route = createFileRoute("/_app/account/notifications")({
  component: AccountNotificationsPage,
});
