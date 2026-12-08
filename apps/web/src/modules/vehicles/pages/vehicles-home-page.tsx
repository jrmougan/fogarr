import { vehiclesDescriptor } from "@fogarr/module-vehicles/descriptor";
import { ModulePlaceholderPage } from "@/core/components";

/** Pantalla provisional de «Vehículos». TODO(vehicles): pantallas reales (docs/spec/05-vehiculos.md). */
export function VehiclesHomePage() {
  return <ModulePlaceholderPage descriptor={vehiclesDescriptor} specFile="05-vehiculos.md" />;
}
