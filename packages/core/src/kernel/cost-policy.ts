/**
 * El único módulo que puede ser proveedor de costes y el permiso con el que un miembro crea
 * gastos en él (02-arquitectura-modular.md, apartado 6.8). Los clientes lo usan para saber si
 * ofrecen «Añadir a Gastos» (RF-NUC-125); quien decide es siempre el proveedor, en el servidor.
 */
export const COST_PROVIDER = { moduleId: "expenses", createPermission: "expenses.expense.create" } as const;
