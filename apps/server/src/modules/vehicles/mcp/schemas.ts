import { z } from "zod";
import { costOptionsSchema, createOdometerReadingSchema, createRefuelSchema, createServiceRecordSchema, idSchema, rangeInputSchema } from "@fogarr/module-vehicles/domain/types";

// Entradas de las herramientas MCP de Vehículos (docs/spec/05-vehiculos.md, apartado 5.2): los
// esquemas del dominio con cada campo descrito, solo con lo que un agente puede rellenar (sin fotos) y
// sin claves desconocidas dentro de los objetos anidados.

const refuel = createRefuelSchema.shape;
const reading = createOdometerReadingSchema.shape;
const record = createServiceRecordSchema.shape;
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
  workshop: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .optional()
    .describe("Nombre del taller. Enlaza el contacto que coincida; si hay varios, falla y devuelve los candidatos (repite con workshopContactId), y si no hay ninguno, lo crea en la agenda."),
  workshopContactId: idSchema.optional().describe("El taller, si ya conoces su id (core_find_contact). No lo envíes junto con workshop."),
  isSelfService: record.isSelfService.describe("true: lo hizo alguien de casa, sin taller."),
  description: record.description.describe("Detalles, piezas, recomendaciones."),
  amountCents: record.amountCents.describe("Importe en céntimos ENTEROS: 95,00 € = 9500."),
  servicePlanIds: record.servicePlanIds.describe("Mantenimientos periódicos que cumple (servicePlans de vehicles_get_vehicle): su próxima fecha se cuenta desde este trabajo."),
  warrantyUntilDate: record.warrantyUntilDate.describe("Hasta cuándo está garantizada la reparación, AAAA-MM-DD."),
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
