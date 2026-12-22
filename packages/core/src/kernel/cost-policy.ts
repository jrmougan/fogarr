/**
 * El único módulo que puede ser proveedor de costes y el permiso con el que un miembro crea
 * gastos en él (02-arquitectura-modular.md, apartado 6.8). Los clientes lo usan para saber si
 * ofrecen «Añadir a Gastos» (RF-NUC-125); quien decide es siempre el proveedor, en el servidor.
 */
export const COST_PROVIDER = { moduleId: "expenses", createPermission: "expenses.expense.create" } as const;

/**
 * El tipo de entidad del gasto. Es el ORIGEN de un coste nacido al imputar un gasto ya creado
 * (RF-NUC-174): el gasto no viene de ningún registro del módulo, el coste viene del gasto.
 */
export const COST_PROVIDER_ENTITY = "expense";

/** ¿Nació este coste de imputar un gasto ya creado? */
export const isAllocatedCost = (cost: { source: { moduleId: string } }): boolean => cost.source.moduleId === COST_PROVIDER.moduleId;

/** Errores propios de imputar un gasto (RF-NUC-174), con la forma de `.errors()` del contrato. */
export const COST_ALLOCATION_ERRORS = {
  COST_PROVIDER_INACTIVE: { status: 409, message: "Gastos no está activo en este hogar" },
  EXPENSE_HAS_ORIGIN: { status: 409, message: "El gasto ya viene de un registro de otro módulo: cámbialo allí" },
  COST_ALLOCATION_CONFLICT: { status: 409, message: "Alguien ha cambiado a qué está imputado el gasto" },
} as const;

/**
 * Código del `PolicyError` con el que el proveedor dice que ESE gasto no admite el cambio (por
 * ejemplo, un reparto que ya no se puede recalcular).
 */
export const COST_EXPENSE_FIXED = "COST_EXPENSE_FIXED";

/**
 * Por qué no se puede cambiar el importe, la fecha o el pagador de un coste enlazado a un gasto
 * (RF-NUC-128): con el error no se guarda nada, tampoco la operación del módulo. Con la forma de
 * `.errors()` del contrato: las escrituras de un módulo que llamen a `updateCost` los declaran.
 * El texto para el usuario es `errors.<código>`.
 */
export const COST_LOCKED_ERRORS = {
  COST_LOCKED_SETTLING: { status: 409, message: "El hogar está saldando cuentas: el gasto de este coste no se puede cambiar hasta que vuelva a estar activo" },
  COST_LOCKED_ARCHIVED: { status: 409, message: "El hogar está archivado: el gasto de este coste no se puede cambiar hasta que se reactive" },
  COST_LOCKED_FORBIDDEN: { status: 409, message: "No tienes permiso para cambiar el gasto de este coste" },
  COST_LOCKED_SPLIT: { status: 409, message: "El reparto del gasto no se puede recalcular: ajústalo antes en Gastos" },
  COST_LOCKED_ZERO: { status: 409, message: "Un coste con gasto no puede ser de 0: borra antes su gasto en Gastos" },
} as const;
export type CostLockedCode = keyof typeof COST_LOCKED_ERRORS;
