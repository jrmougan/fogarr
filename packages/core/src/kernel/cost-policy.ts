/**
 * El único módulo que puede ser proveedor de costes y el permiso con el que un miembro crea
 * gastos en él (02-arquitectura-modular.md, apartado 6.8). Los clientes lo usan para saber si
 * ofrecen «Añadir a Gastos» (RF-NUC-125); quien decide es siempre el proveedor, en el servidor.
 */
export const COST_PROVIDER = { moduleId: "expenses", createPermission: "expenses.expense.create" } as const;

/**
 * Código del `PolicyError` con el que el proveedor dice que ESE gasto no admite el cambio (por
 * ejemplo, un reparto que ya no se puede recalcular). No lo puede arreglar quien edita la entidad
 * de origen, así que el coste se guarda y se desenlaza, con el motivo `INVALID`.
 */
export const COST_EXPENSE_FIXED = "COST_EXPENSE_FIXED";
