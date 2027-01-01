// Esquemas zod de entrada y salida del módulo (docs/spec/02-gastos.md, apartados 4 y 5).
// Importes en céntimos enteros y fechas civiles "YYYY-MM-DD" en toda la API.
import { z } from "zod";
import { openEnum } from "@fogarr/core/lib/open-enum";
import { CSV_MAX_ROWS, IMPORT_MAX_ROWS } from "./bank-csv";
import { BUDGET_STATUSES } from "./budgets";
import { MAX_GUARDIANS } from "./guardians";
import { PURCHASE_FIELDS, type PurchaseField } from "./purchase";
import { EXPENSE_RECURRING_FAILURES, EXPENSE_RECURRING_STATUSES, EXPENSE_RECURRING_UNITS, MAX_RECURRENCE_EVERY } from "./recurring";

/** Estrategias de reparto (docs/spec/02-gastos.md, apartado 4.1). */
export const EXPENSE_SPLIT_STRATEGIES = ["EQUAL", "CUSTOM", "EXCLUSIVE", "ITEMIZED", "PERCENT", "SHARES"] as const;
export type ExpenseSplitStrategy = (typeof EXPENSE_SPLIT_STRATEGIES)[number];

/** Estrategias que se calculan solo con los participantes y sus valores (`computeSplit`). */
export const SUPPORTED_SPLIT_STRATEGIES = ["EQUAL", "CUSTOM", "PERCENT", "SHARES", "EXCLUSIVE"] as const;
export type SupportedSplitStrategy = (typeof SUPPORTED_SPLIT_STRATEGIES)[number];

/**
 * Estrategias que la API admite como entrada: las anteriores y, desde la revisión 14,
 * `ITEMIZED` (reparto por líneas de ticket, RF-GAS-26), que además necesita el desglose.
 */
export const INPUT_SPLIT_STRATEGIES = [...SUPPORTED_SPLIT_STRATEGIES, "ITEMIZED"] as const;
export type InputSplitStrategy = (typeof INPUT_SPLIT_STRATEGIES)[number];

export const EXPENSE_RECEIPT_SCAN_STATUSES = ["SUCCEEDED", "PARTIAL", "EMPTY", "FAILED"] as const;
export type ExpenseReceiptScanStatus = (typeof EXPENSE_RECEIPT_SCAN_STATUSES)[number];
export const EXPENSE_RECEIPT_SCAN_FAILURES = ["PROVIDER_ERROR", "TIMEOUT", "INVALID_RESPONSE"] as const;
export type ExpenseReceiptScanFailure = (typeof EXPENSE_RECEIPT_SCAN_FAILURES)[number];
export const OCR_PROVIDER_IDS = ["gemini", "openrouter", "openai-compatible"] as const;
export type OcrProviderId = (typeof OCR_PROVIDER_IDS)[number];

export const EXPENSE_SETTLEMENT_METHODS = ["CASH", "BIZUM", "TRANSFER", "OTHER"] as const;
/** Por qué existe un pago: lo registró alguien, o lo propuso fogarr al cerrar para liquidar. */
export const EXPENSE_SETTLEMENT_ORIGINS = ["DECLARED", "CLOSING"] as const;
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
  /**
   * @since 51 `CLOSING`: nadie lo ha declarado; lo propuso fogarr al pasar el hogar a «Saldando cuentas»
   * (RF-GAS-42). `DECLARED`, o sin valor: lo registró una persona.
   */
  origin: openEnum(EXPENSE_SETTLEMENT_ORIGINS).optional(),
  /** @since 62 Gasto que se paga con él (RF-GAS-79), o nulo. Solo informa: el saldo no depende de este enlace. */
  expense: z.object({ id: z.string(), description: z.string() }).nullable().optional(),
});
export type Settlement = z.infer<typeof settlementSchema>;

/**
 * Declarar un pago (RF-GAS-37, RF-GAS-41). `fromMemberId` por defecto es quien llama. La
 * forma se valida aquí; el contenido, en el servicio, con un código por causa.
 */
export const settlementCreateInputSchema = z.object({
  /**
   * @since 21 cuid2 generado por el cliente al abrir el formulario (RF-GAS-37 CA6): reenviar
   * la misma alta devuelve la liquidación que ya existe; con otro contenido, 409 `CONFLICT`.
   */
  id: idSchema.optional(),
  fromMemberId: idSchema.optional(),
  toMemberId: idSchema,
  amountCents: z.number(),
  date: z.string().max(32).optional(),
  method: z.string().max(32).optional(),
  note: z.string().max(5000).nullable().optional(),
  /** @since 62 Gasto que se paga: cobra quien lo pagó y paga alguien que responde de una parte (422 `SETTLEMENT_EXPENSE_INVALID`). */
  expenseId: idSchema.optional(),
});
export type SettlementCreateInput = z.infer<typeof settlementCreateInputSchema>;

/**
 * Versión que el cliente vio (el `updatedAt` cargado). Si la liquidación ha cambiado desde
 * entonces, 409 `SETTLEMENT_CONFLICT` (RF-GAS-38 CA5, RF-GAS-39 CA4).
 */
const expectedUpdatedAtSchema = z.string().max(64).optional();

/** Editar una pendiente (RF-GAS-39): importe, fecha, método y nota. */
export const settlementUpdateInputSchema = settlementCreateInputSchema.omit({ id: true, fromMemberId: true, toMemberId: true, expenseId: true }).partial().extend({
  /** @since 21 */
  expectedUpdatedAt: expectedUpdatedAtSchema,
});
export type SettlementUpdateInput = z.infer<typeof settlementUpdateInputSchema>;

/** Confirmar una pendiente (RF-GAS-38). */
export const settlementConfirmInputSchema = z.object({
  /** @since 21 */
  expectedUpdatedAt: expectedUpdatedAtSchema,
});
export type SettlementConfirmInput = z.infer<typeof settlementConfirmInputSchema>;

export const settlementRejectInputSchema = z.object({
  reason: z.string().max(5000).nullable().optional(),
  /** @since 21 */
  expectedUpdatedAt: expectedUpdatedAtSchema,
});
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

// ---------------------------------------------------------------------------------------
// Ticket y OCR (RF-GAS-21 a RF-GAS-33)

/** Una línea del desglose tal como la devuelve la API: céntimos con signo y sus asignados. */
export const receiptLineSchema = z.object({
  id: z.string(),
  /** Orden en el ticket, desde 0. */
  position: z.number().int(),
  description: z.string(),
  /** Texto decimal con punto («1», «0.345»): no interviene en los cálculos de dinero. */
  quantity: z.string(),
  unitPriceCents: z.number().int(),
  /** Con signo: los descuentos son líneas negativas. */
  totalCents: z.number().int(),
  /** Miembros a los que está asignada; vacío = común a todos los participantes. */
  assigneeMemberIds: z.array(z.string()),
});
export type ReceiptLineOutput = z.infer<typeof receiptLineSchema>;

export const receiptLineListSchema = z.object({ items: z.array(receiptLineSchema) });

/**
 * Una línea enviada por el cliente. La forma se valida aquí; el contenido (cantidad,
 * importes, asignados), en el dominio, que responde 422 `RECEIPT_LINES_INVALID` o
 * `RECEIPT_ASSIGNEE_INVALID`. Las líneas no llevan identificador de cliente.
 */
export const receiptLineInputSchema = z.object({
  description: z.string().max(1000),
  quantity: z.string().max(32).optional(),
  unitPriceCents: z.number(),
  totalCents: z.number(),
  assigneeMemberIds: z.array(idSchema).max(100).optional(),
});

/**
 * Ticket de un gasto (apartado 5.2). `attachmentId`: la imagen ya subida con la ruta de
 * adjuntos del núcleo (`null` la quita). `scanId`: el escaneo del que salen las líneas.
 * `lines` sustituye el desglose entero (`[]` lo elimina). Lo que no se envía no se toca.
 */
export const receiptInputSchema = z.object({
  attachmentId: idSchema.nullable().optional(),
  scanId: idSchema.nullable().optional(),
  lines: z.array(receiptLineInputSchema).max(1000).optional(),
});
export type ReceiptInput = z.infer<typeof receiptInputSchema>;

/** Con qué se leyó el ticket de un gasto (RF-GAS-30 CA1): solo lo ven los administradores. */
export const receiptScanInfoSchema = z.object({
  id: z.string(),
  status: openEnum(EXPENSE_RECEIPT_SCAN_STATUSES),
  provider: z.string().nullable(),
  model: z.string().nullable(),
});

/** Una línea leída por el OCR, ya en céntimos. */
export const scannedLineSchema = z.object({
  description: z.string(),
  quantity: z.string(),
  unitPriceCents: z.number().int(),
  totalCents: z.number().int(),
});

/**
 * Resultado de leer un ticket (apartado 5.4). Se devuelve también si la lectura falla
 * (`status: "FAILED"` y `failureCode`). Lo leído es una PROPUESTA: no crea ni cambia ningún
 * gasto hasta que el usuario la revisa y guarda.
 */
export const receiptScanSchema = z.object({
  id: z.string(),
  attachmentId: z.string(),
  status: openEnum(EXPENSE_RECEIPT_SCAN_STATUSES),
  failureCode: openEnum(EXPENSE_RECEIPT_SCAN_FAILURES).nullable(),
  /** Proveedor y modelo que produjeron el resultado; nulos si todos fallaron. */
  provider: z.string().nullable(),
  model: z.string().nullable(),
  store: z.string().nullable(),
  /** Fecha civil leída del ticket. */
  date: z.string().nullable(),
  /** Categoría sugerida, solo si pertenece al conjunto efectivo del hogar. */
  suggestedCategoryId: z.string().nullable(),
  lines: z.array(scannedLineSchema),
  /** Total que dice el ticket. */
  totalCents: z.number().int(),
  linesTotalCents: z.number().int(),
  /** `totalCents − linesTotalCents`. */
  mismatchCents: z.number().int(),
  createdAt: z.string(),
});
export type ReceiptScan = z.infer<typeof receiptScanSchema>;

/** Leer un ticket ya subido como adjunto. `id`: cuid2 generado por el cliente (ruta `offline`). */
export const receiptScanInputSchema = z.object({
  id: idSchema.optional(),
  attachmentId: idSchema,
});
export type ReceiptScanInput = z.infer<typeof receiptScanInputSchema>;

/**
 * Vincular la imagen del ticket a un gasto ya creado (`expenses.expenses.setReceipt`, revisión
 * 19; RF-GAS-75 CA2). Compara y sustituye: `replacesAttachmentId` es el ticket que el cliente
 * creía que tenía el gasto (`null`: ninguno). Si ya es `attachmentId`, no cambia nada (se puede
 * repetir); si es otro distinto del esperado, 409 `RECEIPT_CONFLICT`.
 */
export const receiptSetInputSchema = z.object({
  attachmentId: idSchema,
  replacesAttachmentId: idSchema.nullable(),
  /**
   * @since 20 La foto no se ha leído y llegó por la cola sin conexión (o tras esperar en ella): si la instancia lee tickets, el
   * servidor la lee en segundo plano y avisa a quien la hizo para revisarla (RF-GAS-75 CA2). Se
   * ignora si el ticket ya era este adjunto o si ese adjunto ya tiene una lectura.
   */
  scanInBackground: z.boolean().optional(),
});
export type ReceiptSetInput = z.infer<typeof receiptSetInputSchema>;

/** Estado del OCR de la instancia, sin secretos (RF-GAS-31). */
export const ocrStatusSchema = z.object({
  enabled: z.boolean(),
  /** Proveedores configurados, en el orden en que se prueban. */
  providers: z.array(openEnum(OCR_PROVIDER_IDS)),
});
export type OcrStatus = z.infer<typeof ocrStatusSchema>;

/** Parte de un reparto: una fila por participante. */
export const expenseSplitSchema = z.object({
  memberId: z.string(),
  amountCents: z.number().int().min(0),
  /**
   * @since 12 Valor introducido: puntos básicos (`PERCENT`), peso (`SHARES`) o, desde la revisión 24,
   * céntimos tecleados (`CUSTOM`: base de su reescalado, RF-GAS-17; puede diferir de `amountCents`
   * tras un recálculo y es nulo en los gastos guardados antes); nulo en el resto.
   */
  inputValue: z.number().int().nullable(),
  /**
   * @since 51 Quién responde de esta parte en los saldos, si no es el propio miembro (RF-GAS-19): los
   * tutores que tenía al registrarse el gasto y lo que se cargó a cada uno. Solo si los tenía.
   */
  chargedTo: z.array(z.object({ memberId: z.string(), amountCents: z.number().int().min(0) })).optional(),
});
export type ExpenseSplit = z.infer<typeof expenseSplitSchema>;

export const expenseTagSchema = z.object({ id: z.string(), name: z.string(), color: z.string() });
export type ExpenseTag = z.infer<typeof expenseTagSchema>;

/**
 * Regla de recurrencia de un gasto (RF-GAS-51): semanal, mensual o anual, cada `every`
 * periodos (1 si se omite). El ancla es la fecha del gasto.
 */
export const recurrenceInputSchema = z.object({
  unit: z.enum(EXPENSE_RECURRING_UNITS),
  every: z.number().int().min(1).max(MAX_RECURRENCE_EVERY).optional(),
});
export type RecurrenceInput = z.infer<typeof recurrenceInputSchema>;

/** La serie de un gasto, resumida, tal como va en su detalle. */
export const expenseRecurrenceSchema = z.object({
  seriesId: z.string(),
  unit: openEnum(EXPENSE_RECURRING_UNITS),
  every: z.number().int(),
  status: openEnum(EXPENSE_RECURRING_STATUSES),
  /** Próxima fecha programada de la serie. */
  nextRunDate: z.string(),
  /** Como en la serie. @since 55 */
  awaitsImport: z.boolean().optional(),
});

/**
 * Lectura del ticket hecha por el servidor en segundo plano, pendiente de revisar (revisión 20).
 * Se abre con `receipts.getScan` (no vuelve a llamar al proveedor) y se cierra al guardar el
 * gasto con ella (`receipt.scanId`) o con `receipts.dismissReview`.
 */
export const pendingReceiptReviewSchema = z.object({
  scanId: z.string(),
  status: openEnum(EXPENSE_RECEIPT_SCAN_STATUSES),
  createdAt: z.string(),
});
export type PendingReceiptReview = z.infer<typeof pendingReceiptReviewSchema>;

export const expenseOriginSchema = z.object({
  moduleId: z.string(),
  entityType: z.string(),
  entityId: z.string(),
  title: z.string().optional(),
  subtitle: z.string().optional(),
  icon: z.string().optional(),
  href: z.string().optional(),
});
export type ExpenseOrigin = z.infer<typeof expenseOriginSchema>;

/**
 * A qué está imputado un gasto (RF-NUC-174). Todo menos el módulo falta si quien mira no puede ver
 * la entidad: ni su nombre ni su identificador.
 */
export const expenseAllocationSchema = expenseOriginSchema.partial({ entityType: true, entityId: true });
export type ExpenseAllocation = z.infer<typeof expenseAllocationSchema>;

const eachPurchaseField = <T extends z.ZodType>(schema: T) => Object.fromEntries(PURCHASE_FIELDS.map((field) => [field, schema])) as Record<PurchaseField, T>;

/** Datos de la compra: comercio, dirección, NIF, número de ticket y hora local `HH:MM` (RF-GAS-01 CA8). */
export const purchaseSchema = z.object(eachPurchaseField(z.string().nullable()));
/** En la entrada, lo que no se envía no se toca y `null` lo quita. El contenido lo valida el servicio (`INVALID_PURCHASE`). */
export const purchaseInputSchema = z.object(eachPurchaseField(z.string().max(1000).nullable().optional()));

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
  /** @since 14 Adjunto con la imagen del ticket (ruta de contenido de adjuntos del núcleo), o nulo. */
  receiptAttachmentId: z.string().nullable().optional(),
  /** @since 14 Número de líneas del desglose. */
  receiptLineCount: z.number().int().optional(),
  /** @since 14 Desglose, por posición. Solo al leer UN gasto (detalle, alta y edición); no en el listado. */
  receiptLines: z.array(receiptLineSchema).optional(),
  /** @since 14 Con qué se leyó el ticket; solo en el detalle y solo para `ADMIN` o superior. */
  receiptScan: receiptScanInfoSchema.nullable().optional(),
  /** @since 15 Serie recurrente de la que es ocurrencia (también el gasto del que nació), o nulo. */
  seriesId: z.string().nullable().optional(),
  /** @since 15 Fecha programada de la ocurrencia; no cambia aunque se edite la fecha del gasto. */
  occurrenceDate: z.string().nullable().optional(),
  /** @since 15 Su serie, resumida. Solo al leer UN gasto y solo con `expenses.recurring.read`. */
  recurrence: expenseRecurrenceSchema.nullable().optional(),
  /**
   * @since 20 Lectura del ticket hecha en segundo plano y aún sin revisar («Ticket leído:
   * revisar», RF-GAS-75 CA2). Solo al leer UN gasto, solo para quien hizo la foto y solo
   * mientras ese ticket siga siendo el del gasto.
   */
  pendingReceiptReview: pendingReceiptReviewSchema.nullable().optional(),
  /**
   * @since 22 `true` si una liquidación CONFIRMED en la que paga o cobra alguien de este gasto
   * (quien pagó o quien tiene parte) es posterior a él, por alta o por fecha: editarlo o
   * borrarlo cambiará un saldo ya liquidado (RF-GAS-04 CA6, RF-GAS-05 CA5). Solo avisa; no
   * impide nada. Solo al leer UN gasto y solo con `expenses.settlement.read`.
   */
  affectsSettledBalance: z.boolean().optional(),
  /**
   * @since 29 De qué entidad de otro módulo procede (RF-GAS-57); nulo si se registró en
   * Gastos. `title`, `icon` y `href` (ruta completa) solo si quien mira puede ver esa entidad.
   */
  origin: expenseOriginSchema.nullable().optional(),
  /** @since 38 A qué entidad de otro módulo se ha imputado desde Gastos (RF-NUC-174), o nulo. Nunca a la vez que `origin`. */
  allocation: expenseAllocationSchema.nullable().optional(),
  /**
   * @since 41 Cuántos documentos del archivador tiene: se borran con él (RF-GAS-05 CA7). Cuenta
   * también los que quien mira no puede leer. Solo al leer UN gasto.
   */
  documentCount: z.number().int().min(0).optional(),
  /** @since 60 Datos del comercio y del ticket, o nulo si no hay ninguno (RF-GAS-01 CA8). */
  purchase: purchaseSchema.nullable().optional(),
  /**
   * @since 60 Otro gasto del hogar con el mismo NIF, número de ticket, fecha e importe (RF-GAS-01 CA9), o
   * nulo. Solo avisa. Solo al leer UN gasto y en la respuesta del alta y de la edición.
   */
  possibleDuplicateId: z.string().nullable().optional(),
  /**
   * @since 62 Cuánto ha pagado cada uno de su parte con pagos enlazados (RF-GAS-79). Sale quien responde de una parte y
   * no pagó el gasto. Un pago sin enlazar no aparece aquí, así que 0 no significa que deba dinero. Solo al leer UN
   * gasto y solo con `expenses.settlement.read`.
   */
  payments: z.array(z.object({ memberId: z.string(), shareCents: z.number().int(), paidCents: z.number().int(), pendingCents: z.number().int() })).optional(),
});
export type Expense = z.infer<typeof expenseSchema>;

/**
 * Reparto enviado por el cliente: SIEMPRE la estrategia, no solo importes (RF-GAS-04).
 * `value`: céntimos (`CUSTOM`), puntos básicos (`PERCENT`) o peso (`SHARES`); sin valor en
 * `EQUAL`, `ITEMIZED` y `EXCLUSIVE` (un único participante = beneficiario). Los límites de
 * cada valor los comprueba el dominio, que responde con el código propio de cada fallo.
 * `ITEMIZED` (desde la revisión 14) reparte por las líneas del ticket (`receipt.lines`).
 */
export const splitInputSchema = z.object({
  strategy: z.enum(INPUT_SPLIT_STRATEGIES),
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
  /** @since 14 Imagen del ticket, escaneo de origen y desglose. */
  receipt: receiptInputSchema.optional(),
  /**
   * @since 15 Crea una serie recurrente con este gasto como primera ocurrencia (RF-GAS-51).
   * Exige además `expenses.recurring.manage`. Sin `split`, cada ocurrencia se reparte entre
   * los participantes por defecto vigentes ese día.
   */
  recurrence: recurrenceInputSchema.optional(),
  /** @since 60 Datos del comercio y del ticket (RF-GAS-01 CA8). */
  purchase: purchaseInputSchema.nullable().optional(),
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
    /**
     * @since 15 `null` termina la serie del gasto (las ocurrencias ya creadas se conservan);
     * una regla convierte en recurrente un gasto que no lo es, con él como primera ocurrencia.
     */
    recurrence: recurrenceInputSchema.nullable().optional(),
  });
export type ExpenseUpdateInput = z.infer<typeof expenseUpdateInputSchema>;

/**
 * Pasar un gasto del hogar personal a uno compartido (RF-GAS-08). `split`, `paidByMemberId` y `categoryId`
 * son del hogar de DESTINO; sin ellos, su reparto predeterminado, quien llama y la categoría con la misma clave.
 */
export const expenseShareInputSchema = z.object({
  targetHouseholdId: idSchema,
  split: splitInputSchema.optional(),
  paidByMemberId: idSchema.optional(),
  categoryId: idSchema.optional(),
  /** Versión que vio quien lo pasa: si el gasto ha cambiado, 409 `EXPENSE_CONFLICT`. */
  expectedUpdatedAt: z.string().max(64).optional(),
});
export type ExpenseShareInput = z.infer<typeof expenseShareInputSchema>;

export const expenseShareOutputSchema = z.object({
  /** Hogar al que ha pasado. */
  householdId: z.string(),
  /** El gasto en ese hogar, con otro identificador. */
  expense: expenseSchema,
  /** Etiquetas que no existen allí y se han quedado sin poner. */
  discardedTags: z.array(z.string()),
});
export type ExpenseShareOutput = z.infer<typeof expenseShareOutputSchema>;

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
  /** @since 14 `true`: solo gastos con ticket (imagen o desglose); `false`: solo los que no tienen. */
  hasReceipt: z.enum(["true", "false"]).optional(),
  /** @since 16 Módulo del que procede el gasto (costes de otros módulos, RF-GAS-07). */
  originModule: z.string().min(1).max(64).optional(),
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
  /** @since 51 Tutores actuales de un miembro sin cuenta (RF-GAS-19), en orden canónico. Solo si tiene. */
  guardianMemberIds: z.array(z.string()).optional(),
  /**
   * @since 51 Por quién responde este miembro como tutor, ya incluido en `balanceCents`. Solo si hay algo.
   * `amountCents`: partes que se le han cargado en TODOS los gastos (no es lo que queda por pagar).
   * `carriedCents`: lo que ese miembro ya debía y asumió este tutor. También es un total, no lo pendiente.
   */
  assumed: z.array(z.object({ memberId: z.string(), amountCents: z.number().int().min(0), carriedCents: z.number().int().min(0) })).optional(),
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
// Presupuestos (RF-GAS-48, RF-GAS-49)

/** Regla de presupuesto de una categoría: vigente en los meses de `[validFrom, validTo)`. */
export const budgetSchema = z.object({
  id: z.string(),
  categoryId: z.string(),
  /** Límite mensual, en céntimos. */
  amountCents: z.number().int(),
  /** Día 1 del primer mes de vigencia. */
  validFrom: z.string(),
  /** Día 1 del primer mes sin vigencia; nulo = indefinida. */
  validTo: z.string().nullable(),
});
export type Budget = z.infer<typeof budgetSchema>;

/** Un presupuesto en un mes: lo gastado, el porcentaje (truncado; puede pasar de 100) y el semáforo. */
export const budgetItemSchema = z.object({
  budget: budgetSchema,
  /** Suma del importe total de los gastos de esa categoría con fecha en el mes. */
  spentCents: z.number().int(),
  percentage: z.number().int(),
  /** `OVER`: más del 100 %. `WARNING`: del 80 % al 100 %. `OK`: el resto. */
  status: openEnum(BUDGET_STATUSES),
  /** @since 52 La parte de cada miembro en `spentCents`, en orden canónico; sin quien no tiene parte (RF-GAS-50 CA1). */
  members: z.array(z.object({ memberId: z.string(), shareCents: z.number().int() })).optional(),
});
export type BudgetItem = z.infer<typeof budgetItemSchema>;

/** `month`: "YYYY-MM"; sin él, el mes en curso en la zona del hogar. */
export const budgetListInputSchema = z.object({ month: z.string().max(16).optional() });
export type BudgetListInput = z.infer<typeof budgetListInputSchema>;

export const budgetListSchema = z.object({
  /** Categorías con presupuesto vigente en el mes, en el orden de las categorías. */
  items: z.array(budgetItemSchema),
  nextCursor: z.string().nullable(),
  /** El mes consultado. */
  month: z.string(),
  /** El mes en curso en la zona del hogar: desde él (incluido) se pueden fijar presupuestos. */
  currentMonth: z.string(),
  /** «Sin presupuesto»: el resto de categorías del hogar, con lo gastado en el mes. */
  unbudgeted: z.array(z.object({ categoryId: z.string(), spentCents: z.number().int() })),
});
export type BudgetList = z.infer<typeof budgetListSchema>;

/** `fromMonth`: "YYYY-MM" desde el que vale; por defecto, el mes en curso. No admite meses pasados. */
export const budgetSetInputSchema = z.object({ amountCents: z.number(), fromMonth: z.string().max(16).optional() });
export type BudgetSetInput = z.infer<typeof budgetSetInputSchema>;

// ---------------------------------------------------------------------------------------
// Gastos recurrentes (RF-GAS-51)

/** Serie de un gasto recurrente: el contenido de cada ocurrencia y su regla. */
export const recurringSeriesSchema = z.object({
  id: z.string(),
  description: z.string(),
  amountCents: z.number().int(),
  /** Moneda del hogar: la que llevará cada ocurrencia. */
  currency: z.string(),
  categoryId: z.string(),
  paidByMemberId: z.string(),
  splitStrategy: openEnum(EXPENSE_SPLIT_STRATEGIES),
  /** `true`: cada ocurrencia se reparte entre los participantes por defecto vigentes ese día. */
  allParticipants: z.boolean(),
  /** Parte de cada participante en cada ocurrencia; vacío con `allParticipants`. */
  splits: z.array(z.object({ memberId: z.string(), amountCents: z.number().int().nullable(), inputValue: z.number().int().nullable() })),
  notes: z.string().nullable(),
  tagIds: z.array(z.string()),
  unit: openEnum(EXPENSE_RECURRING_UNITS),
  every: z.number().int(),
  /** Día del mes de anclaje (1–31) en las mensuales y anuales. */
  anchorDay: z.number().int().nullable(),
  /** Ancla: de ella se calculan las fechas. Es la de la primera ocurrencia mientras no cambie cada cuánto se repite. */
  startDate: z.string(),
  /** Fecha de la primera ocurrencia. @since 52 */
  firstDate: z.string().optional(),
  endDate: z.string().nullable(),
  /** Próxima fecha programada. */
  nextRunDate: z.string(),
  status: openEnum(EXPENSE_RECURRING_STATUSES),
  /** `true`: sus gastos los crea killbill hasta el cambio definitivo y llegan con cada importación (RF-GAS-59). @since 55 */
  awaitsImport: z.boolean().optional(),
  /** Por qué no pudo crearse la ocurrencia pendiente; nulo si no hay ninguna atascada. */
  failureCode: openEnum(EXPENSE_RECURRING_FAILURES).nullable(),
  failedAt: z.string().nullable(),
  createdByMemberId: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type RecurringSeries = z.infer<typeof recurringSeriesSchema>;

export const recurringSeriesListSchema = z.object({ items: z.array(recurringSeriesSchema), nextCursor: z.string().nullable() });

/**
 * «Terminar y crear otra igual» (RF-GAS-51 CA12): el contenido y la regla de la serie nueva.
 * Sin `split`, cada ocurrencia se reparte entre los participantes por defecto vigentes ese día
 * (como un alta recurrente sin reparto, CA6). Sin `startDate`, la nueva empieza en la próxima
 * fecha pendiente de la que termina; si se envía, no puede ser anterior.
 */
export const recurringRecreateInputSchema = z.object({
  description: z.string().max(1000),
  amountCents: z.number(),
  categoryId: idSchema.optional(),
  paidByMemberId: idSchema.optional(),
  notes: z.string().max(10_000).nullable().optional(),
  tagIds: z.array(idSchema).max(50).optional(),
  split: splitInputSchema.optional(),
  unit: z.enum(EXPENSE_RECURRING_UNITS),
  every: z.number().int().min(1).max(MAX_RECURRENCE_EVERY).optional(),
  startDate: z.string().max(32).optional(),
});
export type RecurringRecreateInput = z.infer<typeof recurringRecreateInputSchema>;

/** La serie que termina y la que la sustituye. */
export const recurringRecreateOutputSchema = z.object({ ended: recurringSeriesSchema, created: recurringSeriesSchema });
export type RecurringRecreateOutput = z.infer<typeof recurringRecreateOutputSchema>;

/**
 * Editar una serie (RF-GAS-52): su contenido y su regla COMPLETOS, para lo que aún no ha creado. Lo que se
 * omita queda como en un alta: sin `split`, se reparte entre los participantes por defecto; sin `endDate`, no acaba.
 */
export const recurringUpdateInputSchema = recurringRecreateInputSchema.omit({ startDate: true }).extend({
  endDate: z.string().max(32).nullable().optional(),
  /** `updatedAt` de la serie que se cargó: si ha cambiado, 409 `SERIES_CONFLICT`. */
  expectedUpdatedAt: z.string().max(64),
});
export type RecurringUpdateInput = z.infer<typeof recurringUpdateInputSchema>;

// ---------------------------------------------------------------------------------------
// Perfiles de reparto y ajustes (RF-GAS-18, RF-GAS-20)

export const memberProfileSchema = z.object({
  memberId: z.string(),
  /** Entra en el reparto predeterminado de los gastos nuevos. */
  includeInDefaultSplit: z.boolean(),
  /** Peso por defecto en un reparto por pesos. */
  defaultShares: z.number().int(),
  /** @since 51 Tutores que responden de su parte en los gastos nuevos (RF-GAS-19); vacío si no tiene. */
  guardianMemberIds: z.array(z.string()).optional(),
});
export type MemberProfile = z.infer<typeof memberProfileSchema>;

export const memberProfileSetInputSchema = z.object({
  includeInDefaultSplit: z.boolean().optional(),
  defaultShares: z.number().int().min(1).max(1000).optional(),
});

/** Tutores de un miembro sin cuenta (RF-GAS-19): la lista completa; vacía, los quita. */
export const memberGuardiansSetInputSchema = z.object({ guardianMemberIds: z.array(idSchema).max(MAX_GUARDIANS) });
export type MemberGuardiansSetInput = z.infer<typeof memberGuardiansSetInputSchema>;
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
// Importación de CSV bancario (RF-GAS-53)

/** Una fila ya normalizada por el cliente. La forma se valida aquí; el contenido, en el servicio. */
export const importRowSchema = z.object({
  /** Fecha civil `YYYY-MM-DD`. */
  date: z.string().max(32),
  /** Céntimos enteros, mayor que cero. */
  amountCents: z.number(),
  description: z.string().max(1000),
  /** Sin ella, `defaultCategoryId`. */
  categoryId: idSchema.optional(),
  /**
   * @since 25 Volver a crear el gasto aunque se importara antes y se borrara (lápida `DELETED`,
   * RF-GAS-53 CA2). Sin él, esa fila se salta como ya importada. No vale para una fila cuyo
   * gasto existe en el hogar o se pasó a otro (`IMPORTED` en la vista previa).
   */
  includeDeleted: z.boolean().optional(),
});
export type ImportRow = z.infer<typeof importRowSchema>;

/** El tope real (2000 filas) lo aplica el servicio con su código; este solo acota el cuerpo. */
export const importCreateInputSchema = z.object({
  rows: z.array(importRowSchema).max(IMPORT_MAX_ROWS * 2),
  /** Categoría de las filas que no traen la suya; sin ella, `other`. */
  defaultCategoryId: idSchema.optional(),
});
export type ImportCreateInput = z.infer<typeof importCreateInputSchema>;

/**
 * `created`: gastos nuevos; `skipped`: filas que ya estaban importadas (misma huella), también
 * las borradas antes que no llegaron con `includeDeleted`. `reincluded` (@since 25): de los
 * creados, los que se habían importado y borrado antes (su lápida desaparece).
 */
export const importResultSchema = z.object({ created: z.number().int(), skipped: z.number().int(), reincluded: z.number().int() });
export type ImportResult = z.infer<typeof importResultSchema>;

/**
 * Estado de una fila en la vista previa (RF-GAS-53 CA2):
 *  - `NEW`: se creará.
 *  - `IMPORTED`: ya está importada (un gasto del hogar con su huella, o una lápida `MOVED` de un
 *    gasto que se pasó a otro hogar); se saltará siempre.
 *  - `DELETED`: se importó y se borró después (lápida `DELETED`); se saltará salvo que la fila
 *    llegue con `includeDeleted`.
 *  - `INVALID`: el servidor la rechazaría (CA1/CA8); importarla abortaría el lote.
 */
export const IMPORT_ROW_STATUSES = ["NEW", "IMPORTED", "DELETED", "INVALID"] as const;
export type ImportRowStatus = (typeof IMPORT_ROW_STATUSES)[number];

/** @since 25 Las filas que se van a importar, tal como se enviarían a `imports.create`. */
export const importPreviewInputSchema = z.object({
  rows: z.array(importRowSchema.pick({ date: true, amountCents: true, description: true })).max(CSV_MAX_ROWS),
});
export type ImportPreviewInput = z.infer<typeof importPreviewInputSchema>;

/** @since 25 Un estado por fila, en el mismo orden que la entrada. Sin contenido de las filas. */
export const importPreviewResultSchema = z.object({ rows: z.array(z.object({ status: openEnum(IMPORT_ROW_STATUSES) })) });
export type ImportPreviewResult = z.infer<typeof importPreviewResultSchema>;

// ---------------------------------------------------------------------------------------
// Exportación CSV (RF-GAS-54)

export const exportCsvInputSchema = z.object({
  /** Fecha civil inicial, incluida. */
  from: z.string().max(32).optional(),
  /** Fecha civil final, incluida. */
  to: z.string().max(32).optional(),
  /** `true`: añade los pagos confirmados entre miembros y la columna `tipo`. */
  includeSettlements: z.enum(["true", "false"]).optional(),
  /** `true`: antepone la marca BOM, para que Excel lo abra como UTF-8. */
  bom: z.enum(["true", "false"]).optional(),
});
export type ExportCsvInput = z.infer<typeof exportCsvInputSchema>;

/** Tipo del fichero exportado: siempre UTF-8. */
export const EXPORT_CSV_MIME = "text/csv;charset=utf-8";

/** El fichero, siempre como descarga y sin caché. */
export const exportCsvOutputSchema = z.object({
  headers: z.object({
    "content-disposition": z.string(),
    "cache-control": z.literal("no-store"),
    "x-content-type-options": z.literal("nosniff"),
  }),
  body: z.file().mime([EXPORT_CSV_MIME]),
});

// ---------------------------------------------------------------------------------------
// Analítica (RF-GAS-55) y «Resumen del mes» (RF-GAS-56)

export const analyticsSummaryInputSchema = z.object({
  /** Primer mes `YYYY-MM`. Sin fechas: los seis meses que acaban en el mes en curso. */
  from: z.string().max(16).optional(),
  /** Último mes `YYYY-MM`, incluido. */
  to: z.string().max(16).optional(),
  /** Miembro del que se calcula «mi parte» y el saldo; por defecto, quien consulta. */
  memberId: idSchema.optional(),
});
export type AnalyticsSummaryInput = z.infer<typeof analyticsSummaryInputSchema>;

const monthTotalsSchema = z.object({ month: z.string(), totalCents: z.number().int(), shareCents: z.number().int(), count: z.number().int() });

export const analyticsSummarySchema = z.object({
  currency: z.string(),
  from: z.string(),
  to: z.string(),
  /** Mes en curso en la zona horaria del hogar. */
  currentMonth: z.string(),
  memberId: z.string(),
  /** Un elemento por mes del rango, también sin gastos. */
  months: z.array(monthTotalsSchema),
  /** Categorías con gasto en el rango, de mayor a menor. */
  categories: z.array(z.object({ categoryId: z.string(), totalCents: z.number().int(), shareCents: z.number().int(), count: z.number().int() })),
  totalCents: z.number().int(),
  shareCents: z.number().int(),
  count: z.number().int(),
  /** Media mensual del rango: total entre número de meses. */
  monthlyAverageCents: z.number().int(),
  /** El último mes del rango, con su categoría principal y el total del mes anterior. */
  month: monthTotalsSchema.extend({ topCategoryId: z.string().nullable(), previousTotalCents: z.number().int() }),
  /** Saldo del miembro al cierre de cada mes. Vacío en el hogar personal. */
  balance: z.array(z.object({ month: z.string(), balanceCents: z.number().int() })),
  /** Los gastos de mayor importe del rango. */
  topExpenses: z.array(z.object({ id: z.string(), description: z.string(), date: z.string(), amountCents: z.number().int(), categoryId: z.string() })),
});
export type AnalyticsSummary = z.infer<typeof analyticsSummarySchema>;

export const analyticsTopProductsInputSchema = z.object({
  /** Meses hacia atrás, contando el mes en curso (1 a 12; por defecto 3). */
  months: z.coerce.number().int().min(1).max(12).optional(),
});
export type AnalyticsTopProductsInput = z.infer<typeof analyticsTopProductsInputSchema>;

export const analyticsTopProductsSchema = z.object({
  currency: z.string(),
  /** Primer y último día considerados. */
  from: z.string(),
  to: z.string(),
  items: z.array(
    z.object({
      description: z.string(),
      totalCents: z.number().int(),
      /** Unidades, como texto decimal («2», «0.345»). */
      quantity: z.string(),
      averagePriceCents: z.number().int(),
      /** Líneas de ticket agrupadas. */
      count: z.number().int(),
    }),
  ),
  nextCursor: z.string().nullable(),
});
export type AnalyticsTopProducts = z.infer<typeof analyticsTopProductsSchema>;

// ---------------------------------------------------------------------------------------
// Eventos (apartado 9). Ningún payload lleva descripciones ni nombres.

const expenseEventOriginSchema = z.object({ moduleId: z.string(), entityType: z.string(), entityId: z.string() });
export const expenseCreatedEventSchema = z.object({
  expenseId: z.string(),
  amountCents: z.number().int(),
  paidByMemberId: z.string(),
  /** Solo si el gasto es una ocurrencia creada por el trabajo de recurrentes. */
  seriesId: z.string().optional(),
  /** Solo si nace de un coste de otro módulo (RF-GAS-57). */
  origin: expenseEventOriginSchema.optional(),
});
export const expenseUpdatedEventSchema = z.object({ expenseId: z.string() });
export const expenseDeletedEventSchema = z.object({ expenseId: z.string(), amountCents: z.number().int(), origin: expenseEventOriginSchema.optional() });
/** El gasto se pasó a otro hogar de la misma persona (RF-GAS-08). Se anota en el hogar de origen, el personal. */
export const expenseSharedEventSchema = z.object({ expenseId: z.string(), targetHouseholdId: z.string() });
/** Tutores de un miembro cambiados (RF-GAS-19). */
export const memberGuardiansEventSchema = z.object({ memberId: z.string() });
export const budgetChangedEventSchema = z.object({ categoryId: z.string() });
/** Serie creada, cambiada (también al pausarla o reanudarla) o terminada. */
export const recurringSeriesEventSchema = z.object({ seriesId: z.string() });
export const categoryDeletedEventSchema = z.object({ categoryId: z.string(), reassignedToId: z.string() });
export const settlementRequestedEventSchema = z.object({ settlementId: z.string(), fromMemberId: z.string(), toMemberId: z.string(), amountCents: z.number().int() });
/** Editada, confirmada, rechazada, cancelada o anulada: lo que cambió va en `changes` de la actividad. */
export const settlementEventSchema = z.object({ settlementId: z.string() });
/** Importación terminada: solo cuántos gastos creó y cuántas filas se saltó. */
export const importCompletedEventSchema = z.object({ created: z.number().int(), skipped: z.number().int() });
/** Lectura terminada. Sin auditoría y sin nada del contenido del ticket. */
export const receiptScanCompletedEventSchema = z.object({ scanId: z.string(), status: z.string(), provider: z.string().nullable() });
/** Petición de leer en segundo plano el ticket de un gasto (revisión 20; sin auditoría). Solo su identificador. */
export const receiptScanRequestedEventSchema = z.object({ requestId: z.string() });

// ---------------------------------------------------------------------------------------
// Parámetros de búsqueda de la URL del listado (apartado 6: los filtros viven en la URL)

const searchText = z.string().trim().min(1).max(200).optional().catch(undefined);
const searchDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().catch(undefined);

const searchOrigin = z.string().trim().min(1).max(64).optional().catch(undefined);

/** Filtros del inicio de Gastos tal como van en la URL. Un valor que no se entiende se ignora. */
export const expenseSearchSchema = z.object({
  q: searchText,
  category: searchText,
  tag: searchText,
  payer: searchText,
  from: searchDate,
  to: searchDate,
  /** «Con ticket»: solo vale `yes` (un `1` iría entre comillas en la URL del enrutador). */
  receipt: z.literal("yes").optional().catch(undefined),
  /** Módulo del que proceden los gastos. Solo lo ofrece la web. */
  origin: searchOrigin,
});
export type ExpenseSearch = z.infer<typeof expenseSearchSchema>;
