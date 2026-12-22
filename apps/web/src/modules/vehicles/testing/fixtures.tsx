import type { ReactNode } from "react";
import { addToPlainDate, todayIn } from "@fogarr/core/lib/dates";
import type { InspectionDetail, PolicyDetail, RefuelDetail, ServiceRecordDetail } from "@fogarr/module-vehicles/contract";
import { vehiclesDescriptor } from "@fogarr/module-vehicles/descriptor";
import { VEHICLES_DEFAULT_SETTINGS, type VehiclesSettings } from "@fogarr/module-vehicles/domain/settings";
import type { Consumption, ContactRef, CostBreakdown, DueItem, Inspection, InsurancePolicy, OdometerReading, Refuel, ServicePlan, ServiceRecord, VehicleDetail, VehiclesOverview, VehicleTco } from "@fogarr/module-vehicles/domain/types";
import type { HouseholdView } from "@/core/household";

// Datos y servidor falso de las pruebas de las pantallas de Vehículos: contesta según el contrato y
// anota lo escrito.

export const TODAY = todayIn("Europe/Madrid", new Date());
export const daysFromToday = (days: number) => addToPlainDate(TODAY, { days });

const CORE = ["core.contact.read", "core.contact.create", "core.document.read", "core.attachment.upload"];
export const household = (overrides: Partial<HouseholdView> = {}): HouseholdView => ({
  id: "h1",
  name: "Casa",
  type: "HOME",
  status: "ACTIVE",
  icon: null,
  timezone: "Europe/Madrid",
  member: { id: "m1", displayName: "Ana", role: "OWNER" },
  modules: ["vehicles"],
  permissions: [...CORE, ...vehiclesDescriptor.permissions.map((permission) => permission.key)],
  ...overrides,
});
export const without = (...keys: string[]) => household({ permissions: household().permissions.filter((key) => !keys.includes(key)) });
/** El hogar tal como lo da el núcleo; con `expenses`, Gastos activo. */
export const householdDetail = (view: HouseholdView = household(), { expenses = false } = {}) => ({
  ...view,
  permissions: [...view.permissions, ...(expenses ? ["expenses.expense.create"] : [])],
  currency: "EUR",
  locale: "es",
  modules: [...view.modules, ...(expenses ? ["expenses"] : [])].map((id) => ({ id, enabled: true, allowed: true, name: id, icon: "Car", version: 1 })),
});

export const settings = (overrides: Partial<VehiclesSettings> = {}): VehiclesSettings => ({ ...VEHICLES_DEFAULT_SETTINGS, countryProfile: "ES", ...overrides });

const audit = { createdByMemberId: "m1", createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z", canUpdate: true, canDelete: true };

export const contact = (overrides: Partial<ContactRef> = {}): ContactRef => ({ id: "c1", name: "Talleres Ruiz", phone: "600 111 222", phoneAlt: null, emergencyPhone: null, archived: false, ...overrides });

/** Vale también como `Vehicle` (el del garaje). */
export const vehicle = (overrides: Partial<VehicleDetail> = {}): VehicleDetail => ({
  id: "v1",
  type: "CAR",
  name: "León",
  make: "Seat",
  model: "León",
  plate: "1234BCD",
  fuelType: "GASOLINE",
  currentOdometerKm: 61_200,
  currentOdometerDate: "2026-11-20",
  nextInspectionDate: null,
  archivedAt: null,
  photoAttachmentId: null,
  tracksOdometer: true,
  tracksEnergy: true,
  hasInspection: true,
  hasInsurance: true,
  hasTax: true,
  homeElectricityPriceMillis: null,
  drivers: [],
  isMine: false,
  status: "OK",
  overdueCount: 0,
  openIssueCount: 0,
  dueSoonCount: 0,
  nextDue: null,
  trim: null,
  modelYear: null,
  vin: null,
  firstRegistrationDate: null,
  registrationCountry: null,
  environmentalLabel: null,
  color: null,
  displacementCc: null,
  powerKw: null,
  fiscalHorsepower: null,
  tankCapacityMl: null,
  batteryCapacityWh: null,
  quickFacts: null,
  estimatedAnnualKm: null,
  nextInspectionSource: null,
  isInspectionExempt: false,
  isTaxExempt: false,
  ownershipKind: "OWNED",
  purchaseDate: null,
  purchasePriceCents: null,
  purchaseOdometerKm: null,
  estimatedValueCents: null,
  estimatedValueDate: null,
  archiveReason: null,
  disposalDate: null,
  salePriceCents: null,
  notes: null,
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
  usage: null,
  upcoming: [],
  currentPolicies: [],
  suggestedInspectionDate: null,
  pendingRecheck: null,
  averageConsumption: [],
  openIssues: [],
  canRemove: true,
  ...overrides,
});

export const due = (overrides: Partial<DueItem> = {}): DueItem => ({
  id: "inspection:v1",
  kind: "INSPECTION",
  vehicleId: "v1",
  vehicleName: "León",
  title: "ITV",
  status: "DUE_SOON",
  dueDate: daysFromToday(20),
  isEstimated: false,
  dueOdometerKm: null,
  remainingKm: null,
  path: "/vehicles/v1/inspections",
  ...overrides,
});

export const reading = (overrides: Partial<OdometerReading> = {}): OdometerReading => ({
  id: "o1",
  vehicleId: "v1",
  readingDate: "2026-11-20",
  odometerKm: 61_200,
  totalKm: 61_200,
  source: "MANUAL",
  previousFinalKm: null,
  note: null,
  sourcePath: null,
  ...audit,
  ...overrides,
});

export const refuel = (overrides: Partial<Refuel> = {}): Refuel => ({
  id: "r1",
  vehicleId: "v1",
  refuelDate: "2026-11-20",
  energyKind: "GASOLINE",
  quantityMilli: 38_400,
  amountCents: 5_603,
  unitPriceMillis: 1_459,
  odometerKm: 61_200,
  isFullTank: true,
  missedPrevious: false,
  chargeKind: null,
  station: null,
  notes: null,
  receiptAttachmentIds: [],
  segment: { distanceKm: 600, quantityMilli: 38_400, consumptionMilliPer100Km: 6_400, costCentsPer100Km: 934 },
  ...audit,
  ...overrides,
});
export const refuelDetail = (overrides: Partial<RefuelDetail> = {}): RefuelDetail => ({ ...refuel(), cost: null, warnings: [], ...overrides });

export const consumption = (overrides: Partial<Consumption> = {}): Consumption => ({ from: null, to: null, energies: [], combinedCostCentsPer100Km: null, months: [], currency: "EUR", ...overrides });

export const servicePlan = (overrides: Partial<ServicePlan> = {}): ServicePlan => ({
  id: "p1",
  vehicleId: "v1",
  title: "Cambio de aceite",
  intervalKm: 15_000,
  intervalMonths: 12,
  lastDoneDate: "2026-03-01",
  lastDoneOdometerKm: 60_000,
  isBaselineEstimated: false,
  lastServiceRecordId: null,
  isActive: true,
  notes: null,
  nextDueOdometerKm: 75_000,
  nextDueDate: "2027-03-01",
  estimatedKmDueDate: null,
  effectiveDueDate: "2027-03-01",
  remainingKm: 13_800,
  status: "OK",
  needsReadings: false,
  ...audit,
  ...overrides,
});

export const serviceRecord = (overrides: Partial<ServiceRecord> = {}): ServiceRecord => ({
  id: "s1",
  vehicleId: "v1",
  kind: "MAINTENANCE",
  serviceDate: "2026-11-10",
  odometerKm: 61_000,
  title: "Cambio de aceite",
  workshopContactId: null,
  workshopContact: null,
  isSelfService: false,
  description: null,
  amountCents: null,
  warrantyUntilDate: null,
  warrantyUntilKm: null,
  needsReview: false,
  plans: [],
  issue: null,
  invoiceAttachmentIds: [],
  photoAttachmentIds: [],
  ...audit,
  ...overrides,
});
export const serviceRecordDetail = (overrides: Partial<ServiceRecordDetail> = {}): ServiceRecordDetail => ({ ...serviceRecord(), cost: null, warnings: [], ...overrides });

export const inspection = (overrides: Partial<Inspection> = {}): Inspection => ({
  id: "i1",
  vehicleId: "v1",
  inspectionDate: "2026-10-10",
  result: "FAVORABLE",
  validUntilDate: "2028-10-10",
  recheckByDate: null,
  isPendingRecheck: false,
  stationContactId: null,
  stationContact: null,
  reportNumber: null,
  odometerKm: null,
  defects: null,
  amountCents: null,
  documentAttachmentIds: [],
  ...audit,
  ...overrides,
});
export const inspectionDetail = (overrides: Partial<InspectionDetail> = {}): InspectionDetail => ({ ...inspection(), cost: null, warnings: [], ...overrides });

export const policy = (overrides: Partial<InsurancePolicy> = {}): InsurancePolicy => ({
  id: "k1",
  vehicleId: "v1",
  insurerContactId: "c2",
  insurerContact: contact({ id: "c2", name: "Seguros Mar", phone: "900 100 200" }),
  policyNumber: "P-123",
  coverage: "THIRD_PARTY",
  excessCents: null,
  startDate: daysFromToday(-100),
  endDate: daysFromToday(265),
  amountCents: 32_000,
  paidOn: daysFromToday(-100),
  paymentFrequency: "ANNUAL",
  autoRenews: true,
  policyholderMemberId: null,
  assistanceContactId: null,
  assistanceContact: null,
  previousPolicyId: null,
  amountDeltaCents: null,
  notes: null,
  isCurrent: true,
  documentAttachmentIds: [],
  ...audit,
  ...overrides,
});
export const policyDetail = (overrides: Partial<PolicyDetail> = {}): PolicyDetail => ({ ...policy(), cost: null, warnings: [], ...overrides });

export const costBreakdown = (overrides: Partial<CostBreakdown> = {}): CostBreakdown => ({ from: daysFromToday(-365), to: TODAY, currency: "EUR", totalCents: 0, categories: [], months: [], entries: [], truncated: false, ...overrides });

export const overview = (overrides: Partial<VehiclesOverview> = {}): VehiclesOverview => ({ upcoming: [], openIssues: [], vehicleCount: 1, suggestedVehicleId: "v1", ...overrides });

export const page = (items: unknown[], extra: Record<string, unknown> = {}) => Response.json({ items, nextCursor: null, ...extra });
export const conflict = (code: string, data?: unknown, status = 409) => Response.json({ defined: true, code, status, message: code, ...(data ? { data } : {}) }, { status });

const member = (id: string, displayName: string, isSelf = false) => ({ id, displayName, role: "MEMBER", status: "ACTIVE", hasAccount: true, isSelf, joinedAt: "2026-01-01T00:00:00.000Z", leftAt: null });

export const tco = (overrides: Partial<VehicleTco> = {}): VehicleTco => ({
  from: null,
  to: TODAY,
  currency: "EUR",
  purchasePriceCents: null,
  currentValueCents: null,
  depreciationBasis: null,
  depreciationCents: null,
  usageCents: 0,
  totalCents: 0,
  categories: [],
  distanceKm: null,
  months: 12,
  costMillisPerKm: null,
  costCentsPerMonth: null,
  ...overrides,
});

type Reply = (url: URL, body: unknown) => Response;
/** Las respuestas dadas (`"GET /vehicles/vehicles/v1"`) mandan sobre las de por defecto. */
export function fakeServer(replies: Record<string, Reply> = {}) {
  const reads: string[] = [];
  const writes: Array<[string, unknown]> = [];
  const defaults: Record<string, Reply> = {
    "GET ": () => Response.json(householdDetail()),
    "GET /vehicles/settings": () => Response.json(settings()),
    "GET /vehicles/overview": () => Response.json(overview()),
    "GET /vehicles/vehicles": () => page([vehicle()]),
    "GET /vehicles/vehicles/v1": () => Response.json(vehicle()),
    "GET /vehicles/vehicles/v1/odometer-readings": () => page([]),
    "GET /vehicles/vehicles/v1/refuels": () => page([]),
    "GET /vehicles/vehicles/v1/consumption": () => Response.json(consumption()),
    "GET /vehicles/vehicles/v1/service-plans": () => page([]),
    "GET /vehicles/vehicles/v1/service-records": () => page([]),
    "GET /vehicles/vehicles/v1/inspections": () => page([]),
    "GET /vehicles/vehicles/v1/insurance-policies": () => page([]),
    "GET /vehicles/vehicles/v1/costs": () => Response.json(costBreakdown()),
    "GET /vehicles/vehicles/v1/tco": () => Response.json(tco()),
    "GET /vehicles/vehicles/v1/papers": () => Response.json({ pinned: [], documents: [], records: [] }),
    "GET /vehicles/vehicles/v1/timeline": () => page([]),
    "GET /vehicles/vehicles/v1/issues": () => page([]),
    "GET /vehicles/vehicles/v1/tax-payments": () => page([]),
    "GET /vehicles/vehicles/v1/fines": () => page([]),
    "GET /vehicles/vehicles/v1/other-costs": () => page([]),
    "GET /members": () => page([member("m1", "Ana", true), member("m2", "Bea")]),
    "GET /attachments": () => page([]),
    "GET /contacts": () => page([]),
    "GET /documents": () => page([]),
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
    return (replies[key] ?? defaults[key])?.(url, body) ?? conflict("NOT_FOUND", undefined, 404);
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
