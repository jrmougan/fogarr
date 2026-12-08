import { petsDescriptor } from "@fogarr/module-pets/descriptor";
import { ModulePlaceholderPage } from "@/core/components";

/** Pantalla provisional de «Mascotas». TODO(pets): pantallas reales (docs/spec/04-mascotas.md). */
export function PetsHomePage() {
  return <ModulePlaceholderPage descriptor={petsDescriptor} specFile="04-mascotas.md" />;
}
