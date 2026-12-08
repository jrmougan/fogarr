// ÚNICO sitio que compone los contratos del núcleo y de los módulos.
import { coreContract } from "@fogarr/core/contract";
import { expensesContract } from "@fogarr/module-expenses/contract";
import { listsContract } from "@fogarr/module-lists/contract";
import { maintenanceContract } from "@fogarr/module-maintenance/contract";
import { petsContract } from "@fogarr/module-pets/contract";
import { vehiclesContract } from "@fogarr/module-vehicles/contract";

export const contract = {
  core: coreContract,
  expenses: expensesContract,
  lists: listsContract,
  pets: petsContract,
  vehicles: vehiclesContract,
  maintenance: maintenanceContract,
};

export type Contract = typeof contract;
