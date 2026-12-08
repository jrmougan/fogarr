import { maintenanceDescriptor } from "@fogarr/module-maintenance/descriptor";
import { ModulePlaceholderScreen } from "@/core/components";

// Pantalla provisional del módulo en la aplicación (ruta /h/{householdId}/maintenance).
// TODO(maintenance): pantallas reales con los hooks compartidos de `@fogarr/module-maintenance/client/*`.
export default function MaintenanceHomeScreen() {
  return <ModulePlaceholderScreen descriptor={maintenanceDescriptor} specFile="06-mantenimiento.md" />;
}
