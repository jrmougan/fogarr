import { petsDescriptor } from "@fogarr/module-pets/descriptor";
import { ModulePlaceholderScreen } from "@/core/components";

// Pantalla provisional del módulo en la aplicación (ruta /h/{householdId}/pets).
// TODO(pets): pantallas reales con los hooks compartidos de `@fogarr/module-pets/client/*`.
export default function PetsHomeScreen() {
  return <ModulePlaceholderScreen descriptor={petsDescriptor} specFile="04-mascotas.md" />;
}
