import { createFileRoute } from "@tanstack/react-router";
import { SettingsModulesPage } from "@/core/components";
import { requirePermission } from "@/core/household";
import { ensureMessages } from "@/core/i18n";

// Sin `core.household.manageModules` la sección no existe (RF-NUC-67). Aquí hacen falta
// los nombres de TODOS los módulos, también los inactivos.
export const Route = createFileRoute("/_app/h/$householdId/settings/modules")({
  beforeLoad: async ({ context }) => {
    requirePermission(context.household, "core.household.manageModules");
    await ensureMessages(context.registry.manifests.map((manifest) => manifest.messages));
  },
  component: SettingsModulesRoute,
});

function SettingsModulesRoute() {
  const { household, registry } = Route.useRouteContext();
  return <SettingsModulesPage household={household} registry={registry} />;
}
