// ÚNICO sitio compartido que lista los descriptores de los módulos.
import type { ModuleDescriptor, ModuleId } from "@fogarr/core/kernel";
import { expensesDescriptor } from "@fogarr/module-expenses/descriptor";
import { listsDescriptor } from "@fogarr/module-lists/descriptor";
import { maintenanceDescriptor } from "@fogarr/module-maintenance/descriptor";
import { petsDescriptor } from "@fogarr/module-pets/descriptor";
import { vehiclesDescriptor } from "@fogarr/module-vehicles/descriptor";

export const descriptors: readonly ModuleDescriptor[] = [
  expensesDescriptor,
  listsDescriptor,
  petsDescriptor,
  vehiclesDescriptor,
  maintenanceDescriptor,
];

export function getDescriptor(id: ModuleId): ModuleDescriptor {
  const descriptor = descriptors.find((candidate) => candidate.id === id);
  if (!descriptor) throw new Error(`Módulo sin descriptor: ${id}`);
  return descriptor;
}
