import { createFileRoute } from "@tanstack/react-router";
import { AccountApiKeysPage } from "@/core/components";

// Claves de API personales: crear, ver una vez, listar y revocar (RF-NUC-140).
export const Route = createFileRoute("/_app/account/api-keys")({
  component: AccountApiKeysPage,
});
