import { listsDescriptor } from "@fogarr/module-lists/descriptor";
import { ModulePlaceholderPage } from "@/core/components";

/** Pantalla provisional de «Listas». TODO(lists): pantallas reales (docs/spec/03-listas.md). */
export function ListsHomePage() {
  return <ModulePlaceholderPage descriptor={listsDescriptor} specFile="03-listas.md" />;
}
