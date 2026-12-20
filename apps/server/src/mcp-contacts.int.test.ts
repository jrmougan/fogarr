import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createId } from "@fogarr/core/lib/ids";
import { normalizeText } from "@fogarr/core/lib/text";
import { loadEnv } from "@/core/config";
import { integrationDatabaseAvailable, integrationDb, useFreshDatabase, type FreshDatabase } from "@/core/testing/integration";
import { createMcpHarness } from "@/core/testing/mcp";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";

// Herramienta MCP de la agenda (docs/spec/01-nucleo.md, RF-NUC-165 i) de extremo a extremo
// contra PostgreSQL REAL, con el cliente del SDK y una clave de API.

const ORIGIN = "https://fogarr.test";

interface Found {
  items: Array<{ id: string; name: string; kinds: string[]; phone: string | null; phoneAlt: string | null; emergencyPhone: string | null; email: string | null; address: string | null }>;
}

describe.skipIf(!integrationDatabaseAvailable())("servidor MCP: agenda de contactos (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  const dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-mcp-contacts-"));
  const mcp = createMcpHarness(() => app);

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_mcp_contacts");
    deps = await bootstrap(
      registry,
      loadEnv({ DATABASE_URL: database.url, FOGARR_URL: ORIGIN, FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789", FOGARR_WORKER: "off", FOGARR_TRUST_PROXY: "true", FOGARR_DATA_DIR: dataDir }),
    );
    app = createApp(deps);
  });
  afterAll(async () => {
    await deps?.jobs.stop();
    await database?.drop();
    rmSync(dataDir, { recursive: true, force: true });
  });

  /** Un contacto escrito a mano, como lo dejaría `contacts.create`. */
  async function contact(householdId: string, fields: { name: string; kinds: string[]; contactName?: string; archived?: boolean; phone?: string; email?: string; address?: string; notes?: string }): Promise<string> {
    const id = createId();
    const { archived, contactName, ...rest } = fields;
    await integrationDb()
      .insertInto("core_contact")
      .values({
        id,
        householdId,
        ...rest,
        contactName: contactName ?? null,
        searchText: normalizeText(contactName ? `${fields.name} ${contactName}` : fields.name),
        archivedAt: archived ? new Date() : null,
      })
      .execute();
    return id;
  }

  it("RF-NUC-165 (i): core_find_contact busca por texto sin tildes y por tipo, sin archivados, y devuelve teléfonos, correo y dirección", async () => {
    const ana = await mcp.household();
    const vet = await contact(ana.householdId, { name: "Clínica Ñandú", kinds: ["vetClinic", "vetEmergency"], phone: "982 000 111", email: "vet@nandu.example", address: "Rúa Nova 1", notes: "Nota interna" });
    const workshop = await contact(ana.householdId, { name: "Taller Pérez", kinds: ["workshop"], contactName: "José" });
    await contact(ana.householdId, { name: "Taller antiguo", kinds: ["workshop"], archived: true });

    const byText = await mcp.ok<Found>(ana.key, "core_find_contact", { householdId: ana.householdId, query: "NANDU" });
    expect(byText.items).toEqual([
      { id: vet, name: "Clínica Ñandú", kinds: ["vetClinic", "vetEmergency"], phone: "982 000 111", phoneAlt: null, emergencyPhone: null, email: "vet@nandu.example", address: "Rúa Nova 1" },
    ]);
    expect(JSON.stringify(byText)).not.toContain("Nota interna");
    expect((await mcp.ok<Found>(ana.key, "core_find_contact", { householdId: ana.householdId, query: "jose" })).items.map((item) => item.id)).toEqual([workshop]);
    expect((await mcp.ok<Found>(ana.key, "core_find_contact", { householdId: ana.householdId, kind: "workshop" })).items.map((item) => item.id)).toEqual([workshop]);
    expect((await mcp.ok<Found>(ana.key, "core_find_contact", { householdId: ana.householdId })).items.map((item) => item.name)).toEqual(["Clínica Ñandú", "Taller Pérez"]);
    expect((await mcp.ok<Found>(ana.key, "core_find_contact", { householdId: ana.householdId, limit: 1 })).items).toHaveLength(1);

    const invalid = await mcp.callTool(ana.key, "core_find_contact", { householdId: ana.householdId, kind: "dentist" });
    expect(invalid.isError).toBe(true);
    expect((await mcp.callTool(ana.key, "core_find_contact", { householdId: ana.householdId, limit: 21 })).isError).toBe(true);
  });

  it("RF-NUC-165 (i): con core.contact.read (LIMITED también); el hogar ajeno, NOT_FOUND", async () => {
    const ana = await mcp.household();
    const id = await contact(ana.householdId, { name: "Fontanero", kinds: ["plumber"] });
    const eva = await mcp.join(ana.householdId, "LIMITED", "Eva");
    expect((await mcp.ok<Found>(eva.key, "core_find_contact", { householdId: ana.householdId })).items.map((item) => item.id)).toEqual([id]);
    const berta = await mcp.household({ displayName: "Berta" });
    const foreign = await mcp.callTool(berta.key, "core_find_contact", { householdId: ana.householdId });
    expect(foreign).toMatchObject({ isError: true, code: "NOT_FOUND" });
  });

  it("RF-NUC-147: core_find_contact se ha ejecutado de verdad en este fichero", () => {
    expect(deps.mcpToolNames).toContain("core_find_contact");
    expect(mcp.succeeded.has("core_find_contact")).toBe(true);
  });
});
