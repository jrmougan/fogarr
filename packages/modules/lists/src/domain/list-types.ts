import { LIST_TYPES, type ListType } from "./types";

/**
 * Capacidades de cada tipo de lista (docs/spec/03-listas.md, apartado 1.5). Es la ÚNICA tabla
 * que decide qué admite cada tipo: la validación del servidor y lo que pinta cada cliente la
 * consultan; no hay `if (type === …)` repartidos.
 */
export interface ListTypeCapabilities {
  /** Admite cantidad. */
  quantity: boolean;
  /** Admite unidad (solo con cantidad). */
  unit: boolean;
  /** Pasillos: autoasignación al crear y agrupación en la vista. */
  aisles: boolean;
  /** Secciones con nombre (RF-LIS-24). */
  sections: boolean;
  /** Enlace y precio estimado (RF-LIS-25). */
  wish: boolean;
  /** Fecha, con su recordatorio (RF-LIS-23). */
  dueDate: boolean;
  /** Artículos frecuentes y sugerencias (RF-LIS-20). */
  suggestions: boolean;
  /** Acción de limpieza que se ofrece primero (RF-LIS-11, RF-LIS-12). */
  defaultCleanup: "clearChecked" | "reset";
  /** Acciones de limpieza que se ofrecen. */
  cleanups: ReadonlyArray<"clearChecked" | "reset">;
  /** Icono por defecto (nombre de lucide). */
  icon: string;
}

export const LIST_TYPE_CAPABILITIES: Readonly<Record<ListType, ListTypeCapabilities>> = {
  SHOPPING: { quantity: true, unit: true, aisles: true, sections: false, wish: false, dueDate: false, suggestions: true, defaultCleanup: "clearChecked", cleanups: ["clearChecked"], icon: "ShoppingCart" },
  TODO: { quantity: false, unit: false, aisles: false, sections: true, wish: false, dueDate: true, suggestions: false, defaultCleanup: "clearChecked", cleanups: ["clearChecked", "reset"], icon: "ListTodo" },
  PACKING: { quantity: true, unit: false, aisles: false, sections: true, wish: false, dueDate: false, suggestions: true, defaultCleanup: "reset", cleanups: ["reset"], icon: "Luggage" },
  WISHLIST: { quantity: true, unit: false, aisles: false, sections: false, wish: true, dueDate: false, suggestions: false, defaultCleanup: "clearChecked", cleanups: ["clearChecked"], icon: "Gift" },
  GENERIC: { quantity: true, unit: true, aisles: false, sections: true, wish: false, dueDate: false, suggestions: false, defaultCleanup: "clearChecked", cleanups: ["clearChecked", "reset"], icon: "ListChecks" },
};

/** Tipo por defecto de una lista nueva (RF-LIS-01 CA1). */
export const DEFAULT_LIST_TYPE: ListType = "SHOPPING";

/**
 * Capacidades de un tipo tal como llega de la API (enumerado abierto). Un tipo que este
 * cliente no conoce se trata como `GENERIC` y de solo lectura (apartado 5.2).
 */
export function capabilitiesOf(type: string): ListTypeCapabilities & { known: boolean } {
  const known = (LIST_TYPES as readonly string[]).includes(type);
  return { ...LIST_TYPE_CAPABILITIES[known ? (type as ListType) : "GENERIC"], known };
}
