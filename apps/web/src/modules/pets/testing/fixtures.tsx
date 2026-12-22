import type { ReactNode } from "react";
import { addToPlainDate, todayIn } from "@fogarr/core/lib/dates";
import type { VetVisitDetail } from "@fogarr/module-pets/client/use-visit-form";
import { petsDescriptor } from "@fogarr/module-pets/descriptor";
import { PETS_DEFAULT_SETTINGS, type PetsSettings } from "@fogarr/module-pets/domain/settings";
import type { CarePlan, CareTask, ContactRef, Deworming, Medication, MedicationDetail, PetCosts, PetDetail, TimelineItem, Today, TodayItem, UnconfirmedDose, UpcomingItem, Vaccination, WeightEntry } from "@fogarr/module-pets/domain/types";
import type { HouseholdView } from "@/core/household";

// Datos y servidor falso de las pruebas de las pantallas de Mascotas: contesta según el contrato y anota
// lo escrito. Ejemplos neutros a propósito: nada de vacunas, dosis ni periodicidades de verdad.

export const TODAY = todayIn("Europe/Madrid", new Date());
export const daysFromToday = (days: number) => addToPlainDate(TODAY, { days });

const CORE = ["core.contact.read", "core.contact.create", "core.document.read", "core.document.create", "core.attachment.upload"];
export const household = (overrides: Partial<HouseholdView> = {}): HouseholdView => ({
  id: "h1",
  name: "Casa",
  type: "HOME",
  status: "ACTIVE",
  icon: null,
  timezone: "Europe/Madrid",
  member: { id: "m1", displayName: "Ana", role: "OWNER" },
  modules: ["pets"],
  permissions: [...CORE, ...petsDescriptor.permissions.map((permission) => permission.key)],
  ...overrides,
});
export const without = (...keys: string[]) => household({ permissions: household().permissions.filter((key) => !keys.includes(key)) });
/** Lo que puede LIMITED con acceso de escritura: ver, pesar y marcar; ni registros de salud ni dinero. */
export const limited = () =>
  household({
    member: { id: "m1", displayName: "Ana", role: "LIMITED" },
    permissions: ["core.contact.read", "core.document.read", ...petsDescriptor.permissions.filter((permission) => permission.minRole === "LIMITED").map((permission) => permission.key)],
  });
/** El hogar tal como lo da el núcleo; con `expenses`, Gastos activo. */
export const householdDetail = (view: HouseholdView = household(), { expenses = false } = {}) => ({
  ...view,
  permissions: [...view.permissions, ...(expenses ? ["expenses.expense.create"] : [])],
  currency: "EUR",
  locale: "es",
  modules: [...view.modules, ...(expenses ? ["expenses"] : [])].map((id) => ({ id, enabled: true, allowed: true, name: id, icon: "PawPrint", version: 1 })),
});

export const settings = (overrides: Partial<PetsSettings> = {}): PetsSettings => ({ ...PETS_DEFAULT_SETTINGS, ...overrides });

const audit = { createdByMemberId: "m1", createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z", canUpdate: true, canDelete: true, documentCount: 0, expenseDocumentCount: 0 };

export const contact = (overrides: Partial<ContactRef> = {}): ContactRef => ({ id: "c1", name: "Clínica Sol", phone: "600 111 222", phoneAlt: null, emergencyPhone: null, archived: false, ...overrides });

/** Vale también como `Pet` (el de la lista). */
export const pet = (overrides: Partial<PetDetail> = {}): PetDetail => ({
  id: "p1",
  name: "Nube",
  speciesKey: "dog",
  speciesCustom: null,
  speciesName: "Perro",
  breed: null,
  sex: "FEMALE",
  status: "ACTIVE",
  statusDate: null,
  birthDate: null,
  isBirthDateApproximate: false,
  photoAttachmentId: null,
  weightGrams: null,
  weighedOn: null,
  nextCare: null,
  overdueCount: 0,
  missingIdentification: false,
  isNeutered: null,
  arrivalDate: null,
  description: null,
  microchipNumber: "941000000000001",
  microchipDate: null,
  microchipLocation: null,
  passportNumber: null,
  registryName: null,
  registryNumber: null,
  allergies: null,
  chronicConditions: null,
  notes: null,
  primaryCarerMemberId: null,
  primaryVetContactId: null,
  primaryVetContact: null,
  upcoming: [],
  activeMedications: [],
  passportDocumentId: null,
  healthBookletDocumentId: null,
  ...audit,
  ...overrides,
});

export const upcoming = (overrides: Partial<UpcomingItem> = {}): UpcomingItem => ({
  id: "carePlan:cp1",
  kind: "CARE_PLAN",
  petId: "p1",
  petName: "Nube",
  title: "Vacuna A",
  status: "DUE_SOON",
  dueDate: daysFromToday(20),
  dueAt: null,
  isRequired: false,
  path: "/pets/p1/care-plans/cp1",
  ...overrides,
});

export const weight = (overrides: Partial<WeightEntry> = {}): WeightEntry => ({
  id: "w1",
  petId: "p1",
  measuredOn: "2026-11-20",
  weightGrams: 7_250,
  changeGrams: null,
  visitId: null,
  notes: null,
  recordedByMemberId: "m1",
  createdAt: "2026-11-20T10:00:00.000Z",
  canDelete: true,
  ...overrides,
});

export const carePlan = (overrides: Partial<CarePlan> = {}): CarePlan => ({
  id: "cp1",
  petId: "p1",
  kind: "VACCINATION",
  name: "Vacuna A",
  templateKey: null,
  intervalValue: 5,
  intervalUnit: "MONTH",
  isRequired: false,
  lastDoneOn: null,
  baselineDoneOn: null,
  nextDueDate: null,
  isDueDateManual: false,
  status: null,
  leadTimeDays: [14, 3],
  isActive: true,
  notes: null,
  ...audit,
  ...overrides,
});

const record = { visitId: null, contactId: null, contact: null, notes: null, carePlanId: null, carePlanName: null, ...audit };
export const vaccination = (overrides: Partial<Vaccination> = {}): Vaccination => ({
  id: "va1",
  petId: "p1",
  administeredOn: "2026-11-10",
  name: "Vacuna A",
  targets: [],
  productName: null,
  manufacturer: null,
  batchNumber: null,
  validUntilDate: null,
  administeredBy: null,
  photoAttachmentIds: [],
  ...record,
  ...overrides,
});
export const deworming = (overrides: Partial<Deworming> = {}): Deworming => ({
  id: "de1",
  petId: "p1",
  administeredOn: "2026-11-10",
  type: "INTERNAL",
  productName: "Producto A",
  form: null,
  weightGrams: null,
  protectedUntilDate: null,
  ...record,
  ...overrides,
});

export const visit = (overrides: Partial<VetVisitDetail> = {}): VetVisitDetail => ({
  id: "vi1",
  petId: "p1",
  petName: "Nube",
  status: "COMPLETED",
  visitDate: "2026-11-10",
  startsAt: null,
  startTime: null,
  reason: "CHECKUP",
  reasonText: null,
  contactId: null,
  contact: null,
  vetName: null,
  diagnosis: null,
  notes: null,
  followUpDate: null,
  carePlanId: null,
  carePlanName: null,
  weightGrams: null,
  documentAttachmentIds: [],
  invoiceAttachmentIds: [],
  cost: null,
  records: [],
  ...audit,
  ...overrides,
});

export const medication = (overrides: Partial<Medication> = {}): Medication => ({
  id: "me1",
  petId: "p1",
  petName: "Nube",
  name: "Pastilla A",
  reason: null,
  dose: null,
  route: null,
  schedule: "DAILY_TIMES",
  timesOfDay: ["08:00"],
  intervalHours: null,
  intervalDays: null,
  startDate: TODAY,
  firstDoseAt: null,
  endDate: null,
  withFood: null,
  instructions: null,
  status: "ACTIVE",
  visitId: null,
  nextDoseAt: null,
  unconfirmedCount: 0,
  ...audit,
  ...overrides,
});
export const medicationDetail = (overrides: Partial<MedicationDetail> = {}): MedicationDetail => ({ ...medication(), today: [], unconfirmedDoses: [], adherence: { given: 0, skipped: 0, unconfirmed: 0, planned: 0 }, ...overrides });

export const careTask = (overrides: Partial<CareTask> = {}): CareTask => ({
  id: "ct1",
  petId: "p1",
  petName: "Nube",
  kind: "WALK",
  title: "Paseo de la mañana",
  daysOfWeek: [1, 2, 3, 4, 5, 6, 7],
  timesOfDay: ["08:00"],
  assignment: "ANYONE",
  assigneeMemberIds: [],
  rotation: null,
  notifyAfterMinutes: null,
  showInCalendar: false,
  isActive: true,
  ...audit,
  ...overrides,
});

export const todayItem = (overrides: Partial<TodayItem> = {}): TodayItem => ({
  id: `routine:ct1:${TODAY}:08:00`,
  kind: "ROUTINE",
  petId: "p1",
  petName: "Nube",
  title: "Paseo de la mañana",
  detail: null,
  careKind: "WALK",
  medicationId: null,
  careTaskId: "ct1",
  time: "08:00",
  scheduledAt: `${TODAY}T07:00:00.000Z`,
  assigneeMemberIds: [],
  status: "PENDING",
  log: null,
  ...overrides,
});
export const unconfirmedDose = (overrides: Partial<UnconfirmedDose> = {}): UnconfirmedDose => ({ medicationId: "me1", medicationName: "Pastilla A", dose: null, petId: "p1", petName: "Nube", scheduledAt: `${daysFromToday(-1)}T19:00:00.000Z`, ...overrides });
export const todayView = (overrides: Partial<Today> = {}): Today => ({ date: TODAY, items: [], unconfirmedDoses: [], ...overrides });

export const timelineItem = (overrides: Partial<TimelineItem> = {}): TimelineItem => ({ id: "va1", kind: "VACCINATION", date: "2026-11-10", title: "Vacuna A", subtitle: null, status: null, attachmentCount: 0, path: "/pets/p1?tab=health&record=va1", ...overrides });

export const petCosts = (overrides: Partial<PetCosts> = {}): PetCosts => ({ currency: "EUR", from: null, to: null, totalCents: 0, yearToDateCents: 0, last12MonthsCents: 0, byOrigin: [], ...overrides });

/** El coste de una visita, como lo da el núcleo. */
export const visitCost = (overrides: Partial<NonNullable<VetVisitDetail["cost"]>> = {}): NonNullable<VetVisitDetail["cost"]> => ({
  id: "x1",
  source: { moduleId: "pets", entityType: "vetVisit", entityId: "vi1" },
  subject: { moduleId: "pets", entityType: "pet", entityId: "p1" },
  amountCents: 6_000,
  currency: "EUR",
  date: "2026-11-10",
  description: "Visita al veterinario",
  categoryHint: "pets",
  paidByMemberId: "m1",
  status: "UNLINKED",
  link: null,
  createdAt: "2026-11-10T10:00:00.000Z",
  updatedAt: "2026-11-10T10:00:00.000Z",
  ...overrides,
});

export const page = (items: unknown[], extra: Record<string, unknown> = {}) => Response.json({ items, nextCursor: null, ...extra });
export const created = (body: unknown) => Response.json(body, { status: 201 });
export const conflict = (code: string, data?: unknown, status = 409) => Response.json({ defined: true, code, status, message: code, ...(data ? { data } : {}) }, { status });

const member = (id: string, displayName: string, isSelf = false) => ({ id, displayName, role: "MEMBER", status: "ACTIVE", hasAccount: true, isSelf, joinedAt: "2026-01-01T00:00:00.000Z", leftAt: null });

type Reply = (url: URL, body: unknown) => Response | Promise<Response>;
/** Las respuestas dadas (`"GET /pets/pets/p1"`) mandan sobre las de por defecto. */
export function fakeServer(replies: Record<string, Reply> = {}) {
  const reads: string[] = [];
  const writes: Array<[string, unknown]> = [];
  const defaults: Record<string, Reply> = {
    "GET ": () => Response.json(householdDetail()),
    "GET /pets/settings": () => Response.json(settings()),
    "GET /pets/pets": () => page([pet()]),
    "GET /pets/pets/p1": () => Response.json(pet()),
    "GET /pets/pets/p1/timeline": () => page([]),
    "GET /pets/pets/p1/costs": () => Response.json(petCosts()),
    "GET /pets/weights": () => page([]),
    "GET /pets/care-plan-templates": () => Response.json({ items: [] }),
    "GET /pets/care-plans": () => page([]),
    "GET /pets/vaccinations": () => page([]),
    "GET /pets/dewormings": () => page([]),
    "GET /pets/medications": () => page([]),
    "GET /pets/medication-doses": () => page([]),
    "GET /pets/visits": () => page([]),
    "GET /pets/care-tasks": () => page([]),
    "GET /pets/diets": () => page([]),
    "GET /pets/supplies": () => page([]),
    "GET /pets/supply-purchases": () => page([]),
    "GET /list-proposals": () => page([], { targets: [], canDecide: false }),
    "GET /pets/today": () => Response.json(todayView()),
    "GET /pets/upcoming": () => Response.json({ items: [] }),
    "GET /pets/insurance-policies": () => page([]),
    "GET /pets/service-records": () => page([]),
    "GET /pets/costs/summary": () => Response.json({ currency: "EUR", from: null, to: null, totalCents: 0, pets: [], sharedCents: 0, otherCents: 0 }),
    "GET /members": () => page([member("m1", "Ana", true), member("m2", "Bea")]),
    "GET /attachments": () => page([]),
    "GET /contacts": () => page([]),
    "GET /documents": () => page([]),
    "GET /costs": () => page([], { summary: { count: 0, totalCents: 0, linkableCount: 0 } }),
    "POST /entities/resolve": () => Response.json({ items: [] }),
  };
  const fetch = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const key = `${request.method} ${url.pathname.replace("/api/v1/households/h1", "")}`;
    const text = request.method === "GET" ? "" : await request.text();
    const body: unknown = text ? JSON.parse(text) : null;
    // Resolver entidades es una lectura, aunque vaya por POST.
    if (request.method === "GET" || key === "POST /entities/resolve") reads.push(`${key}${url.search}`);
    else writes.push([key, body]);
    return (await (replies[key] ?? defaults[key])?.(url, body)) ?? conflict("NOT_FOUND", undefined, 404);
  };
  return { fetch, reads, writes };
}

/** Doble del enrutador: `<a>` con la ruta resuelta y su búsqueda. */
export const routerMock = {
  Link: ({ to, params, search, children, activeOptions: _active, replace: _replace, ...rest }: { to: string; params?: Record<string, string>; search?: Record<string, unknown>; children: ReactNode; activeOptions?: unknown; replace?: boolean }) => (
    <a href={to.replace(/\$(\w+)/g, (_, key: string) => params?.[key] ?? "") + (search && Object.keys(search).length > 0 ? `?${new URLSearchParams(search as Record<string, string>).toString()}` : "")} {...rest}>
      {children}
    </a>
  ),
  useRouter: () => ({ history: { push: () => undefined } }),
};
