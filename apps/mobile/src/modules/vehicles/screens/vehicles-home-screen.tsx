import { vehiclesDescriptor } from "@fogarr/module-vehicles/descriptor";
import { ModulePlaceholderScreen } from "@/core/components";

// Pantalla provisional del módulo en la aplicación (ruta /h/{householdId}/vehicles).
// TODO(vehicles): pantallas reales con los hooks compartidos de `@fogarr/module-vehicles/client/*`.
export default function VehiclesHomeScreen() {
  return <ModulePlaceholderScreen descriptor={vehiclesDescriptor} specFile="05-vehiculos.md" />;
}
