import { z } from "zod";
import {
  costOptionsSchema,
  createFineSchema,
  createInspectionSchema,
  createIssueSchema,
  createOdometerReadingSchema,
  createOtherCostSchema,
  createPolicySchema,
  createRefuelSchema,
  createServiceRecordSchema,
  createTaxPaymentSchema,
  idSchema,
  payFineSchema,
  rangeInputSchema,
} from "@fogarr/module-vehicles/domain/types";

// Entradas de las herramientas MCP de Vehículos (docs/spec/05-vehiculos.md, apartado 5.2): los
// esquemas del dominio con cada campo descrito, solo con lo que un agente puede rellenar (sin fotos) y
// sin claves desconocidas dentro de los objetos anidados.

const refuel = createRefuelSchema.shape;
const reading = createOdometerReadingSchema.shape;
const record = createServiceRecordSchema.shape;
const inspection = createInspectionSchema.shape;
const policy = createPolicySchema.shape;
const issue = createIssueSchema.shape;
const tax = createTaxPaymentSchema.shape;
const fine = createFineSchema.shape;
const other = createOtherCostSchema.shape;
const cost = costOptionsSchema.shape;
const range = rangeInputSchema.shape;

export const vehicle = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .describe("Vehículo: su nombre, su matrícula o su id (vehicles_list_vehicles). Si coincide más de uno, falla y devuelve los candidatos.");

const costOptions = z
  .strictObject({
    paidByMemberId: cost.paidByMemberId.describe("Quién lo ha pagado (core_get_household). Por defecto, la persona en cuyo nombre actúas."),
    createExpense: cost.createExpense.describe("false: no crear el gasto en Gastos. Por defecto, lo que digan los ajustes del hogar."),
  })
  .optional()
  .describe("Cómo pasa a Gastos. Solo cuenta si hay amountCents.");

const contactName = (what: string, idField: string) =>
  z.string().trim().min(1).max(120).optional().describe(`Nombre ${what}. Enlaza el contacto que coincida; si hay varios, falla y devuelve los candidatos (repite con ${idField}), y si no hay ninguno, lo crea en la agenda.`);

export const addRefuelInput = z.object({
  vehicle,
  quantityMilli: refuel.quantityMilli.describe("Cantidad en MILÉSIMAS de litro (kWh en una recarga, kg en gas natural): 40,5 L = 40500."),
  amountCents: refuel.amountCents.describe("Importe total en céntimos ENTEROS: 58,36 € = 5836."),
  unitPriceMillis: refuel.unitPriceMillis.describe("Precio por unidad en milésimas: 1,459 €/L = 1459. Con dos de los tres (cantidad, importe y precio) se calcula el que falta."),
  refuelDate: refuel.refuelDate.describe("Fecha, AAAA-MM-DD. Por defecto, hoy."),
  odometerKm: refuel.odometerKm.unwrap().unwrap().optional().describe("Lo que marcaba el cuentakilómetros. Sin él no se puede calcular el consumo: pregúntalo."),
  isFullTank: refuel.isFullTank.describe("false: no se llenó el depósito. Por defecto, lleno."),
  missedPrevious: refuel.missedPrevious.describe("true: antes de este hubo algún repostaje sin apuntar, así que el consumo de este tramo no vale."),
  energyKind: refuel.energyKind.describe("Solo si el vehículo usa más de una energía. Por defecto, la principal."),
  chargeKind: refuel.chargeKind.describe("Solo recargas eléctricas: dónde se hizo."),
  station: refuel.station.describe("Gasolinera o punto de recarga."),
  notes: refuel.notes,
  cost: costOptions,
});

export const addReadingInput = z.object({
  vehicle,
  odometerKm: reading.odometerKm.describe("Lo que marca el cuentakilómetros, en kilómetros enteros."),
  readingDate: reading.readingDate.describe("Fecha, AAAA-MM-DD. Por defecto, hoy."),
  note: reading.note,
});

export const addServiceRecordInput = z.object({
  vehicle,
  title: record.title.describe("Qué se le hizo: «Cambio de aceite y filtros»."),
  kind: record.kind.describe("Tipo de trabajo. Por defecto, mantenimiento."),
  serviceDate: record.serviceDate.describe("Fecha, AAAA-MM-DD. Por defecto, hoy."),
  odometerKm: record.odometerKm.describe("Kilómetros que tenía."),
  workshop: contactName("del taller", "workshopContactId"),
  workshopContactId: idSchema.optional().describe("El taller, si ya conoces su id (core_find_contact). No lo envíes junto con workshop."),
  isSelfService: record.isSelfService.describe("true: lo hizo alguien de casa, sin taller."),
  description: record.description.describe("Detalles, piezas, recomendaciones."),
  amountCents: record.amountCents.describe("Importe en céntimos ENTEROS: 95,00 € = 9500."),
  servicePlanIds: record.servicePlanIds.describe("Mantenimientos periódicos que cumple (servicePlans de vehicles_get_vehicle): su próxima fecha se cuenta desde este trabajo."),
  warrantyUntilDate: record.warrantyUntilDate.describe("Hasta cuándo está garantizada la reparación, AAAA-MM-DD."),
  cost: costOptions,
});

export const addInspectionInput = z.object({
  vehicle,
  result: inspection.result.describe("Resultado: FAVORABLE, FAVORABLE_WITH_DEFECTS (defectos leves), UNFAVORABLE (hay que volver) o NEGATIVE (no puede circular)."),
  inspectionDate: inspection.inspectionDate.describe("Fecha en que se pasó, AAAA-MM-DD. Por defecto, hoy."),
  validUntilDate: inspection.validUntilDate.describe("Favorable: hasta cuándo vale, AAAA-MM-DD; pasa a ser la próxima fecha. Sin ella, la que proponga el perfil de país, si puede."),
  recheckByDate: inspection.recheckByDate.describe("No favorable: último día para repetirla, AAAA-MM-DD."),
  station: contactName("de la estación", "stationContactId"),
  stationContactId: idSchema.optional().describe("La estación, si ya conoces su id (core_find_contact). No lo envíes junto con station."),
  odometerKm: inspection.odometerKm.describe("Kilómetros que tenía."),
  defects: inspection.defects.describe("Defectos anotados."),
  reportNumber: inspection.reportNumber.describe("Número del informe."),
  amountCents: inspection.amountCents.describe("Importe en céntimos ENTEROS: 45,00 € = 4500."),
  cost: costOptions,
});

export const addPolicyInput = z.object({
  vehicle,
  insurer: contactName("de la aseguradora", "insurerContactId"),
  insurerContactId: idSchema.optional().describe("La aseguradora, si ya conoces su id (core_find_contact). Hace falta insurer o insurerContactId, no los dos."),
  startDate: policy.startDate.describe("Primer día de cobertura, AAAA-MM-DD."),
  endDate: policy.endDate.describe("Último día de cobertura, AAAA-MM-DD."),
  amountCents: policy.amountCents.describe("Prima total del periodo en céntimos ENTEROS: 320,50 € = 32050."),
  paidOn: policy.paidOn.describe("Cuándo se ha PAGADO la prima, AAAA-MM-DD: es la fecha de su coste, aunque la póliza empiece después. Nunca futura; por defecto, hoy. Solo con amountCents."),
  coverage: policy.coverage.describe("Cobertura. Por defecto, a terceros."),
  policyNumber: policy.policyNumber.describe("Número de póliza."),
  excessCents: policy.excessCents.describe("Franquicia en céntimos ENTEROS."),
  paymentFrequency: policy.paymentFrequency.describe("Cada cuánto se paga. Por defecto, una vez al año."),
  autoRenews: policy.autoRenews.describe("false: no se renueva sola. Por defecto, sí."),
  notes: policy.notes,
  cost: costOptions,
});

export const reportIssueInput = z.object({
  vehicle,
  title: issue.title.describe("Qué le pasa: «Ruido al frenar»."),
  severity: issue.severity.describe("LOW, MEDIUM (por defecto), HIGH o IMMOBILIZED (no puede circular)."),
  description: issue.description.describe("Detalles: cuándo ocurre, desde cuándo, qué testigo se enciende."),
  occurredDate: issue.occurredDate.describe("Desde cuándo, AAAA-MM-DD. Por defecto, hoy."),
  odometerKm: issue.odometerKm.describe("Kilómetros que tenía."),
});

export const payTaxInput = z.object({
  vehicle,
  year: tax.year.describe("Año del impuesto, no el del pago."),
  amountCents: tax.amountCents.unwrap().unwrap().optional().describe("Lo pagado, en céntimos ENTEROS: 68,20 € = 6820. Solo se puede omitir si ese año ya tiene un importe apuntado."),
  paidOn: tax.paidOn.describe("Cuándo se pagó, AAAA-MM-DD. Nunca futura; por defecto, hoy."),
  cost: costOptions,
});

export const listFinesInput = z.object({ vehicle });

export const addFineInput = z.object({
  vehicle,
  description: fine.description.describe("Por qué: «Exceso de velocidad»."),
  fullAmountCents: fine.fullAmountCents.describe("Importe SIN descuento, en céntimos ENTEROS: 100,00 € = 10000."),
  offenseDate: fine.offenseDate.describe("Fecha de la infracción, AAAA-MM-DD. Por defecto, hoy."),
  notifiedOn: fine.notifiedOn.describe("Cuándo llegó la notificación, AAAA-MM-DD."),
  reducedAmountCents: fine.reducedAmountCents.describe("Importe con pronto pago, en céntimos ENTEROS, si lo dice la notificación."),
  reducedUntilDate: fine.reducedUntilDate.describe("Último día del pronto pago, AAAA-MM-DD: con él, fogarr avisa antes de que acabe."),
  driverMemberId: fine.driverMemberId.describe("Quién conducía (core_get_household), si se sabe."),
  pointsDeducted: fine.pointsDeducted.describe("Puntos que quita."),
  authority: fine.authority.describe("Quién la pone: DGT, ayuntamiento…"),
  referenceNumber: fine.referenceNumber.describe("Número de expediente."),
  location: fine.location,
  notes: fine.notes,
});

export const payFineInput = z.object({
  vehicle,
  fineId: idSchema.describe("La multa: su id sale de vehicles_list_fines."),
  amountCents: payFineSchema.shape.amountCents.describe("Lo pagado, en céntimos ENTEROS. Por defecto, el reducido si ese día aún valía y, si no, el completo."),
  paidOn: payFineSchema.shape.paidOn.describe("Cuándo se pagó, AAAA-MM-DD. Nunca futura; por defecto, hoy."),
  cost: costOptions.describe("Cómo pasa a Gastos. Una multa NO pasa si no se pide con createExpense: true (o lo dicen los ajustes del hogar)."),
});

export const addOtherCostInput = z.object({
  vehicle,
  description: other.description.describe("Qué se ha pagado: «Peaje AP-9»."),
  amountCents: other.amountCents.describe("Importe en céntimos ENTEROS: 12,30 € = 1230."),
  kind: other.kind.describe("Aparcamiento, peaje, lavado, accesorio, financiación, alquiler, asistencia u otro (por defecto)."),
  costDate: other.costDate.describe("Fecha, AAAA-MM-DD. Por defecto, hoy."),
  odometerKm: other.odometerKm.describe("Kilómetros que tenía. Solo un dato: para apuntar una lectura, vehicles_add_odometer_reading."),
  cost: costOptions,
});

export const upcomingInput = z.object({
  vehicle: vehicle.optional().describe("Solo los de este vehículo (nombre, matrícula o id)."),
  withinDays: z.number().int().min(0).max(730).optional().describe("Los próximos N días, además de lo vencido; por defecto, 90."),
});

export const costsInput = z.object({
  vehicle,
  from: range.from.describe("Desde, AAAA-MM-DD. Sin fechas, los últimos 12 meses."),
  to: range.to.describe("Hasta, AAAA-MM-DD, incluido."),
  all: z.boolean().optional().describe("true: todo el historial."),
});
