// Contrato de API del módulo «Gastos» (oRPC, contract-first con rutas REST reales).
// Rutas bajo /api/v1/households/{householdId}/expenses. Especificación: docs/spec/02-gastos.md,
// apartado 5.
//
// Pendiente: de las series, editar, pausar y reanudar (RF-GAS-52, v1). Cada procedimiento
// declara `module`, `permission` y `since`; los encolables sin conexión, `offline: true`.
import { z } from "zod";
import { base, householdParams, householdRoute } from "@fogarr/core/contract";
import {
  analyticsSummaryInputSchema,
  analyticsSummarySchema,
  analyticsTopProductsInputSchema,
  analyticsTopProductsSchema,
  balancesSchema,
  budgetListInputSchema,
  budgetListSchema,
  budgetSchema,
  budgetSetInputSchema,
  categoryCreateInputSchema,
  categoryListSchema,
  categoryRemoveInputSchema,
  categoryReorderInputSchema,
  categorySchema,
  categoryUpdateInputSchema,
  expenseCreateInputSchema,
  exportCsvInputSchema,
  exportCsvOutputSchema,
  expenseListInputSchema,
  expenseListOutputSchema,
  expenseSchema,
  expenseShareInputSchema,
  expenseShareOutputSchema,
  expensesSettingsOutputSchema,
  expensesSettingsSetInputSchema,
  expenseUpdateInputSchema,
  importCreateInputSchema,
  importPreviewInputSchema,
  importPreviewResultSchema,
  importResultSchema,
  memberGuardiansSetInputSchema,
  memberProfileListSchema,
  memberProfileSchema,
  memberProfileSetInputSchema,
  ocrStatusSchema,
  receiptLineListSchema,
  receiptScanInputSchema,
  receiptScanSchema,
  receiptSetInputSchema,
  recurringRecreateInputSchema,
  recurringRecreateOutputSchema,
  recurringUpdateInputSchema,
  recurringSeriesListSchema,
  recurringSeriesSchema,
  removedSchema,
  settlementConfirmInputSchema,
  settlementCreateInputSchema,
  settlementListInputSchema,
  settlementListSchema,
  settlementRejectInputSchema,
  settlementSchema,
  settlementUpdateInputSchema,
  tagCreateInputSchema,
  tagListSchema,
  tagSchema,
  tagUpdateInputSchema,
} from "../domain/types";

const expenseParams = householdParams.extend({ expenseId: z.string().min(1).max(64) });
const categoryParams = householdParams.extend({ categoryId: z.string().min(1).max(64) });
const tagParams = householdParams.extend({ tagId: z.string().min(1).max(64) });
const memberParams = householdParams.extend({ memberId: z.string().min(1).max(64) });

const scanParams = householdParams.extend({ scanId: z.string().min(1).max(64) });
const settlementParams = householdParams.extend({ settlementId: z.string().min(1).max(64) });
const seriesParams = householdParams.extend({ seriesId: z.string().min(1).max(64) });

const unprocessable = (message: string) => ({ status: 422, message }) as const;

/** Errores de contenido de un gasto: 422 con un código por causa (RF-GAS-01 CA3, RF-GAS-12 a RF-GAS-17). */
const EXPENSE_INPUT_ERRORS = {
  INVALID_DESCRIPTION: unprocessable("La descripción debe tener entre 1 y 200 caracteres"),
  INVALID_AMOUNT: unprocessable("El importe debe ser mayor que cero"),
  INVALID_DATE: unprocessable("La fecha no es válida"),
  INVALID_CATEGORY: unprocessable("La categoría no existe en este hogar"),
  INVALID_PAYER: unprocessable("Quien paga debe ser un miembro activo del hogar"),
  INVALID_NOTES: unprocessable("Las notas no pueden pasar de 2000 caracteres"),
  INVALID_PURCHASE: unprocessable("Un dato de la compra no es válido"),
  INVALID_TAG: unprocessable("Una etiqueta no existe en este hogar"),
  INVALID_ID: unprocessable("El identificador no es válido"),
  SPLIT_SUM_MISMATCH: unprocessable("Los importes no suman el total"),
  SPLIT_PERCENT_MISMATCH: unprocessable("Los porcentajes deben sumar 100"),
  SPLIT_MEMBER_INVALID: unprocessable("Un participante no es miembro activo del hogar"),
  SPLIT_INVALID: unprocessable("El reparto no es válido"),
  SPLIT_REQUIRED: unprocessable("Hay que elegir un reparto"),
  SPLIT_NEGATIVE: unprocessable("Con ese desglose alguna parte saldría negativa"),
  RECEIPT_LINES_INVALID: unprocessable("El desglose del ticket no es válido"),
  RECEIPT_ASSIGNEE_INVALID: unprocessable("Una línea está asignada a quien no participa en el gasto"),
  RECEIPT_ATTACHMENT_INVALID: unprocessable("La imagen del ticket no existe en este hogar"),
  RECEIPT_SCAN_INVALID: unprocessable("La lectura del ticket no existe en este hogar"),
  INVALID_RECURRENCE: unprocessable("La recurrencia no es válida"),
} as const;

/** Presupuestos y recurrentes no existen en hogares efímeros (RF-GAS-48, RF-GAS-51). */
const NOT_AVAILABLE_IN_EPHEMERAL = { status: 403, message: "No disponible en este tipo de hogar" } as const;
const ALREADY_RECURRING = { status: 409, message: "El gasto ya pertenece a una serie activa" } as const;
const SERIES_CONFLICT = { status: 409, message: "La serie ha cambiado desde que se cargó" } as const;
const SERIES_ENDED = { status: 409, message: "La serie ya está terminada" } as const;
const BUDGET_CONFLICT = { status: 409, message: "La categoría de destino ya tiene un presupuesto en los mismos meses" } as const;

/** Errores de la lectura de un ticket (apartado 5.4). El 429 es `RATE_LIMITED`, del núcleo, con `Retry-After`. */
const SCAN_ERRORS = {
  INVALID_ID: EXPENSE_INPUT_ERRORS.INVALID_ID,
  ATTACHMENT_NOT_IMAGE: unprocessable("El adjunto no es una imagen"),
  OCR_NOT_CONFIGURED: { status: 409, message: "La lectura de tickets no está configurada en este servidor" },
} as const;

const CATEGORY_INPUT_ERRORS = {
  INVALID_LABEL: unprocessable("El nombre debe tener entre 1 y 40 caracteres"),
  INVALID_KEY: unprocessable("No se puede generar una clave a partir de ese nombre"),
  RESERVED_KEY: unprocessable("Ese nombre corresponde a una categoría de sistema"),
  INVALID_EMOJI: unprocessable("El emoji debe ser exactamente uno"),
  INVALID_ICON: unprocessable("Icono no admitido"),
  INVALID_COLOR: unprocessable("Color fuera de la paleta"),
  DUPLICATE_KEY: { status: 409, message: "Ya existe una categoría con ese nombre" },
} as const;

const SYSTEM_CATEGORY = { status: 403, message: "Las categorías de sistema no se pueden cambiar" } as const;

const TAG_INPUT_ERRORS = {
  INVALID_TAG_NAME: unprocessable("El nombre debe tener entre 1 y 40 caracteres"),
  INVALID_TAG_COLOR: unprocessable("El color no es válido"),
  DUPLICATE_TAG: { status: 409, message: "Ya existe una etiqueta con ese nombre" },
} as const;

/** Errores de contenido de un pago: 422 con un código por causa (RF-GAS-37). */
const SETTLEMENT_INPUT_ERRORS = {
  INVALID_AMOUNT: unprocessable("El importe debe ser mayor que cero"),
  INVALID_DATE: unprocessable("La fecha no es válida"),
  INVALID_METHOD: unprocessable("Ese método de pago no está activo en este hogar"),
  INVALID_NOTE: unprocessable("La nota no puede pasar de 500 caracteres"),
  SETTLEMENT_SELF: unprocessable("No se puede saldar con uno mismo"),
  SETTLEMENT_MEMBER_INVALID: unprocessable("Quien paga y quien cobra deben ser miembros del hogar"),
} as const;
const SETTLEMENT_EXPENSE_INVALID = unprocessable("Ese gasto no se puede pagar con este pago");

const SETTLEMENT_NOT_PENDING = { status: 409, message: "La liquidación ya está resuelta" } as const;
const SETTLEMENT_NOT_CONFIRMED = { status: 409, message: "Solo se puede anular una liquidación confirmada" } as const;
/** La liquidación cambió desde la versión que el cliente vio (`expectedUpdatedAt`; revisión 21). */
const SETTLEMENT_CONFLICT = { status: 409, message: "La liquidación ha cambiado desde que se cargó" } as const;
const EXPENSE_CONFLICT = { status: 409, message: "El gasto ha cambiado desde que se cargó" } as const;
/** Con `data: { targetHouseholdId, expenseId }`, que dice dónde está (revisión 51). */
const EXPENSE_ALREADY_SHARED = { status: 409, message: "El gasto ya está en un hogar compartido" } as const;
const RECEIPT_CONFLICT = { status: 409, message: "El gasto ya tiene otra imagen de ticket" } as const;

export const expensesContract = {
  expenses: {
    list: base
      .meta({ module: "expenses", permission: "expenses.expense.read", since: 1 })
      .errors({ INVALID_DATE: EXPENSE_INPUT_ERRORS.INVALID_DATE })
      .route({ method: "GET", path: householdRoute("/expenses/expenses"), summary: "Gastos del hogar, por fecha descendente, con filtros y resumen" })
      .input(householdParams.extend(expenseListInputSchema.shape))
      .output(expenseListOutputSchema),
    create: base
      .meta({ module: "expenses", permission: "expenses.expense.create", since: 12, offline: true })
      .errors({ ...EXPENSE_INPUT_ERRORS, NOT_AVAILABLE_IN_EPHEMERAL, EXPENSE_ALREADY_SHARED })
      .route({ method: "POST", path: householdRoute("/expenses/expenses"), successStatus: 201, summary: "Registra un gasto con su reparto" })
      .input(householdParams.extend(expenseCreateInputSchema.shape))
      .output(expenseSchema),
    get: base
      .meta({ module: "expenses", permission: "expenses.expense.read", since: 12 })
      .route({ method: "GET", path: householdRoute("/expenses/expenses/{expenseId}"), summary: "Un gasto con sus partes y etiquetas" })
      .input(expenseParams)
      .output(expenseSchema),
    // «Propio, o `expenses.expense.update`»: el metadato lleva el permiso menos exigente y
    // el servicio exige el otro si el gasto lo registró otro miembro.
    update: base
      .meta({ module: "expenses", permission: "expenses.expense.updateOwn", since: 12 })
      .errors({ ...EXPENSE_INPUT_ERRORS, EXPENSE_CONFLICT, NOT_AVAILABLE_IN_EPHEMERAL, ALREADY_RECURRING })
      .route({ method: "PATCH", path: householdRoute("/expenses/expenses/{expenseId}"), summary: "Edita un gasto" })
      .input(expenseParams.extend(expenseUpdateInputSchema.shape))
      .output(expenseSchema),
    remove: base
      .meta({ module: "expenses", permission: "expenses.expense.deleteOwn", since: 12 })
      .route({ method: "DELETE", path: householdRoute("/expenses/expenses/{expenseId}"), summary: "Borra un gasto con sus partes y su asiento" })
      .input(expenseParams)
      .output(removedSchema),
    // Vincula la imagen del ticket a un gasto ya creado, comparando con la que el cliente
    // creía que había (RF-GAS-75 CA2). Es la que usa la cola de la aplicación tras subir la
    // foto de un gasto encolado: repetirla con el mismo adjunto no cambia nada. Mismos
    // permisos que editar el gasto.
    setReceipt: base
      .meta({ module: "expenses", permission: "expenses.expense.updateOwn", since: 19, offline: true })
      .errors({ RECEIPT_ATTACHMENT_INVALID: EXPENSE_INPUT_ERRORS.RECEIPT_ATTACHMENT_INVALID, RECEIPT_CONFLICT })
      .route({ method: "PUT", path: householdRoute("/expenses/expenses/{expenseId}/receipt"), summary: "Pone o sustituye la imagen del ticket de un gasto" })
      .input(expenseParams.extend(receiptSetInputSchema.shape))
      .output(expenseSchema),
    // Mueve el gasto del hogar PERSONAL a otro del mismo usuario, en una transacción (RF-GAS-08). El
    // servicio exige además `expenses.expense.create` en el destino. Irreversible: repetirla, 409 con
    // `data: { targetHouseholdId, expenseId }`, que dice dónde está.
    share: base
      .meta({ module: "expenses", permission: "expenses.expense.update", since: 51 })
      .errors({
        ...EXPENSE_INPUT_ERRORS,
        EXPENSE_CONFLICT,
        EXPENSE_ALREADY_SHARED,
        EXPENSE_HAS_DOCUMENTS: { status: 409, message: "El gasto tiene documentos en el archivador" },
        CATEGORY_REQUIRED: unprocessable("Su categoría no existe en el hogar de destino: hay que elegir una"),
        SHARE_TARGET_INVALID: unprocessable("A ese hogar no se puede pasar este gasto"),
      })
      .route({ method: "POST", path: householdRoute("/expenses/expenses/{expenseId}/share"), summary: "Pasa un gasto personal a un hogar compartido" })
      .input(expenseParams.extend(expenseShareInputSchema.shape))
      .output(expenseShareOutputSchema),
    receiptLines: base
      .meta({ module: "expenses", permission: "expenses.expense.read", since: 14 })
      .route({ method: "GET", path: householdRoute("/expenses/expenses/{expenseId}/receipt-lines"), summary: "Desglose del ticket de un gasto, por posición, con sus asignados" })
      .input(expenseParams)
      .output(receiptLineListSchema),
  },
  // La imagen se sube antes con la ruta de adjuntos del núcleo: estos procedimientos nunca
  // reciben ficheros. `scan` es síncrono (hasta 60 s) y devuelve el escaneo también si falla.
  receipts: {
    scan: base
      .meta({ module: "expenses", permission: "expenses.receipt.scan", since: 14, offline: true })
      .errors(SCAN_ERRORS)
      .route({ method: "POST", path: householdRoute("/expenses/receipt-scans"), successStatus: 201, summary: "Lee un ticket ya subido como adjunto" })
      .input(householdParams.extend(receiptScanInputSchema.shape))
      .output(receiptScanSchema),
    getScan: base
      .meta({ module: "expenses", permission: "expenses.receipt.scan", since: 14 })
      .route({ method: "GET", path: householdRoute("/expenses/receipt-scans/{scanId}"), summary: "Una lectura de ticket" })
      .input(scanParams)
      .output(receiptScanSchema),
    // «Descartar» la lectura hecha en segundo plano de un ticket que llegó por la cola
    // (RF-GAS-75 CA2): el gasto deja de enseñar «Ticket leído: revisar». Repetible. Solo quien
    // hizo la foto; para cualquier otro, 404.
    dismissReview: base
      .meta({ module: "expenses", permission: "expenses.receipt.scan", since: 20 })
      .route({ method: "POST", path: householdRoute("/expenses/receipt-scans/{scanId}/dismiss"), summary: "Descarta la lectura pendiente de revisar de un ticket" })
      .input(scanParams)
      .output(removedSchema),
    ocrStatus: base
      .meta({ module: "expenses", permission: "expenses.expense.read", since: 14 })
      .route({ method: "GET", path: householdRoute("/expenses/ocr-status"), summary: "Si la lectura de tickets está configurada y con qué proveedores, sin secretos" })
      .input(householdParams)
      .output(ocrStatusSchema),
  },
  balances: {
    get: base
      .meta({ module: "expenses", permission: "expenses.balance.read", since: 12 })
      .route({ method: "GET", path: householdRoute("/expenses/balances"), summary: "Saldo de cada miembro y plan de pagos del hogar" })
      .input(householdParams)
      .output(balancesSchema),
  },
  // Ninguna es `offline`: declarar, confirmar o anular un pago tiene efectos que las dos
  // partes deben ver al momento. Las acciones son de intención, no de alternancia. Desde la
  // revisión 21, `create` admite el `id` del cliente (reintentar no duplica el pago) y
  // `update`, `confirm` y `reject`, la versión vista (`expectedUpdatedAt`).
  settlements: {
    list: base
      .meta({ module: "expenses", permission: "expenses.settlement.read", since: 13 })
      .route({ method: "GET", path: householdRoute("/expenses/settlements"), summary: "Historial de pagos entre miembros, por fecha descendente" })
      .input(householdParams.extend(settlementListInputSchema.shape))
      .output(settlementListSchema),
    // Como deudor o receptor propios; entre terceros el servicio exige `expenses.settlement.manage`.
    create: base
      .meta({ module: "expenses", permission: "expenses.settlement.create", since: 13 })
      .errors({ ...SETTLEMENT_INPUT_ERRORS, SETTLEMENT_EXPENSE_INVALID, INVALID_ID: EXPENSE_INPUT_ERRORS.INVALID_ID })
      .route({ method: "POST", path: householdRoute("/expenses/settlements"), successStatus: 201, summary: "Declara un pago entre dos miembros" })
      .input(householdParams.extend(settlementCreateInputSchema.shape))
      .output(settlementSchema),
    get: base
      .meta({ module: "expenses", permission: "expenses.settlement.read", since: 13 })
      .route({ method: "GET", path: householdRoute("/expenses/settlements/{settlementId}"), summary: "Un pago con su estado, quién lo registró y quién lo resolvió" })
      .input(settlementParams)
      .output(settlementSchema),
    // El deudor, quien la registró o `expenses.settlement.manage` (lo comprueba el servicio).
    update: base
      .meta({ module: "expenses", permission: "expenses.settlement.create", since: 13 })
      .errors({ ...SETTLEMENT_INPUT_ERRORS, SETTLEMENT_NOT_PENDING, SETTLEMENT_CONFLICT })
      .route({ method: "PATCH", path: householdRoute("/expenses/settlements/{settlementId}"), summary: "Cambia importe, fecha, método o nota de un pago pendiente" })
      .input(settlementParams.extend(settlementUpdateInputSchema.shape))
      .output(settlementSchema),
    // El receptor, o `expenses.settlement.manage` si el receptor no puede actuar.
    confirm: base
      .meta({ module: "expenses", permission: "expenses.settlement.confirm", since: 13 })
      .errors({ SETTLEMENT_NOT_PENDING, SETTLEMENT_CONFLICT })
      .route({ method: "POST", path: householdRoute("/expenses/settlements/{settlementId}/confirm"), summary: "Confirma un pago pendiente y lo lleva al saldo" })
      .input(settlementParams.extend(settlementConfirmInputSchema.shape))
      .output(settlementSchema),
    reject: base
      .meta({ module: "expenses", permission: "expenses.settlement.confirm", since: 13 })
      .errors({ SETTLEMENT_NOT_PENDING, SETTLEMENT_CONFLICT, INVALID_REASON: unprocessable("El motivo no puede pasar de 500 caracteres") })
      .route({ method: "POST", path: householdRoute("/expenses/settlements/{settlementId}/reject"), summary: "Rechaza un pago pendiente, con un motivo opcional" })
      .input(settlementParams.extend(settlementRejectInputSchema.shape))
      .output(settlementSchema),
    cancel: base
      .meta({ module: "expenses", permission: "expenses.settlement.create", since: 13 })
      .errors({ SETTLEMENT_NOT_PENDING })
      .route({ method: "POST", path: householdRoute("/expenses/settlements/{settlementId}/cancel"), summary: "Cancela un pago pendiente" })
      .input(settlementParams)
      .output(settlementSchema),
    // El receptor o `expenses.settlement.manage` (lo comprueba el servicio).
    void: base
      .meta({ module: "expenses", permission: "expenses.settlement.confirm", since: 13 })
      .errors({ SETTLEMENT_NOT_CONFIRMED })
      .route({ method: "POST", path: householdRoute("/expenses/settlements/{settlementId}/void"), summary: "Anula un pago confirmado con un asiento inverso" })
      .input(settlementParams)
      .output(settlementSchema),
  },
  categories: {
    list: base
      .meta({ module: "expenses", permission: "expenses.category.read", since: 12 })
      .route({ method: "GET", path: householdRoute("/expenses/categories"), summary: "Conjunto efectivo de categorías del hogar" })
      .input(householdParams)
      .output(categoryListSchema),
    create: base
      .meta({ module: "expenses", permission: "expenses.category.manage", since: 12 })
      .errors(CATEGORY_INPUT_ERRORS)
      .route({ method: "POST", path: householdRoute("/expenses/categories"), successStatus: 201, summary: "Crea una categoría personalizada" })
      .input(householdParams.extend(categoryCreateInputSchema.shape))
      .output(categorySchema),
    update: base
      .meta({ module: "expenses", permission: "expenses.category.manage", since: 12 })
      .errors({ ...CATEGORY_INPUT_ERRORS, SYSTEM_CATEGORY, NOTHING_TO_UPDATE: unprocessable("No hay nada que cambiar") })
      .route({ method: "PATCH", path: householdRoute("/expenses/categories/{categoryId}"), summary: "Cambia el aspecto de una categoría personalizada" })
      .input(categoryParams.extend(categoryUpdateInputSchema.shape))
      .output(categorySchema),
    reorder: base
      .meta({ module: "expenses", permission: "expenses.category.manage", since: 12 })
      .errors({ INVALID_ORDER: unprocessable("El orden debe incluir exactamente las categorías personalizadas del hogar") })
      .route({ method: "PUT", path: householdRoute("/expenses/categories/order"), summary: "Reordena las categorías personalizadas" })
      .input(householdParams.extend(categoryReorderInputSchema.shape))
      .output(categoryListSchema),
    duplicate: base
      .meta({ module: "expenses", permission: "expenses.category.manage", since: 12 })
      .route({ method: "POST", path: householdRoute("/expenses/categories/{categoryId}/duplicate"), successStatus: 201, summary: "Duplica una categoría, también una de sistema" })
      .input(categoryParams)
      .output(categorySchema),
    remove: base
      .meta({ module: "expenses", permission: "expenses.category.manage", since: 12 })
      .errors({
        SYSTEM_CATEGORY,
        REASSIGN_REQUIRED: unprocessable("Elige la categoría a la que pasan sus gastos"),
        REASSIGN_SELF: unprocessable("La categoría de destino debe ser otra"),
        TARGET_NOT_FOUND: unprocessable("La categoría de destino no existe en este hogar"),
        BUDGET_CONFLICT,
      })
      .route({ method: "DELETE", path: householdRoute("/expenses/categories/{categoryId}"), summary: "Borra una categoría reasignando sus gastos, series y presupuestos" })
      .input(categoryParams.extend(categoryRemoveInputSchema.shape))
      .output(removedSchema),
  },
  tags: {
    list: base
      .meta({ module: "expenses", permission: "expenses.tag.read", since: 12 })
      .route({ method: "GET", path: householdRoute("/expenses/tags"), summary: "Etiquetas del hogar" })
      .input(householdParams)
      .output(tagListSchema),
    create: base
      .meta({ module: "expenses", permission: "expenses.tag.manage", since: 12 })
      .errors(TAG_INPUT_ERRORS)
      .route({ method: "POST", path: householdRoute("/expenses/tags"), successStatus: 201, summary: "Crea una etiqueta" })
      .input(householdParams.extend(tagCreateInputSchema.shape))
      .output(tagSchema),
    update: base
      .meta({ module: "expenses", permission: "expenses.tag.manage", since: 12 })
      .errors(TAG_INPUT_ERRORS)
      .route({ method: "PATCH", path: householdRoute("/expenses/tags/{tagId}"), summary: "Cambia el nombre o el color de una etiqueta" })
      .input(tagParams.extend(tagUpdateInputSchema.shape))
      .output(tagSchema),
    remove: base
      .meta({ module: "expenses", permission: "expenses.tag.manage", since: 12 })
      .route({ method: "DELETE", path: householdRoute("/expenses/tags/{tagId}"), summary: "Borra una etiqueta y la quita de todos los gastos" })
      .input(tagParams)
      .output(removedSchema),
  },
  // Presupuestos mensuales por categoría (RF-GAS-48, RF-GAS-49). Ninguna es `offline`.
  budgets: {
    list: base
      .meta({ module: "expenses", permission: "expenses.budget.read", since: 15 })
      .errors({ INVALID_MONTH: unprocessable("El mes no es válido") })
      .route({ method: "GET", path: householdRoute("/expenses/budgets"), summary: "Presupuestos de un mes con lo gastado, el porcentaje y el semáforo" })
      .input(householdParams.extend(budgetListInputSchema.shape))
      .output(budgetListSchema),
    set: base
      .meta({ module: "expenses", permission: "expenses.budget.manage", since: 15 })
      .errors({
        INVALID_AMOUNT: EXPENSE_INPUT_ERRORS.INVALID_AMOUNT,
        INVALID_MONTH: unprocessable("Un presupuesto se fija desde el mes en curso o uno posterior"),
        NOT_AVAILABLE_IN_EPHEMERAL,
      })
      .route({ method: "PUT", path: householdRoute("/expenses/budgets/{categoryId}"), summary: "Fija el presupuesto mensual de una categoría desde un mes" })
      .input(categoryParams.extend(budgetSetInputSchema.shape))
      .output(budgetSchema),
    remove: base
      .meta({ module: "expenses", permission: "expenses.budget.manage", since: 15 })
      .route({ method: "DELETE", path: householdRoute("/expenses/budgets/{categoryId}"), summary: "Quita el presupuesto de una categoría desde el mes en curso; los meses anteriores conservan su histórico" })
      .input(categoryParams)
      .output(removedSchema),
  },
  // Series de gastos recurrentes (RF-GAS-51). Se crean desde el gasto (`expenses.create` con
  // `recurrence`); aquí se consultan, se terminan y se sustituyen por otra («Terminar y crear
  // otra igual», CA12), se pausan, se reanudan y se editan (RF-GAS-52).
  recurring: {
    list: base
      .meta({ module: "expenses", permission: "expenses.recurring.read", since: 15 })
      .route({ method: "GET", path: householdRoute("/expenses/recurring"), summary: "Series del hogar: primero las activas, por próxima fecha" })
      .input(householdParams)
      .output(recurringSeriesListSchema),
    get: base
      .meta({ module: "expenses", permission: "expenses.recurring.read", since: 15 })
      .route({ method: "GET", path: householdRoute("/expenses/recurring/{seriesId}"), summary: "Una serie con su contenido, su regla y su próxima fecha" })
      .input(seriesParams)
      .output(recurringSeriesSchema),
    end: base
      .meta({ module: "expenses", permission: "expenses.recurring.manage", since: 15 })
      .route({ method: "POST", path: householdRoute("/expenses/recurring/{seriesId}/end"), summary: "Termina una serie; las ocurrencias ya creadas se conservan" })
      .input(seriesParams)
      .output(recurringSeriesSchema),
    // «Terminar y crear otra igual» (RF-GAS-51 CA12): termina la serie y crea la que la
    // sustituye en una sola transacción, sin gasto inicial; la nueva empieza en la próxima
    // fecha pendiente de la antigua (o después) y sus ocurrencias las crea el trabajo.
    recreate: base
      .meta({ module: "expenses", permission: "expenses.recurring.manage", since: 26 })
      .errors({
        ...EXPENSE_INPUT_ERRORS,
        INVALID_START_DATE: unprocessable("La primera fecha no puede ser anterior a la próxima fecha pendiente de la serie ni pasar de un año"),
        SERIES_ENDED,
        NOT_AVAILABLE_IN_EPHEMERAL,
      })
      .route({ method: "POST", path: householdRoute("/expenses/recurring/{seriesId}/recreate"), successStatus: 201, summary: "Termina una serie y crea otra que la sustituye desde su próxima fecha pendiente" })
      .input(seriesParams.extend(recurringRecreateInputSchema.shape))
      .output(recurringRecreateOutputSchema),
    // Las tres solo afectan a lo que la serie aún no ha creado; los gastos ya creados no cambian.
    update: base
      .meta({ module: "expenses", permission: "expenses.recurring.manage", since: 52 })
      .errors({
        ...EXPENSE_INPUT_ERRORS,
        INVALID_END_DATE: unprocessable("La fecha de fin no puede ser anterior a la próxima fecha de la serie"),
        SERIES_ENDED,
        SERIES_CONFLICT,
      })
      .route({ method: "PUT", path: householdRoute("/expenses/recurring/{seriesId}"), summary: "Cambia el contenido, la regla y la fecha de fin de una serie para sus próximas ocurrencias" })
      .input(seriesParams.extend(recurringUpdateInputSchema.shape))
      .output(recurringSeriesSchema),
    pause: base
      .meta({ module: "expenses", permission: "expenses.recurring.manage", since: 52 })
      .errors({ SERIES_ENDED })
      .route({ method: "POST", path: householdRoute("/expenses/recurring/{seriesId}/pause"), summary: "Pausa una serie; lo que toque mientras tanto no se crea ni se recupera" })
      .input(seriesParams)
      .output(recurringSeriesSchema),
    resume: base
      .meta({ module: "expenses", permission: "expenses.recurring.manage", since: 52 })
      .errors({ SERIES_ENDED, SERIES_PAST_END: { status: 409, message: "La fecha de fin de la serie ya ha pasado" } })
      .route({ method: "POST", path: householdRoute("/expenses/recurring/{seriesId}/resume"), summary: "Reanuda una serie pausada desde su primera fecha de hoy en adelante" })
      .input(seriesParams)
      .output(recurringSeriesSchema),
  },
  // Importación de CSV bancario (RF-GAS-53). El fichero se analiza en el cliente: aquí llegan
  // filas normalizadas, que se validan todas o ninguna. No es `offline`.
  imports: {
    create: base
      .meta({ module: "expenses", permission: "expenses.import.run", since: 16 })
      .errors({
        IMPORT_EMPTY: unprocessable("No hay ninguna fila que importar"),
        IMPORT_TOO_MANY_ROWS: unprocessable("Una importación admite como mucho 2000 filas"),
        IMPORT_ROW_INVALID: unprocessable("Una fila no es válida"),
        INVALID_CATEGORY: EXPENSE_INPUT_ERRORS.INVALID_CATEGORY,
      })
      .route({ method: "POST", path: householdRoute("/expenses/imports"), summary: "Importa filas de un extracto bancario como gastos; las ya importadas se saltan" })
      .input(householdParams.extend(importCreateInputSchema.shape))
      .output(importResultSchema),
    // Vista previa: qué filas se crearían, cuáles ya están importadas y cuáles se borraron
    // antes (RF-GAS-53 CA2). No escribe nada; solo devuelve un estado por fila.
    preview: base
      .meta({ module: "expenses", permission: "expenses.import.run", since: 25 })
      .route({ method: "POST", path: householdRoute("/expenses/imports/preview"), summary: "Estado de cada fila antes de importar: nueva, ya importada o borrada antes" })
      .input(householdParams.extend(importPreviewInputSchema.shape))
      .output(importPreviewResultSchema),
  },
  // Exportación CSV (RF-GAS-54). El metadato lleva el permiso de lectura porque exportar vale
  // también en un hogar archivado; el servicio exige `expenses.export.run`.
  exports: {
    csv: base
      .meta({ module: "expenses", permission: "expenses.expense.read", since: 16 })
      .errors({
        INVALID_DATE: EXPENSE_INPUT_ERRORS.INVALID_DATE,
        EXPORT_TOO_LARGE: unprocessable("Demasiados gastos para una sola exportación: acota las fechas"),
      })
      .route({ method: "GET", path: householdRoute("/expenses/export.csv"), outputStructure: "detailed", summary: "Gastos del hogar en CSV, con filtro de fechas" })
      .input(householdParams.extend(exportCsvInputSchema.shape))
      .output(exportCsvOutputSchema),
  },
  // Analítica (RF-GAS-55): solo lectura, agregada en el servidor.
  analytics: {
    summary: base
      .meta({ module: "expenses", permission: "expenses.analytics.read", since: 16 })
      .errors({ INVALID_MONTH: unprocessable("El rango de meses no es válido") })
      .route({ method: "GET", path: householdRoute("/expenses/analytics/summary"), summary: "Gasto por mes y por categoría, saldo por mes y gastos mayores" })
      .input(householdParams.extend(analyticsSummaryInputSchema.shape))
      .output(analyticsSummarySchema),
    topProducts: base
      .meta({ module: "expenses", permission: "expenses.analytics.read", since: 16 })
      .route({ method: "GET", path: householdRoute("/expenses/analytics/top-products"), summary: "Productos de los tickets en los que más se ha gastado" })
      .input(householdParams.extend(analyticsTopProductsInputSchema.shape))
      .output(analyticsTopProductsSchema),
  },
  memberProfiles: {
    list: base
      .meta({ module: "expenses", permission: "expenses.expense.read", since: 12 })
      .route({ method: "GET", path: householdRoute("/expenses/member-profiles"), summary: "Perfil de reparto de cada miembro activo" })
      .input(householdParams)
      .output(memberProfileListSchema),
    get: base
      .meta({ module: "expenses", permission: "expenses.expense.read", since: 12 })
      .route({ method: "GET", path: householdRoute("/expenses/member-profiles/{memberId}"), summary: "Perfil de reparto de un miembro" })
      .input(memberParams)
      .output(memberProfileSchema),
    set: base
      .meta({ module: "expenses", permission: "expenses.settings.manage", since: 12 })
      .route({ method: "PUT", path: householdRoute("/expenses/member-profiles/{memberId}"), summary: "Cambia el perfil de reparto de un miembro" })
      .input(memberParams.extend(memberProfileSetInputSchema.shape))
      .output(memberProfileSchema),
    // Solo cambia los gastos nuevos; lo que el miembro ya debiera lo asumen sus tutores en ese momento, con su propio asiento (RF-GAS-19).
    setGuardians: base
      .meta({ module: "expenses", permission: "expenses.settings.manage", since: 51 })
      .errors({
        DEPENDENT_HAS_ACCOUNT: unprocessable("Solo puede tener tutores un miembro sin cuenta"),
        GUARDIAN_INVALID: unprocessable("Un tutor debe ser un miembro activo del hogar con cuenta"),
      })
      .route({ method: "PUT", path: householdRoute("/expenses/member-profiles/{memberId}/guardians"), summary: "Fija los tutores que responden de la parte de un miembro sin cuenta" })
      .input(memberParams.extend(memberGuardiansSetInputSchema.shape))
      .output(memberProfileSchema),
  },
  settings: {
    get: base
      .meta({ module: "expenses", permission: "expenses.expense.read", since: 12 })
      .route({ method: "GET", path: householdRoute("/expenses/settings"), summary: "Ajustes de Gastos en este hogar" })
      .input(householdParams)
      .output(expensesSettingsOutputSchema),
    set: base
      .meta({ module: "expenses", permission: "expenses.settings.manage", since: 12 })
      .route({ method: "PUT", path: householdRoute("/expenses/settings"), summary: "Cambia el reparto predeterminado y los métodos de pago del hogar" })
      .input(householdParams.extend(expensesSettingsSetInputSchema.shape))
      .output(expensesSettingsOutputSchema),
  },
};

export type ExpensesContract = typeof expensesContract;
