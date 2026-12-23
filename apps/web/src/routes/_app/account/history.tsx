import { createFileRoute } from "@tanstack/react-router";
import { AccountHistoryPage } from "@/core/components";

// Historial de seguridad de la cuenta (RF-NUC-156).
export const Route = createFileRoute("/_app/account/history")({
  component: AccountHistoryPage,
});
