import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ActivityEntry } from "@fogarr/core/contract";
import { roleAtLeast, type MemberRole, type ModuleAccess, type ModuleId } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { listActivity } from "@/core/activity";
import { loadHouseholdContext } from "@/core/households";
import { integrationDatabaseAvailable, integrationDb, seedReplicated } from "@/core/testing/integration";
import { registry } from "@/modules/registry";
import { startPetsHarness, type Home, type PetsHarness, type User } from "./pets.harness";

// Quién ve cada entrada de la actividad (docs/spec/01-nucleo.md, RF-NUC-58, RF-NUC-110 y RF-NUC-111),
// contra PostgreSQL REAL. Recorre TODAS las entidades de TODOS los descriptores con dos entradas de
// cada una: la que anota su módulo y la que anota el núcleo al marcar un recordatorio suyo.

type Rule = Extract<MemberRole, "OWNER" | "MEMBER" | "LIMITED">;

/**
 * El rol más bajo que ve la actividad de cada entidad, escrito A MANO: al declarar una entidad nueva
 * hay que decidirlo aquí, y tiene que coincidir con el `readPermission` de su descriptor.
 */
const LOWEST_ROLE: Record<ModuleId, Record<string, Rule>> = {
  expenses: { expense: "LIMITED", settlement: "LIMITED", recurringSeries: "LIMITED", budget: "LIMITED", category: "LIMITED", receiptReview: "LIMITED" },
  lists: { list: "LIMITED", listItem: "LIMITED" },
  pets: {
    pet: "LIMITED",
    vetVisit: "LIMITED",
    medication: "LIMITED",
    carePlan: "LIMITED",
    vaccination: "LIMITED",
    deworming: "LIMITED",
    careTask: "LIMITED",
    supply: "LIMITED",
    insurancePolicy: "MEMBER",
    supplyPurchase: "MEMBER",
    serviceRecord: "MEMBER",
  },
  vehicles: {
    vehicle: "LIMITED",
    odometer: "LIMITED",
    refuel: "LIMITED",
    servicePlan: "LIMITED",
    serviceRecord: "LIMITED",
    inspection: "LIMITED",
    insurancePolicy: "LIMITED",
    issue: "LIMITED",
    taxPayment: "LIMITED",
    fine: "LIMITED",
    otherCost: "LIMITED",
  },
  maintenance: {
    property: "LIMITED",
    asset: "LIMITED",
    warranty: "LIMITED",
    task: "LIMITED",
    chore: "LIMITED",
    intervention: "LIMITED",
    issue: "LIMITED",
    contract: "MEMBER",
    contractBill: "MEMBER",
  },
};

/** Entidades que no ve todo el hogar (`providers.visibility`): cómo crear una de todos y una solo de `ownerId`. */
const BY_MEMBER: Record<string, (homeId: string, ownerId: string) => Promise<{ everyone: string; onlyOwner: string }>> = {
  "lists.list": seedLists,
  "lists.listItem": async (homeId, ownerId) => {
    const lists = await seedLists(homeId, ownerId);
    const ids = { everyone: createId(), onlyOwner: createId() };
    await seedReplicated([homeId], (trx) =>
      trx
        .insertInto("lists_item")
        .values([
          { id: ids.everyone, householdId: homeId, listId: lists.everyone, name: "Pan" },
          { id: ids.onlyOwner, householdId: homeId, listId: lists.onlyOwner, name: "Regalo" },
        ])
        .execute(),
    );
    return ids;
  },
};

async function seedLists(homeId: string, ownerId: string): Promise<{ everyone: string; onlyOwner: string }> {
  const ids = { everyone: createId(), onlyOwner: createId() };
  await seedReplicated([homeId], (trx) =>
    trx
      .insertInto("lists_list")
      .values([
        { id: ids.everyone, householdId: homeId, name: "De todos", visibility: "HOUSEHOLD" as const, ownerMemberId: null },
        { id: ids.onlyOwner, householdId: homeId, name: "Privada", visibility: "PRIVATE" as const, ownerMemberId: ownerId },
      ])
      .execute(),
  );
  return ids;
}

interface Probe {
  id: string;
  moduleId: ModuleId;
  entityType: string;
  /** Rol más bajo que la ve. */
  lowest: Rule;
  /** Único miembro que la ve, si no la ve todo el hogar. */
  onlyMember: string | null;
}

describe.skipIf(!integrationDatabaseAvailable())("privacidad de la actividad, entidad a entidad (PostgreSQL)", () => {
  let h: PetsHarness;
  let home: Home;
  let probes: Probe[];
  let readers: Array<{ user: User; memberId: string; role: Rule }>;
  let tick = Date.UTC(2027, 0, 1);

  /** Inserta una entrada a mano: lo que importa es quién la lee, no cómo se anota. */
  async function insertEntry(ref: { moduleId: string; entityType: string; entityId: string }, event: string, homeId = home.id): Promise<string> {
    const id = createId();
    tick += 1000;
    await integrationDb()
      .insertInto("core_activity")
      .values({
        id,
        householdId: homeId,
        actorKind: "system",
        event,
        refModule: ref.moduleId,
        refType: ref.entityType,
        refId: ref.entityId,
        summaryKey: "core.activity.reminder.completed",
        summaryParams: JSON.stringify({ title: `Título de ${ref.moduleId}.${ref.entityType}` }),
        createdAt: new Date(tick),
      })
      .execute();
    return id;
  }

  async function page(user: User, input: { cursor?: string; limit?: number; refModule?: string; refType?: string; refId?: string } = {}, options: { homeId?: string; disabledModules?: ModuleId[] } = {}) {
    const homeId = options.homeId ?? home.id;
    const { ctx, source } = await loadHouseholdContext({ kind: "user", userId: user.id, deviceId: null }, homeId, { descriptors: registry.descriptors, disabledModules: options.disabledModules ?? [] });
    return listActivity(ctx, { limit: 100, ...input } as Parameters<typeof listActivity>[1], { translate: h.t, locale: "es", moduleAccess: source.moduleAccess });
  }
  async function readAll(user: User, options: { homeId?: string; disabledModules?: ModuleId[]; limit?: number } = {}): Promise<ActivityEntry[]> {
    const seen: ActivityEntry[] = [];
    let cursor: string | undefined;
    do {
      const next = await page(user, { limit: options.limit ?? 100, ...(cursor === undefined ? {} : { cursor }) }, options);
      seen.push(...next.items);
      cursor = next.nextCursor ?? undefined;
    } while (cursor !== undefined);
    return seen;
  }
  const visibleTo = async (user: User, options: Parameters<typeof readAll>[1] = {}) => {
    const ids = new Set((await readAll(user, options)).map((entry) => entry.id));
    return probes.filter((probe) => ids.has(probe.id));
  };
  const label = (probe: Probe) => `${probe.moduleId}.${probe.entityType}${probe.onlyMember === null ? "" : " (privada)"}`;
  const labels = (items: readonly Probe[]) => items.map(label);
  const expectedFor = (reader: { memberId: string; role: Rule }, hidden: readonly ModuleId[] = []) =>
    probes.filter((probe) => !hidden.includes(probe.moduleId) && roleAtLeast(reader.role, probe.lowest) && (probe.onlyMember === null || probe.onlyMember === reader.memberId));

  async function withAccess(memberId: string, moduleId: ModuleId, access: ModuleAccess, run: () => Promise<void>): Promise<void> {
    await integrationDb().insertInto("core_member_module_access").values({ householdId: home.id, memberId, moduleId, access }).execute();
    try {
      await run();
    } finally {
      await integrationDb().deleteFrom("core_member_module_access").where("householdId", "=", home.id).execute();
    }
  }

  beforeAll(async () => {
    h = await startPetsHarness("fogarr_activity_privacy");
    home = await h.newHome();
    readers = [
      { user: h.ana, memberId: home.ana, role: "OWNER" },
      { user: h.carlos, memberId: home.carlos, role: "MEMBER" },
      { user: h.eva, memberId: home.eva, role: "LIMITED" },
    ];
    probes = [];
    for (const { id: moduleId, entities } of registry.descriptors) {
      for (const { type: entityType } of entities) {
        const lowest = LOWEST_ROLE[moduleId]?.[entityType] ?? "OWNER";
        const seeded = await BY_MEMBER[`${moduleId}.${entityType}`]?.(home.id, home.carlos);
        const targets = seeded ? [{ entityId: seeded.everyone, onlyMember: null }, { entityId: seeded.onlyOwner, onlyMember: home.carlos }] : [{ entityId: createId(), onlyMember: null }];
        for (const { entityId, onlyMember } of targets) {
          for (const event of [`${moduleId}.${entityType}.updated`, "core.reminder.completed"]) {
            probes.push({ id: await insertEntry({ moduleId, entityType, entityId }, event), moduleId, entityType, lowest, onlyMember });
          }
        }
      }
    }
  });
  afterAll(async () => h?.stop());

  it("RF-NUC-110: toda entidad de todo módulo tiene decidido quién ve su actividad, y coincide con su descriptor", async () => {
    const declared = registry.descriptors.flatMap((descriptor) => {
      const permissions = new Map(descriptor.permissions.map((permission) => [permission.key, permission.minRole]));
      return descriptor.entities.map((entity) => {
        const minRole = entity.readPermission === undefined ? "LIMITED" : permissions.get(entity.readPermission);
        return [`${descriptor.id}.${entity.type}`, minRole === "GUEST" ? "LIMITED" : minRole];
      });
    });
    const decided = Object.entries(LOWEST_ROLE).flatMap(([moduleId, entities]) => Object.entries(entities).map(([type, role]) => [`${moduleId}.${type}`, role]));
    expect(Object.fromEntries(decided)).toEqual(Object.fromEntries(declared));

    // Y toda entidad con regla propia de visibilidad, cómo se crea una que no vea todo el hogar.
    const ruled = await Promise.all(
      registry.manifests.map(async ({ descriptor, providers }) => (providers?.visibility ? Object.keys(await providers.visibility()).map((type) => `${descriptor.id}.${type}`) : [])),
    );
    expect(Object.keys(BY_MEMBER).sort()).toEqual(ruled.flat().sort());
  });

  it("RF-NUC-110, RF-NUC-111: cada rol ve lo que puede abrir y nada más, también lo que anota el núcleo de esa entidad", async () => {
    for (const reader of readers) expect(labels(await visibleTo(reader.user)), reader.role).toEqual(labels(expectedFor(reader)));
    // El título del recordatorio de un contrato o un seguro no llega a quien no los ve.
    const text = JSON.stringify(await readAll(h.eva));
    for (const hidden of ["maintenance.contract", "maintenance.contractBill", "pets.insurancePolicy", "pets.supplyPurchase", "pets.serviceRecord"]) expect(text).not.toContain(`"Se completó el recordatorio «Título de ${hidden}»"`);
    expect(text).toContain("Título de pets.pet");
  });

  it("RF-NUC-58, RF-NUC-111: con el módulo desactivado, en el hogar o en la instancia, cada uno sigue viendo exactamente lo mismo", async () => {
    for (const { id: moduleId } of registry.descriptors) {
      await integrationDb().updateTable("core_household_module").set({ enabled: false }).where("householdId", "=", home.id).where("moduleId", "=", moduleId).execute();
      try {
        for (const reader of readers) expect(labels(await visibleTo(reader.user)), `${reader.role}, sin ${moduleId}`).toEqual(labels(expectedFor(reader)));
      } finally {
        await integrationDb().updateTable("core_household_module").set({ enabled: true }).where("householdId", "=", home.id).where("moduleId", "=", moduleId).execute();
      }
    }
    const disabledModules = registry.descriptors.map((descriptor) => descriptor.id);
    for (const reader of readers) expect(labels(await visibleTo(reader.user, { disabledModules })), `${reader.role}, instancia`).toEqual(labels(expectedFor(reader)));
  });

  it("RF-NUC-36 (actividad): sin acceso a un módulo (`NONE`) no se ve nada suyo, esté activo o no; con `READ`, lo mismo que sin restricción", async () => {
    const carlos = readers[1]!;
    for (const { id: moduleId } of registry.descriptors) {
      await withAccess(carlos.memberId, moduleId, "NONE", async () => {
        expect(labels(await visibleTo(carlos.user)), moduleId).toEqual(labels(expectedFor(carlos, [moduleId])));
        expect(labels(await visibleTo(carlos.user, { disabledModules: [moduleId] })), `${moduleId}, retirado`).toEqual(labels(expectedFor(carlos, [moduleId])));
      });
      await withAccess(carlos.memberId, moduleId, "READ", async () => {
        expect(labels(await visibleTo(carlos.user)), `${moduleId}, solo lectura`).toEqual(labels(expectedFor(carlos)));
      });
    }
  });

  it("RNF-NUC-01 (actividad): desde otro hogar no se ve ninguna, y una entidad que ningún módulo declara no se enseña a nadie", async () => {
    const other = await h.newHome();
    for (const { user } of readers) expect(await visibleTo(user, { homeId: other.id })).toEqual([]);
    const strangers = [
      await insertEntry({ moduleId: "vehicles", entityType: "inventada", entityId: createId() }, "core.reminder.completed", other.id),
      await insertEntry({ moduleId: "inventory", entityType: "thing", entityId: createId() }, "inventory.thing.created", other.id),
    ];
    const seen = (await readAll(h.ana, { homeId: other.id })).map((entry) => entry.id);
    expect(strangers.filter((id) => seen.includes(id))).toEqual([]);
  });

  it("RF-NUC-111: las páginas salen llenas aunque haya entradas ocultas entre medias, y pedir una entidad oculta no dice que exista", async () => {
    const eva = readers[2]!;
    const expected = expectedFor(eva).map((probe) => probe.id).reverse();
    for (const limit of [1, 3, 7]) {
      const sizes: number[] = [];
      const seen: string[] = [];
      let cursor: string | undefined;
      do {
        const next = await page(eva.user, { limit, ...(cursor === undefined ? {} : { cursor }) });
        sizes.push(next.items.length);
        seen.push(...next.items.map((entry) => entry.id));
        cursor = next.nextCursor ?? undefined;
      } while (cursor !== undefined);
      expect(sizes.slice(0, -1).every((size) => size === limit), `límite ${limit}: ${sizes.join()}`).toBe(true);
      expect(sizes.at(-1)).toBeGreaterThan(0);
      const known = new Set(probes.map((probe) => probe.id));
      expect(seen.filter((id) => known.has(id))).toEqual(expected);
    }
    const contract = probes.find((probe) => probe.entityType === "contract")!;
    const { refId } = await integrationDb().selectFrom("core_activity").select("refId").where("id", "=", contract.id).executeTakeFirstOrThrow();
    const ref = { refModule: "maintenance", refType: "contract", refId: refId as string };
    expect(await page(eva.user, ref)).toEqual(await page(eva.user, { ...ref, refId: createId() }));
    expect((await page(h.carlos, ref)).items).toHaveLength(2);
  });

  it("RF-NUC-112 (API): la respuesta trae el detalle ya traducido, con el nombre actual de cada persona, y nunca lo que decide quién ve un documento borrado", async () => {
    const own = await h.newHome();
    const url = `/api/v1/households/${own.id}`;
    const task = await h.ana.send("PATCH", url, { name: "Casa nueva", timezone: "Atlantic/Canary" });
    expect(task.status, task.text).toBe(200);
    const document = await h.ana.send("POST", `${url}/documents`, { title: "Escritura", kind: "deed" });
    expect(document.status, document.text).toBe(201);
    expect((await h.ana.send("DELETE", `${url}/documents/${String(document.json.id)}`)).status).toBe(200);
    const items = (await h.ana.send("GET", `${url}/activity?module=core`)).json.items as ActivityEntry[];
    expect(items.find((item) => item.event === "core.household.updated")?.details).toEqual([
      { field: "name", label: "Nombre", from: expect.stringMatching(/^Hogar /) as string, to: "Casa nueva" },
      { field: "timezone", label: "Zona horaria", from: "Europe/Madrid", to: "Atlantic/Canary" },
    ]);
    expect(items.find((item) => item.event === "core.document.deleted")).toMatchObject({ changes: null, details: [] });
  });
});
