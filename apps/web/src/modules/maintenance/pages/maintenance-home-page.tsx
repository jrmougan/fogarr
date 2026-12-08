import { maintenanceDescriptor } from "@fogarr/module-maintenance/descriptor";
import { ModulePlaceholderPage } from "@/core/components";

/** Pantalla provisional de «Mantenimiento». TODO(maintenance): pantallas reales (docs/spec/06-mantenimiento.md). */
export function MaintenanceHomePage() {
  return <ModulePlaceholderPage descriptor={maintenanceDescriptor} specFile="06-mantenimiento.md" />;
}
