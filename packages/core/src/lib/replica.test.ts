import { describe, expect, it } from "vitest";
import type { SyncPage } from "../contract";
import {
  applyPlan,
  entitiesOf,
  initialSyncState,
  isScopeGone,
  nextSyncRequest,
  planSyncPage,
  restartSnapshot,
  syncStateFor,
  type ReplicaPage,
  type ReplicaRows,
  type SyncState,
} from "./replica";

const TYPES = ["list", "listItem"];

const page = (values: Partial<SyncPage>): SyncPage => ({ revision: 1, changes: [], hasMore: false, reset: false, nextCursor: null, ...values });
const upsert = (id: string, data: unknown = { id }, entityType = "list") => ({ entityType, id, op: "UPSERT" as const, data });
const remove = (id: string, entityType = "list") => ({ entityType, id, op: "DELETE" as const });
const synced = (values: Partial<SyncState> = {}): SyncState => ({ memberId: "m1", revision: 10, generation: 3, snapshot: null, ...values });

/** Aplica páginas seguidas y devuelve el estado y las listas que quedan. */
function run(rows: ReplicaRows, state: SyncState, pages: ReplicaPage[]): SyncState {
  return pages.reduce((current, next) => {
    const plan = planSyncPage(current, next, TYPES);
    applyPlan(rows, plan);
    return plan.state;
  }, state);
}
const ids = (rows: ReplicaRows, entityType = "list") => [...entitiesOf(rows, entityType).keys()].sort();

describe("RF-NUC-161 (cliente, lógica pura): qué se pide", () => {
  it("RF-NUC-161 (cliente, lógica pura): sin réplica no manda nada; al día, `since`; a medias, solo el cursor", () => {
    expect(nextSyncRequest(initialSyncState("m1"))).toEqual({});
    expect(nextSyncRequest(synced({ revision: 0 }))).toEqual({ since: 0 });
    expect(nextSyncRequest(synced({ snapshot: { cursor: "c1" } }))).toEqual({ cursor: "c1" });
  });

  it("RF-NUC-161 (cliente, lógica pura): el estado de otro miembro no vale, pero su generación se conserva", () => {
    const saved = synced({ snapshot: { cursor: "c1" } });
    expect(syncStateFor(saved, "m1")).toBe(saved);
    expect(syncStateFor(saved, "m2")).toEqual({ memberId: "m2", revision: null, generation: 3, snapshot: null });
    expect(syncStateFor(null, "m2")).toEqual(initialSyncState("m2"));
  });

  it("RF-NUC-161 (cliente, lógica pura): con un cursor rechazado se pide una instantánea nueva, con otra generación", () => {
    const restarted = restartSnapshot(synced({ revision: null, snapshot: { cursor: "c1" } }));
    expect(nextSyncRequest(restarted)).toEqual({});
    expect(planSyncPage(restarted, page({ reset: true }), TYPES).generation).toBe(4);
  });

  it("RF-NUC-161 (cliente, lógica pura): solo 404 y 403 retiran el ámbito", () => {
    expect(isScopeGone({ status: 404, code: "NOT_FOUND" })).toBe(true);
    expect(isScopeGone({ status: 403, code: "FORBIDDEN" })).toBe(true);
    // Los de un proxy, sin el código de la API, no borran la copia.
    expect(isScopeGone({ status: 404 })).toBe(false);
    expect(isScopeGone({ status: 403, code: "BLOCKED" })).toBe(false);
    for (const status of [200, 400, 401, 409, 422, 429, 500, 503]) expect(isScopeGone({ status, code: "NOT_FOUND" }), String(status)).toBe(false);
  });
});

describe("RF-NUC-161 (cliente, lógica pura): cambios sueltos", () => {
  it("RF-NUC-161 (cliente, lógica pura): escribe con la generación actual y avanza la revisión también con `hasMore`", () => {
    const plan = planSyncPage(synced(), page({ revision: 12, hasMore: true, changes: [upsert("a"), remove("b")] }), TYPES);
    expect(plan).toEqual({
      upserts: [{ entityType: "list", id: "a", data: { id: "a" } }],
      deletes: [{ entityType: "list", id: "b" }],
      generation: 3,
      sweep: false,
      state: synced({ revision: 12 }),
      done: false,
      incoherent: false,
    });
    expect(planSyncPage(plan.state, page({ revision: 12 }), TYPES).done).toBe(true);
  });

  it("RF-NUC-161 (cliente, lógica pura): de una entidad repetida vale la última entrada; un tipo desconocido o un alta sin datos se ignoran", () => {
    const changes = [upsert("a"), remove("a"), remove("b"), upsert("b", 2), upsert("x", 1, "futuro"), { entityType: "list", id: "c", op: "UPSERT" as const }];
    const plan = planSyncPage(synced(), page({ revision: 11, changes }), TYPES);
    expect(plan.deletes).toEqual([{ entityType: "list", id: "a" }]);
    expect(plan.upserts).toEqual([{ entityType: "list", id: "b", data: 2 }]);
  });

  it("RF-NUC-161 (cliente, lógica pura): dos tipos con el mismo identificador son entidades distintas", () => {
    const rows: ReplicaRows = new Map();
    run(rows, synced(), [page({ revision: 11, changes: [upsert("a", 1), upsert("a", 2, "listItem")] }), page({ revision: 12, changes: [remove("a")] })]);
    expect(ids(rows)).toEqual([]);
    expect(entitiesOf(rows, "listItem")).toEqual(new Map([["a", 2]]));
  });
});

describe("RF-NUC-161 (cliente, lógica pura): instantánea", () => {
  it("RF-NUC-161 (cliente, lógica pura): la réplica anterior sigue entera hasta la última página, y entonces sobra lo que no ha venido", () => {
    const rows: ReplicaRows = new Map();
    let state = run(rows, initialSyncState("m1"), [page({ revision: 5, reset: true, changes: [upsert("a"), upsert("b")] })]);
    expect(state).toEqual({ memberId: "m1", revision: 5, generation: 1, snapshot: null });

    state = run(rows, state, [page({ revision: 90, reset: true, hasMore: true, nextCursor: "c1", changes: [upsert("c")] })]);
    expect(ids(rows)).toEqual(["a", "b", "c"]);
    // A medias no hay revisión que valga, y el estado sobrevive a guardarse como JSON.
    expect(state).toEqual({ memberId: "m1", revision: null, generation: 2, snapshot: { cursor: "c1" } });
    state = JSON.parse(JSON.stringify(state)) as SyncState;

    state = run(rows, state, [page({ revision: 90, reset: true, changes: [upsert("a")] })]);
    expect(ids(rows)).toEqual(["a", "c"]);
    expect(nextSyncRequest(state)).toEqual({ since: 90 });
  });

  it("RF-NUC-161 (cliente, lógica pura): lo que dejó una descarga abandonada también se barre", () => {
    const rows: ReplicaRows = new Map();
    const half = run(rows, initialSyncState("m1"), [page({ reset: true, hasMore: true, nextCursor: "c1", changes: [upsert("abandonada")] })]);
    run(rows, restartSnapshot(half), [page({ reset: true, changes: [upsert("a")] })]);
    expect(ids(rows)).toEqual(["a"]);
  });

  it("RF-NUC-161 (cliente, lógica pura): una instantánea vacía deja la réplica vacía", () => {
    const rows: ReplicaRows = new Map();
    const state = run(rows, initialSyncState("m1"), [page({ reset: true, changes: [upsert("a")] }), page({ revision: 2, reset: true })]);
    expect(rows.size).toBe(0);
    expect(state.revision).toBe(2);
  });
});

describe("RF-NUC-161 (cliente, lógica pura): respuestas incoherentes", () => {
  const halfway = synced({ revision: null, snapshot: { cursor: "c1" } });
  it.each([
    ["cambios sueltos en medio de una instantánea", halfway, page({ revision: 20, changes: [upsert("a")] })],
    ["cambios sueltos sin réplica", initialSyncState("m1"), page({ revision: 20, changes: [upsert("a")] })],
    ["instantánea que dice que hay más y no por dónde", halfway, page({ reset: true, hasMore: true, changes: [upsert("a")] })],
    ["instantánea que no avanza", halfway, page({ reset: true, hasMore: true, nextCursor: "c1", changes: [upsert("a")] })],
    ["revisión que retrocede", synced(), page({ revision: 9, changes: [upsert("a")] })],
    ["más páginas sin avanzar la revisión", synced(), page({ revision: 10, hasMore: true, changes: [upsert("a")] })],
  ])("RF-NUC-161 (cliente, lógica pura): %s: no se escribe nada y se volverá a empezar", (_name, state, response) => {
    const plan = planSyncPage(state, response, TYPES);
    expect(plan).toMatchObject({ upserts: [], deletes: [], sweep: false, done: false, incoherent: true });
    expect(nextSyncRequest(plan.state)).toEqual({});
  });
});

// ---------------------------------------------------------------------------------------
// Propiedad: contra un servidor simulado con las garantías de `apps/server/src/core/sync`.

/** Generador pseudoaleatorio de semilla fija (mulberry32). */
function random(seed: number) {
  let value = seed;
  const next = () => {
    value = (value + 0x6d2b79f5) | 0;
    let t = Math.imul(value ^ (value >>> 15), 1 | value);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  return { int: (max: number) => Math.floor(next() * max), chance: (probability: number) => next() < probability };
}

interface Entity {
  value: number;
  /** `null`: la ve todo el hogar. */
  owner: string | null;
}

class FakeServer {
  readonly entities = new Map<string, Entity>();
  private log: { revision: number; id: string; audience: string[] | null }[] = [];
  private revision = 0;
  private floor = 0;

  write(id: string, next: Entity | null): void {
    const before = this.entities.get(id);
    if (next) this.entities.set(id, next);
    else if (!this.entities.delete(id)) return;
    const owners = [before, next].flatMap((entity) => (entity ? [entity.owner] : []));
    this.revision += 1;
    this.log.push({ revision: this.revision, id, audience: owners.includes(null) ? null : (owners as string[]) });
  }

  expire(): void {
    this.floor = this.revision;
    this.log = [];
  }

  visible(member: string): Map<string, unknown> {
    return new Map([...this.entities].filter(([, entity]) => entity.owner === null || entity.owner === member).map(([id, entity]) => [id, entity.value]));
  }

  pull(member: string, request: { since?: number; cursor?: string }, limit: number): SyncPage {
    const visible = this.visible(member);
    if (request.cursor !== undefined || request.since === undefined || request.since < this.floor || request.since > this.revision) {
      const [revision, after] = request.cursor === undefined ? [this.revision, ""] : (JSON.parse(request.cursor) as [number, string]);
      const rest = [...visible.keys()].sort().filter((id) => id > after);
      const chunk = rest.slice(0, limit);
      const nextCursor = rest.length > limit ? JSON.stringify([revision, chunk.at(-1)]) : null;
      return page({ revision, reset: true, hasMore: nextCursor !== null, nextCursor, changes: chunk.map((id) => upsert(id, visible.get(id))) });
    }
    const since = request.since;
    const rows = this.log.filter((row) => row.revision > since && (row.audience === null || row.audience.includes(member)));
    const chunk = rows.slice(0, limit);
    const hasMore = rows.length > limit;
    return page({
      revision: hasMore ? (chunk.at(-1)?.revision ?? since) : this.revision,
      hasMore,
      changes: chunk.map(({ id }) => (visible.has(id) ? upsert(id, visible.get(id)) : remove(id))),
    });
  }
}

describe("RF-NUC-161 (cliente, lógica pura): convergencia", () => {
  it("RF-NUC-161 (cliente, lógica pura): propiedad: con cambios, borrados, visibilidad que cambia, descargas cortadas y cursores caducados, la réplica acaba igual que el servidor", () => {
    let interrupted = 0;
    for (let seed = 1; seed <= 300; seed += 1) {
      const { int, chance } = random(seed);
      const server = new FakeServer();
      const replicas = ["m1", "m2"].map((member) => ({ member, rows: new Map() as ReplicaRows, state: initialSyncState(member) }));

      const change = () => {
        const id = `e${int(12)}`;
        server.write(id, chance(0.25) ? null : { value: int(1_000), owner: ([null, "m1", "m2"] as const)[int(3)] ?? null });
      };
      const pullOnce = (replica: (typeof replicas)[number]): boolean => {
        const response = server.pull(replica.member, nextSyncRequest(replica.state), 1 + int(4));
        if (chance(0.1)) return false; // La respuesta se pierde.
        const plan = planSyncPage(replica.state, response, TYPES);
        expect(plan.incoherent).toBe(false);
        applyPlan(replica.rows, plan);
        replica.state = JSON.parse(JSON.stringify(plan.state)) as SyncState;
        return plan.done;
      };

      for (let step = 0; step < 80; step += 1) {
        if (chance(0.55)) change();
        if (chance(0.03)) server.expire();
        for (const replica of replicas) {
          if (chance(0.5)) pullOnce(replica);
          if (replica.state.snapshot) interrupted += 1;
          if (replica.state.snapshot && chance(0.1)) replica.state = restartSnapshot(replica.state);
        }
      }
      for (const replica of replicas) {
        // Al día dos veces: un ciclo que acaba una instantánea aún debe lo que cambió mientras bajaba.
        for (let rounds = 0; rounds < 2; rounds += 1) while (!pullOnce(replica));
        expect(entitiesOf(replica.rows, "list"), `semilla ${seed}, ${replica.member}`).toEqual(server.visible(replica.member));
      }
    }
    expect(interrupted).toBeGreaterThan(100);
  });
});
