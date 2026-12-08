// ÚNICO sitio de la web que importa los manifiestos de los módulos. Añadir un módulo es
// añadir aquí su manifiesto (y su carpeta de rutas): la navegación y el panel se generan.
import { defineWebRegistry } from "@/core/household";
import expenses from "./expenses/manifest";
import lists from "./lists/manifest";
import maintenance from "./maintenance/manifest";
import pets from "./pets/manifest";
import vehicles from "./vehicles/manifest";

export const webRegistry = defineWebRegistry([expenses, lists, pets, vehicles, maintenance]);
