// Esquemas zod de entrada y salida del módulo (docs/spec/02-gastos.md, apartados 4 y 5).
// Importes en céntimos enteros y fechas civiles "YYYY-MM-DD" en toda la API.
import { z } from "zod";
import { openEnum } from "@fogarr/core/lib/open-enum";

/** Estrategias de reparto (docs/spec/02-gastos.md, apartado 4.1). */
export const EXPENSE_SPLIT_STRATEGIES = ["EQUAL", "CUSTOM", "EXCLUSIVE", "ITEMIZED", "PERCENT", "SHARES"] as const;
export type ExpenseSplitStrategy = (typeof EXPENSE_SPLIT_STRATEGIES)[number];

/**
 * Estrategias que la API admite HOY como entrada. `ITEMIZED` (reparto por líneas de ticket,
 * apartado 3.3) se añadirá con el ticket: ampliar un enumerado de entrada es un cambio aditivo.
 */
export const SUPPORTED_SPLIT_STRATEGIES = ["EQUAL", "CUSTOM", "PERCENT", "SHARES", "EXCLUSIVE"] as const;
export type SupportedSplitStrategy = (typeof SUPPORTED_SPLIT_STRATEGIES)[number];

export const EXPENSE_SETTLEMENT_METHODS = ["CASH", "BIZUM", "TRANSFER", "OTHER"] as const;
export const EXPENSE_SETTLEMENT_STATUSES = ["PENDING", "CONFIRMED", "REJECTED", "CANCELLED", "VOIDED"] as const;

/** Ajustes del módulo por hogar (`core_household_module.settings`). */
export const expensesSettingsSchema = z.object({
  defaultSplitStrategy: z.enum(["EQUAL", "SHARES"]),
  settlementMethods: z.array(z.enum(EXPENSE_SETTLEMENT_METHODS)),
  costCategoryMap: z.record(z.string(), z.string()),
});
export type ExpensesSettings = z.infer<typeof expensesSettingsSchema>;

export const EXPENSES_DEFAULT_SETTINGS: ExpensesSettings = {
  defaultSplitStrategy: "EQUAL",
  settlementMethods: ["CASH", "BIZUM", "TRANSFER", "OTHER"],
  costCategoryMap: {},
};

const idSchema = z.string().min(1).max(64);

/** En la URL una lista llega como `a,b`, como un solo valor o repetida: siempre sale una lista. */
const idListQuerySchema = z
  .union([z.string(), z.array(z.string())])
  .transform((value) => (Array.isArray(value) ? value : value.split(",")).map((item) => item.trim()).filter((item) => item.length > 0))
  .pipe(z.array(idSchema).max(50));

// ---------------------------------------------------------------------------------------
// Liquidaciones (RF-GAS-37 a RF-GAS-43)

/** Lo que quien consulta puede hacer con la liquidación; el servidor lo vuelve a comprobar. */
export const settlementCapabilitiesSchema = z.object({
  update: z.boolean(),
  cancel: z.boolean(),
  confirm: z.boolean(),
  reject: z.boolean(),
  void: z.boolean(),
});

/** Pago entre dos miembros tal como lo devuelve la API. */
export const settlementSchema = z.object({
  id: z.string(),
  /** Deudor: quien paga. */
  fromMemberId: z.string(),
  /** Receptor: quien cobra. */
  toMemberId: z.string(),
  amountCents: z.number().int(),
  currency: z.string(),
  /** Fecha civil del pago. */
  date: z.string(),
  method: openEnum(EXPENSE_SETTLEMENT_METHODS),
  status: openEnum(EXPENSE_SETTLEMENT_STATUSES),
  note: z.string().nullable(),
  rejectionReason: z.string().nullable(),
  /** Quien la registró; nulo si ese miembro ya no existe. */
  createdByMemberId: z.string().nullable(),
  /** Quien la confirmó, rechazó, canceló o anuló. */
  resolvedByMemberId: z.string().nullable(),
  resolvedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  can: settlementCapabilitiesSchema,
});
export type Settlement = z.infer<typeof settlementSchema>;

/**
 * Declarar un pago (RF-GAS-37, RF-GAS-41). `fromMemberId` por defecto es quien llama. La
 * forma se valida aquí; el contenido, en el servicio, con un código por causa.
 */
export const settlementCreateInputSchema = z.object({
  fromMemberId: idSchema.optional(),
  toMemberId: idSchema,
  amountCents: z.number(),
  date: z.string().max(32).optional(),
  method: z.string().max(32).optional(),
  note: z.string().max(5000).nullable().optional(),
});
export type SettlementCreateInput = z.infer<typeof settlementCreateInputSchema>;

/** Editar una pendiente (RF-GAS-39): importe, fecha, método y nota. */
export const settlementUpdateInputSchema = settlementCreateInputSchema.omit({ fromMemberId: true, toMemberId: true }).partial();
export type SettlementUpdateInput = z.infer<typeof settlementUpdateInputSchema>;

export const settlementRejectInputSchema = z.object({ reason: z.string().max(5000).nullable().optional() });
export type SettlementRejectInput = z.infer<typeof settlementRejectInputSchema>;

/** En la URL, uno o varios estados separados por comas. */
const statusListQuerySchema = z
  .union([z.string(), z.array(z.string())])
  .transform((value) => (Array.isArray(value) ? value : value.split(",")).map((item) => item.trim()).filter((item) => item.length > 0))
  .pipe(z.array(z.enum(EXPENSE_SETTLEMENT_STATUSES)).max(EXPENSE_SETTLEMENT_STATUSES.length));

export const settlementListInputSchema = z.object({
  cursor: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  /** Estados (OR). Sin él, todos. */
  status: statusListQuerySchema.optional(),
});
export type SettlementListInput = z.infer<typeof settlementListInputSchema>;

export const settlementListSchema = z.object({ items: z.array(settlementSchema), nextCursor: z.string().nullable() });
export type SettlementList = z.infer<typeof settlementListSchema>;

// ---------------------------------------------------------------------------------------
// Gastos

/** Parte de un reparto: una fila por participante. */
export const expenseSplitSchema = z.object({
  memberId: z.string(),
  amountCents: z.number().int().min(0),
  /** @since 12 Valor introducido: puntos básicos (`PERCENT`) o peso (`SHARES`); nulo en el resto. */
  inputValue: z.number().int().nullable(),
});
export type ExpenseSplit = z.infer<typeof expenseSplitSchema>;

export const expenseTagSchema = z.object({ id: z.string(), name: z.string(), color: z.string() });
export type ExpenseTag = z.infer<typeof expenseTagSchema>;

/** Gasto tal como lo devuelve la API: importes en céntimos y fecha civil. */
export const expenseSchema = z.object({
  id: z.string(),
  description: z.string(),
  amountCents: z.number().int(),
  currency: z.string(),
  date: z.string(),
  categoryId: z.string(),
  paidByMemberId: z.string(),
  splitStrategy: openEnum(EXPENSE_SPLIT_STRATEGIES),
  splits: z.array(expenseSplitSchema),
  createdAt: z.string(),
  /** @since 12 Quien lo registró; nulo si ese miembro ya no existe. */
  createdByMemberId: z.string().nullable(),
  /** @since 12 */
  notes: z.string().nullable(),
  /** @since 12 */
  tags: z.array(expenseTagSchema),
  /** @since 12 Resumen del reparto ya traducido por el servidor («A partes iguales entre 3»). */
  splitSummary: z.string(),
  /** @since 12 */
  updatedAt: z.string(),
});
export type Expense = z.infer<typeof expenseSchema>;

/**
 * Reparto enviado por el cliente: SIEMPRE la estrategia, no solo importes (RF-GAS-04).
 * `value`: céntimos (`CUSTOM`), puntos básicos (`PERCENT`) o peso (`SHARES`); sin valor en
 * `EQUAL` y `EXCLUSIVE` (un único participante = beneficiario). Los límites de cada valor
 * los comprueba el dominio, que responde con el código propio de cada fallo.
 */
export const splitInputSchema = z.object({
  strategy: z.enum(SUPPORTED_SPLIT_STRATEGIES),
  participants: z.array(z.object({ memberId: idSchema, value: z.number().optional() })).max(100),
});
export type SplitInputBody = z.infer<typeof splitInputSchema>;

/**
 * Alta de un gasto (RF-GAS-01). Solo `description` y `amountCents` son obligatorios. La
 * forma se valida aquí; el contenido (descripción vacía, importe fuera de rango, fecha,
 * categoría, reparto) lo valida el servicio, que responde 422 con un código por causa.
 */
export const expenseCreateInputSchema = z.object({
  /** cuid2 generado por el cliente (RF-GAS-01 CA6). */
  id: idSchema.optional(),
  description: z.string().max(1000),
  amountCents: z.number(),
  date: z.string().max(32).optional(),
  categoryId: idSchema.optional(),
  paidByMemberId: idSchema.optional(),
  notes: z.string().max(10_000).nullable().optional(),
  tagIds: z.array(idSchema).max(50).optional(),
  split: splitInputSchema.optional(),
});
export type ExpenseCreateInput = z.infer<typeof expenseCreateInputSchema>;

/**
 * Edición: los campos del alta, todos opcionales. `tagIds` sustituye la lista; `notes: null`
 * las borra. Con `expectedUpdatedAt` (el `updatedAt` que el cliente cargó), si el gasto ha
 * cambiado desde entonces la edición se rechaza con 409 `EXPENSE_CONFLICT` (RF-GAS-04 CA5).
 */
export const expenseUpdateInputSchema = expenseCreateInputSchema
  .omit({ id: true })
  .partial()
  .extend({
    /** @since 13 */
    expectedUpdatedAt: z.string().max(64).optional(),
  });
export type ExpenseUpdateInput = z.infer<typeof expenseUpdateInputSchema>;

/** Filtros del listado (RF-GAS-07). Todos se aplican en el servidor. */
export const expenseListInputSchema = z.object({
  cursor: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  /** @since 12 Subcadena de la descripción, sin distinguir mayúsculas ni acentos. */
  q: z.string().max(200).optional(),
  /** @since 12 Categorías (OR). */
  categoryIds: idListQuerySchema.optional(),
  /** @since 12 Etiquetas (OR). */
  tagIds: idListQuerySchema.optional(),
  /** @since 12 */
  paidByMemberId: idSchema.optional(),
  /** @since 12 Fecha civil inicial, incluida. */
  from: z.string().max(32).optional(),
  /** @since 12 Fecha civil final, incluida. */
  to: z.string().max(32).optional(),
  /**
   * @since 13 `settlements`: la respuesta trae además, en `settlements`, los pagos
   * pendientes y confirmados del tramo de fechas de la página (RF-GAS-07).
   */
  include: z.enum(["settlements"]).optional(),
});
export type ExpenseListInput = z.infer<typeof expenseListInputSchema>;

export const expenseListOutputSchema = z.object({
  items: z.array(expenseSchema),
  nextCursor: z.string().nullable(),
  /** @since 12 Número de gastos que cumplen el filtro y su importe total, calculados en el servidor. */
  summary: z.object({ count: z.number().int(), totalCents: z.number().int() }),
  /**
   * @since 13 Solo con `include=settlements`: pagos pendientes y confirmados cuya fecha cae
   * en el tramo de esta página, por fecha descendente. Vacío si hay filtro de texto,
   * categoría o etiqueta. El cliente los intercala con `items` por fecha.
   */
  settlements: z.array(settlementSchema).optional(),
});
export type ExpenseListOutput = z.infer<typeof expenseListOutputSchema>;

export const removedSchema = z.object({ id: z.string() });

// ---------------------------------------------------------------------------------------
// Saldos (RF-GAS-35, RF-GAS-36)

export const MEMBER_BALANCE_STATUSES = ["ACTIVE", "FORMER"] as const;

export const memberBalanceSchema = z.object({
  memberId: z.string(),
  displayName: z.string(),
  /** `FORMER`: ex miembro que sigue apareciendo porque su saldo no es cero. */
  status: openEnum(MEMBER_BALANCE_STATUSES),
  hasAccount: z.boolean(),
  /** Positivo: le deben. Negativo: debe. */
  balanceCents: z.number().int(),
  /** Pagos que ha declarado y siguen pendientes de confirmar. */
  pendingOutCents: z.number().int(),
  /** Pagos que le han declarado y siguen pendientes de confirmar. */
  pendingInCents: z.number().int(),
  /** Saldo corregido con los pagos pendientes: sobre él se calcula el plan. */
  projectedCents: z.number().int(),
});
export type MemberBalance = z.infer<typeof memberBalanceSchema>;

export const plannedPaymentSchema = z.object({ fromMemberId: z.string(), toMemberId: z.string(), amountCents: z.number().int() });
export type PlannedPaymentOutput = z.infer<typeof plannedPaymentSchema>;

export const balancesSchema = z.object({
  currency: z.string(),
  members: z.array(memberBalanceSchema),
  /** Plan «quién paga a quién» del hogar, igual para todos. */
  plan: z.array(plannedPaymentSchema),
  /** Subconjunto del plan en el que quien consulta es el deudor. */
  myDebts: z.array(plannedPaymentSchema),
});
export type Balances = z.infer<typeof balancesSchema>;

// ---------------------------------------------------------------------------------------
// Categorías (RF-GAS-44 a RF-GAS-46)

export const categorySchema = z.object({
  id: z.string(),
  key: z.string(),
  /** Las de sistema llegan ya traducidas al idioma de quien pide. */
  name: z.string(),
  emoji: z.string(),
  icon: z.string(),
  hex: z.string(),
  sortOrder: z.number().int(),
  isSystem: z.boolean(),
  /** `false` en las de sistema: solo se pueden duplicar. */
  editable: z.boolean(),
});
export type Category = z.infer<typeof categorySchema>;

export const categoryCreateInputSchema = z.object({
  name: z.string().max(200),
  emoji: z.string().max(64),
  icon: z.string().max(64),
  hex: z.string().max(16),
});
export type CategoryCreateInput = z.infer<typeof categoryCreateInputSchema>;

/** Solo el aspecto: la `key` es inmutable. */
export const categoryUpdateInputSchema = categoryCreateInputSchema.partial();
export type CategoryUpdateInput = z.infer<typeof categoryUpdateInputSchema>;

export const categoryReorderInputSchema = z.object({ ids: z.array(idSchema).max(500) });
export const categoryRemoveInputSchema = z.object({ reassignTo: idSchema.optional() });

export const categoryListSchema = z.object({ items: z.array(categorySchema), nextCursor: z.string().nullable() });

// ---------------------------------------------------------------------------------------
// Etiquetas (RF-GAS-47)

export const tagSchema = z.object({ id: z.string(), name: z.string(), color: z.string() });
export type Tag = z.infer<typeof tagSchema>;

export const tagCreateInputSchema = z.object({ name: z.string().max(200), color: z.string().max(16).optional() });
export type TagCreateInput = z.infer<typeof tagCreateInputSchema>;
export const tagUpdateInputSchema = tagCreateInputSchema.partial();
export type TagUpdateInput = z.infer<typeof tagUpdateInputSchema>;
export const tagListSchema = z.object({ items: z.array(tagSchema), nextCursor: z.string().nullable() });

// ---------------------------------------------------------------------------------------
// Perfiles de reparto y ajustes (RF-GAS-18, RF-GAS-20)

export const memberProfileSchema = z.object({
  memberId: z.string(),
  /** Entra en el reparto predeterminado de los gastos nuevos. */
  includeInDefaultSplit: z.boolean(),
  /** Peso por defecto en un reparto por pesos. */
  defaultShares: z.number().int(),
});
export type MemberProfile = z.infer<typeof memberProfileSchema>;

export const memberProfileSetInputSchema = z.object({
  includeInDefaultSplit: z.boolean().optional(),
  defaultShares: z.number().int().min(1).max(1000).optional(),
});
export type MemberProfileSetInput = z.infer<typeof memberProfileSetInputSchema>;

export const memberProfileListSchema = z.object({ items: z.array(memberProfileSchema), nextCursor: z.string().nullable() });

export const expensesSettingsOutputSchema = z.object({
  defaultSplitStrategy: openEnum(["EQUAL", "SHARES"]),
  settlementMethods: z.array(openEnum(EXPENSE_SETTLEMENT_METHODS)),
  costCategoryMap: z.record(z.string(), z.string()),
});
export type ExpensesSettingsOutput = z.infer<typeof expensesSettingsOutputSchema>;

export const expensesSettingsSetInputSchema = z.object({
  defaultSplitStrategy: z.enum(["EQUAL", "SHARES"]).optional(),
  /** @since 13 Métodos de pago que el hogar ofrece al saldar; al menos uno. */
  settlementMethods: z.array(z.enum(EXPENSE_SETTLEMENT_METHODS)).min(1).max(EXPENSE_SETTLEMENT_METHODS.length).optional(),
});
export type ExpensesSettingsSetInput = z.infer<typeof expensesSettingsSetInputSchema>;

// ---------------------------------------------------------------------------------------
// Eventos (apartado 9). Ningún payload lleva descripciones ni nombres.

export const expenseCreatedEventSchema = z.object({ expenseId: z.string(), amountCents: z.number().int(), paidByMemberId: z.string() });
export const expenseUpdatedEventSchema = z.object({ expenseId: z.string() });
export const expenseDeletedEventSchema = z.object({ expenseId: z.string(), amountCents: z.number().int() });
export const categoryDeletedEventSchema = z.object({ categoryId: z.string(), reassignedToId: z.string() });
export const settlementRequestedEventSchema = z.object({ settlementId: z.string(), fromMemberId: z.string(), toMemberId: z.string(), amountCents: z.number().int() });
/** Editada, confirmada, rechazada, cancelada o anulada: lo que cambió va en `changes` de la actividad. */
export const settlementEventSchema = z.object({ settlementId: z.string() });

// ---------------------------------------------------------------------------------------
// Parámetros de búsqueda de la URL del listado (apartado 6: los filtros viven en la URL)

const searchText = z.string().trim().min(1).max(200).optional().catch(undefined);
const searchDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().catch(undefined);

/** Filtros del inicio de Gastos tal como van en la URL. Un valor que no se entiende se ignora. */
export const expenseSearchSchema = z.object({
  q: searchText,
  category: searchText,
  tag: searchText,
  payer: searchText,
  from: searchDate,
  to: searchDate,
});
export type ExpenseSearch = z.infer<typeof expenseSearchSchema>;
