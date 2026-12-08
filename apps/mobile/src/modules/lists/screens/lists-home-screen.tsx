import { listsDescriptor } from "@fogarr/module-lists/descriptor";
import { ModulePlaceholderScreen } from "@/core/components";

// Pantalla provisional del módulo en la aplicación (ruta /h/{householdId}/lists).
// TODO(lists): pantallas reales con los hooks compartidos de `@fogarr/module-lists/client/*`.
export default function ListsHomeScreen() {
  return <ModulePlaceholderScreen descriptor={listsDescriptor} specFile="03-listas.md" />;
}
