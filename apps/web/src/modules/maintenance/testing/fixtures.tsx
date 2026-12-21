import type { ReactNode } from "react";
import type { Reminder } from "@fogarr/core/contract";
import { addToPlainDate, todayIn } from "@fogarr/core/lib/dates";
import { maintenanceDescriptor } from "@fogarr/module-maintenance/descriptor";
import type { BillDetail, Chore, InterventionDetail, Overview } from "@fogarr/module-maintenance/contract";
import { MAINTENANCE_DEFAULT_SETTINGS, type Asset, type Contract, type Issue, type Property, type Task, type Template } from "@fogarr/module-maintenance/domain/types";
import type { HouseholdView } from "@/core/household";

// Datos y servidor falso de las pruebas de las pantallas de Mantenimiento: contesta según el
// contrato y anota lo escrito.

export const TODAY = todayIn("Europe/Madrid", new Date());
export const daysFromToday = (days: number) => addToPlainDate(TODAY, { days });

const CORE = ["core.contact.read", "core.document.read", "core.attachment.upload", "core.reminder.complete"];
export const household = (overrides: Partial<HouseholdView> = {}): HouseholdView => ({
  id: "h1",
  name: "Casa",
  type: "HOME",
  status: "ACTIVE",
  icon: null,
  timezone: "Europe/Madrid",
  member: { id: "m1", displayName: "Ana", role: "OWNER" },
  modules: ["maintenance", "lists"],
  permissions: [...CORE, ...maintenanceDescriptor.permissions.map((permission) => permission.key)],
  ...overrides,
});
export const without = (...keys: string[]) => household({ permissions: household().permissions.filter((key) => !keys.includes(key)) });

export const property = (overrides: Partial<Property> = {}): Property => ({
  id: "p1",
  name: "Casa",
  kind: "MAIN_RESIDENCE",
  tenure: "OWNED",
  isDefault: true,
  city: null,
  sortOrder: 0,
  archivedAt: null,
  addressLine: null,
  postalCode: null,
  country: null,
  cadastralRef: null,
  builtYear: null,
  surfaceM2: null,
  notes: null,
  rooms: [{ id: "r1", propertyId: "p1", name: "Cocina", kindKey: "kitchen", kindName: "Cocina", floor: null, sortOrder: 0, assetCount: 1 }],
  assetCount: 1,
  activeTaskCount: 1,
  isEmpty: false,
  ...overrides,
});

export const task = (overrides: Partial<Task> = {}): Task => ({
  id: "t1",
  propertyId: "p1",
  propertyName: "Casa",
  assetId: null,
  assetName: null,
  roomId: null,
  roomName: null,
  title: "Limpiar filtros",
  status: "ACTIVE",
  priority: "NORMAL",
  recurrence: { unit: "MONTH", every: 3, anchor: "DUE" },
  nextDueDate: TODAY,
  overdue: false,
  occurrenceSeq: 4,
  lastCompletedOn: null,
  assigneeMode: "ANYONE",
  assigneeMemberIds: [],
  nextAssigneeMemberId: null,
  estimatedMinutes: null,
  requiresProfessional: false,
  hasChecklist: false,
  hasSupplies: false,
  canComplete: true,
  description: null,
  checklist: [],
  supplies: [],
  templateKey: null,
  leadTimes: [],
  rotationMemberIds: [],
  contactId: null,
  contact: null,
  upcomingDates: [],
  recentInterventions: [],
  createdByMemberId: "m1",
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
  ...overrides,
});

export const asset = (overrides: Partial<Asset> = {}): Asset => ({
  id: "a1",
  propertyId: "p1",
  propertyName: "Casa",
  roomId: "r1",
  roomName: "Cocina",
  kind: "INSTALLATION",
  categoryKey: "boiler",
  categoryName: "Caldera",
  name: "Caldera",
  brand: null,
  model: null,
  status: "IN_USE",
  warranty: { status: "NONE", endDate: null },
  nextTask: null,
  photoAttachmentId: null,
  serialNumber: null,
  purchaseDate: null,
  purchasePriceCents: null,
  currency: "EUR",
  purchasedFrom: null,
  contactId: null,
  contact: null,
  installedOn: null,
  expectedLifeYears: null,
  manualUrl: null,
  specs: [],
  retiredOn: null,
  retiredReason: null,
  replaces: null,
  replacedBy: null,
  notes: null,
  warranties: [],
  tasks: [],
  costs: null,
  hasHistory: false,
  createdByMemberId: "m1",
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
  ...overrides,
});

export const intervention = (overrides: Partial<InterventionDetail> = {}): InterventionDetail => ({
  id: "i1",
  propertyId: "p1",
  propertyName: "Casa",
  assetId: null,
  assetName: null,
  taskId: null,
  taskTitle: null,
  taskOccurrenceSeq: null,
  issueId: null,
  issueTitle: null,
  kind: "REPAIR",
  title: "Cambio de grifo",
  performedOn: "2026-05-12",
  performedByMemberId: "m1",
  contactId: null,
  contact: null,
  notes: null,
  checklistDone: [],
  durationMinutes: null,
  costCents: null,
  currency: "EUR",
  attachmentCount: 0,
  createdByMemberId: "m1",
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
  cost: null,
  ...overrides,
});

export const issue = (overrides: Partial<Issue> = {}): Issue => ({
  id: "s1",
  propertyId: "p1",
  propertyName: "Casa",
  assetId: null,
  assetName: null,
  roomId: null,
  roomName: null,
  title: "Gotea el grifo",
  severity: "NORMAL",
  status: "OPEN",
  waitingFor: null,
  reportedByMemberId: "m2",
  assignedToMemberId: null,
  contactId: null,
  contact: null,
  appointmentAt: null,
  resolvedOn: null,
  commentCount: 0,
  attachmentCount: 0,
  description: null,
  isUnderWarranty: false,
  estimatedCostCents: null,
  currency: "EUR",
  resolution: null,
  comments: [],
  interventions: [],
  canUpdate: true,
  allowedStatuses: ["IN_PROGRESS", "WAITING", "RESOLVED", "DISCARDED"],
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
  ...overrides,
});

export const contract = (overrides: Partial<Contract> = {}): Contract => ({
  id: "k1",
  propertyId: "p1",
  propertyName: "Casa",
  kind: "ELECTRICITY",
  name: "Luz",
  status: "ACTIVE",
  contactId: null,
  contact: null,
  renewalDate: daysFromToday(200),
  cancelBy: daysFromToday(185),
  autoRenews: true,
  expiresSoon: false,
  billingPeriod: "MONTHLY",
  amountCents: 4_500,
  currency: "EUR",
  endedOn: null,
  contractNumber: null,
  holderMemberId: null,
  holderName: null,
  startDate: null,
  termMonths: 12,
  noticeDays: 15,
  commitmentEndDate: null,
  coveredAssetId: null,
  coveredAssetName: null,
  details: {},
  notes: null,
  recentBills: [],
  billCount: 0,
  byYear: [],
  createdByMemberId: "m1",
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
  ...overrides,
});

export const bill = (overrides: Partial<BillDetail> = {}): BillDetail => ({
  id: "b1",
  contractId: "k1",
  contractName: "Luz",
  periodStart: null,
  periodEnd: null,
  issuedOn: "2026-11-05",
  amountCents: 5_230,
  currency: "EUR",
  consumptionMilli: 245_500,
  consumptionUnit: "kWh",
  notes: null,
  attachmentCount: 0,
  createdByMemberId: "m1",
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
  cost: null,
  ...overrides,
});

export const template = (overrides: Partial<Template> = {}): Template => ({
  id: "tpl1",
  key: "boilerService",
  isSystem: true,
  title: "Revisión de la caldera",
  description: null,
  checklist: [],
  supplies: [],
  assetCategoryKeys: ["boiler"],
  recurrence: { unit: "YEAR", every: 1, anchor: "DUE" },
  suggestedMonth: 10,
  suggestedDueDate: "2027-10-01",
  estimatedMinutes: null,
  requiresProfessional: true,
  icon: "Flame",
  sortOrder: 0,
  ...overrides,
});

export const chore = (title: string, overrides: Partial<Reminder> = {}): Chore => ({
  id: "c1",
  reminder: {
    id: "rem1",
    title,
    notes: null,
    dueOn: TODAY,
    dueAt: null,
    recurrence: { unit: "WEEK", every: 1, anchor: "DUE", until: null, weekdays: [] },
    leadTimes: [],
    snoozedUntil: null,
    assigneeMemberIds: ["m1"],
    rotation: null,
    missedPolicy: "SKIP",
    showInCalendar: false,
    overdueNotifyMinutes: null,
    status: "PENDING",
    completedAt: null,
    completedOn: null,
    completedByMemberId: null,
    kind: "maintenance.chore",
    ref: null,
    path: "/h/h1/maintenance/chores/c1",
    canUpdate: false,
    canDelete: false,
    canComplete: true,
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
    ...overrides,
  } as Reminder,
  lastCompletedOn: null,
  lastCompletedByMemberId: null,
  canUpdate: true,
});

const block = <T,>(items: T[], total = items.length) => ({ items, total });
export const overview = (overrides: Partial<Overview> = {}): Overview => ({
  overdueTasks: block([]),
  upcomingTasks: block([]),
  chores: block([]),
  expiringWarranties: block([]),
  openIssues: { items: [], total: 0, bySeverity: [] },
  expiringContracts: block([]),
  counts: { properties: 1, assets: 1, tasks: 1 },
  ...overrides,
});

export const page = (items: unknown[], extra: Record<string, unknown> = {}) => Response.json({ items, nextCursor: null, ...extra });
export const conflict = (code: string, data?: unknown, status = 409) => Response.json({ defined: true, code, status, message: code, ...(data ? { data } : {}) }, { status });

const member = (id: string, displayName: string, isSelf = false) => ({ id, displayName, role: "MEMBER", status: "ACTIVE", hasAccount: true, isSelf, joinedAt: "2026-01-01T00:00:00.000Z", leftAt: null });

type Reply = (url: URL, body: unknown) => Response;
/** Las respuestas dadas (`"GET /maintenance/tasks"`) mandan sobre las de por defecto. */
export function fakeServer(replies: Record<string, Reply> = {}) {
  const reads: string[] = [];
  const writes: Array<[string, unknown]> = [];
  const defaults: Record<string, Reply> = {
    "GET /maintenance/properties": () => page([property()]),
    "GET /maintenance/settings": () => Response.json(MAINTENANCE_DEFAULT_SETTINGS),
    "GET /maintenance/templates": () => page([template()]),
    "GET /maintenance/tasks": () => page([]),
    "GET /maintenance/assets": () => page([]),
    "GET /members": () => page([member("m1", "Ana", true), member("m2", "Bea")]),
    "GET /attachments": () => page([]),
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
  Link: ({ to, params, search, children, activeOptions: _active, ...rest }: { to: string; params?: Record<string, string>; search?: Record<string, unknown>; children: ReactNode; activeOptions?: unknown }) => (
    <a href={to.replace(/\$(\w+)/g, (_, key: string) => params?.[key] ?? "") + (search && Object.keys(search).length > 0 ? `?${new URLSearchParams(search as Record<string, string>).toString()}` : "")} {...rest}>
      {children}
    </a>
  ),
  useRouter: () => ({ history: { push: () => undefined } }),
};
