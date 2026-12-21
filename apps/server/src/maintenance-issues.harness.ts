import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect } from "vitest";
import type { MemberRole } from "@fogarr/core/kernel";
import { addToPlainDate, todayIn } from "@fogarr/core/lib/dates";
import type { Asset, Issue, Property } from "@fogarr/module-maintenance/domain/types";
import { loadEnv } from "@/core/config";
import { tenantDb } from "@/core/db";
import { integrationDb, useFreshDatabase } from "@/core/testing/integration";
import { createMcpHarness, type McpPerson } from "@/core/testing/mcp";
import { seedExpenses } from "@/modules/expenses/seed";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap } from "./bootstrap";

// Lo común de las pruebas de incidencias y de historiales de Mantenimiento: la aplicación entera
// sobre una base de datos nueva. Cada persona entra por la API con su clave y la cola está parada.

const PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n", "latin1");

export interface Reply<T = Record<string, unknown>> {
  status: number;
  json: T;
}

export const today = () => todayIn("Europe/Madrid", new Date());
export const day = (days: number) => addToPlainDate(today(), { days });
/** Un instante a N horas de ahora. */
export const at = (hours: number) => new Date(Math.floor(Date.now() / 1000) * 1000 + hours * 3_600_000).toISOString();

export async function startIssuesHarness(prefix: string) {
  const database = await useFreshDatabase(prefix);
  const dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-issues-"));
  const deps = await bootstrap(
    registry,
    loadEnv({ DATABASE_URL: database.url, FOGARR_URL: "https://fogarr.test", FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789", FOGARR_WORKER: "off", FOGARR_PUSH: "off", FOGARR_TRUST_PROXY: "true", FOGARR_DATA_DIR: dataDir }),
  );
  const app = createApp(deps);
  const people = createMcpHarness(() => app);
  await seedExpenses({ db: integrationDb() });

  async function send<T = Record<string, unknown>>(person: McpPerson, method: string, rest: string, body?: unknown, householdId = person.householdId): Promise<Reply<T>> {
    const form = body instanceof FormData;
    const response = await app.request(`/api/v1/households/${householdId}${rest}`, {
      method,
      headers: { authorization: `Bearer ${person.key}`, ...(body === undefined || form ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: form ? body : JSON.stringify(body) }),
    });
    return { status: response.status, json: (await response.json()) as T };
  }
  async function ok<T = Record<string, unknown>>(person: McpPerson, method: string, rest: string, body?: unknown): Promise<T> {
    const reply = await send<T>(person, method, rest, body);
    expect(reply.status, `${method} ${rest}: ${JSON.stringify(reply.json)}`).toBeLessThan(300);
    return reply.json;
  }
  const M = (rest: string) => `/maintenance${rest}`;
  const db = integrationDb;

  return {
    send,
    ok,
    M,
    /** Hogar con Ana (OWNER), una vivienda por defecto y una caldera. */
    async newHome(modules: readonly string[] = ["expenses", "maintenance"]) {
      const ana = await people.household({ modules });
      const property = await ok<Property>(ana, "POST", M("/properties"), { name: "Piso" });
      const asset = await ok<Asset>(ana, "POST", M("/assets"), { name: "Caldera", propertyId: property.id });
      const join = (role: MemberRole, name: string = role) => people.join(ana.householdId, role, name);
      return { ana, property, asset, join, homeId: ana.householdId };
    },
    open: (person: McpPerson, body: Record<string, unknown> = {}) => ok<Issue>(person, "POST", M("/issues"), { title: "Gotera", ...body }),
    read: (person: McpPerson, id: string) => ok<Issue>(person, "GET", M(`/issues/${id}`)),
    async upload(person: McpPerson, name = "presupuesto.pdf"): Promise<string> {
      const form = new FormData();
      form.set("file", new File([new Uint8Array(PDF)], name, { type: "application/pdf" }));
      return String((await ok(person, "POST", "/attachments", form))["id"]);
    },
    contact: async (person: McpPerson, name = "Fontanería Ruiz") => String((await ok(person, "POST", "/contacts", { name, kinds: ["plumber"] }))["id"]),
    /** Avisos de un tipo: quién los ha recibido. */
    notices: async (homeId: string, type: string) => (await db().selectFrom("core_notification").select("recipientMemberId").where("householdId", "=", homeId).where("type", "=", `maintenance.issue.${type}`).execute()).map((row) => row.recipientMemberId).sort(),
    activity: async (homeId: string) =>
      db().selectFrom("core_activity").select(["event", "changes", "summaryParams"]).where("householdId", "=", homeId).where("event", "like", "maintenance.issue.%").orderBy("createdAt").orderBy("id").execute(),
    /** Recordatorios de la cita de una incidencia, con sus asignados. */
    async visits(issueId: string) {
      const rows = await db().selectFrom("core_reminder").select(["id", "status", "dueAt", "titleKey", "titleParams", "leadTimes"]).where("refType", "=", "issue").where("refId", "=", issueId).orderBy("createdAt").execute();
      const assignees = await db().selectFrom("core_reminder_assignee").selectAll().where("reminderId", "in", ["", ...rows.map((row) => row.id)]).execute();
      return rows.map((row) => ({ ...row, dueAt: row.dueAt?.toISOString(), assignees: assignees.filter((item) => item.reminderId === row.id).map((item) => item.memberId) }));
    },
    source: (homeId: string, now: Date = new Date()) => ({ householdId: homeId, db: tenantDb(db(), homeId), actor: { kind: "system" as const, memberId: null }, now }),
    stop: async () => {
      await deps.jobs.stop();
      await database.drop();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}
export type IssuesHarness = Awaited<ReturnType<typeof startIssuesHarness>>;
