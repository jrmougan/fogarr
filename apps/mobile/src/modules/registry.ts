// ÚNICO sitio de la aplicación que importa los manifiestos de los módulos.
// Solo se listan los módulos que ya tienen pantallas nativas: el resto se abre en la web.
import { defineMobileRegistry } from "@/core/household";
import expenses from "./expenses/manifest";
import lists from "./lists/manifest";
import maintenance from "./maintenance/manifest";
import pets from "./pets/manifest";
import vehicles from "./vehicles/manifest";

export const mobileRegistry = defineMobileRegistry([expenses, lists, pets, vehicles, maintenance]);
