import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CalendarListOutput } from "@fogarr/core/contract";
import { CALENDAR_MAX_PROVIDER_ITEMS, type MemberRole } from "@fogarr/core/kernel";
import { addToPlainDate, todayIn, type PlainDate } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { nextOccurrenceAfter, type ExpenseRecurringUnit } from "@fogarr/module-expenses/domain/recurring";
import type { Expense, RecurringSeries, RecurringUpdateInput } from "@fogarr/module-expenses/domain/types";
import { createAccountHarness, ORIGIN, type Person } from "@/core/account/testing";
import { settleLastSeen } from "@/core/auth";
import { loadEnv } from "@/core/config";
import { tenantDb } from "@/core/db";
import { loadHouseholdContext } from "@/core/households";
import { holdInTransaction, integrationDatabaseAvailable, integrationDb, useFreshDatabase, waitForLockWaiters, type FreshDatabase } from "@/core/testing/integration";
import { seedExpenses } from "@/modules/expenses/seed";
import { createExpense } from "@/modules/expenses/server/expenses.service";
import { recreateSeries } from "@/modules/expenses/server/recurring-recreate.service";
import { pauseSeries, resumeSeries, updateSeries } from "@/modules/expenses/server/recurring-update.service";
import { endSeries, getSeries, materializeHousehold } from "@/modules/expenses/server/recurring.service";
import { registry } from "@/modules/registry";
import { verifyHouseholdLedger } from "../scripts/verify-ledger";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";

// Gestión de series (docs/spec/02-gastos.md, RF-GAS-52) de extremo a extremo contra PostgreSQL real.
// Cada prueba trabaja en un hogar nuevo. Las que dependen de la fecha llaman a los servicios con el
// reloj que necesitan (`at`); las demás, a la API.

const TZ = "Europe/Madrid";
const today = () => todayIn(TZ, new Date());
const noon = (date: string) => new Date(`${date}T12:00:00.000Z`);
const day = (value: string) => value as PlainDate;

describe.skipIf(!integrationDatabaseAvailable())("gastos: gestión de series (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  const dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-series-"));
  const h = createAccountHarness(() => app);
  const db = () => integrationDb();
  let ana: Person;
  let carlos: Person;
  let eva: Person;
  let berta: Person;

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_series");
    deps = await bootstrap(
      registry,
      loadEnv({ DATABASE_URL: database.url, FOGARR_URL: ORIGIN, FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789", FOGARR_WORKER: "off", FOGARR_PUSH: "off", FOGARR_REGISTRATION: "open", FOGARR_TRUST_PROXY: "true", FOGARR_DATA_DIR: dataDir }),
    );
    app = createApp(deps);
    await seedExpenses({ db: db() });
    ana = await h.createPerson("Ana");
    carlos = await h.createPerson("Carlos");
    eva = await h.createPerson("Eva");
    berta = await h.createPerson("Berta");
  });
  afterAll(async () => {
    await settleLastSeen();
    await deps?.jobs.stop();
    await database?.drop();
    rmSync(dataDir, { recursive: true, force: true });
  });

  interface Home {
    id: string;
    /** Ana (OWNER), Carlos (MEMBER), Eva (LIMITED) y Nico, sin cuenta. */
    m: { ana: string; carlos: string; eva: string; nico: string };
    E(rest?: string): string;
  }
  let tick = 0;
  async function newHome(name: string): Promise<Home> {
    const id = await h.createHousehold(ana, name);
    const join = async (displayName: string, role: MemberRole, person?: Person) => {
      const memberId = createId();
      tick += 1;
      await db().insertInto("core_member").values({ id: memberId, householdId: id, userId: person?.id ?? null, displayName, role, joinedAt: new Date(Date.UTC(2030, 0, 1, 0, 0, tick)) }).execute();
      return memberId;
    };
    const m = { ana: await h.memberId(id, ana), carlos: await join("Carlos", "MEMBER", carlos), eva: await join("Eva", "LIMITED", eva), nico: await join("Nico", "LIMITED") };
    return { id, m, E: (rest = "") => `/api/v1/households/${id}/expenses${rest}` };
  }

  const at = async (home: Home, now: Date, person: Person = ana) =>
    (await loadHouseholdContext({ kind: "user", userId: person.id, deviceId: null }, home.id, { descriptors: registry.descriptors, disabledModules: [], now })).ctx;
  async function job(home: Home, now: Date = new Date()) {
    const household = await db().selectFrom("core_household").select(["id", "type", "status", "timezone", "currency"]).where("id", "=", home.id).executeTakeFirstOrThrow();
    return materializeHousehold({ householdId: home.id, household, db: tenantDb(db(), home.id), actor: { kind: "system", memberId: null }, now });
  }
  /** Gasto recurrente creado el día `date` a mediodía. */
  async function start(home: Home, date: string, body: Partial<Parameters<typeof createExpense>[1]> = {}): Promise<Expense & { seriesId: string }> {
    const expense = await createExpense(await at(home, noon(date)), { description: "Alquiler", amountCents: 80_000, date, recurrence: { unit: "MONTH" }, ...body }, (key) => key);
    return expense as Expense & { seriesId: string };
  }
  const seriesOf = async (home: Home, id: string): Promise<RecurringSeries> => getSeries(await at(home, new Date()), { seriesId: id });
  const occurrences = (home: Home, seriesId: string) =>
    db().selectFrom("expenses_expense").select(["id", "description", "amountCents", "date", "occurrenceDate", "paidByMemberId", "splitStrategy"]).where("householdId", "=", home.id).where("seriesId", "=", seriesId).orderBy("occurrenceDate").execute();
  const datesOf = async (home: Home, seriesId: string) => (await occurrences(home, seriesId)).map((row) => row.occurrenceDate);
  const amountsOf = async (home: Home, seriesId: string) => (await occurrences(home, seriesId)).map((row) => [row.occurrenceDate, row.amountCents]);
  async function assertLedger(home: Home): Promise<void> {
    expect(await verifyHouseholdLedger(db(), home.id)).toEqual([]);
  }
  /** La edición que deja la serie como está: lo que envía el formulario sin tocar nada. */
  const asIs = (series: RecurringSeries): RecurringUpdateInput & { seriesId: string } => ({
    seriesId: series.id,
    description: series.description,
    amountCents: series.amountCents,
    categoryId: series.categoryId,
    paidByMemberId: series.paidByMemberId,
    notes: series.notes,
    tagIds: series.tagIds,
    ...(series.allParticipants
      ? {}
      : { split: { strategy: series.splitStrategy as "EQUAL", participants: series.splits.map((part) => ({ memberId: part.memberId, ...(series.splitStrategy === "CUSTOM" ? { value: part.amountCents ?? 0 } : part.inputValue === null ? {} : { value: part.inputValue }) })) } }),
    unit: series.unit as ExpenseRecurringUnit,
    every: series.every,
    endDate: series.endDate,
    expectedUpdatedAt: series.updatedAt,
  });
  const edit = async (home: Home, seriesId: string, body: Partial<RecurringUpdateInput>, now = new Date()) => updateSeries(await at(home, now), { ...asIs(await seriesOf(home, seriesId)), ...body });
  const activityOf = async (home: Home) => (await h.as(ana).ok("GET", `/api/v1/households/${home.id}/activity?limit=100`)).json.items as Array<{ event: string; summary: string; details: Array<{ field: string; from: string | null; to: string | null }> }>;
  const seriesActivity = async (home: Home) => (await activityOf(home)).filter((item) => item.event === "expenses.recurringSeries.updated" || item.event === "expenses.recurringSeries.ended");
  const rowOf = (seriesId: string) => db().selectFrom("expenses_recurring_series").selectAll().where("id", "=", seriesId).executeTakeFirstOrThrow();

  it("RF-GAS-52: editar una serie por la API cambia lo que aún no ha creado; los gastos anteriores y sus asientos no cambian, y la próxima fecha no se mueve", async () => {
    const home = await newHome("Editar");
    const first = await start(home, "2026-01-07", { split: { strategy: "EQUAL", participants: [{ memberId: home.m.ana }, { memberId: home.m.carlos }] } });
    await job(home, noon("2026-03-10"));
    const before = await occurrences(home, first.seriesId);
    const entries = () => db().selectFrom("expenses_ledger_entry").select(["id", "transactionId", "accountId", "amountCents"]).where("householdId", "=", home.id).orderBy("id").execute();
    const ledger = await entries();
    const loaded = await seriesOf(home, first.seriesId);

    const { seriesId, ...body } = asIs(loaded);
    const reply = await h.as(ana).ok("PUT", home.E(`/recurring/${seriesId}`), {
      ...body,
      description: "Alquiler nuevo",
      amountCents: 90_000,
      paidByMemberId: home.m.carlos,
      split: { strategy: "SHARES", participants: [{ memberId: home.m.ana, value: 2 }, { memberId: home.m.nico, value: 1 }] },
      endDate: "2026-05-07",
    });
    expect(reply.json).toMatchObject({
      description: "Alquiler nuevo",
      amountCents: 90_000,
      startDate: "2026-01-07",
      nextRunDate: "2026-04-07",
      endDate: "2026-05-07",
      status: "ACTIVE",
      splits: [
        { memberId: home.m.ana, amountCents: 60_000, inputValue: 2 },
        { memberId: home.m.nico, amountCents: 30_000, inputValue: 1 },
      ],
    });
    expect(await occurrences(home, seriesId)).toEqual(before);
    expect(await entries()).toEqual(ledger);

    await job(home, noon("2026-08-01"));
    const all = await occurrences(home, seriesId);
    expect(all.slice(0, 3)).toEqual(before);
    expect(all.slice(3)).toMatchObject([
      { description: "Alquiler nuevo", amountCents: 90_000, occurrenceDate: "2026-04-07", paidByMemberId: home.m.carlos, splitStrategy: "SHARES" },
      { description: "Alquiler nuevo", amountCents: 90_000, occurrenceDate: "2026-05-07", paidByMemberId: home.m.carlos, splitStrategy: "SHARES" },
    ]);
    // Pasada su fecha de fin, termina sola.
    expect(await seriesOf(home, seriesId)).toMatchObject({ status: "ENDED" });
    const [, edited] = await seriesActivity(home);
    expect(edited?.summary).toBe("Se cambió el gasto recurrente «Alquiler nuevo»");
    expect(edited?.details.map(({ field }) => field)).toEqual(["description", "amountCents", "paidByMemberId", "splitStrategy", "endDate"]);
    await assertLedger(home);
  });

  it("RF-GAS-52: sin cambios no se escribe ni se anota nada, sea cual sea el reparto; cambiar solo el reparto o las notas sí cuenta", async () => {
    const home = await newHome("Sin cambios");
    const both = [{ memberId: home.m.ana }, { memberId: home.m.carlos }];
    const splits = [
      undefined,
      { strategy: "EQUAL" as const, participants: both },
      { strategy: "PERCENT" as const, participants: [{ memberId: home.m.ana, value: 3_000 }, { memberId: home.m.carlos, value: 7_000 }] },
      { strategy: "CUSTOM" as const, participants: [{ memberId: home.m.carlos, value: 1 }, { memberId: home.m.ana, value: 79_999 }] },
      { strategy: "EXCLUSIVE" as const, participants: [{ memberId: home.m.nico }] },
    ];
    for (const split of splits) {
      const { seriesId } = await start(home, "2026-01-07", split ? { split } : {});
      const stored = await rowOf(seriesId);
      const { updatedAt } = await edit(home, seriesId, {});
      expect(updatedAt, split?.strategy).toBe(stored.updatedAt.toISOString());
      expect(await rowOf(seriesId)).toEqual(stored);
    }
    expect(await seriesActivity(home)).toEqual([]);

    const { seriesId } = await start(home, "2026-01-07", { split: { strategy: "EQUAL", participants: both } });
    const narrowed = await edit(home, seriesId, { split: { strategy: "EQUAL", participants: [...both, { memberId: home.m.nico }] } });
    expect(narrowed.splits).toHaveLength(3);
    // A «todos»: ya no guarda partes.
    const { split: _split, ...everyone } = asIs(narrowed);
    expect(await updateSeries(await at(home, new Date()), everyone)).toMatchObject({ allParticipants: true, splits: [] });
    expect(await edit(home, seriesId, { notes: "Con el recibo" })).toMatchObject({ notes: "Con el recibo" });
    expect(await seriesActivity(home)).toHaveLength(3);
  });

  it("RF-GAS-52: una serie de «todos» conserva su reparto al editarla, aunque el predeterminado del hogar sea ya otro", async () => {
    const home = await newHome("De todos");
    const { seriesId } = await start(home, "2026-01-07");
    await h.as(ana).ok("PUT", home.E("/settings"), { defaultSplitStrategy: "SHARES" });
    expect(await edit(home, seriesId, { description: "Otro nombre" })).toMatchObject({ allParticipants: true, splitStrategy: "EQUAL" });
  });

  it("RF-GAS-52: una versión vieja responde 409 SERIES_CONFLICT, también con dos cambios en el mismo milisegundo o con el reloj atrasado; dos ediciones a la vez no se pisan", async () => {
    const home = await newHome("Versiones");
    const { seriesId } = await start(home, "2026-01-07");
    const now = new Date();
    const v1 = await edit(home, seriesId, { amountCents: 100 }, now);
    const v2 = await edit(home, seriesId, { amountCents: 200 }, now);
    const v3 = await edit(home, seriesId, { amountCents: 300 }, new Date(now.getTime() - 60_000));
    expect(new Set([v1.updatedAt, v2.updatedAt, v3.updatedAt]).size).toBe(3);
    for (const old of [v1, v2]) {
      const { seriesId: id, ...body } = asIs(old);
      const reply = await h.as(ana).send("PUT", home.E(`/recurring/${id}`), { ...body, amountCents: 999 });
      expect([reply.status, reply.json?.code], reply.text).toEqual([409, "SERIES_CONFLICT"]);
    }
    await expect(edit(home, seriesId, { expectedUpdatedAt: "ayer" })).rejects.toMatchObject({ code: "SERIES_CONFLICT" });

    const results = await Promise.allSettled([400, 500].map(async (amountCents) => updateSeries(await at(home, now), { ...asIs(v3), amountCents })));
    expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(results.find((result) => result.status === "rejected")).toMatchObject({ reason: { code: "SERIES_CONFLICT" } });
  });

  it("RF-GAS-52: valida como un alta; la fecha de fin no puede ser anterior a la próxima (sí la misma) ni una fecha que no existe; una terminada responde 409 SERIES_ENDED", async () => {
    const home = await newHome("Validación");
    const { seriesId } = await start(home, "2026-01-07");
    const stored = await rowOf(seriesId);
    for (const [body, code] of [
      [{ endDate: "2026-02-06" }, "INVALID_END_DATE"],
      [{ endDate: "2026-02-30" }, "INVALID_END_DATE"],
      [{ endDate: "nunca" }, "INVALID_END_DATE"],
      [{ endDate: "" }, "INVALID_END_DATE"],
      [{ amountCents: 0 }, "INVALID_AMOUNT"],
      [{ description: "  " }, "INVALID_DESCRIPTION"],
      [{ every: 100 }, "INVALID_RECURRENCE"],
      [{ categoryId: "no-existe" }, "INVALID_CATEGORY"],
      [{ paidByMemberId: "no-existe" }, "INVALID_PAYER"],
      [{ split: { strategy: "ITEMIZED", participants: [{ memberId: home.m.ana }] } }, "SPLIT_INVALID"],
      [{ split: { strategy: "CUSTOM", participants: [{ memberId: home.m.ana, value: 1 }] } }, "SPLIT_SUM_MISMATCH"],
    ] as Array<[Partial<RecurringUpdateInput>, string]>) {
      await expect(edit(home, seriesId, body), JSON.stringify(body)).rejects.toMatchObject({ code });
    }
    expect(await rowOf(seriesId)).toEqual(stored);

    // El mismo día de la próxima fecha sí vale: crea esa y termina.
    await edit(home, seriesId, { endDate: "2026-02-07" });
    await job(home, noon("2026-06-01"));
    expect(await datesOf(home, seriesId)).toEqual(["2026-01-07", "2026-02-07"]);
    const ended = await seriesOf(home, seriesId);
    expect(ended.status).toBe("ENDED");
    const { seriesId: _id, ...body } = asIs(ended);
    for (const reply of [
      await h.as(ana).send("PUT", home.E(`/recurring/${seriesId}`), { ...body, amountCents: 1 }),
      await h.as(ana).send("POST", home.E(`/recurring/${seriesId}/pause`)),
      await h.as(ana).send("POST", home.E(`/recurring/${seriesId}/resume`)),
    ]) expect([reply.status, reply.json?.code], reply.text).toEqual([409, "SERIES_ENDED"]);
  });

  it("RF-GAS-52, RF-GAS-51 CA2: una serie del 31 que pasa a cada 2 meses conserva la próxima fecha y el fin de mes; de mensual a semanal se cuenta desde la próxima", async () => {
    const home = await newHome("Fin de mes");
    const monthly = await start(home, "2025-12-31");
    await job(home, noon("2026-02-01"));
    expect(await edit(home, monthly.seriesId, { every: 2 })).toMatchObject({ nextRunDate: "2026-02-28", startDate: "2026-02-28", anchorDay: 31, every: 2 });
    await job(home, noon("2026-09-01"));
    expect(await datesOf(home, monthly.seriesId)).toEqual(["2025-12-31", "2026-01-31", "2026-02-28", "2026-04-30", "2026-06-30", "2026-08-31"]);

    const weekly = await start(home, "2026-01-31");
    expect(await edit(home, weekly.seriesId, { unit: "WEEK" })).toMatchObject({ nextRunDate: "2026-02-28", anchorDay: null });
    await job(home, noon("2026-03-15"));
    expect(await datesOf(home, weekly.seriesId)).toEqual(["2026-01-31", "2026-02-28", "2026-03-07", "2026-03-14"]);
    await assertLedger(home);
  });

  it("RF-GAS-52, RF-GAS-51 CA10 y CA13: una serie atascada porque quien pagaba salió se arregla editándola: recupera lo atrasado con lo nuevo; si sigue fallando, avisa otra vez", async () => {
    const home = await newHome("Atascada");
    const first = await start(home, "2026-01-07", { paidByMemberId: home.m.carlos, split: { strategy: "EQUAL", participants: [{ memberId: home.m.ana }, { memberId: home.m.nico }] } });
    await db().updateTable("core_member").set({ status: "LEFT", leftAt: new Date() }).where("id", "in", [home.m.carlos]).execute();
    const notices = async () => (await db().selectFrom("core_notification").select("id").where("householdId", "=", home.id).where("type", "=", "expenses.recurring.failed").execute()).length;
    await job(home, noon("2026-04-10"));
    await job(home, noon("2026-04-10"));
    expect(await seriesOf(home, first.seriesId)).toMatchObject({ failureCode: "PAYER_LEFT", nextRunDate: "2026-02-07" });
    expect(await notices()).toBe(1);

    // Guardarla sin cambiar a quien paga no la arregla.
    await expect(edit(home, first.seriesId, { amountCents: 70_000 })).rejects.toMatchObject({ code: "INVALID_PAYER" });
    expect(await edit(home, first.seriesId, { paidByMemberId: home.m.nico })).toMatchObject({ failureCode: null, failedAt: null, nextRunDate: "2026-02-07" });
    await db().updateTable("core_member").set({ status: "LEFT", leftAt: new Date() }).where("id", "=", home.m.nico).execute();
    await job(home, noon("2026-04-11"));
    expect(await seriesOf(home, first.seriesId)).toMatchObject({ failureCode: "PAYER_LEFT" });
    expect(await notices()).toBe(2);

    await edit(home, first.seriesId, { paidByMemberId: home.m.ana, amountCents: 60_000, split: { strategy: "EQUAL", participants: [{ memberId: home.m.ana }, { memberId: home.m.eva }] } });
    expect(await job(home, noon("2026-04-12"))).toEqual({ created: 3, failed: 0 });
    expect(await amountsOf(home, first.seriesId)).toEqual([["2026-01-07", 80_000], ["2026-02-07", 60_000], ["2026-03-07", 60_000], ["2026-04-07", 60_000]]);
    await assertLedger(home);
  });

  it("RF-GAS-52 CA1: en pausa no se crea nada y al reanudar no se recupera; pausar y reanudar dos veces no falla ni deja rastro doble; terminar una pausada anota de dónde venía", async () => {
    const home = await newHome("Pausa");
    const { seriesId } = await start(home, "2026-01-07");
    await job(home, noon("2026-02-10"));
    for (let attempt = 0; attempt < 2; attempt += 1) expect(await pauseSeries(await at(home, noon("2026-02-11")), { seriesId })).toMatchObject({ status: "PAUSED", nextRunDate: "2026-03-07" });
    expect(await job(home, noon("2026-05-20"))).toEqual({ created: 0, failed: 0 });
    // Editarla no la reanuda.
    expect(await edit(home, seriesId, { amountCents: 50_000 })).toMatchObject({ status: "PAUSED" });
    for (let attempt = 0; attempt < 2; attempt += 1) expect(await resumeSeries(await at(home, noon("2026-05-20")), { seriesId })).toMatchObject({ status: "ACTIVE", nextRunDate: "2026-06-07" });
    expect(await job(home, noon("2026-05-20"))).toEqual({ created: 0, failed: 0 });
    await job(home, noon("2026-06-08"));
    expect(await amountsOf(home, seriesId)).toEqual([["2026-01-07", 80_000], ["2026-02-07", 80_000], ["2026-06-07", 50_000]]);

    // Una fecha posterior a hoy se conserva.
    await pauseSeries(await at(home, noon("2026-06-08")), { seriesId });
    expect(await resumeSeries(await at(home, noon("2026-06-09")), { seriesId })).toMatchObject({ nextRunDate: "2026-07-07" });

    await h.as(ana).ok("POST", home.E(`/recurring/${seriesId}/pause`), {});
    await h.as(ana).ok("POST", home.E(`/recurring/${seriesId}/end`), {});
    const details = (await seriesActivity(home)).map((item) => [item.summary, ...item.details.map(({ field, from, to }) => `${field}: ${from} → ${to}`)]);
    expect(details).toHaveLength(7);
    expect(details.filter(([summary]) => summary === "Se pausó el gasto recurrente «Alquiler»")).toHaveLength(3);
    expect(details).toContainEqual(["Se reanudó el gasto recurrente «Alquiler»", "status: En pausa → Activo", "nextRunDate: 7 mar 2026 → 7 jun 2026"]);
    expect(details).toContainEqual(["Se reanudó el gasto recurrente «Alquiler»", "status: En pausa → Activo"]);
    expect(details).toContainEqual(["«Alquiler» dejó de repetirse", "status: En pausa → Terminado"]);
    await assertLedger(home);
  });

  it("RF-GAS-52 CA1: reanudar el mismo día en que toca crea la de hoy, una sola vez, esté o no creada antes de pausar", async () => {
    const home = await newHome("El mismo día");
    const pending = await start(home, "2026-01-07");
    await pauseSeries(await at(home, noon("2026-01-20")), { seriesId: pending.seriesId });
    expect(await resumeSeries(await at(home, noon("2026-04-07")), { seriesId: pending.seriesId })).toMatchObject({ nextRunDate: "2026-04-07" });
    await Promise.all([job(home, noon("2026-04-07")), job(home, noon("2026-04-07"))]);
    await job(home, noon("2026-04-07"));
    expect(await datesOf(home, pending.seriesId)).toEqual(["2026-01-07", "2026-04-07"]);

    // Ya creada: pausar y reanudar ese mismo día no la repite.
    await pauseSeries(await at(home, noon("2026-04-07")), { seriesId: pending.seriesId });
    expect(await resumeSeries(await at(home, noon("2026-04-07")), { seriesId: pending.seriesId })).toMatchObject({ nextRunDate: "2026-05-07" });
    await job(home, noon("2026-04-07"));
    expect(await datesOf(home, pending.seriesId)).toEqual(["2026-01-07", "2026-04-07"]);
    await assertLedger(home);
  });

  it("RF-GAS-52: pausar quita la marca de fallo; una pausada cuya fecha de fin ya pasó no se reanuda (409 SERIES_PAST_END) hasta cambiarla", async () => {
    const home = await newHome("Fin pasado");
    const { seriesId } = await start(home, "2026-01-07", { paidByMemberId: home.m.nico });
    await edit(home, seriesId, { endDate: "2026-04-30" });
    await db().updateTable("core_member").set({ status: "LEFT", leftAt: new Date() }).where("id", "=", home.m.nico).execute();
    await job(home, noon("2026-02-10"));
    expect(await seriesOf(home, seriesId)).toMatchObject({ failureCode: "PAYER_LEFT" });
    expect(await pauseSeries(await at(home, noon("2026-02-10")), { seriesId })).toMatchObject({ status: "PAUSED", failureCode: null, failedAt: null });
    expect(await rowOf(seriesId)).toMatchObject({ failureNotifiedAt: null });
    const stored = await rowOf(seriesId);

    const reply = await h.as(ana).send("POST", home.E(`/recurring/${seriesId}/resume`));
    expect([reply.status, reply.json?.code], reply.text).toEqual([409, "SERIES_PAST_END"]);
    expect(await rowOf(seriesId)).toEqual(stored);
    await edit(home, seriesId, { endDate: null, paidByMemberId: home.m.ana });
    expect(await resumeSeries(await at(home, noon("2026-05-01")), { seriesId })).toMatchObject({ status: "ACTIVE", nextRunDate: "2026-05-07" });
  });

  it("RF-GAS-52, RF-GAS-51 CA12: «Terminar y crear otra igual» conserva la fecha de fin y, desde una pausada, no recupera lo que tocó durante la pausa", async () => {
    const home = await newHome("Otra igual");
    const { seriesId } = await start(home, "2026-01-31");
    await edit(home, seriesId, { endDate: "2026-12-31" });
    await pauseSeries(await at(home, noon("2026-02-01")), { seriesId });
    const { created } = await recreateSeries(await at(home, noon("2026-04-10")), { seriesId, description: "Otra", amountCents: 1_000, unit: "MONTH" });
    expect(created).toMatchObject({ status: "ACTIVE", startDate: "2026-04-30", nextRunDate: "2026-04-30", anchorDay: 31, endDate: "2026-12-31" });
    const late = await recreateSeries(await at(home, noon("2026-04-10")), { seriesId: created.id, description: "Otra", amountCents: 1_000, unit: "MONTH", startDate: "2027-01-31" });
    expect(late.created).toMatchObject({ startDate: "2027-01-31", endDate: null });
  });

  it("RF-GAS-52, RF-GAS-51 CA3: la edición que entra mientras el trabajo empezaba manda sobre lo que éste iba a crear, también la regla: ni fecha repetida ni perdida", async () => {
    const home = await newHome("Cruce");
    const { seriesId } = await start(home, "2026-01-31");
    const loaded = await seriesOf(home, seriesId);
    const ctx = await at(home, noon("2026-05-15"));
    // La edición espera la serie; el trabajo la lee sin editar y se pone detrás.
    const held = await holdInTransaction((trx) => trx.selectFrom("expenses_recurring_series").select("id").where("id", "=", seriesId).forUpdate().execute());
    const editing = updateSeries(ctx, { ...asIs(loaded), every: 2, amountCents: 5_000 });
    await waitForLockWaiters(1);
    const running = job(home, noon("2026-05-15"));
    await waitForLockWaiters(2);
    await held.release();
    await editing;
    expect(await running).toEqual({ created: 2, failed: 0 });
    expect(await amountsOf(home, seriesId)).toEqual([["2026-01-31", 80_000], ["2026-02-28", 5_000], ["2026-04-30", 5_000]]);
    expect(await seriesOf(home, seriesId)).toMatchObject({ nextRunDate: "2026-06-30" });

    // Al revés: el trabajo primero; la edición ve que la serie ha avanzado y no la pisa.
    const later = await seriesOf(home, seriesId);
    const again = await holdInTransaction((trx) => trx.selectFrom("expenses_recurring_series").select("id").where("id", "=", seriesId).forUpdate().execute());
    const creating = job(home, noon("2026-06-30"));
    await waitForLockWaiters(1);
    const stale = expect(updateSeries(ctx, { ...asIs(later), amountCents: 1 })).rejects.toMatchObject({ code: "SERIES_CONFLICT" });
    await waitForLockWaiters(2);
    await again.release();
    await stale;
    expect(await creating).toEqual({ created: 1, failed: 0 });
    await assertLedger(home);
  });

  it("RF-GAS-52, RF-NUC-28 (a la vez): si el hogar se cierra para borrarse, ni se edita la serie, ni se crea su gasto, ni entra otro a mano", async () => {
    const home = await newHome("Se cierra");
    const { seriesId } = await start(home, "2026-01-07");
    const ctx = await at(home, noon("2026-02-10"));
    const now = await seriesOf(home, seriesId);
    const before = [await rowOf(seriesId), await occurrences(home, seriesId)];
    const attempts = [
      () => updateSeries(ctx, { ...asIs(now), amountCents: 1 }),
      () => job(home, noon("2026-02-10")),
      () => createExpense(ctx, { description: "Tarde", amountCents: 100 }, (key) => key),
    ];
    for (const attempt of attempts) {
      const held = await holdInTransaction(async (trx) => {
        await trx.selectFrom("core_household").select("id").where("id", "=", home.id).forUpdate().execute();
        await trx.updateTable("core_household").set({ removalRequestedAt: new Date(), removalDueAt: new Date(Date.now() + 7 * 86_400_000) }).where("id", "=", home.id).execute();
      });
      const rejected = expect(attempt()).rejects.toMatchObject({ code: "NOT_FOUND" });
      await waitForLockWaiters(1);
      await held.release();
      await rejected;
      await db().updateTable("core_household").set({ removalRequestedAt: null, removalDueAt: null }).where("id", "=", home.id).execute();
    }
    expect([await rowOf(seriesId), await occurrences(home, seriesId)]).toEqual(before);
    // Recuperado, el trabajo crea lo que tocaba, una vez.
    expect(await job(home, noon("2026-02-10"))).toEqual({ created: 1, failed: 0 });
    await assertLedger(home);
  });

  it("RF-GAS-52 CA1, RF-GAS-51 CA3: pausar mientras el trabajo crea: o la crea o no, pero nunca dos veces ni después de la pausa", async () => {
    for (let round = 0; round < 6; round += 1) {
      const home = await newHome(`Carrera ${round}`);
      const { seriesId } = await start(home, "2026-01-07", { recurrence: { unit: "WEEK" } });
      const ctx = await at(home, noon("2026-03-04"));
      const [paused] = await Promise.all([round % 2 === 0 ? pauseSeries(ctx, { seriesId }) : new Promise((resolve) => setTimeout(resolve, round * 5)).then(() => pauseSeries(ctx, { seriesId })), job(home, noon("2026-03-04")), job(home, noon("2026-03-04"))]);
      const dates = await datesOf(home, seriesId);
      expect(dates).toEqual(Array.from({ length: dates.length }, (_, index) => addToPlainDate(day("2026-01-07"), { weeks: index })));
      const stored = await seriesOf(home, seriesId);
      expect(stored).toMatchObject({ status: "PAUSED", nextRunDate: addToPlainDate(day("2026-01-07"), { weeks: dates.length }) });
      expect(paused.nextRunDate).toBe(stored.nextRunDate);
      await assertLedger(home);
    }
  });

  it("RF-GAS-52, RF-GAS-51 CA13: si la serie se arregla mientras el trabajo falla, no queda marcada ni avisa", async () => {
    for (let attempt = 1; ; attempt += 1) {
      const home = await newHome(`Arreglada a tiempo ${attempt}`);
      const { seriesId } = await start(home, "2026-01-07", { paidByMemberId: home.m.nico });
      await db().updateTable("core_member").set({ status: "LEFT", leftAt: new Date() }).where("id", "=", home.m.nico).execute();
      const loaded = await seriesOf(home, seriesId);
      const held = await holdInTransaction((trx) => trx.selectFrom("expenses_recurring_series").select("id").where("id", "=", seriesId).forUpdate().execute());
      const running = job(home, noon("2026-02-10"));
      await waitForLockWaiters(1);
      const fixing = updateSeries(await at(home, noon("2026-02-10")), { ...asIs(loaded), paidByMemberId: home.m.ana }).then(() => "saved", (error: { code?: string }) => error.code);
      await waitForLockWaiters(2);
      await held.release();
      const saved = await fixing;
      await running;
      // Con la máquina muy cargada, la marca puede adelantarse a la edición: entonces ésta es la que choca. Otra vez.
      if (saved === "SERIES_CONFLICT" && attempt < 5) continue;
      expect(saved).toBe("saved");
      expect(await seriesOf(home, seriesId)).toMatchObject({ failureCode: null, paidByMemberId: home.m.ana });
      expect(await db().selectFrom("core_notification").select("id").where("householdId", "=", home.id).where("type", "=", "expenses.recurring.failed").execute()).toEqual([]);
      await job(home, noon("2026-02-10"));
      expect(await datesOf(home, seriesId)).toEqual(["2026-01-07", "2026-02-07"]);
      return;
    }
  });

  it("RF-GAS-52 (permisos): un LIMITED recibe 403; otro hogar y quien no es miembro, 404; un MEMBER sí puede; en un hogar que salda cuentas, 409", async () => {
    const home = await newHome("Permisos");
    const other = await newHome("Ajeno");
    const { seriesId } = await start(home, "2026-01-07");
    const { seriesId: _id, ...same } = asIs(await seriesOf(home, seriesId));
    const body = { ...same, amountCents: 1 };
    const stored = await rowOf(seriesId);
    const attempts = async (person: Person, where: Home) => [
      (await h.as(person).send("PUT", where.E(`/recurring/${seriesId}`), body)).status,
      (await h.as(person).send("POST", where.E(`/recurring/${seriesId}/pause`))).status,
      (await h.as(person).send("POST", where.E(`/recurring/${seriesId}/resume`))).status,
    ];
    expect(await attempts(eva, home)).toEqual([403, 403, 403]);
    expect(await attempts(ana, other)).toEqual([404, 404, 404]);
    expect(await attempts(berta, home)).toEqual([404, 404, 404]);
    await db().updateTable("core_household").set({ status: "SETTLING" }).where("id", "=", home.id).execute();
    expect(await attempts(ana, home)).toEqual([409, 409, 409]);
    await db().updateTable("core_household").set({ status: "ACTIVE" }).where("id", "=", home.id).execute();
    expect(await rowOf(seriesId)).toEqual(stored);
    expect(await attempts(carlos, home)).toEqual([200, 200, 200]);
  });

  it("RF-GAS-52 CA2: la agenda enseña los gastos que se crearán, de hoy en adelante, con su importe y su enlace; ni pausadas, ni terminadas, ni pasada la fecha de fin, ni con el hogar saldando cuentas, ni a quien no ve las series", async () => {
    const home = await newHome("Agenda");
    const from = addToPlainDate(today(), { days: -3 });
    const to = addToPlainDate(from, { days: 365 });
    const weekly = await start(home, addToPlainDate(today(), { weeks: -4 }), { description: "Limpieza", amountCents: 3_000, recurrence: { unit: "WEEK" } });
    const until = addToPlainDate(today(), { weeks: 2 });
    await edit(home, weekly.seriesId, { endDate: until });
    const paused = await start(home, today(), { description: "Gimnasio", recurrence: { unit: "WEEK" } });
    await pauseSeries(await at(home, new Date()), { seriesId: paused.seriesId });
    const ended = await start(home, today(), { description: "Revista", recurrence: { unit: "WEEK" } });
    await endSeries(await at(home, new Date()), { seriesId: ended.seriesId });
    const agenda = async (person: Person = ana, range = { from, to }): Promise<CalendarListOutput> =>
      (await h.as(person).ok("GET", `/api/v1/households/${home.id}/calendar?from=${range.from}&to=${range.to}&modules[0]=expenses`)).json;
    const shown = await agenda();
    expect(shown.errors).toEqual([]);
    // Las atrasadas (el trabajo aún no ha pasado) no se anuncian: son anteriores a hoy.
    expect(shown.items.map((item) => [item.date, item.title, item.amount?.cents, item.path])).toEqual(
      [0, 1, 2].map((weeks) => [addToPlainDate(today(), { weeks }), "Limpieza", 3_000, `/h/${home.id}/expenses/recurring`]),
    );
    expect(shown.items[0]).toMatchObject({ allDay: true, reminder: null, ref: { moduleId: "expenses", entityType: "recurringSeries", entityId: weekly.seriesId } });
    // Una vez creada la de hoy, ya no se anuncia.
    await job(home);
    expect((await agenda()).items.map((item) => item.date)).toEqual([1, 2].map((weeks) => addToPlainDate(today(), { weeks })));
    // Un rango ya pasado, nada.
    expect((await agenda(ana, { from: addToPlainDate(from, { days: -30 }), to: from })).items).toEqual([]);
    await db().updateTable("core_member").set({ role: "GUEST" }).where("id", "=", home.m.eva).execute();
    const guest = await h.as(eva).get(`/api/v1/households/${home.id}/calendar?from=${from}&to=${to}`);
    expect(guest.text).not.toContain("Limpieza");
    await db().updateTable("core_household").set({ status: "SETTLING" }).where("id", "=", home.id).execute();
    expect((await agenda()).items).toEqual([]);
  });

  it("RF-GAS-52 CA2, RF-NUC-104: una serie semanal en 366 días da 53 fechas como mucho; con muchas series se corta en el límite del núcleo, por las más próximas, y se dice", async () => {
    const home = await newHome("Agenda larga");
    const range = `from=${today()}&to=${addToPlainDate(today(), { days: 365 })}`;
    const agenda = async (): Promise<CalendarListOutput> => (await h.as(ana).ok("GET", `/api/v1/households/${home.id}/calendar?${range}&modules[0]=expenses`)).json;
    const { seriesId } = await start(home, addToPlainDate(today(), { weeks: -1 }), { recurrence: { unit: "WEEK" } });
    expect(await agenda()).toMatchObject({ truncated: false, items: { length: 53 } });

    const { failedAt: _failed, ...row } = await rowOf(seriesId);
    await db().insertInto("expenses_recurring_series").values(Array.from({ length: 24 }, () => ({ ...row, id: createId() }))).execute();
    const long = await agenda();
    expect(long.truncated).toBe(true);
    expect(long.items).toHaveLength(CALENDAR_MAX_PROVIDER_ITEMS);
    // 25 series: las 40 primeras semanas, enteras.
    expect(long.items.at(-1)?.date).toBe(addToPlainDate(today(), { weeks: 39 }));
  });

  it("RF-GAS-52, RF-GAS-51 CA3, RF-GAS-34 CA5: con secuencias al azar de crear, editar, pausar, reanudar, terminar y pasar el tiempo, cada fecha tiene un gasto como mucho, el que tocaba, y el libro cuadra", async () => {
    let seed = 20261224;
    const random = (max: number) => {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
      return (seed >> 8) % max;
    };
    const pick = <T>(items: readonly T[]): T => items[random(items.length)] as T;
    interface Model {
      status: "ACTIVE" | "PAUSED" | "ENDED";
      rule: { unit: ExpenseRecurringUnit; every: number; startDate: PlainDate; anchorDay: number | null; endDate: PlainDate | null };
      next: PlainDate;
      amountCents: number;
      /** `[fecha, importe]` de cada gasto que debe existir. */
      created: Array<[string, number]>;
    }
    const done = new Set<string>();
    for (let sequence = 0; sequence < 4; sequence += 1) {
      const home = await newHome(`Secuencia ${sequence}`);
      const models = new Map<string, Model>();
      let clock = day(pick(["2025-12-31", "2026-01-30", "2026-02-28", "2026-05-15"]));
      for (let step = 0; step < 50; step += 1) {
        const action = pick(["create", "edit", "edit", "rule", "endDate", "pause", "pause", "resume", "resume", "end", "wait", "wait", "job", "job", "job"]);
        const live = [...models].filter(([, model]) => model.status !== "ENDED");
        const now = noon(clock);
        const ctx = await at(home, now);
        const chosen = live.length > 0 ? pick(live) : undefined;
        if (action === "wait") {
          clock = addToPlainDate(clock, { days: 1 + random(45) });
        } else if (action === "job") {
          await Promise.all([job(home, now), job(home, now)]);
          await job(home, now);
          for (const model of models.values()) {
            while (model.status === "ACTIVE" && model.next <= clock) {
              model.created.push([model.next, model.amountCents]);
              const following = nextOccurrenceAfter(model.rule, model.next);
              if (following === null) model.status = "ENDED";
              else model.next = following;
            }
          }
        } else if (action === "create") {
          if (live.length >= 3) continue;
          const unit = pick(["WEEK", "MONTH", "MONTH", "YEAR"] as const);
          const amountCents = 1 + random(10_000);
          const { seriesId } = await start(home, clock, { amountCents, paidByMemberId: pick([home.m.ana, home.m.carlos, home.m.nico]), recurrence: { unit, every: 1 } });
          const rule = { unit, every: 1, startDate: clock, anchorDay: unit === "WEEK" ? null : Number(clock.slice(8)), endDate: null };
          models.set(seriesId, { status: "ACTIVE", rule, next: nextOccurrenceAfter(rule, clock) as PlainDate, amountCents, created: [[clock, amountCents]] });
        } else if (!chosen) {
          continue;
        } else if (action === "edit") {
          const [seriesId, model] = chosen;
          model.amountCents = 1 + random(10_000);
          await edit(home, seriesId, { amountCents: model.amountCents, paidByMemberId: pick([home.m.ana, home.m.carlos]), split: { strategy: "EQUAL", participants: [{ memberId: home.m.nico }, { memberId: pick([home.m.ana, home.m.eva]) }] } }, now);
        } else if (action === "rule") {
          const [seriesId, model] = chosen;
          const every = 1 + random(3);
          const saved = await edit(home, seriesId, { every }, now);
          expect(saved.nextRunDate).toBe(model.next);
          if (every !== model.rule.every) model.rule = { ...model.rule, every, startDate: model.next };
        } else if (action === "endDate") {
          const [seriesId, model] = chosen;
          model.rule = { ...model.rule, endDate: random(3) === 0 ? null : addToPlainDate(model.next, { days: random(120) }) };
          await edit(home, seriesId, { endDate: model.rule.endDate }, now);
        } else if (action === "pause") {
          await pauseSeries(ctx, { seriesId: chosen[0] });
          chosen[1].status = "PAUSED";
        } else if (action === "end") {
          if (random(3) > 0) continue;
          await endSeries(ctx, { seriesId: chosen[0] });
          chosen[1].status = "ENDED";
        } else {
          const [seriesId, model] = chosen;
          if (model.status === "PAUSED") {
            let next: PlainDate | null = model.next;
            while (next !== null && next < clock) next = nextOccurrenceAfter(model.rule, next);
            if (next === null) {
              await expect(resumeSeries(ctx, { seriesId })).rejects.toMatchObject({ code: "SERIES_PAST_END" });
              continue;
            }
            model.next = next;
            model.status = "ACTIVE";
          }
          await resumeSeries(ctx, { seriesId });
        }
        done.add(action);
        const where = `secuencia ${sequence}, paso ${step} (${action}), ${clock}`;
        for (const [seriesId, model] of models) {
          expect(await amountsOf(home, seriesId), where).toEqual(model.created);
          expect(await seriesOf(home, seriesId), where).toMatchObject({ status: model.status, ...(model.status === "ENDED" ? {} : { nextRunDate: model.next, endDate: model.rule.endDate }) });
        }
        expect(await verifyHouseholdLedger(db(), home.id), where).toEqual([]);
      }
    }
    expect([...done].sort()).toEqual(["create", "edit", "end", "endDate", "job", "pause", "resume", "rule", "wait"]);
  });
});
