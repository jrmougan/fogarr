import { z } from "zod";
import {
  costInputSchema,
  createDewormingSchema,
  createSupplyPurchaseSchema,
  createVaccinationSchema,
  createVisitSchema,
  createWeightSchema,
  idSchema,
  logCareSchema,
  logDoseSchema,
  MAX_WEIGHT_GRAMS,
  petCostsInputSchema,
  timeSchema,
  upcomingInputSchema,
} from "@fogarr/module-pets/domain/types";

// Entradas de las herramientas MCP de Mascotas (docs/spec/04-mascotas.md, apartado 5.3): los esquemas del
// dominio con cada campo descrito, solo con lo que un agente puede rellenar (sin fotos ni documentos).

const weight = createWeightSchema.shape;
const vaccination = createVaccinationSchema.shape;
const deworming = createDewormingSchema.shape;
const visit = createVisitSchema.shape;
const purchase = createSupplyPurchaseSchema.shape;
const dose = logDoseSchema.shape;
const care = logCareSchema.shape;
const cost = costInputSchema.shape;
const costs = petCostsInputSchema.shape;

const named = (description: string) => z.string().trim().min(1).max(120).describe(description);

export const pet = named("Mascota: su nombre o su id (pets_list_pets). Si coincide más de una, falla y devuelve las candidatas.");
const onlyOf = pet.optional().describe("De qué mascota (nombre o id). Solo hace falta para distinguir.");
const weightKg = z.number().min(0.001).max(MAX_WEIGHT_GRAMS / 1000);
const carePlanId = idSchema.optional().describe("La pauta preventiva que cumple: su próxima fecha se cuenta desde este registro y su aviso se cierra. Está en carePlans de pets_get_pet, en pets_list_upcoming_care y, si contestan a un aviso, en su enlace (carePlan=…). No la elijas por tu cuenta si hay dudas.");
const vet = z.string().trim().min(1).max(120).optional().describe("Nombre de la clínica. Enlaza el contacto que coincida; si hay varios, falla y devuelve los candidatos (repite con vetContactId), y si no hay ninguno, lo crea en la agenda.");
const vetContactId = idSchema.optional().describe("La clínica, si ya conoces su id (core_find_contact). No lo envíes junto con vet.");

/** El coste, plano: `costOf` de `tools.ts` lo vuelve a juntar. */
const paid = {
  amountCents: cost.amountCents.optional().describe("Lo que costó, en céntimos ENTEROS: 45,00 € = 4500."),
  paidByMemberId: cost.paidByMemberId.describe("Quién lo ha pagado (core_get_household). Por defecto, la persona en cuyo nombre actúas. Solo con amountCents."),
  createExpense: cost.createExpense.describe("false: no crear el gasto en Gastos. Por defecto, lo que digan los ajustes del hogar. Solo con amountCents."),
};

export const recordWeightInput = z.object({
  pet,
  weightKg: weightKg.describe("Peso en KILOGRAMOS: 12,4 kg = 12.4."),
  measuredOn: weight.measuredOn.describe("Fecha, AAAA-MM-DD. Por defecto, hoy."),
  notes: weight.notes,
});

export const recordVaccinationInput = z.object({
  pet,
  name: vaccination.name.describe("La vacuna, tal como la dice la persona o la cartilla."),
  administeredOn: vaccination.administeredOn.describe("Cuándo se puso, AAAA-MM-DD. Por defecto, hoy."),
  carePlanId,
  validUntilDate: vaccination.validUntilDate.describe("Hasta cuándo vale, AAAA-MM-DD, solo si lo pone la cartilla. No la calcules."),
  productName: vaccination.productName.describe("Nombre comercial."),
  batchNumber: vaccination.batchNumber.describe("Lote."),
  vet,
  vetContactId,
  notes: vaccination.notes,
});

export const recordDewormingInput = z.object({
  pet,
  type: deworming.type.describe("INTERNAL (interna), EXTERNAL (externa) o BOTH (las dos). Con carePlanId tiene que incluir la de la pauta."),
  administeredOn: deworming.administeredOn.describe("Cuándo se puso, AAAA-MM-DD. Por defecto, hoy."),
  carePlanId,
  productName: deworming.productName.describe("Producto."),
  protectedUntilDate: deworming.protectedUntilDate.describe("Hasta cuándo protege, AAAA-MM-DD, solo si lo dice el envase o el veterinario. No la calcules."),
  vet,
  vetContactId,
  notes: deworming.notes,
});

export const recordVisitInput = z.object({
  pet,
  visitId: idSchema.optional().describe("La cita ya programada a la que han ido (visitId de pets_list_upcoming_care): pasa a hecha sin duplicarse y conserva lo que no envíes. Sin él, se crea una visita nueva."),
  visitDate: visit.visitDate.optional().describe("Fecha de la visita, AAAA-MM-DD, nunca futura. Por defecto, hoy; con visitId, el día de la cita."),
  reason: visit.reason.describe("Motivo. Por defecto, revisión (CHECKUP); con visitId, el de la cita."),
  reasonText: visit.reasonText.describe("El motivo con sus palabras."),
  vet,
  vetContactId,
  vetName: visit.vetName.describe("Quién la atendió, si no es la clínica."),
  diagnosis: visit.diagnosis.describe("Lo que dijo el veterinario, tal como lo cuenta la persona. No lo interpretes ni lo completes."),
  notes: visit.notes,
  weightKg: weightKg.optional().describe("Lo que pesó en la visita, en KILOGRAMOS."),
  followUpDate: visit.followUpDate.describe("Volver el…, AAAA-MM-DD, si lo dijo el veterinario: fogarr avisará."),
  carePlanId,
  ...paid,
});

export const recordSupplyPurchaseInput = z.object({
  supply: named("Suministro (pienso, arena…): su nombre o su id. Tiene que existir ya en fogarr. Si no coincide ninguno o coincide más de uno, falla y devuelve los que hay (candidates)."),
  pet: onlyOf,
  purchasedOn: purchase.purchasedOn.describe("Cuándo se compró, AAAA-MM-DD, nunca futura. Por defecto, hoy."),
  packages: purchase.packages.describe("Cuántos ENVASES, no kilos ni unidades. Por defecto, 1."),
  notes: purchase.notes,
  ...paid,
});

const when = {
  time: timeSchema.optional().describe("A qué hora TOCABA, HH:MM, no a la que se hizo."),
  loggedAt: dose.loggedAt.describe("Cuándo se hizo de verdad, instante ISO 8601 con zona. Por defecto, ahora."),
};

export const logDoseInput = z.object({
  medication: named("Medicación: su nombre o su id (medications de pets_get_pet). Si coincide más de una, falla y devuelve las candidatas."),
  pet: onlyOf,
  status: dose.status.describe("GIVEN: dada. SKIPPED: no se dio."),
  ...when,
  date: costs.from.describe("Día de la toma prevista, AAAA-MM-DD. Por defecto, hoy."),
  unscheduled: z.boolean().optional().describe("true: una toma de más, fuera de las previstas. No cierra ningún aviso. En «si hace falta» no es necesario."),
  notes: dose.notes,
});

export const undoDoseInput = z.object({
  doseId: idSchema.describe("Id de la marca: el id que devolvió pets_log_dose, o log.id de la toma en pets_get_pet (today.items; con date, las de otro día). No es el de la medicación."),
});

export const getPetInput = z.object({
  pet,
  date: costs.from.describe("Día del que ver las tomas y rutinas (today), AAAA-MM-DD. Por defecto, hoy."),
});

export const logCareInput = z.object({
  routine: named("Rutina: su título o su id (careTasks de pets_get_pet). Sin ella, se apunta un cuidado suelto y hace falta kind.").optional(),
  pet: onlyOf,
  kind: care.kind.describe("Solo en un cuidado suelto: paseo, comida, cepillado, juego, arenero u otro."),
  title: care.title.describe("Solo en un cuidado suelto: «Paseo extra»."),
  status: care.status.optional().describe("DONE: hecho (por defecto). SKIPPED: no se hizo."),
  ...when,
  date: care.forDate.describe("Día, AAAA-MM-DD. Por defecto, hoy."),
  notes: care.notes,
});

export const upcomingInput = z.object({
  pet: pet.optional().describe("Solo los de esta mascota (nombre o id)."),
  days: upcomingInputSchema.shape.days.describe("Los próximos N días, además de lo vencido; por defecto, 30."),
});

export const costsInput = z.object({
  pet,
  from: costs.from.describe("Desde, AAAA-MM-DD. Sin fechas, desde siempre."),
  to: costs.to.describe("Hasta, AAAA-MM-DD, incluido."),
});
