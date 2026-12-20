/**
 * El único módulo que puede ser proveedor de costes y el permiso con el que un miembro crea
 * gastos en él (02-arquitectura-modular.md, apartado 6.8). Los clientes lo usan para saber si
 * ofrecen «Añadir a Gastos» (RF-NUC-125); quien decide es siempre el proveedor, en el servidor.
 */
export const COST_PROVIDER = { moduleId: "expenses", createPermission: "expenses.expense.create" } as const;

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
