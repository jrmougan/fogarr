/** Identificadores fijados de los módulos de negocio (02-arquitectura-modular.md, apartado 1). */
export const MODULE_IDS = ["expenses", "lists", "pets", "vehicles", "maintenance"] as const;

export type ModuleId = (typeof MODULE_IDS)[number];
export type OwnerId = "core" | ModuleId;

/**
 * Referencia de entidad: el trío con el que el núcleo apunta a datos de un módulo
 * sin clave ajena ni importación. En base de datos son siempre tres columnas
 * (`refModule`, `refType`, `refId`).
 */
export interface EntityRef {
  moduleId: OwnerId;
  /** camelCase singular declarado en el descriptor, p. ej. "vehicle". */
  entityType: string;
  entityId: string;
}

export function isModuleId(value: string): value is ModuleId {
  return (MODULE_IDS as readonly string[]).includes(value);
}

/** Clave estable de una referencia, útil como clave de mapa. */
export function entityRefKey(ref: EntityRef): string {
  return `${ref.moduleId}:${ref.entityType}:${ref.entityId}`;
}
