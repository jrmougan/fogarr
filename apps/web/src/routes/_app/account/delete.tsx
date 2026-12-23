import { createFileRoute } from "@tanstack/react-router";
import { AccountDeletePage } from "@/core/components";

// Borrar mi cuenta (RF-NUC-17).
export const Route = createFileRoute("/_app/account/delete")({
  component: AccountDeletePage,
});
