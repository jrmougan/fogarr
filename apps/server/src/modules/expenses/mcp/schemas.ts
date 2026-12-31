import { z } from "zod";
import { MAX_RECEIPT_LINES } from "@fogarr/module-expenses/domain/receipt";
import { PURCHASE_MAX, PURCHASE_TIME, type PurchaseField } from "@fogarr/module-expenses/domain/purchase";
import { EXPENSE_RECURRING_UNITS } from "@fogarr/module-expenses/domain/recurring";
import { MAX_AMOUNT_CENTS } from "@fogarr/module-expenses/domain/splits";
import {
  expenseCreateInputSchema,
  INPUT_SPLIT_STRATEGIES,
  receiptLineInputSchema,
  recurrenceInputSchema,
} from "@fogarr/module-expenses/domain/types";

// Entradas de las herramientas MCP de Gastos (docs/spec/02-gastos.md, apartado 5.6): los esquemas
// de la API adaptados a un agente. Describen cada campo, exigen céntimos ENTEROS y rechazan
// cualquier clave desconocida también dentro de los objetos anidados (el nivel superior lo
// cierra el núcleo). El contenido lo sigue validando el servicio, con un código por causa.

export const idSchema = z.string().min(1).max(64);
/** La forma; si el día existe y se admite lo decide el servicio (`INVALID_DATE`). */
export const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Fecha AAAA-MM-DD");
export const monthSchema = z.string().regex(/^\d{4}-\d{2}$/, "Mes AAAA-MM");
export const amountCentsSchema = z.number().int().min(1).max(MAX_AMOUNT_CENTS);

const create = expenseCreateInputSchema.shape;
const line = receiptLineInputSchema.shape;

const splitSchema = z.strictObject({
  strategy: z
    .enum(INPUT_SPLIT_STRATEGIES)
    .describe(
      "EQUAL: a partes iguales. CUSTOM: un importe por persona, que deben sumar amountCents. PERCENT: un porcentaje por persona, que deben sumar 100 %. SHARES: en proporción a un peso por persona. EXCLUSIVE: todo para un único participante. ITEMIZED: según las líneas del ticket y sus asignados (exige receipt.lines).",
    ),
  participants: z
    .array(
      z.strictObject({
        memberId: idSchema.describe("Miembro que participa (core_get_household)."),
        value: z.number().int().min(0).optional().describe("CUSTOM: céntimos (12,50 € = 1250). PERCENT: puntos básicos (5000 = 50 %, 3333 = 33,33 %). SHARES: peso entero (2 = el doble que 1). En EQUAL, EXCLUSIVE e ITEMIZED no se envía."),
      }),
    )
    .min(1)
    .max(100)
    .describe("Quiénes participan, incluido quien paga si también consume."),
});

const lineSchema = z.strictObject({
  description: line.description.describe("Producto (hasta 200 caracteres)."),
  quantity: line.quantity.describe("Cantidad como texto decimal con punto: «1», «0.345». Por defecto, «1»."),
  unitPriceCents: line.unitPriceCents.int().describe("Precio por unidad en céntimos enteros; negativo en un descuento."),
  totalCents: line.totalCents.int().describe("Total de la línea en céntimos enteros (12,50 € = 1250); negativo en un descuento. Es el que cuenta en el reparto."),
  assigneeMemberIds: line.assigneeMemberIds.describe("Miembros que consumen esta línea; deben participar en el reparto. Vacío o ausente: común a todos los participantes."),
});

const recurrenceSchema = z.strictObject({
  unit: z.enum(EXPENSE_RECURRING_UNITS).describe("Periodo: WEEK (semana), MONTH (mes) o YEAR (año)."),
  every: recurrenceInputSchema.shape.every.describe("Cada cuántos periodos; por defecto, 1."),
});

const linesSchema = z.array(lineSchema).max(MAX_RECEIPT_LINES);
const tagIdsSchema = create.tagIds.unwrap();
const notesSchema = z.string().max(2000);

const purchaseText = (field: PurchaseField) => z.string().max(PURCHASE_MAX[field]).nullable().optional();

const purchaseSchema = z.strictObject({
  merchantName: purchaseText("merchantName").describe("Nombre del comercio, tal como aparece."),
  merchantAddress: purchaseText("merchantAddress").describe("Dirección del comercio."),
  merchantTaxId: purchaseText("merchantTaxId").describe("NIF o CIF del comercio, tal como aparece. Nunca el del cliente."),
  receiptNumber: purchaseText("receiptNumber").describe("Número de ticket o de factura simplificada. No es el de la operación con tarjeta."),
  purchaseTime: z.string().regex(PURCHASE_TIME, "Hora HH:MM").nullable().optional().describe("Hora impresa en el ticket, HH:MM de 24 horas."),
});
const PURCHASE_RULES = "No inventes nada: lo que no se lee con claridad, no se envía. Nunca envíes números de tarjeta, aunque salgan tapados.";

export const expenseCreateSchema = z.object({
  description: create.description.min(1).describe("Concepto, de 1 a 200 caracteres."),
  amountCents: amountCentsSchema.describe("Importe total en céntimos ENTEROS: 12,50 € = 1250."),
  date: dateSchema.optional().describe("Fecha del gasto, AAAA-MM-DD; como mucho, mañana. Por defecto, hoy en la zona horaria del hogar."),
  categoryId: create.categoryId.describe("Categoría (expenses_list_categories). Por defecto, «Otros»."),
  paidByMemberId: create.paidByMemberId.describe("Miembro que ha pagado (core_get_household). Por defecto, la persona en cuyo nombre actúas."),
  notes: notesSchema.optional().describe("Notas, hasta 2000 caracteres."),
  tagIds: tagIdsSchema.optional().describe("Etiquetas (expenses_list_tags)."),
  split: splitSchema.optional().describe("Cómo se reparte. Sin él, el reparto predeterminado del hogar."),
  receipt: z
    .strictObject({
      attachmentId: idSchema.optional().describe("Imagen del ticket: el attachmentId de expenses_scan_receipt."),
      scanId: idSchema.optional().describe("Lectura de la que salen los datos: el scanId de expenses_scan_receipt."),
      lines: linesSchema.optional().describe("Desglose del ticket, línea a línea, con quién consume cada una."),
    })
    .optional()
    .describe("Ticket del gasto: imagen, lectura de origen y desglose."),
  recurrence: recurrenceSchema.optional().describe("Solo si el gasto se repite: crea una serie con este gasto como primera ocurrencia."),
  purchase: purchaseSchema.optional().describe(`Datos del comercio y del ticket, para reconocer el gasto más adelante. ${PURCHASE_RULES}`),
});

export const expenseUpdateSchema = z.object({
  expenseId: idSchema.describe("Gasto que se edita (expenses_list_expenses)."),
  expectedUpdatedAt: z.string().min(1).max(64).optional().describe("El updatedAt del gasto que enseñaste a la persona. Si alguien lo ha cambiado desde entonces, falla con EXPENSE_CONFLICT en vez de pisar su cambio."),
  description: expenseCreateSchema.shape.description.optional().describe("Concepto nuevo, de 1 a 200 caracteres."),
  amountCents: amountCentsSchema.optional().describe("Importe nuevo en céntimos ENTEROS: 12,50 € = 1250. Sin split, se reaplica el reparto guardado."),
  date: dateSchema.optional().describe("Fecha nueva, AAAA-MM-DD."),
  categoryId: create.categoryId.describe("Categoría nueva (expenses_list_categories)."),
  paidByMemberId: create.paidByMemberId.describe("Otro pagador (core_get_household)."),
  notes: notesSchema.nullable().optional().describe("Notas nuevas, hasta 2000 caracteres; null las borra."),
  tagIds: tagIdsSchema.optional().describe("SUSTITUYE todas las etiquetas; una lista vacía las quita."),
  split: splitSchema.optional().describe("SUSTITUYE el reparto entero."),
  receipt: z
    .strictObject({
      attachmentId: idSchema.nullable().optional().describe("Imagen nueva del ticket; null la quita."),
      scanId: idSchema.optional().describe("Lectura de la que salen las líneas (expenses_scan_receipt)."),
      lines: linesSchema.optional().describe("SUSTITUYE el desglose entero; una lista vacía lo elimina."),
    })
    .optional()
    .describe("Ticket. Lo que no se envía no cambia."),
  recurrence: recurrenceSchema.nullable().optional().describe("Una regla convierte el gasto en recurrente; null termina su serie y conserva los gastos ya creados."),
  purchase: purchaseSchema.nullable().optional().describe(`Datos del comercio y del ticket. Lo que no se envía no cambia; null en un dato lo quita, y null entero los quita todos. ${PURCHASE_RULES}`),
});

/** FOGARR_MAX_UPLOAD_MB llega como mucho a 200; el límite real lo aplican `bodyLimit` y la subida. */
const MAX_BASE64_CHARS = Math.ceil((200 * 1024 * 1024) / 3) * 4;

/** Sin expresiones con retroceso: el texto puede medir decenas de megabytes. */
function isBase64(text: string): boolean {
  const padding = text.endsWith("==") ? 2 : text.endsWith("=") ? 1 : 0;
  return text.length > 0 && text.length % 4 === 0 && !/[^A-Za-z0-9+/]/.test(padding === 0 ? text : text.slice(0, -padding));
}

export const receiptScanSchema = z.object({
  imageBase64: z
    .string()
    .min(1)
    .max(MAX_BASE64_CHARS)
    .transform((text) => text.replace(/\s+/g, ""))
    .refine(isBase64, "No es base64 válido (solo el contenido, sin el prefijo «data:…;base64,»)")
    .describe("La foto del ticket en base64 estándar, sin el prefijo «data:…;base64,»."),
  mimeType: z.enum(["image/jpeg", "image/png", "image/webp"]).describe("Formato de la foto."),
});
