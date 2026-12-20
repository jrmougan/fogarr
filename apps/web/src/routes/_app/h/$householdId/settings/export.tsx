import { createFileRoute } from "@tanstack/react-router";
import { SettingsExportPage } from "@/core/components";
import { requirePermission } from "@/core/household";
import { ensureMessages } from "@/core/i18n";

// Sin `core.household.export` la sección no existe (RF-NUC-67); con el hogar archivado, sí.
// Aquí hacen falta los nombres de TODOS los módulos: se exportan también los desactivados.
export const Route = createFileRoute("/_app/h/$householdId/settings/export")({
  beforeLoad: async ({ context }) => {
    requirePermission(context.household, "core.household.export");
    await ensureMessages(context.registry.manifests.map((manifest) => manifest.messages));
  },
  component: SettingsExportRoute,
});

function SettingsExportRoute() {
  const { household, registry } = Route.useRouteContext();
  return <SettingsExportPage household={household} registry={registry} />;
}
