// ÚNICO sitio del servidor que importa los manifiestos de los módulos.
// Añadir un módulo: su paquete, sus carpetas en cada aplicación y una línea en cada lista.
import { defineRegistry } from "@/core/kernel";
import expenses from "./expenses/manifest";
import lists from "./lists/manifest";
import maintenance from "./maintenance/manifest";
import pets from "./pets/manifest";
import vehicles from "./vehicles/manifest";

export const registry = defineRegistry([expenses, lists, pets, vehicles, maintenance]);
