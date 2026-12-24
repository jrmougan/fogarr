// Importador de killbill de extremo a extremo (docs/spec/07-migracion-desde-killbill.md,
// 8.6 «Prueba automatizada»): MySQL temporal con el esquema de killbill
// (`fixtures/killbill-schema.sql`) y datos INVENTADOS (`fixtures/dataset.ts`), y PostgreSQL
// real recién migrado. Comprueba la simulación sin escritura, la importación, la
// idempotencia, los saldos al céntimo, el inicio de sesión con el hash bcrypt migrado, las
// listas y los pasillos, los avisos del informe, la copia de los tickets a adjuntos (fase 6 y
// V-6, con su descarga por la API) y que ninguna URL, clave ni hash aparezca en la salida ni
// en el informe.
//
// Necesita, además de DATABASE_URL, `FOGARR_TEST_KILLBILL_MYSQL_URL`: URL de un MySQL 8.0
// con un usuario que pueda crear bases de datos y usuarios (en CI, el servicio `mysql` del
// trabajo `migrations`). Sin ella la prueba se salta en local (con un aviso) y falla en CI.
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import bcrypt from "bcryptjs";
import { createApiClient } from "@fogarr/api/client";
import { contract } from "@fogarr/api/contract";
import { defaultEnabledModules } from "@fogarr/core/kernel";
import { sql } from "kysely";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { loadEnv } from "@/core/config";
import { getRootDb } from "@/core/db/root";
import { integrationDatabaseAvailable, integrationDb, useFreshDatabase, withoutSyncGuard, type FreshDatabase } from "@/core/testing/integration";
import { removeDueHouseholds } from "@/core/household-removal";
import { createPasswordReset } from "@/core/users";
import { registry } from "@/modules/registry";
import { createApp } from "../../src/app";
import { bootstrap, type Bootstrapped } from "../../src/bootstrap";
import { killbillEqualShares } from "./balances";
import { RECEIPT_BROKEN, RECEIPT_JPEG, RECEIPT_PNG, TEST_NOW, TEST_PASSWORD, TEST_PASSWORD_HASH, expense, membership, split, testDataset, withKillbillLedger, type RawDataset, type RawRow } from "./fixtures/dataset";
import { receiptAttachmentId } from "./files";
import { importKillbillCommand } from "./index";
import { parseImportOptions } from "./options";
import { createReceiptTarget } from "./receipts";
import { renderReportMarkdown } from "./report";
import { runImport, type ImportReport } from "./run";
import { createMysqlSource, KNOWN_KILLBILL_MIGRATIONS } from "./source";
import { createPostgresTarget } from "./target";
import { EXIT, type ImportState } from "./types";
import { verifyLedger } from "../verify-ledger";

const MYSQL_URL = process.env["FOGARR_TEST_KILLBILL_MYSQL_URL"];

function mysqlAvailable(): boolean {
  if (!integrationDatabaseAvailable()) return false;
  if (MYSQL_URL) return true;
  if (process.env["CI"]) throw new Error("La prueba del importador de killbill necesita FOGARR_TEST_KILLBILL_MYSQL_URL en CI");
  console.warn("import-killbill.int.test: sin FOGARR_TEST_KILLBILL_MYSQL_URL, se salta la prueba contra MySQL");
  return false;
}

const ORIGIN = "https://fogarr.test";
const SESSION = "__Secure-fogarr_session";
/** Migraciones de killbill posteriores a ese esquema: nombre y SQL, en orden. */
const MIGRATIONS = readFileSync(fileURLToPath(new URL("./fixtures/killbill-migrations.sql", import.meta.url)), "utf8")
  .split("-- migration: ")
  .slice(1)
  .map((part) => ({ name: part.slice(0, part.indexOf("\n")).trim(), sql: part.slice(part.indexOf("\n")) }));
const SCHEMA = readFileSync(fileURLToPath(new URL("./fixtures/killbill-schema.sql", import.meta.url)), "utf8");

type Mysql = typeof import("mysql2/promise");

/** La parte de la migración que marca las series de quien ya había importado, tal cual está en el fichero. */
const UPGRADE = readFileSync(fileURLToPath(new URL("../../migrations/expenses/0016_series_await_import.sql", import.meta.url)), "utf8").replace(/^[\s\S]*?(?=^UPDATE )/m, "");
const upgrade = () => sql.raw(UPGRADE).execute(integrationDb());

// Cada prueba repite la importación entera varias veces: con la máquina ocupada, 5 s no bastan.
vi.setConfig({ testTimeout: 20_000 });

describe.skipIf(!mysqlAvailable())("import-killbill: MySQL de killbill → PostgreSQL de fogarr", () => {
  let mysql: Mysql;
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  const dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-kbimport-data-"));
  const reportDir = mkdtempSync(path.join(tmpdir(), "fogarr-kbimport-report-"));
  const uploadsDir = mkdtempSync(path.join(tmpdir(), "fogarr-kbimport-uploads-"));
  const secretDir = mkdtempSync(path.join(tmpdir(), "fogarr-kbimport-secret-"));
  const dbName = `kbtest_${randomUUID().replaceAll("-", "").slice(0, 10)}`;
  const reader = `lector_${randomUUID().replaceAll("-", "").slice(0, 8)}`;
  const readerPassword = `clave-${randomBytes(12).toString("hex")}`;
  let sourceUrl = "";
  let sourceFile = "";
  const data: RawDataset = testDataset();
  const descriptors = registry.manifests.map((manifest) => manifest.descriptor);
  const modulesFor = (type: string) => defaultEnabledModules(descriptors, type as never);

  /** Ejecuta `runImport` con los adaptadores reales y «ahora» fijo. */
  async function importWith(extra: string[] = ["--skip-uploads"]): Promise<ImportReport> {
    const options = parseImportOptions(["--source", sourceUrl, "--report-dir", reportDir, ...extra]);
    const source = await createMysqlSource(sourceUrl);
    try {
      return await runImport(options, { source, target: createPostgresTarget(), receipts: createReceiptTarget(dataDir), modulesFor, fogarrVersion: "0.0.0-prueba", now: () => TEST_NOW });
    } finally {
      await source.close();
    }
  }

  /** Ejecuta la orden de la CLI capturando TODO lo que escribe (consola y registro). */
  async function cli(argv: string[]): Promise<{ code: number; output: string }> {
    const chunks: string[] = [];
    const capture = (...args: unknown[]) => void chunks.push(args.map(String).join(" "));
    const spies = [vi.spyOn(console, "log").mockImplementation(capture), vi.spyOn(console, "error").mockImplementation(capture), vi.spyOn(console, "warn").mockImplementation(capture), vi.spyOn(console, "info").mockImplementation(capture)];
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
      chunks.push(String(chunk));
      return true;
    });
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => {
      chunks.push(String(chunk));
      return true;
    });
    try {
      const code = await importKillbillCommand(argv);
      return { code, output: chunks.join("\n") };
    } finally {
      for (const spy of [...spies, stdout, stderr]) spy.mockRestore();
    }
  }

  const count = async (table: "core_user" | "core_household" | "expenses_expense" | "expenses_split" | "lists_item" | "expenses_ledger_transaction") =>
    Number((await integrationDb().selectFrom(table).select((eb) => eb.fn.countAll().as("n")).executeTakeFirstOrThrow()).n);

  beforeAll(async () => {
    mysql = await import("mysql2/promise");
    // Base de datos de killbill: esquema + datos inventados + un usuario con solo SELECT.
    const admin = await mysql.createConnection({ uri: MYSQL_URL as string, multipleStatements: true, allowPublicKeyRetrieval: true });
    try {
      await admin.query(`CREATE DATABASE \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
      await admin.query(`USE \`${dbName}\``);
      await admin.query(SCHEMA);
      await admin.query("SET FOREIGN_KEY_CHECKS = 0");
      for (const [table, rows] of Object.entries(data)) {
        for (const row of rows) await admin.query("INSERT INTO ?? SET ?", [table, row]);
      }
      await admin.query("SET FOREIGN_KEY_CHECKS = 1");
      await admin.query(`CREATE USER ?@'%' IDENTIFIED BY ?`, [reader, readerPassword]);
      await admin.query(`GRANT SELECT ON \`${dbName}\`.* TO ?@'%'`, [reader]);
    } finally {
      await admin.end();
    }
    const base = new URL(MYSQL_URL as string);
    // MySQL 8 autentica con `caching_sha2_password`: sin TLS, el conector solo pide la clave
    // pública del servidor si la URL lo permite expresamente (red de confianza; guía de ensayo).
    sourceUrl = `mysql://${reader}:${readerPassword}@${base.host}/${dbName}?allowPublicKeyRetrieval=true`;
    sourceFile = path.join(secretDir, "source-url");
    writeFileSync(sourceFile, `${sourceUrl}\n`, { mode: 0o600 });
    // Un fichero huérfano en la copia de subidas (el ticket de `e_ticket` falta a propósito).
    writeFileSync(path.join(uploadsDir, "huerfano.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]));
    // Tickets de la fase 6: una foto JPEG más ancha que 2560 px (la de la serie), un PNG y un
    // fichero que empieza como un JPEG pero no se puede descodificar.
    const sharp = (await import("sharp")).default;
    await sharp({ create: { width: 3000, height: 1000, channels: 3, background: { r: 200, g: 120, b: 40 } } }).jpeg().toFile(path.join(uploadsDir, RECEIPT_JPEG));
    await sharp({ create: { width: 400, height: 300, channels: 4, background: { r: 10, g: 60, b: 200, alpha: 1 } } }).png().toFile(path.join(uploadsDir, RECEIPT_PNG));
    writeFileSync(path.join(uploadsDir, RECEIPT_BROKEN), Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(64)]));
    // La CLI guarda los adjuntos en FOGARR_DATA_DIR: el mismo almacén que la aplicación de abajo.
    vi.stubEnv("FOGARR_DATA_DIR", dataDir);

    // fogarr: base de datos vacía y migrada, semillas de sistema y aplicación en memoria.
    database = await useFreshDatabase("fogarr_kbimport");
    // La importación no anota cambios (07, 8.3): sin dispositivos emparejados, empiezan por una instantánea.
    await withoutSyncGuard(["lists_list", "lists_item"]);
    for (const manifest of registry.manifests) if (manifest.seed) await (await manifest.seed())({ db: getRootDb() });
    deps = await bootstrap(
      registry,
      loadEnv({
        DATABASE_URL: database.url,
        FOGARR_URL: ORIGIN,
        FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789",
        FOGARR_WORKER: "off",
        FOGARR_TRUST_PROXY: "true",
        FOGARR_DATA_DIR: dataDir,
      }),
    );
    app = createApp(deps);
  }, 120_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await deps?.jobs.stop();
    await database?.drop();
    if (mysql && MYSQL_URL) {
      const admin = await mysql.createConnection({ uri: MYSQL_URL, allowPublicKeyRetrieval: true });
      await admin.query(`DROP DATABASE IF EXISTS \`${dbName}\``);
      await admin.query(`DROP USER IF EXISTS ?@'%'`, [reader]);
      await admin.end();
    }
    for (const dir of [dataDir, reportDir, uploadsDir, secretDir]) rmSync(dir, { recursive: true, force: true });
  });

  let firstReport: ImportReport;

  it("RF-GAS-59 CA3: la simulación por la CLI informa de los avisos esperados, no escribe nada y no revela secretos", async () => {
    const { code, output } = await cli(["--source-file", sourceFile, "--uploads", uploadsDir, "--dry-run", "--report-dir", reportDir]);
    expect(code, output).toBe(EXIT.OK);
    expect(output).toContain("modo dry-run");
    expect(await count("core_user")).toBe(0);
    expect(await count("core_household")).toBe(0);
    expect(await count("expenses_expense")).toBe(0);
    expect(await count("expenses_ledger_transaction")).toBe(0);

    const [dir] = readdirSync(reportDir);
    const json = readFileSync(path.join(reportDir, dir as string, "report.json"), "utf8");
    const markdown = readFileSync(path.join(reportDir, dir as string, "report.md"), "utf8");
    const report = JSON.parse(json) as ImportReport;
    expect(report.mode).toBe("dry-run");
    expect(report.committed).toBe(false);
    expect(report.verification?.ok, JSON.stringify(report.verification?.checks)).toBe(true);
    const found = report.anomalies.map((item) => item.code);
    expect(found).toEqual(
      expect.arrayContaining([
        "A-SETTLEMENT-ZERO",
        "A-EPHEMERAL-ARCHIVED",
        "A-GUEST-ROLE",
        "A-JOINEDAT-TIE",
        "A-SPLIT-MATERIALIZED",
        "A-STRATEGY-CHANGED",
        "A-ITEMIZED-AS-CUSTOM",
        "A-CROSS-REF",
        "A-TAG-MERGED",
        "A-LINE-ASSIGNEE",
        "A-PERSONAL-PAYER",
        "A-BUDGET-SKIPPED",
        "A-AISLE-UNKNOWN",
        "A-ITEM-QUANTITY",
        "A-NO-PASSWORD",
        "A-RECEIPT-MISSING",
        "A-CATEGORY-STYLE",
        "A-AVATAR-IMAGE",
      ]),
    );
    expect(found.some((code) => code.startsWith("B-"))).toBe(false);
    expect(report.files).toMatchObject({ referenced: 5, missing: 1, found: 3, orphans: 1, migrated: 0 });
    expect(report.receiptCopy).toBeNull();
    expect(readdirSync(dataDir)).not.toContain("attachments");

    // Ni la URL, ni la clave del lector, ni hashes, ni correos.
    for (const text of [output, json, markdown]) {
      expect(text).not.toContain(readerPassword);
      expect(text).not.toContain(sourceUrl);
      expect(text).not.toContain("mysql://");
      expect(text).not.toContain(TEST_PASSWORD_HASH);
      expect(text).not.toContain("$2b$");
      expect(text).not.toMatch(/@example\.test/i);
    }
  });

  it("RF-GAS-59 CA1: importa con la verificación en verde y los saldos al céntimo", async () => {
    firstReport = await importWith();
    expect(firstReport.exitCode, JSON.stringify(firstReport.verification?.checks)).toBe(EXIT.OK);
    expect(firstReport.committed).toBe(true);
    expect(firstReport.verification?.checks.map((check) => [check.code, check.ok])).toEqual([
      ["V-1", true],
      ["V-2", true],
      ["V-3", true],
      ["V-4", true],
      ["V-5", true],
      ["V-7", true],
    ]);
    expect(firstReport.verification?.checksums.every((row) => row.ok)).toBe(true);
    // Las cuatro cifras de V-1 son idénticas para todos, también para Fran (LEFT).
    for (const row of firstReport.balances) {
      expect(row.targetLedger, `${row.householdId}/${row.memberId}`).toBe(row.sourceFormula);
      expect(row.sourceLedger).toBe(row.sourceFormula);
      expect(row.targetFormula).toBe(row.sourceFormula);
    }
    const fran = firstReport.balances.find((row) => row.memberId === "mp_fran");
    expect(fran?.targetLedger).toBe(2000);
    expect(firstReport.load?.activityCreated).toBe(9);
    const created = Object.values(firstReport.load?.tables ?? {}).reduce((total, load) => total + load.created, 0);
    expect(created).toBeGreaterThan(50);
  });

  it("RF-GAS-59 CA1: el libro suma 0 por hogar y por asiento, y el gasto antiguo se repartió como en killbill", async () => {
    const db = integrationDb();
    const entries = await db.selectFrom("expenses_ledger_entry").select(["householdId", "transactionId", "amountCents"]).execute();
    const sum = (key: "householdId" | "transactionId") => {
      const totals = new Map<string, number>();
      for (const entry of entries) totals.set(entry[key], (totals.get(entry[key]) ?? 0) + entry.amountCents);
      return [...totals.values()];
    };
    expect(sum("householdId").every((total) => total === 0)).toBe(true);
    expect(sum("transactionId").every((total) => total === 0)).toBe(true);
    // `fogarr verify-ledger` regenera el libro de cada hogar importado con las reglas del
    // servidor (§4.4): el que deja el importador es exactamente ese.
    const { checked, reports } = await verifyLedger(db);
    expect(checked).toBeGreaterThan(0);
    expect(reports).toEqual([]);
    const old =await db.selectFrom("expenses_split").select(["memberId", "amountCents"]).where("expenseId", "=", "e_old").orderBy("amountCents", "desc").execute();
    const expected = killbillEqualShares(1001, ["u_ana", "u_bea"]);
    expect(old).toEqual([
      { memberId: "mb_2", amountCents: expected.get("u_ana") },
      { memberId: "mb_1", amountCents: expected.get("u_bea") },
    ]);
  });

  it("RF-GAS-59 CA2 · RF-LIS-33 CA2: relanzar sobre el mismo origen no crea ni actualiza nada", async () => {
    const before = { users: await count("core_user"), expenses: await count("expenses_expense"), splits: await count("expenses_split"), items: await count("lists_item"), ledger: await count("expenses_ledger_transaction") };
    const again = await importWith();
    expect(again.exitCode).toBe(EXIT.OK);
    const changed = Object.entries(again.load?.tables ?? {}).filter(([, load]) => load.created + load.updated + load.replaced > 0);
    expect(changed).toEqual([]);
    expect(again.load?.modulesCreated).toBe(0);
    expect(again.load?.activityCreated).toBe(0);
    expect(again.load?.ledger).toMatchObject({ accountsCreated: 0, transactionsCreated: 0, transactionsReplaced: 0 });
    expect({ users: await count("core_user"), expenses: await count("expenses_expense"), splits: await count("expenses_split"), items: await count("lists_item"), ledger: await count("expenses_ledger_transaction") }).toEqual(before);
    expect(again.anomalies.map((item) => item.code)).not.toContain("A-STALE");
  });

  it("RF-NUC-18 (reimportar): quién administra lo decide fogarr; reimportar ni devuelve ni quita la administración", async () => {
    const db = integrationDb();
    const admins = async () => (await db.selectFrom("core_user").select("id").where("isInstanceAdmin", "=", true).orderBy("id").execute()).map(({ id }) => id);
    const before = await admins();
    expect(before).toContain("u_ana");
    const setAdmins = async (ids: string[]) => {
      await db.updateTable("core_user").set({ isInstanceAdmin: false }).execute();
      await db.updateTable("core_user").set({ isInstanceAdmin: true }).where("id", "in", ids).execute();
    };
    await setAdmins(["u_bea"]);
    expect((await importWith()).exitCode).toBe(EXIT.OK);
    expect(await admins()).toEqual(["u_bea"]);
    await setAdmins(before);
  });

  describe("fase 6: tickets a adjuntos (apartado 6) y V-6", () => {
    const seriesId = () => receiptAttachmentId(RECEIPT_JPEG, "c_pisokb");
    const pngId = () => receiptAttachmentId(RECEIPT_PNG, "c_pisokb");
    const fileOf = (storageKey: string) => path.join(dataDir, "attachments", storageKey);

    it("RF-GAS-59 CA5: copia cada ticket como WebP con miniatura, un adjunto por fichero y un enlace por gasto, y V-6 en verde", async () => {
      const report = await importWith(["--uploads", uploadsDir]);
      expect(report.exitCode, JSON.stringify([report.verification?.checks, report.receiptCopy])).toBe(EXIT.OK);
      expect(report.verification?.checks.map((check) => [check.code, check.ok])).toEqual([
        ["V-1", true],
        ["V-2", true],
        ["V-3", true],
        ["V-4", true],
        ["V-5", true],
        ["V-6", true],
        ["V-7", true],
      ]);
      expect(report.receiptCopy).toMatchObject({ attachments: 3, copied: 2, skipped: 0, linksCreated: 3, pointersSet: 3, failed: [] });
      expect(report.receiptCopy?.rejected).toEqual([{ fileName: RECEIPT_BROKEN, householdId: "c_pareja", reason: "corrupt" }]);
      expect(report.anomalies.find((item) => item.code === "A-RECEIPT-TYPE")?.ids).toEqual([RECEIPT_BROKEN]);
      expect(report.files?.migrated).toBe(2);
      // La base de datos no cambia por relanzar con --uploads después de --skip-uploads.
      expect(Object.values(report.load?.tables ?? {}).every((load) => load.created + load.updated + load.replaced === 0)).toBe(true);

      const db = integrationDb();
      const attachments = await db.selectFrom("core_attachment").selectAll().orderBy("id").execute();
      expect(attachments.map((row) => row.id).sort()).toEqual([seriesId(), pngId()].sort());
      const series = attachments.find((row) => row.id === seriesId());
      // Paso 4: misma canalización que una subida (WebP, lado mayor 2560 px); paso 5: autor y fecha del primer gasto.
      expect(series).toMatchObject({ householdId: "c_pisokb", mimeType: "image/webp", width: 2560, height: 853, originalName: RECEIPT_JPEG, uploadedByMemberId: "mp_carl", deletedAt: null });
      expect(series?.createdAt.toISOString()).toBe("2026-11-01T12:00:00.000Z");
      expect(series?.storageKey).toBe(`c_pisokb/2026/11/${seriesId()}.webp`);
      expect(statSync(fileOf(series?.storageKey ?? "")).size).toBe(series?.sizeBytes);
      expect(existsSync(fileOf(`c_pisokb/2026/11/${seriesId()}.thumb.webp`))).toBe(true);
      // Paso 6: las dos instancias de la serie comparten el adjunto, con un enlace cada una.
      const links = await db.selectFrom("core_attachment_link").select(["attachmentId", "refModule", "refType", "refId", "role", "householdId"]).orderBy("refId").execute();
      expect(links).toEqual([
        { attachmentId: seriesId(), refModule: "expenses", refType: "expense", refId: "e_alq", role: "receipt", householdId: "c_pisokb" },
        { attachmentId: seriesId(), refModule: "expenses", refType: "expense", refId: "e_alq2", role: "receipt", householdId: "c_pisokb" },
        { attachmentId: pngId(), refModule: "expenses", refType: "expense", refId: "e_ticket_kb", role: "receipt", householdId: "c_pisokb" },
      ]);
      const pointers = await db.selectFrom("expenses_expense").select(["id", "receiptAttachmentId"]).where("receiptAttachmentId", "is not", null).orderBy("id").execute();
      expect(pointers).toEqual([
        { id: "e_alq", receiptAttachmentId: seriesId() },
        { id: "e_alq2", receiptAttachmentId: seriesId() },
        { id: "e_ticket_kb", receiptAttachmentId: pngId() },
      ]);
    });

    it("RF-GAS-59 CA2 · CA5: relanzar no duplica adjuntos, enlaces ni ficheros, y reanuda lo que falta en disco", async () => {
      const again = await importWith(["--uploads", uploadsDir]);
      expect(again.exitCode).toBe(EXIT.OK);
      expect(again.receiptCopy).toMatchObject({ copied: 0, skipped: 2, linksCreated: 0, pointersSet: 0 });
      expect(Object.values(again.load?.tables ?? {}).every((load) => load.created + load.updated + load.replaced === 0)).toBe(true);
      const db = integrationDb();
      expect(Number((await db.selectFrom("core_attachment").select((eb) => eb.fn.countAll().as("n")).executeTakeFirstOrThrow()).n)).toBe(2);
      expect(Number((await db.selectFrom("core_attachment_link").select((eb) => eb.fn.countAll().as("n")).executeTakeFirstOrThrow()).n)).toBe(3);

      // Una copia interrumpida (falta la miniatura): V-6 la detecta y relanzar la rehace.
      const row = await db.selectFrom("core_attachment").select("storageKey").where("id", "=", pngId()).executeTakeFirstOrThrow();
      rmSync(fileOf(row.storageKey.replace(/\.webp$/, ".thumb.webp")));
      const resumed = await importWith(["--uploads", uploadsDir]);
      expect(resumed.exitCode).toBe(EXIT.OK);
      expect(resumed.receiptCopy).toMatchObject({ copied: 1, skipped: 1, linksCreated: 0 });
      expect(existsSync(fileOf(row.storageKey.replace(/\.webp$/, ".thumb.webp")))).toBe(true);
      expect(Number((await db.selectFrom("core_attachment").select((eb) => eb.fn.countAll().as("n")).executeTakeFirstOrThrow()).n)).toBe(2);
    });
  });

  it("RF-LIS-33 CA1: listas y artículos con sus identificadores, orden, marcas y pasillos traducidos", async () => {
    const db = integrationDb();
    const items = await db.selectFrom("lists_item").select(["id", "listId", "aisleKey", "isChecked", "checkedByMemberId", "checkedAt", "sortOrder", "quantity"]).orderBy("id").execute();
    expect(items.filter((row) => row.listId === "sl_compra")).toHaveLength(10);
    expect(items.filter((row) => row.listId === "sl_ana")).toHaveLength(2);
    const aisle = Object.fromEntries(items.map((row) => [row.id, row.aisleKey]));
    expect(aisle).toMatchObject({
      it_1: "produce",
      it_2: "dairy_eggs",
      it_3: "meat_fish",
      it_4: "bakery",
      it_5: "frozen",
      it_6: "pantry",
      it_7: "beverages",
      it_8: "household_hygiene",
      it_9: "other",
      it_10: null,
      it_11: null,
    });
    const checked = items.find((row) => row.id === "it_4");
    expect(checked).toMatchObject({ isChecked: true, checkedByMemberId: "mp_carl" });
    expect(checked?.checkedAt?.toISOString()).toBe("2026-03-02T10:00:00.000Z");
    expect(items.find((row) => row.id === "it_2")?.quantity).toBe("2.000");
    const list = await db.selectFrom("lists_list").selectAll().where("id", "=", "sl_ana").executeTakeFirstOrThrow();
    expect(list).toMatchObject({ householdId: "p_u_ana", type: "SHOPPING", visibility: "HOUSEHOLD", createdByMemberId: "pm_u_ana" });
  });

  describe("lectura por la API (8.6)", () => {
    let ipCounter = 0;

    async function signIn(email: string): Promise<{ status: number; cookie: string }> {
      const response = await app.request("/api/auth/sign-in/email", {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN, "x-forwarded-for": `203.0.113.${(ipCounter += 1) % 250}` },
        body: JSON.stringify({ email, password: TEST_PASSWORD }),
      });
      const cookie = response.headers.getSetCookie().find((value) => value.startsWith(`${SESSION}=`))?.split(";")[0] ?? "";
      return { status: response.status, cookie };
    }

    function clientFor(cookie: string) {
      return createApiClient({
        baseUrl: "http://fogarr.test/api/v1",
        headers: () => ({ cookie, origin: ORIGIN, "x-forwarded-for": `198.51.100.${(ipCounter += 1) % 250}` }),
        fetch: async (request: Request | string | URL, init?: RequestInit) => app.request(request instanceof Request ? request : new Request(request, init)),
      });
    }

    /** Valida una respuesta contra el esquema de salida del procedimiento del contrato. */
    async function valid(procedure: unknown, value: unknown): Promise<void> {
      const schema = (procedure as { "~orpc": { outputSchema?: { "~standard": { validate(value: unknown): unknown } } } })["~orpc"].outputSchema;
      if (!schema) return;
      const result = (await schema["~standard"].validate(value)) as { issues?: unknown[] };
      expect(result.issues, JSON.stringify(result.issues)).toBeUndefined();
    }

    it("un usuario migrado inicia sesión con su contraseña original (hash bcrypt) y se re-hashea a scrypt", async () => {
      const ana = await signIn("ana@example.test");
      expect(ana.status).toBe(200);
      expect(ana.cookie).not.toBe("");
      const account = await integrationDb().selectFrom("core_account").select("password").where("id", "=", "cred_u_ana").executeTakeFirstOrThrow();
      expect(account.password?.startsWith("$2")).toBe(false);
      // Sin contraseña migrada no se entra.
      expect((await signIn("hugo@example.test")).status).not.toBe(200);
    });

    it("hogares, miembros, gastos, ticket, saldos, liquidaciones y listas se leen y cumplen su esquema", async () => {
      const ana = clientFor((await signIn("ana@example.test")).cookie);
      const carl = clientFor((await signIn("carl@example.test")).cookie);

      const households = await ana.core.households.list({});
      await valid(contract.core.households.list, households);
      expect(households.items.map((item) => item.id).sort()).toEqual(["c_pareja", "c_pisokb", "p_u_ana"]);

      for (const householdId of ["c_pareja", "c_pisokb", "p_u_ana"]) {
        await valid(contract.core.households.get, await ana.core.households.get({ householdId }));
        await valid(contract.core.members.list, await ana.core.members.list({ householdId }));
        const expenses = await ana.expenses.expenses.list({ householdId, limit: 100 });
        await valid(contract.expenses.expenses.list, expenses);
        expect(expenses.items.length).toBeGreaterThan(0);
        await valid(contract.expenses.settlements.list, await ana.expenses.settlements.list({ householdId }));
        await valid(contract.lists.lists.list, await ana.lists.lists.list({ householdId }));
      }

      const ticket = await ana.expenses.expenses.get({ householdId: "c_pisokb", expenseId: "e_ticket" });
      await valid(contract.expenses.expenses.get, ticket);
      const lines = await ana.expenses.expenses.receiptLines({ householdId: "c_pisokb", expenseId: "e_ticket" });
      await valid(contract.expenses.expenses.receiptLines, lines);

      // El ticket migrado se lee y se descarga como uno subido desde la aplicación (07, apartado 6).
      const withReceipt = await ana.expenses.expenses.get({ householdId: "c_pisokb", expenseId: "e_alq2" });
      await valid(contract.expenses.expenses.get, withReceipt);
      expect(withReceipt.receiptAttachmentId).toBe(receiptAttachmentId(RECEIPT_JPEG, "c_pisokb"));
      const listed = await ana.core.attachments.list({ householdId: "c_pisokb", refModule: "expenses", refType: "expense", refId: "e_alq2", role: "receipt" });
      await valid(contract.core.attachments.list, listed);
      expect(listed.items).toEqual([expect.objectContaining({ id: withReceipt.receiptAttachmentId, mimeType: "image/webp", hasThumb: true, width: 2560 })]);
      const cookie = (await signIn("ana@example.test")).cookie;
      for (const variant of ["original", "thumb"]) {
        const response = await app.request(`/api/v1/households/c_pisokb/attachments/${withReceipt.receiptAttachmentId}/content?variant=${variant}`, { headers: { cookie, origin: ORIGIN } });
        expect(response.status, variant).toBe(200);
        expect(response.headers.get("content-type")).toBe("image/webp");
        const bytes = new Uint8Array(await response.arrayBuffer());
        expect(String.fromCharCode(...bytes.slice(8, 12))).toBe("WEBP");
      }

      const balances = await ana.expenses.balances.get({ householdId: "c_pisokb" });
      await valid(contract.expenses.balances.get, balances);
      const byMember = Object.fromEntries(balances.members.map((member) => [member.memberId, member.balanceCents]));
      for (const row of firstReport.balances.filter((item) => item.householdId === "c_pisokb")) expect(byMember[row.memberId] ?? 0, row.memberId).toBe(row.sourceFormula);

      const pareja = await ana.expenses.balances.get({ householdId: "c_pareja" });
      expect(pareja.members.reduce((total, member) => total + member.balanceCents, 0)).toBe(0);

      const activity = await ana.core.activity.list({ householdId: "c_pisokb" });
      await valid(contract.core.activity.list, activity);
      expect(activity.items.map((entry) => [entry.actorKind, entry.summary])).toEqual([["system", "Datos importados desde killbill"]]);

      const list = await ana.lists.lists.get({ householdId: "c_pisokb", listId: "sl_compra" });
      await valid(contract.lists.lists.get, list);
      expect(list.items).toHaveLength(10);

      // El espacio efímero migrado (GROUP archivado) se lee con su invitado como LIMITED.
      const viaje = await carl.core.members.list({ householdId: "c_viaje" });
      await valid(contract.core.members.list, viaje);
      await valid(contract.expenses.balances.get, await carl.expenses.balances.get({ householdId: "c_viaje" }));
    });

    it("RF-GAS-59 CA4: editar el importe de un ticket migrado solo reparte la diferencia, sea ITEMIZED o haya pasado a CUSTOM", async () => {
      const ana = clientFor((await signIn("ana@example.test")).cookie);
      const balances = async () => Object.fromEntries((await ana.expenses.balances.get({ householdId: "c_pisokb" })).members.map((member) => [member.memberId, member.balanceCents]));
      const parts = (expense: { splits: Array<{ memberId: string; amountCents: number | null }> }) => Object.fromEntries(expense.splits.map((part) => [part.memberId, part.amountCents]));

      // Partes de killbill que el reparto por líneas de fogarr NO da (350 / 1050): CUSTOM.
      const migrated = await ana.expenses.expenses.get({ householdId: "c_pisokb", expenseId: "e_ticket_kb" });
      expect(migrated.splitStrategy).toBe("CUSTOM");
      expect(parts(migrated)).toEqual({ mp_carl: 400, mp_dani: 1000 });
      const before = await balances();
      const edited = await ana.expenses.expenses.update({ householdId: "c_pisokb", expenseId: "e_ticket_kb", amountCents: 1401 });
      await valid(contract.expenses.expenses.update, edited);
      expect(edited.splitStrategy).toBe("CUSTOM");
      expect(parts(edited)).toEqual({ mp_carl: 400, mp_dani: 1001 });
      const after = await balances();
      // Carlos pagó un céntimo más y a Dani le toca ese céntimo: nadie más se mueve.
      expect(after).toEqual({ ...before, mp_carl: (before["mp_carl"] ?? 0) + 1, mp_dani: (before["mp_dani"] ?? 0) - 1 });
      expect(Object.values(after).reduce((total, cents) => total + cents, 0)).toBe(0);

      // El ticket que sí cuadra sigue ITEMIZED y se recalcula desde sus líneas sin saltos.
      const itemized = await ana.expenses.expenses.update({ householdId: "c_pisokb", expenseId: "e_ticket", amountCents: 2501 });
      expect(itemized.splitStrategy).toBe("ITEMIZED");
      expect(parts(itemized)).toEqual({ mp_carl: 200, mp_dani: 2301 });
      const last = await balances();
      expect(last).toEqual({ ...after, mp_ana: (after["mp_ana"] ?? 0) + 1, mp_dani: (after["mp_dani"] ?? 0) - 1 });
    });
  });

  describe("repetir la importación y las contraseñas (apartado 7)", () => {
    let ip = 0;
    const request = (method: string, url: string, body: unknown, cookie?: string) =>
      app.request(url, { method, headers: { "content-type": "application/json", origin: ORIGIN, "x-forwarded-for": `192.0.2.${(ip += 1)}`, ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
    const signIn = (name: string, password: string) => request("POST", "/api/auth/sign-in/email", { email: `${name}@example.test`, password });
    const enters = async (name: string, password: string) => (await signIn(name, password)).status === 200;
    const credentials = (name: string) => integrationDb().selectFrom("core_account").selectAll().where("userId", "=", `u_${name}`).where("providerId", "=", "credential").execute();
    const credential = async (name: string) => {
      const rows = await credentials(name);
      expect(rows, name).toHaveLength(1);
      return rows[0] as (typeof rows)[number];
    };
    /** La persona cambia su contraseña en killbill. */
    async function changeInKillbill(name: string, password: string): Promise<void> {
      const admin = await mysql.createConnection({ uri: MYSQL_URL as string, allowPublicKeyRetrieval: true });
      try {
        await admin.query(`UPDATE \`${dbName}\`.\`User\` SET password = ? WHERE id = ?`, [await bcrypt.hash(password, 4), `u_${name}`]);
      } finally {
        await admin.end();
      }
    }
    async function resetInFogarr(name: string, password: string): Promise<void> {
      const link = await createPasswordReset(`${name}@example.test`, { now: new Date() });
      expect((await request("POST", "/api/v1/password-reset", { token: link?.token, password })).status).toBe(200);
    }
    async function reimport(): Promise<ImportReport> {
      const report = await importWith();
      expect(report.exitCode, JSON.stringify(report.verification?.checks)).toBe(EXIT.OK);
      expect(report.verification?.checks.find((check) => check.code === "V-7")?.ok).toBe(true);
      return report;
    }

    it("RF-GAS-59 CA2 (sin cambiarla en fogarr): llega siempre la de killbill, haya entrado ya en fogarr o no, pasada tras pasada", async () => {
      // Dani no ha entrado nunca; Carlos sí, y su hash ya es scrypt sin que la haya cambiado.
      expect(await enters("carl", TEST_PASSWORD)).toBe(true);
      expect((await credential("carl")).password?.startsWith("$2")).toBe(false);
      for (const password of ["killbill-segunda-1", "killbill-tercera-1"]) {
        for (const name of ["carl", "dani"]) await changeInKillbill(name, password);
        const report = await reimport();
        expect(report.users?.keptPasswords).toEqual([]);
        for (const name of ["carl", "dani"]) {
          const row = await credential(name);
          expect(row.password?.startsWith("$2"), name).toBe(true);
          expect(row.updatedAt, name).toEqual(row.createdAt);
          expect(await enters(name, TEST_PASSWORD), name).toBe(false);
          // Entrar la re-hashea: la pasada siguiente parte de un scrypt en los dos.
          expect(await enters(name, password), name).toBe(true);
        }
      }
    });

    it("V-7 sigue detectando una credencial que sobra: revierte la importación (código 2) y no la da por conservada", async () => {
      const at = new Date("2025-01-01T09:00:00.000Z");
      await integrationDb().insertInto("core_account").values({ id: "cred_u_hugo", userId: "u_hugo", accountId: "u_hugo", providerId: "credential", password: TEST_PASSWORD_HASH, createdAt: at, updatedAt: at }).execute();
      const report = await importWith();
      expect(report.exitCode).toBe(EXIT.VERIFICATION_FAILED);
      expect(report.committed).toBe(false);
      expect(report.verification?.checks.filter((check) => !check.ok)).toEqual([{ code: "V-7", ok: false, detail: expect.stringMatching(/: u_hugo$/) }]);
      expect(report.users?.keptPasswords).toEqual([]);
      await integrationDb().deleteFrom("core_account").where("id", "=", "cred_u_hugo").execute();
    });

    it("RF-GAS-59 CA2 (cambiada en fogarr): ni un cambio, ni un restablecimiento, ni una primera contraseña se pisan o se duplican al repetir la importación dos veces", async () => {
      // Bea la cambia; Fran la restablece con un enlace; Hugo, sin contraseña en killbill, estrena la suya.
      const cookie = (await signIn("bea", TEST_PASSWORD)).headers.getSetCookie().find((value) => value.startsWith(`${SESSION}=`))?.split(";")[0] ?? "";
      expect((await request("POST", "/api/v1/me/password", { currentPassword: TEST_PASSWORD, newPassword: "fogarr-de-bea-1" }, cookie)).status).toBe(200);
      await resetInFogarr("fran", "fogarr-de-fran-1");
      await resetInFogarr("hugo", "fogarr-de-hugo-1");
      expect((await credential("hugo")).id).not.toBe("cred_u_hugo");
      const names = ["bea", "fran", "hugo"];
      const before = await Promise.all(names.map(credential));

      // Primera repetición: Hugo sigue sin contraseña en killbill.
      const first = await reimport();
      expect(first.users?.keptPasswords).toEqual(["u_bea", "u_fran", "u_hugo"]);
      expect(first.manualActions.join("\n")).not.toContain("reset-password");
      // Segunda: los tres tienen ahora otra en killbill, también Hugo.
      for (const name of names) await changeInKillbill(name, "killbill-posterior-1");
      const second = await reimport();
      expect(second.users?.keptPasswords).toEqual(["u_bea", "u_fran", "u_hugo"]);
      expect(second.anomalies.find((item) => item.code === "A-PASSWORD-KEPT")).toMatchObject({ severity: "warning", count: 3, ids: ["u_bea", "u_fran", "u_hugo"] });

      // La simulación lo cuenta igual, sin escribir.
      expect((await importWith(["--skip-uploads", "--dry-run"])).users?.keptPasswords).toEqual(["u_bea", "u_fran", "u_hugo"]);

      expect(await Promise.all(names.map(credential))).toEqual(before);
      for (const name of names) {
        expect(await enters(name, `fogarr-de-${name}-1`), name).toBe(true);
        expect(await enters(name, "killbill-posterior-1"), name).toBe(false);
      }
    });

    it("RF-GAS-59 CA2 (no se puede saber): quien entró con una versión anterior, que movía updatedAt al re-hashear, conserva la de fogarr y el informe lo dice sin hashes ni correos", async () => {
      expect(await enters("ana", TEST_PASSWORD)).toBe(true);
      await integrationDb().updateTable("core_account").set({ updatedAt: new Date() }).where("id", "=", "cred_u_ana").execute();
      const before = await credential("ana");
      await changeInKillbill("ana", "killbill-segunda-1");
      const { code, output } = await cli(["--source-file", sourceFile, "--skip-uploads", "--report-dir", reportDir]);
      expect(code, output).toBe(EXIT.OK);
      expect(output).toContain("A-PASSWORD-KEPT (4)");
      expect(await credential("ana")).toEqual(before);

      const dir = path.join(reportDir, readdirSync(reportDir).sort().at(-1) as string);
      const markdown = readFileSync(path.join(dir, "report.md"), "utf8");
      expect(markdown).toContain("- Conservan su contraseña de fogarr: 4 (u_ana, u_bea, u_fran, u_hugo)");
      for (const text of [output, markdown, readFileSync(path.join(dir, "report.json"), "utf8")]) {
        expect(text).not.toContain("$2b$");
        expect(text).not.toContain(before.password as string);
        expect(text).not.toMatch(/@example\.test/i);
      }
    });
  });

  describe("repetir la importación y lo cambiado en fogarr (apartado 8.3)", () => {
    let ip = 0;
    let killbill: RawDataset = data;
    const request = (method: string, url: string, cookie: string, body: unknown = {}) =>
      app.request(url, { method, headers: { "content-type": "application/json", origin: ORIGIN, "x-forwarded-for": `198.18.0.${(ip += 1)}`, cookie }, ...(method === "GET" ? {} : { body: JSON.stringify(body) }) });
    /** Sesión de alguien, con la contraseña que le han dejado las pruebas anteriores. */
    async function sessionOf(name: string): Promise<string> {
      const password = { ana: TEST_PASSWORD, carl: "killbill-tercera-1", hugo: "fogarr-de-hugo-1", dani: "killbill-tercera-1", bea: "fogarr-de-bea-1" }[name];
      const response = await request("POST", "/api/auth/sign-in/email", "", { email: `${name}@example.test`, password });
      expect(response.status, name).toBe(200);
      return response.headers.getSetCookie().find((value) => value.startsWith(`${SESSION}=`))?.split(";")[0] ?? "";
    }
    async function ok(response: Response | Promise<Response>): Promise<void> {
      const { status } = await response;
      expect([200, 201, 204]).toContain(status);
    }
    /** Cambia killbill: `tables` sustituye tablas enteras y el libro mayor se rehace con ellas. */
    async function changeKillbill(change: (current: RawDataset) => RawDataset, users: Record<string, { name?: string; avatar?: string }> = {}): Promise<void> {
      killbill = withKillbillLedger(change(killbill));
      const admin = await mysql.createConnection({ uri: MYSQL_URL as string, allowPublicKeyRetrieval: true });
      try {
        await admin.query(`USE \`${dbName}\``);
        await admin.query("SET FOREIGN_KEY_CHECKS = 0");
        for (const table of ["Couple", "Membership", "Category", "Expense", "Split", "Account", "LedgerTransaction", "LedgerEntry", "ShoppingList", "ShoppingListItem", "Tag", "ExpenseTag", "RecurringSeries"]) {
          await admin.query("DELETE FROM ??", [table]);
          for (const row of killbill[table] ?? []) await admin.query("INSERT INTO ?? SET ?", [table, row]);
        }
        for (const [id, values] of Object.entries(users)) await admin.query("UPDATE User SET ? WHERE id = ?", [values, id]);
      } finally {
        await admin.end();
      }
    }
    const memberships = (changes: Record<string, RawRow>, added: RawRow[] = []) => (current: RawDataset): RawDataset => ({
      ...current,
      Membership: [...(current["Membership"] ?? []).map((row) => ({ ...row, ...changes[String(row["id"])] })), ...added],
    });
    async function reimport(): Promise<ImportReport> {
      const report = await importWith();
      expect(report.exitCode, JSON.stringify(report.verification?.checks)).toBe(EXIT.OK);
      expect(report.verification?.checks.every((check) => check.ok)).toBe(true);
      expect((await verifyLedger(integrationDb())).reports).toEqual([]);
      return report;
    }
    /** Repite sin que nada haya cambiado: no escribe nada (las contraseñas re-hasheadas, aparte). */
    async function reimportAgain(before: ImportReport): Promise<void> {
      const again = await reimport();
      const { core_account: _, ...tables } = again.load?.tables ?? {};
      expect(Object.entries(tables).filter(([, load]) => load.created + load.updated + load.replaced > 0)).toEqual([]);
      expect(again.load?.keptFields).toEqual(before.load?.keptFields);
      expect(again.load?.keptOwners).toEqual(before.load?.keptOwners);
      expect(again.load?.untaggedExpenses).toEqual(before.load?.untaggedExpenses);
      const stale = (report: ImportReport) => report.anomalies.find((entry) => entry.code === "A-STALE")?.ids ?? [];
      expect(stale(again).filter((id) => !stale(before).includes(id))).toEqual([]);
    }
    const member = (id: string) => integrationDb().selectFrom("core_member").selectAll().where("id", "=", id).executeTakeFirstOrThrow();
    const account = (id: string) => integrationDb().selectFrom("core_user").select(["name", "image", "locale"]).where("id", "=", id).executeTakeFirstOrThrow();
    const kept = (report: ImportReport) => (report.load?.keptFields ?? []).map((item) => `${item.id}.${item.field}${item.known ? "" : "?"}`).sort();

    it("RF-GAS-59 CA2 (perfil): se conserva campo a campo lo cambiado en fogarr, y lo demás sigue llegando de killbill", async () => {
      const carl = await sessionOf("carl");
      await ok(request("PATCH", "/api/v1/me", carl, { name: "Carlitos", image: "🐙", locale: "gl" }));
      await ok(request("PATCH", "/api/v1/households/c_pisokb/members/mp_carl", carl, { displayName: "Carlos P." }));
      await ok(request("POST", "/api/v1/households/c_pisokb/first-steps/close", carl));
      for (const [name, avatar] of [["Carlos Segundo", "🦉"], ["Carlos Tercero", "🐢"]] as const) {
        await changeKillbill((current) => current, { u_carl: { name, avatar }, u_dani: { name: `Dani de ${name}` } });
        const report = await reimport();
        expect(await account("u_carl")).toEqual({ name: "Carlitos", image: "🐙", locale: "gl" });
        // El emoji de ese mismo miembro, y su nombre en los demás hogares, no los había tocado.
        expect(await member("mp_carl")).toMatchObject({ displayName: "Carlos P.", avatar, preferences: { firstSteps: "closed" } });
        expect(await member("mv_carl")).toMatchObject({ displayName: name, avatar });
        expect(await account("u_dani")).toMatchObject({ name: `Dani de ${name}` });
        expect(await member("mp_dani")).toMatchObject({ displayName: `Dani de ${name}` });
        expect(kept(report)).toEqual(["mp_carl.displayName", "u_carl.image", "u_carl.locale", "u_carl.name"]);
        expect(report.anomalies.find((item) => item.code === "A-PROFILE-KEPT")?.ids).toEqual(["u_carl", "mp_carl"]);
        await reimportAgain(report);
      }
    });

    describe("series recurrentes", () => {
      const PISO = "/api/v1/households/c_pisokb/expenses";
      const PISO_MEMBERS = ["u_ana", "u_carl", "u_dani"];
      let saved: RawDataset;
      let next = { day: "05", month: "2027-01" };
      const codesOf = (report: ImportReport, code: string) => report.anomalies.find((entry) => entry.code === code)?.ids;
      const series = (id: string) => integrationDb().selectFrom("expenses_recurring_series").selectAll().where("id", "=", id).executeTakeFirstOrThrow();
      const parts = async (id: string) =>
        (await integrationDb().selectFrom("expenses_recurring_split").select(["memberId", "amountCents"]).where("seriesId", "=", id).orderBy("memberId").execute()).map((row) => `${row.memberId}:${row.amountCents}`);
      const expensesOf = (id: string) => integrationDb().selectFrom("expenses_expense").select(["id", "amountCents", "occurrenceDate"]).where("seriesId", "=", id).orderBy("date").execute();
      /** Lo que hacía la versión anterior de fogarr: crear también los gastos de las series importadas. */
      const materializeBefore = async (day: string) => {
        await integrationDb().updateTable("expenses_recurring_series").set({ awaitsImport: false }).execute();
        await materialize(day);
        await upgrade();
      };
      const materialize = async (day: string) => {
        const job = registry.manifests.find((item) => item.descriptor.id === "expenses")?.jobs?.find((item) => item.name === "expenses.recurring.materialize");
        await (await job?.handler())?.(null, { id: "prueba", attempt: 1, signal: new AbortController().signal, now: new Date(`${day}T09:00:00.000Z`) });
      };
      /** Una serie de killbill con su gasto plantilla del 5 de diciembre. Sin `shares`, personal de Ana. */
      function kbSeries(id: string, description: string, shares: readonly number[] | null, extra: Partial<RawRow> = {}): RawDataset {
        const [payer, home] = shares ? ["u_carl", "c_pisokb"] : ["u_ana", null];
        const amount = shares ? shares.reduce((sum, share) => sum + share, 0) : 2000;
        const template = expense(`e_${id}`, amount, payer, home, "2026-12-05 12:00:00", { seriesId: id, description, splitStrategy: shares ? "CUSTOM" : null });
        const { date } = expense("x", 1, payer, home, `${next.month}-${next.day} 12:00:00`);
        const row = { ...(data["RecurringSeries"]?.[0] as RawRow), id, description, amount, visibility: shares ? "SHARED" : "PERSONAL", coupleId: home, ownerId: payer, paidById: payer, templateId: `e_${id}`, nextRunDate: date, ...extra } as RawRow;
        return { RecurringSeries: [row], Expense: [template], Split: (shares ?? []).map((share, index) => split(`e_${id}`, PISO_MEMBERS[index] as string, share)) };
      }
      /** Pone (o cambia) esas filas en killbill. */
      const put = (...items: RawDataset[]) => (current: RawDataset): RawDataset => {
        const result = { ...current };
        for (const item of items) for (const [table, rows] of Object.entries(item)) result[table] = [...(result[table] ?? []).filter((row) => !rows.some((other) => other["id"] === row["id"])), ...rows];
        return result;
      };
      /** Edita una serie como lo hace la web: con todo su contenido y la versión que ha leído. */
      async function edit(cookie: string, id: string, changes: Record<string, unknown>): Promise<void> {
        const loaded = (await (await request("GET", `${PISO}/recurring/${id}`, cookie)).json()) as Record<string, unknown> & { splits: Array<{ memberId: string; amountCents: number }> };
        const { description, amountCents, categoryId, paidByMemberId, notes, tagIds, unit, every, endDate, updatedAt, splits } = loaded;
        const same = { strategy: "CUSTOM", participants: splits.map((part) => ({ memberId: part.memberId, value: part.amountCents })) };
        await ok(request("PUT", `${PISO}/recurring/${id}`, cookie, { description, amountCents, categoryId, paidByMemberId, notes, tagIds, unit, every, endDate, split: same, expectedUpdatedAt: updatedAt, ...changes }));
      }

      beforeAll(() => {
        saved = killbill;
      });
      afterEach(async () => {
        // killbill y fogarr, como estaban: las pruebas siguientes cuentan lo conservado y los saldos.
        const db = integrationDb();
        await changeKillbill(() => saved);
        const added = (await db.selectFrom("expenses_recurring_series").select("id").where("id", "like", "s\\_%").execute()).map((row) => row.id);
        await db.deleteFrom("expenses_expense").where((eb) => eb.or([eb("seriesId", "in", [...added, ""]), eb.and([eb("seriesId", "=", "rs_alq"), eb("id", "not in", ["e_alq", "e_alq2"])])])).execute();
        await db.deleteFrom("expenses_recurring_series").where("id", "in", [...added, ""]).execute();
        next = { day: "05", month: "2027-01" };
        await reimport();
      });

      it("RF-GAS-59 CA2 · RF-GAS-52: lo cambiado en una serie en fogarr se conserva campo a campo; el importe va con su reparto, la regla con sus fechas, y una pausada o terminada no revive", async () => {
        const carl = await sessionOf("carl");
        const ids = ["s_importe", "s_regla", "s_pausa", "s_fin", "s_libre", "s_nota"];
        const all = (amounts: readonly number[], extra: Partial<RawRow> = {}) => put(...ids.map((id) => kbSeries(id, `Serie ${amounts[0]}`, amounts, extra)));
        await changeKillbill(all([1000, 600, 400]));
        await reimport();
        expect(await series("s_libre")).toMatchObject({ amountCents: 2000, status: "ACTIVE", nextRunDate: "2027-01-05" });

        await edit(carl, "s_importe", { amountCents: 2400, split: { strategy: "CUSTOM", participants: [{ memberId: "mp_ana", value: 1400 }, { memberId: "mp_carl", value: 1000 }] } });
        await edit(carl, "s_regla", { every: 2, endDate: "2027-09-05" });
        await edit(carl, "s_nota", { notes: "Se paga por banco" });
        await ok(request("POST", `${PISO}/recurring/s_pausa/pause`, carl));
        await ok(request("POST", `${PISO}/recurring/s_fin/end`, carl));

        // En killbill cambian todas: nombre, importe, reparto y próxima fecha.
        for (const [shares, month, name] of [[[1500, 900, 600], "2027-02", "Serie 1500"], [[1, 2, 3000], "2027-03", "Serie 1"]] as const) {
          next = { day: "05", month };
          await changeKillbill(all(shares));
          const report = await reimport();
          const total = shares.reduce<number>((sum, share) => sum + share, 0);
          const theirs = [`mp_ana:${shares[0]}`, `mp_carl:${shares[1]}`, `mp_dani:${shares[2]}`];
          expect(await series("s_libre")).toMatchObject({ description: name, amountCents: total, nextRunDate: `${month}-05`, status: "ACTIVE" });
          expect(await parts("s_libre")).toEqual(theirs);
          // El importe, con su reparto; el nombre y la próxima fecha, que nadie tocó, llegan.
          expect(await series("s_importe")).toMatchObject({ description: name, amountCents: 2400, nextRunDate: `${month}-05` });
          expect(await parts("s_importe")).toEqual(["mp_ana:1400", "mp_carl:1000"]);
          expect(await series("s_regla")).toMatchObject({ description: name, amountCents: total, unit: "MONTH", every: 2, startDate: "2027-01-05", firstDate: "2026-12-05", nextRunDate: "2027-03-05", endDate: "2027-09-05" });
          expect(await parts("s_regla")).toEqual(theirs);
          expect(await series("s_pausa")).toMatchObject({ status: "PAUSED", amountCents: total });
          expect(await series("s_fin")).toMatchObject({ status: "ENDED", amountCents: total });
          expect(await series("s_nota")).toMatchObject({ notes: "Se paga por banco", amountCents: total });
          expect(kept(report).filter((entry) => entry.startsWith("s_"))).toEqual(["s_fin.status", "s_importe.split", "s_nota.notes", "s_pausa.status", "s_regla.schedule"]);
          expect([...(codesOf(report, "A-SERIES-KEPT") ?? [])].sort()).toEqual(["s_fin", "s_importe", "s_nota", "s_pausa", "s_regla"]);
          expect(renderReportMarkdown(report)).toContain("- Serie s_importe: importe y reparto");
          await reimportAgain(report);
        }
        // Lo que se termina en killbill, si en fogarr nadie tocó su estado, también termina.
        await changeKillbill(put(kbSeries("s_importe", "Serie 1", [1, 2, 3000], { isActive: 0 })));
        await reimport();
        expect(await series("s_importe")).toMatchObject({ status: "ENDED", amountCents: 2400 });
      });

      it("RF-GAS-59 CA2 (sin huellas): una serie escrita en fogarr conserva todo lo que difiere y lo avisa; en la que nadie escribió llega lo de killbill", async () => {
        const db = integrationDb();
        const carl = await sessionOf("carl");
        await changeKillbill(put(kbSeries("s_pausa", "Gimnasio", [1000, 600, 400]), kbSeries("s_libre", "Internet", [1000, 600, 400])));
        await reimport();
        const state = await db.selectFrom("core_instance_setting").select("value").where("key", "=", "import.killbill").executeTakeFirstOrThrow();
        const old = state.value as unknown as ImportState;
        expect(JSON.stringify(old.baseline?.["expenses_recurring_series"])).not.toMatch(/Gimnasio|2000/);
        const { expenses_recurring_series: _, ...baseline } = old.baseline ?? {};
        await db.updateTable("core_instance_setting").set({ value: JSON.stringify({ ...old, baseline }) }).where("key", "=", "import.killbill").execute();
        await ok(request("POST", `${PISO}/recurring/s_pausa/pause`, carl));
        await changeKillbill(put(kbSeries("s_pausa", "Gimnasio", [1500, 900, 600]), kbSeries("s_libre", "Internet", [1500, 900, 600])));
        const report = await reimport();
        expect(await series("s_pausa")).toMatchObject({ status: "PAUSED", amountCents: 2000 });
        expect(await parts("s_pausa")).toEqual(["mp_ana:1000", "mp_carl:600", "mp_dani:400"]);
        expect(await series("s_libre")).toMatchObject({ status: "ACTIVE", amountCents: 3000 });
        expect(kept(report).filter((entry) => entry.startsWith("s_"))).toEqual(["s_pausa.split?", "s_pausa.status?"]);
        expect(codesOf(report, "A-KEPT-UNSURE")).toEqual(["s_pausa"]);
        await reimportAgain(report);
      });

      it("RF-GAS-59 CA2 · RF-GAS-51 CA3 (creado por una versión anterior): el gasto que crearon los dos queda una vez, el de killbill; el que solo creó fogarr detiene V-1; con otro importe, se para y lo dice", async () => {
        const ana = await sessionOf("ana");
        next = { day: "01", month: "2027-01" };
        await changeKillbill(put(kbSeries("s_red", "Internet", null)));
        await reimport();
        await materializeBefore("2027-01-01");
        const [mine] = (await expensesOf("rs_alq")).slice(-1);
        const [red] = (await expensesOf("s_red")).slice(-1);
        expect([mine?.occurrenceDate, red?.occurrenceDate]).toEqual(["2027-01-01", "2027-01-01"]);

        // killbill aún no ha creado los suyos: en el hogar compartido los saldos no cuadran.
        const early = await importWith();
        expect(early.exitCode).toBe(EXIT.VERIFICATION_FAILED);
        expect(early.verification?.checks.filter((check) => !check.ok).map((check) => check.code)).toEqual(["V-1"]);
        expect([...(codesOf(early, "A-OCCURRENCE-EXTRA") ?? [])].sort()).toEqual([mine?.id, red?.id].sort());
        expect(early.manualActions.join("\n")).toContain("2027-01-01 de la serie rs_alq en c_pisokb");

        // killbill crea el del trastero, igual: queda el suyo y la serie no retrocede.
        const january = (id: string, amount: number, payer: string, home: string | null, seriesId: string) => expense(id, amount, payer, home, "2027-01-01 12:00:00", { seriesId, splitStrategy: home ? "CUSTOM" : null });
        await changeKillbill(put({ Expense: [january("e_alq3", 1000, "u_carl", "c_pisokb", "rs_alq")], Split: [split("e_alq3", "u_ana", 500), split("e_alq3", "u_carl", 300), split("e_alq3", "u_dani", 200)] }));
        const report = await reimport();
        expect((await expensesOf("rs_alq")).map((row) => row.id)).toEqual(["e_alq", "e_alq2", "e_alq3"]);
        expect(codesOf(report, "A-OCCURRENCE-REPLACED")).toEqual(["e_alq3"]);
        expect(await series("rs_alq")).toMatchObject({ nextRunDate: "2027-02-01", status: "ACTIVE" });
        expect((await expensesOf("s_red")).map((row) => row.id)).toEqual(["e_s_red", red?.id]);
        expect(kept(report).filter((entry) => entry.startsWith("rs_") || entry.startsWith("s_"))).toEqual([]);
        await reimportAgain(report);
        await materialize("2027-01-01");
        expect(await expensesOf("rs_alq")).toHaveLength(3);

        // El de internet, en killbill, con otro importe: no se elige por nadie ni se escribe nada.
        await changeKillbill(put({ Expense: [january("e_red2", 2500, "u_ana", null, "s_red")] }));
        const stopped = await importWith();
        expect(stopped.exitCode).toBe(EXIT.BLOCKERS);
        expect(stopped.anomalies.find((entry) => entry.code === "B-OCCURRENCE")?.details).toEqual([{ killbill: "e_red2", household: "p_u_ana", series: "s_red", date: "2027-01-01", reason: "distinto" }]);
        expect(stopped.manualActions.join("\n")).toContain("Borra el de fogarr");
        expect((await expensesOf("s_red")).map((row) => row.amountCents)).toEqual([2000, 2000]);
        await ok(request("DELETE", `/api/v1/households/p_u_ana/expenses/expenses/${red?.id}`, ana));
        await reimport();
        expect((await expensesOf("s_red")).map((row) => [row.id, row.amountCents])).toEqual([["e_s_red", 2000], ["e_red2", 2500]]);
        await materialize("2027-01-01");
        expect(await expensesOf("s_red")).toHaveLength(2);
      });

      it("RF-GAS-59 CA6: el trastero del 1 de enero solo lo crea killbill: fogarr no, aunque se edite la serie, y V-1 pasa; las series hechas en fogarr siguen creando los suyos", async () => {
        const [ana, carl] = [await sessionOf("ana"), await sessionOf("carl")];
        next = { day: "01", month: "2027-01" };
        await changeKillbill(put(kbSeries("s_red", "Internet", null), kbSeries("s_luz", "Luz", [1000, 600, 400])));
        await reimport();
        await edit(carl, "s_luz", { amountCents: 2400, split: { strategy: "CUSTOM", participants: [{ memberId: "mp_ana", value: 1400 }, { memberId: "mp_carl", value: 1000 }] } });
        const PERSONAL = "/api/v1/households/p_u_ana/expenses";
        const { id: own } = (await (await request("POST", `${PERSONAL}/expenses`, ana, { description: "Gimnasio", amountCents: 3000, date: "2026-12-01", categoryId: (await series("s_red")).categoryId, recurrence: { unit: "MONTH" } })).json()) as { id: string };
        const { seriesId } = await integrationDb().selectFrom("expenses_expense").select("seriesId").where("id", "=", own).executeTakeFirstOrThrow();
        await materialize("2027-01-01");
        for (const id of ["rs_alq", "s_red", "s_luz"]) expect((await expensesOf(id)).filter((row) => row.occurrenceDate === "2027-01-01"), id).toEqual([]);
        expect((await expensesOf(String(seriesId))).map((row) => row.occurrenceDate)).toEqual(["2026-12-01", "2027-01-01"]);
        const report = await reimport();
        expect(codesOf(report, "A-OCCURRENCE-EXTRA")).toBeUndefined();

        // La web, la agenda y sustituirla.
        const listed = (await (await request("GET", `${PISO}/recurring`, carl)).json()) as { items: Array<{ id: string; awaitsImport?: boolean }> };
        expect(listed.items.find((item) => item.id === "rs_alq")?.awaitsImport).toBe(true);
        const agenda = (await (await request("GET", "/api/v1/households/c_pisokb/calendar?from=2026-12-24&to=2027-01-31&modules[0]=expenses", carl)).json()) as { items: Array<{ title: string; date: string; amount: unknown }> };
        expect(agenda.items.filter((item) => item.date === "2027-01-01").map(({ title, amount }) => ({ title, amount }))).toEqual(expect.arrayContaining([{ title: "Luz (lo crea killbill)", amount: null }]));
        const refused = await request("POST", `${PISO}/recurring/rs_alq/recreate`, carl, { description: "Otro", amountCents: 1000, unit: "MONTH" });
        expect([refused.status, ((await refused.json()) as { code: string }).code]).toEqual([409, "SERIES_AWAITS_IMPORT"]);
        // Pausar y reanudar no se salta nada.
        await ok(request("POST", `${PISO}/recurring/rs_alq/pause`, carl));
        await ok(request("POST", `${PISO}/recurring/rs_alq/resume`, carl));

        // killbill lo crea: llega, una vez, y la serie sigue sin tocarse.
        await changeKillbill(put({ Expense: [expense("e_alq3", 1000, "u_carl", "c_pisokb", "2027-01-01 12:00:00", { seriesId: "rs_alq", splitStrategy: "CUSTOM" })], Split: [split("e_alq3", "u_ana", 500), split("e_alq3", "u_carl", 300), split("e_alq3", "u_dani", 200)] }));
        await reimportAgain(await reimport());
        await materialize("2027-01-01");
        expect((await expensesOf("rs_alq")).map((row) => row.id)).toEqual(["e_alq", "e_alq2", "e_alq3"]);
        await ok(request("DELETE", `${PERSONAL}/expenses/${own}`, ana));
        await integrationDb().deleteFrom("expenses_expense").where("seriesId", "=", String(seriesId)).execute();
        await integrationDb().deleteFrom("expenses_recurring_series").where("id", "=", String(seriesId)).execute();
      });

      it("RF-GAS-59 CA6 (actualizar): las series ya importadas pasan a esperar a killbill, sin su fallo pendiente ni mover su versión; ni las de fogarr, ni nada tras el cambio definitivo", async () => {
        const db = integrationDb();
        const before = await series("rs_alq");
        await db.updateTable("expenses_recurring_series").set({ awaitsImport: false, failureCode: "PAYER_LEFT", failedAt: new Date(), failureNotifiedAt: new Date() }).where("id", "=", "rs_alq").execute();
        const { awaitsImport: _, id: __, ...copy } = before;
        await db.insertInto("expenses_recurring_series").values({ ...copy, id: "s_propia", tagIds: sql`'{}'::text[]` }).execute();
        const state = await db.selectFrom("core_instance_setting").select("value").where("key", "=", "import.killbill").executeTakeFirstOrThrow();
        const write = (value: unknown) => db.updateTable("core_instance_setting").set({ value: JSON.stringify(value) }).where("key", "=", "import.killbill").execute();
        await write({ ...(state.value as object), sealed: true });
        await upgrade();
        expect(await series("rs_alq")).toMatchObject({ awaitsImport: false, failureCode: "PAYER_LEFT" });
        await write(state.value);
        await upgrade();
        expect(await series("rs_alq")).toEqual({ ...before, awaitsImport: true, failureCode: null, failedAt: null, failureNotifiedAt: null });
        expect((await series("s_propia")).awaitsImport).toBe(false);
      });

      it("RF-GAS-59 CA6 · RF-GAS-08 CA5: pasar a compartido el primer gasto de una serie que crea killbill no se lleva la serie, y su final en killbill sigue llegando", async () => {
        const db = integrationDb();
        const ana = await sessionOf("ana");
        const { id: home } = (await (await request("POST", "/api/v1/households", ana, { name: "Casa nueva", type: "GROUP" })).json()) as { id: string };
        await changeKillbill(put(kbSeries("s_red", "Internet", null)));
        await reimport();
        await ok(request("POST", "/api/v1/households/p_u_ana/expenses/expenses/e_s_red/share", ana, { targetHouseholdId: home }));
        expect(await db.selectFrom("expenses_recurring_series").select("id").where("householdId", "=", home).execute()).toEqual([]);
        expect(await series("s_red")).toMatchObject({ status: "ACTIVE", awaitsImport: true, nextRunDate: "2027-01-05" });
        next = { day: "05", month: "2027-02" };
        await changeKillbill(put(kbSeries("s_red", "Internet", null)));
        await reimportAgain(await reimport());
        expect(await series("s_red")).toMatchObject({ status: "ACTIVE", nextRunDate: "2027-02-05" });
        await changeKillbill(put(kbSeries("s_red", "Internet", null, { isActive: 0 })));
        await reimport();
        expect((await series("s_red")).status).toBe("ENDED");
        await db.deleteFrom("expenses_shared_expense").where("expenseId", "=", "e_s_red").execute();
      });

      it("RF-GAS-59 CA2 · RF-GAS-08: el gasto de una serie que creó una versión anterior de fogarr y se pasó a compartido no vuelve al personal con el de killbill", async () => {
        const db = integrationDb();
        const ana = await sessionOf("ana");
        const { id: home } = (await (await request("POST", "/api/v1/households", ana, { name: "Otra casa", type: "GROUP" })).json()) as { id: string };
        await changeKillbill(put(kbSeries("s_red", "Internet", null)));
        await reimport();
        await materializeBefore("2027-01-05");
        const made = (await expensesOf("s_red")).find((row) => row.occurrenceDate === "2027-01-05")?.id as string;
        await db.deleteFrom("expenses_expense").where("seriesId", "=", "rs_alq").where("id", "not in", ["e_alq", "e_alq2"]).execute();
        await ok(request("POST", `/api/v1/households/p_u_ana/expenses/expenses/${made}/share`, ana, { targetHouseholdId: home }));
        await changeKillbill(put({ Expense: [expense("e_red2", 2000, "u_ana", null, "2027-01-05 12:00:00", { seriesId: "s_red", splitStrategy: null })] }));
        const report = await reimport();
        expect(codesOf(report, "A-EXPENSE-MOVED")).toContain("e_red2");
        expect((await expensesOf("s_red")).map((row) => row.id)).toEqual(["e_s_red"]);
        await reimportAgain(report);
        await db.deleteFrom("expenses_shared_expense").where("expenseId", "=", made).execute();
      });

      it("RF-GAS-59 CA2: un gasto y su serie compartidos en killbill después de importarlos pasan al otro hogar, con su reparto, y una pausa se respeta", async () => {
        const ana = await sessionOf("ana");
        const january = expense("e_red2", 2000, "u_ana", null, "2027-01-05 12:00:00", { seriesId: "s_red", splitStrategy: null });
        next = { day: "05", month: "2027-02" };
        await changeKillbill(put(kbSeries("s_red", "Internet", null), { Expense: [january] }));
        await reimport();
        await ok(request("POST", "/api/v1/households/p_u_ana/expenses/recurring/s_red/pause", ana));

        const [template] = kbSeries("s_red", "Internet", null)["Expense"] as RawRow[];
        await changeKillbill(put(kbSeries("s_red", "Internet", null, { coupleId: "c_pisokb", visibility: "SHARED" }), { Expense: [{ ...template, coupleId: "c_pisokb", visibility: "SHARED" } as RawRow], Split: [split("e_s_red", "u_ana", 1200), split("e_s_red", "u_carl", 800)] }));
        const report = await reimport();
        expect(codesOf(report, "A-EXPENSE-HOUSEHOLD")).toEqual(["e_s_red"]);
        expect(await series("s_red")).toMatchObject({ householdId: "c_pisokb", status: "PAUSED", awaitsImport: true, paidByMemberId: "mp_ana" });
        const homes = await integrationDb().selectFrom("expenses_expense").select(["id", "householdId", "seriesId"]).where("id", "in", ["e_s_red", "e_red2"]).orderBy("id").execute();
        expect(homes).toEqual([{ id: "e_red2", householdId: "p_u_ana", seriesId: null }, { id: "e_s_red", householdId: "c_pisokb", seriesId: "s_red" }]);
        const again = await reimport();
        expect(codesOf(again, "A-EXPENSE-HOUSEHOLD")).toBeUndefined();
        expect((await series("s_red")).status).toBe("PAUSED");
        await reimportAgain(again);
        await integrationDb().deleteFrom("expenses_expense").where("id", "=", "e_red2").execute();

        // Terminada en killbill, no en fogarr: si allí la reactivan al compartirla, vuelve activa.
        await changeKillbill(put(kbSeries("s_luz", "Luz", null, { isActive: 0 })));
        await reimport();
        expect((await series("s_luz")).status).toBe("ENDED");
        const [luz] = kbSeries("s_luz", "Luz", null)["Expense"] as RawRow[];
        await changeKillbill(put(kbSeries("s_luz", "Luz", null, { coupleId: "c_pisokb", visibility: "SHARED" }), { Expense: [{ ...luz, coupleId: "c_pisokb", visibility: "SHARED" } as RawRow], Split: [split("e_s_luz", "u_ana", 1000), split("e_s_luz", "u_carl", 1000)] }));
        await reimport();
        expect(await series("s_luz")).toMatchObject({ householdId: "c_pisokb", status: "ACTIVE" });
      });

      it("RF-GAS-59 CA6 · RF-GAS-52 CA1: reanudada en fogarr no recupera lo de la pausa, y la que killbill terminó mientras tanto queda apuntada para no activarla sola", async () => {
        const db = integrationDb();
        const carl = await sessionOf("carl");
        await changeKillbill(put(kbSeries("s_gim", "Gimnasio", [1000, 600, 400])));
        await reimport();
        await ok(request("POST", `${PISO}/recurring/s_gim/pause`, carl));
        await reimport();
        await db.updateTable("expenses_recurring_series").set({ nextRunDate: "2026-09-05" }).where("id", "=", "s_gim").execute();
        await ok(request("POST", `${PISO}/recurring/s_gim/resume`, carl));
        expect((await series("s_gim")).nextRunDate >= new Date().toISOString().slice(0, 10)).toBe(true);
        const stopped = async () => ((await db.selectFrom("core_instance_setting").select("value").where("key", "=", "import.killbill").executeTakeFirstOrThrow()).value as unknown as ImportState).stoppedSeries;
        await reimport();
        expect(await series("s_gim")).toMatchObject({ status: "ACTIVE", nextRunDate: "2027-01-05" });
        expect(await stopped()).not.toContain("s_gim");
        await changeKillbill(put(kbSeries("s_gim", "Gimnasio", [1000, 600, 400], { isActive: 0 })));
        await reimport();
        expect((await series("s_gim")).status).toBe("ACTIVE");
        expect(await stopped()).toContain("s_gim");
      });
    });

    it("un pago confirmado en fogarr y pendiente en killbill no se deshace en silencio: V-1 detiene la importación y no se escribe nada", async () => {
      const db = integrationDb();
      const settlement = () => db.selectFrom("expenses_settlement").select(["status", "updatedAt", "resolvedAt", "resolvedByMemberId"]).where("id", "=", "st_pend").executeTakeFirstOrThrow();
      const posted = () => db.selectFrom("expenses_ledger_transaction").select("id").where("settlementId", "=", "st_pend").execute();
      const before = await settlement();
      await ok(request("POST", "/api/v1/households/c_pareja/expenses/settlements/st_pend/confirm", await sessionOf("ana")));
      expect(await posted()).toHaveLength(1);
      const report = await importWith();
      expect(report.exitCode).toBe(EXIT.VERIFICATION_FAILED);
      expect(report.verification?.checks.filter((check) => !check.ok).map((check) => check.code)).toEqual(["V-1"]);
      expect((await settlement()).status).toBe("CONFIRMED");
      expect(await posted()).toHaveLength(1);
      await db.deleteFrom("expenses_ledger_transaction").where("settlementId", "=", "st_pend").execute();
      await db.updateTable("expenses_settlement").set(before).where("id", "=", "st_pend").execute();
    });

    it("RF-GAS-59 CA2 (miembros): ni la expulsión ni el papel de fogarr se deshacen, y un gasto nuevo con el expulsado cuadra sin reactivarlo", async () => {
      const carl = await sessionOf("carl");
      const dani = await sessionOf("dani");
      await ok(request("DELETE", "/api/v1/households/c_pisokb/members/mp_dani", carl));
      await ok(request("PATCH", "/api/v1/households/c_pisokb/members/mp_ana", carl, { role: "MEMBER" }));
      const expelled = await member("mp_dani");
      expect(expelled.status).toBe("REMOVED");
      // Mientras, en killbill: un gasto nuevo con Dani, que allí asciende; vuelve Fran, entra Hugo y se va Bea.
      await changeKillbill((current) => {
        const next = memberships(
          { mp_dani: { role: "ADMIN" }, mp_fran: { status: "ACTIVE", leftAt: null }, mb_1: { status: "LEFT", leftAt: "2026-12-01 10:00:00.000" } },
          [membership("mp_hugo", "c_pisokb", "u_hugo", "MEMBER", "2026-12-02 10:00:00")],
        )(current);
        return {
          ...next,
          Expense: [...(next["Expense"] ?? []), expense("e_nuevo", 3001, "u_dani", "c_pisokb", "2026-12-03 12:00:00")],
          Split: [...(next["Split"] ?? []), split("e_nuevo", "u_ana", 1001), split("e_nuevo", "u_carl", 1000), split("e_nuevo", "u_dani", 1000)],
        };
      });
      const daniBefore = (await importWith(["--skip-uploads", "--dry-run"])).balances.find((row) => row.memberId === "mp_dani");
      expect(await integrationDb().selectFrom("expenses_expense").select("id").where("id", "=", "e_nuevo").execute()).toEqual([]);

      const report = await reimport();
      expect(await member("mp_dani")).toMatchObject({ status: "REMOVED", leftAt: expelled.leftAt });
      expect((await request("GET", "/api/v1/households/c_pisokb", dani)).status).toBe(404);
      expect(await member("mp_ana")).toMatchObject({ role: "MEMBER", status: "ACTIVE" });
      // A quien nadie ha tocado en fogarr le llega lo de killbill: el regreso, el alta y la baja.
      expect(await member("mp_fran")).toMatchObject({ status: "ACTIVE", leftAt: null });
      expect(await member("mp_hugo")).toMatchObject({ status: "ACTIVE", role: "MEMBER" });
      expect(await member("mb_1")).toMatchObject({ status: "LEFT", leftAt: new Date("2026-12-01T10:00:00.000Z") });
      // Al quedarse Ana sola, el gasto antiguo sin partes deja de mover saldo y su asiento se retira.
      expect(report.load?.ledger).toMatchObject({ transactionsCreated: 1, transactionsReplaced: 0, transactionsRemoved: 1 });
      // El papel de Dani tampoco lo había tocado nadie: llega, sin devolverle el acceso.
      expect((await member("mp_dani")).role).toBe("ADMIN");
      expect(await integrationDb().selectFrom("expenses_split").select(["memberId", "amountCents"]).where("expenseId", "=", "e_nuevo").orderBy("memberId").execute()).toEqual([
        { memberId: "mp_ana", amountCents: 1001 },
        { memberId: "mp_carl", amountCents: 1000 },
        { memberId: "mp_dani", amountCents: 1000 },
      ]);
      const balance = report.balances.find((row) => row.memberId === "mp_dani");
      expect(balance).toMatchObject({ ok: true, targetLedger: balance?.sourceFormula, targetFormula: balance?.sourceFormula });
      expect(balance).toEqual(daniBefore);

      const roles = report.anomalies.find((item) => item.code === "A-MEMBER-KEPT");
      expect(roles?.ids).toEqual(["mp_ana", "mp_dani"]);
      expect(roles?.details).toEqual([
        { id: "mp_ana", field: "role", household: "c_pisokb", known: true, fogarr: "MEMBER", killbill: "ADMIN" },
        { id: "mp_dani", field: "status", household: "c_pisokb", known: true, fogarr: "REMOVED", killbill: "ACTIVE" },
      ]);
      expect(report.anomalies.map((item) => item.code)).not.toContain("A-KEPT-UNSURE");
      await reimportAgain(report);
    });

    it("RF-GAS-59 CA2 · RF-NUC-35: la baja del propietario en killbill espera si en fogarr no queda otro, y llega cuando lo hay", async () => {
      // En killbill Ana es ahora la propietaria y Carlos se va; en fogarr alguien dejó a Ana de MEMBER.
      await changeKillbill(memberships({ mp_ana: { role: "OWNER" }, mp_carl: { status: "LEFT", leftAt: "2026-12-04 10:00:00.000" } }));
      const report = await reimport();
      expect(report.load?.keptOwners).toEqual(["mp_carl"]);
      expect(report.anomalies.find((item) => item.code === "A-OWNER-KEPT")?.ids).toEqual(["mp_carl"]);
      expect(await member("mp_carl")).toMatchObject({ role: "OWNER", status: "ACTIVE", leftAt: null });
      expect(await member("mp_ana")).toMatchObject({ role: "MEMBER" });
      await reimportAgain(report);

      await ok(request("PATCH", "/api/v1/households/c_pisokb/members/mp_ana", await sessionOf("carl"), { role: "OWNER", password: "killbill-tercera-1" }));
      const next = await reimport();
      expect(next.load?.keptOwners).toEqual([]);
      expect(await member("mp_carl")).toMatchObject({ status: "LEFT", leftAt: new Date("2026-12-04T10:00:00.000Z") });
      expect(await member("mp_ana")).toMatchObject({ role: "OWNER", status: "ACTIVE" });
      await reimportAgain(next);
    });

    it("RF-GAS-59 CA2 (importado con una versión anterior, sin huellas): llega lo de killbill a las filas que nadie ha escrito en fogarr; en las demás se conserva lo de fogarr y se avisa", async () => {
      const db = integrationDb();
      const state = await db.selectFrom("core_instance_setting").select("value").where("key", "=", "import.killbill").executeTakeFirstOrThrow();
      const { baseline, ...old } = state.value as unknown as ImportState;
      expect(Object.keys(baseline?.["core_member"] ?? {})).toContain("mp_dani");
      expect(JSON.stringify(baseline)).not.toMatch(/Carl|Dani|OWNER/);
      await db.updateTable("core_instance_setting").set({ value: JSON.stringify(old) }).where("key", "=", "import.killbill").execute();
      // Hugo cambió su idioma en fogarr, no su nombre: la fila está escrita y del nombre no consta nada.
      await ok(request("PATCH", "/api/v1/me", await sessionOf("hugo"), { locale: "en" }));
      await changeKillbill((current) => current, { u_hugo: { name: "Hugo Nuevo" }, u_fran: { name: "Fran Nueva" } });

      const report = await reimport();
      expect(await account("u_fran")).toMatchObject({ name: "Fran Nueva" });
      expect(await member("mp_fran")).toMatchObject({ displayName: "Fran Nueva" });
      expect(await account("u_hugo")).toMatchObject({ name: "Hugo", locale: "en" });
      // Su miembro no lo había escrito nadie.
      expect(await member("mp_hugo")).toMatchObject({ displayName: "Hugo Nuevo" });
      expect(await member("mp_dani")).toMatchObject({ status: "REMOVED" });
      expect(kept(report)).toEqual(["mp_carl.displayName?", "mp_dani.status?", "u_carl.image", "u_carl.locale", "u_carl.name?", "u_hugo.locale", "u_hugo.name?"]);
      expect(report.anomalies.find((item) => item.code === "A-KEPT-UNSURE")?.ids).toEqual(["u_carl", "u_hugo", "mp_carl", "mp_dani"]);
      // La duda no se resuelve sola: la pasada siguiente dice lo mismo.
      await reimportAgain(report);
    });

    // --------------------------------------------------------------- Listas, hogar y categorías
    const HOME = "/api/v1/households/c_pisokb";
    const LISTS = `${HOME}/lists/lists`;
    const list = (id: string) => integrationDb().selectFrom("lists_list").selectAll().where("id", "=", id).executeTakeFirst();
    const item = (id: string) => integrationDb().selectFrom("lists_item").selectAll().where("id", "=", id).executeTakeFirst();
    const memberId = async (userId: string) => (await integrationDb().selectFrom("core_member").select("id").where("householdId", "=", "c_pisokb").where("userId", "=", userId).executeTakeFirstOrThrow()).id;
    /** Cambia, añade y quita filas de una tabla de killbill por su `id`. */
    const edit = (table: string, changes: Record<string, RawRow | null>, added: RawRow[] = []) => (current: RawDataset): RawDataset => ({
      ...current,
      [table]: [...(current[table] ?? []).filter((row) => changes[String(row["id"])] !== null).map((row) => ({ ...row, ...changes[String(row["id"])] })), ...added],
    });
    const kbItem = (id: string, listId: string, name: string): RawRow => ({ ...(killbill["ShoppingListItem"]?.find((row) => row["id"] === "it_1") as RawRow), id, listId, name });
    /** Lo que ve alguien de esa lista: en el índice y abriéndola. */
    async function sees(cookie: string, listId: string): Promise<{ index: boolean; status: number }> {
      const index = (await (await request("GET", LISTS, cookie)).json()) as { items: Array<{ id: string }> };
      return { index: index.items.some((row) => row.id === listId), status: (await request("GET", `${LISTS}/${listId}`, cookie)).status };
    }
    const HIDDEN = { index: false, status: 404 };

    it("RF-GAS-59 CA2 · RF-LIS-02: una lista hecha privada en fogarr sigue privada al repetir la importación, y se conserva lo cambiado en ella y en sus artículos; lo demás llega", async () => {
      const [ana, hugo] = [await sessionOf("ana"), await sessionOf("hugo")];
      const anaId = await memberId("u_ana");
      expect(await sees(hugo, "sl_compra")).toEqual({ index: true, status: 200 });
      await ok(request("PATCH", `${LISTS}/sl_compra`, ana, { name: "Regalos", visibility: "PRIVATE" }));
      await ok(request("POST", `${LISTS}/sl_compra/items/it_1/check`, ana));
      await ok(request("POST", `${LISTS}/sl_compra/items/it_4/uncheck`, ana));
      await ok(request("PATCH", `${LISTS}/sl_compra/items/it_2`, ana, { name: "Leche de avena" }));
      await ok(request("PATCH", `${LISTS}/sl_compra/items/it_5`, ana, { assignedToMemberId: anaId }));
      await ok(request("DELETE", `${LISTS}/sl_compra/items/it_3`, ana));
      await ok(request("POST", `${LISTS}/sl_compra/items`, ana, { name: "Sorpresa para Hugo" }));
      const before = await list("sl_compra");

      for (const round of [1, 2]) {
        await changeKillbill((current) =>
          edit("ShoppingListItem", { it_1: { quantity: 9 + round }, it_2: { name: `Leche ${round}`, quantity: 5 + round }, it_3: { name: `Pollo ${round}` }, it_5: { note: `Nota ${round}` }, it_6: null }, [kbItem(`it_nuevo_${round}`, "sl_compra", "Nuevo")])(
            edit("ShoppingList", { sl_compra: { name: `Compra ${round}`, description: `Descripción ${round}` } })(current),
          ),
        );
        const report = await reimport();
        expect(await sees(hugo, "sl_compra")).toEqual(HIDDEN);
        expect(await list("sl_compra")).toMatchObject({ visibility: "PRIVATE", ownerMemberId: anaId, name: "Regalos", description: `Descripción ${round}` });
        expect((await list("sl_compra"))?.revision).toBe((before?.revision ?? 0) + round);
        expect(await item("it_1")).toMatchObject({ isChecked: true, checkedByMemberId: anaId, quantity: `${9 + round}.000` });
        expect(await item("it_4")).toMatchObject({ isChecked: false, checkedByMemberId: null, checkedAt: null });
        expect(await item("it_2")).toMatchObject({ name: "Leche de avena", quantity: `${5 + round}.000` });
        expect(await item("it_5")).toMatchObject({ assignedToMemberId: anaId, note: `Nota ${round}` });
        expect(await item("it_3")).toBeUndefined();
        expect(await item(`it_nuevo_${round}`)).toMatchObject({ listId: "sl_compra", name: "Nuevo" });
        // Lo borrado en killbill se queda y se avisa, como siempre (A-STALE); lo añadido en fogarr no estorba a V-4.
        expect(await item("it_6")).toBeDefined();
        expect(report.anomalies.find((entry) => entry.code === "A-STALE")?.ids).toContain("lists_item:it_6");
        expect(report.anomalies.find((entry) => entry.code === "A-LIST-KEPT")?.ids).toEqual(["sl_compra"]);
        expect(report.load?.deletedInFogarr).toEqual([{ table: "lists_item", id: "it_3", listId: "sl_compra" }]);
        expect(JSON.stringify(report)).not.toMatch(/Regalos|Sorpresa|avena/);
        await reimportAgain(report);
        // Una importación parcial, con ese hogar y sin él, tampoco la enseña.
        for (const household of ["c_pisokb", "c_pareja"]) {
          expect((await importWith(["--skip-uploads", "--only-households", household])).exitCode).toBe(EXIT.OK);
          expect(await sees(hugo, "sl_compra")).toEqual(HIDDEN);
        }
        expect((await list("sl_compra"))?.revision).toBe((before?.revision ?? 0) + round);
      }

      // Al contrario: vuelta a compartir en fogarr, la importación no la esconde.
      await ok(request("PATCH", `${LISTS}/sl_compra`, ana, { visibility: "HOUSEHOLD" }));
      await reimport();
      expect(await sees(hugo, "sl_compra")).toEqual({ index: true, status: 200 });
    });

    it("RF-GAS-59 CA2 · RF-LIS-02 (sin huellas, o sin estado de la importación): la lista privada tampoco vuelve a verla el hogar, y sin estado no se importa nada", async () => {
      const db = integrationDb();
      const [ana, hugo] = [await sessionOf("ana"), await sessionOf("hugo")];
      await ok(request("PATCH", `${LISTS}/sl_compra`, ana, { visibility: "PRIVATE" }));
      const { value } = await db.selectFrom("core_instance_setting").select("value").where("key", "=", "import.killbill").executeTakeFirstOrThrow();
      const { baseline: _, ...old } = value as unknown as ImportState;
      await db.updateTable("core_instance_setting").set({ value: JSON.stringify(old) }).where("key", "=", "import.killbill").execute();
      const report = await reimport();
      expect(await sees(hugo, "sl_compra")).toEqual(HIDDEN);
      expect(await item("it_2")).toMatchObject({ name: "Leche de avena" });
      expect(await item("it_3")).toBeUndefined();
      expect(report.anomalies.find((entry) => entry.code === "A-KEPT-UNSURE")?.ids).toContain("sl_compra");
      const last = await db.selectFrom("core_instance_setting").selectAll().where("key", "=", "import.killbill").executeTakeFirstOrThrow();
      await db.deleteFrom("core_instance_setting").where("key", "=", "import.killbill").execute();
      const blocked = await importWith();
      expect(blocked.exitCode).toBe(EXIT.BLOCKERS);
      expect(blocked.anomalies.find((entry) => entry.code === "B-STATE-MISSING")?.ids).toContain("c_pisokb");
      await db.insertInto("core_instance_setting").values({ ...last, value: JSON.stringify(last.value) }).execute();
      expect(await sees(hugo, "sl_compra")).toEqual(HIDDEN);
      await ok(request("PATCH", `${LISTS}/sl_compra`, ana, { visibility: "HOUSEHOLD" }));
    });

    it("RF-GAS-59 CA2: una lista borrada en fogarr no vuelve, ni sus artículos, ni los que se le añadan después en killbill; una archivada sigue archivada", async () => {
      const ana = await sessionOf("ana");
      const personal = (await integrationDb().selectFrom("lists_list").select("householdId").where("id", "=", "sl_ana").executeTakeFirstOrThrow()).householdId;
      await ok(request("DELETE", `/api/v1/households/${personal}/lists/lists/sl_ana`, ana));
      await ok(request("POST", `${LISTS}/sl_compra/archive`, ana));
      await changeKillbill(edit("ShoppingListItem", {}, [kbItem("it_tarde", "sl_ana", "Tarde")]));
      const report = await reimport();
      expect(await list("sl_ana")).toBeUndefined();
      for (const id of ["it_11", "it_tarde"]) expect(await item(id)).toBeUndefined();
      expect((await list("sl_compra"))?.archivedAt).not.toBeNull();
      expect(report.anomalies.find((entry) => entry.code === "A-DELETED-KEPT")?.ids).toContain("sl_ana");
      await reimportAgain(report);
      expect(await list("sl_ana")).toBeUndefined();
      // Dos importaciones a la vez: la que leyó el estado antes que la otra no le borra los identificadores.
      const target = createPostgresTarget();
      const source = await createMysqlSource(sourceUrl);
      try {
        const stale = { ...target, facts: async () => { const facts = await target.facts(); return { ...facts, previousState: { ...(facts.previousState as ImportState), ids: {} } }; } };
        const options = parseImportOptions(["--source", sourceUrl, "--report-dir", reportDir, "--skip-uploads"]);
        expect((await runImport(options, { source, target: stale, receipts: createReceiptTarget(dataDir), modulesFor, fogarrVersion: "0.0.0-prueba", now: () => TEST_NOW })).exitCode).toBe(EXIT.OK);
      } finally {
        await source.close();
      }
      await reimport();
      expect(await list("sl_ana")).toBeUndefined();
      await ok(request("POST", `${LISTS}/sl_compra/restore`, ana));
    });

    it("RF-GAS-59 CA2: el nombre, el icono y el estado del hogar y el aspecto de sus categorías se conservan; una categoría borrada solo vuelve si la usa un gasto", async () => {
      const db = integrationDb();
      const ana = await sessionOf("ana");
      const categoryOf = (id: string) => db.selectFrom("expenses_category").select(["name", "emoji", "archivedAt"]).where("id", "=", id).executeTakeFirst();
      const spare = (killbill["Category"] ?? []).find((row) => row["id"] === "kc_clean") as RawRow;
      await changeKillbill(edit("Category", {}, [{ ...spare, id: "kc_libre", key: "libre", label: "Libre", labelEn: "Libre" }]));
      await reimport();
      await ok(request("PATCH", HOME, ana, { name: "El piso", icon: "🏠" }));
      await ok(request("PATCH", `${HOME}/expenses/categories/kc_clean`, ana, { name: "Limpieza a fondo", icon: "Utensils", hex: "#fb923c" }));
      await ok(request("DELETE", `${HOME}/expenses/categories/kc_libre?reassignTo=kc_clean`, ana, { reassignTo: "kc_clean" }));
      await ok(request("POST", `${HOME}/status`, ana, { status: "SETTLING" }));
      await changeKillbill((current) => edit("Category", { kc_clean: { label: "Limpiar", emoji: "🧽" } })(edit("Couple", { c_pisokb: { name: "Piso nuevo" }, c_pareja: { name: "Casa nueva" } })(current)));
      const report = await reimport();
      const households = await db.selectFrom("core_household").select(["id", "name", "icon", "status"]).where("id", "in", ["c_pareja", "c_pisokb"]).orderBy("id").execute();
      expect(households).toEqual([{ id: "c_pareja", name: "Casa nueva", icon: null, status: "ACTIVE" }, { id: "c_pisokb", name: "El piso", icon: "🏠", status: "SETTLING" }]);
      expect(await categoryOf("kc_clean")).toMatchObject({ name: "Limpieza a fondo", emoji: "🧽" });
      expect(await categoryOf("kc_libre")).toBeUndefined();
      expect(report.anomalies.find((entry) => entry.code === "A-HOUSEHOLD-KEPT")?.ids).toEqual(["c_pisokb"]);
      expect(report.anomalies.find((entry) => entry.code === "A-CATEGORY-KEPT")?.ids).toEqual(["kc_clean"]);
      await reimportAgain(report);

      // Un gasto de killbill la usa ahora: los gastos los manda killbill, y vuelve con él.
      await changeKillbill(edit("Expense", { e_fran: { categoryId: "kc_libre" } }));
      const returned = await reimport();
      expect(await categoryOf("kc_libre")).toMatchObject({ name: "Libre" });
      expect(returned.load?.returnedCategories).toEqual(["kc_libre"]);
    });

    it("RF-LIS-15 CA4: si la baja llega de killbill, sus artículos pendientes quedan sin asignar y sus listas privadas, archivadas", async () => {
      const [ana, hugo] = [await sessionOf("ana"), await sessionOf("hugo")];
      await ok(request("PATCH", `${LISTS}/sl_compra/items/it_7`, ana, { assignedToMemberId: await memberId("u_hugo") }));
      const created = (await (await request("POST", LISTS, hugo, { name: "Cosas de Hugo", visibility: "PRIVATE" })).json()) as { id: string };
      await changeKillbill(memberships({ mp_hugo: { status: "LEFT", leftAt: "2026-12-05 10:00:00.000" } }));
      const report = await reimport();
      expect(await member("mp_hugo")).toMatchObject({ status: "LEFT" });
      expect(await item("it_7")).toMatchObject({ assignedToMemberId: null });
      expect((await list(created.id))?.visibility).toBe("PRIVATE");
      expect((await list(created.id))?.archivedAt).not.toBeNull();
      await reimportAgain(report);
    });

    it("RF-NUC-28: un hogar que se cierra cuando la importación ya ha empezado la detiene sin escribir nada; al relanzarla, ese se queda como está, lo demás se importa y, si se recupera, sigue", async () => {
      const close = (removalDueAt: Date | null) =>
        integrationDb().updateTable("core_household").set({ removalRequestedAt: removalDueAt && new Date(), removalDueAt }).where("id", "=", "c_pisokb").execute();
      const written = async () => ({
        state: await integrationDb().selectFrom("core_instance_setting").selectAll().where("key", "=", "import.killbill").executeTakeFirst(),
        expense: await integrationDb().selectFrom("expenses_expense").selectAll().where("id", "=", "e_fran").executeTakeFirstOrThrow(),
      });
      const before = await written();
      await changeKillbill(edit("Expense", { e_fran: { description: "Cambiado en killbill" } }));

      // Se cierra entre el control previo y la carga.
      const target = createPostgresTarget();
      const source = await createMysqlSource(sourceUrl);
      try {
        const late = { ...target, facts: async () => { const facts = await target.facts(); await close(new Date(Date.now() + 86_400_000)); return facts; } };
        const options = parseImportOptions(["--source", sourceUrl, "--report-dir", reportDir, "--skip-uploads"]);
        await expect(runImport(options, { source, target: late, receipts: createReceiptTarget(dataDir), modulesFor, fogarrVersion: "0.0.0-prueba", now: () => TEST_NOW })).rejects.toThrow("a la espera de borrarse");
      } finally {
        await source.close();
      }
      expect(await written()).toEqual(before);

      // Ya cerrado, se deja como está y lo demás llega.
      await changeKillbill(edit("Couple", { c_pareja: { name: "Casa a tiempo" } }));
      const waiting = await reimport();
      expect(waiting.anomalies.find((entry) => entry.code === "A-HOUSEHOLD-REMOVAL")?.ids).toEqual(["c_pisokb"]);
      expect((await written()).expense).toEqual(before.expense);
      expect((await integrationDb().selectFrom("core_household").select("name").where("id", "=", "c_pareja").executeTakeFirstOrThrow()).name).toBe("Casa a tiempo");

      await close(null);
      await reimport();
      expect((await written()).expense.description).toBe("Cambiado en killbill");
    });

    // ------------------------------------------------ Etiquetas, cuentas y hogares borrados, gastos trasladados
    const PAREJA = "/api/v1/households/c_pareja";
    const tag = (id: string, name: string, coupleId: string | null, ownerId: string | null = null): RawRow => ({ id, name, color: "#10b981", coupleId, ownerId, createdAt: "2026-12-05 10:00:00.000", updatedAt: "2026-12-05 10:00:00.000" });
    const tagsOf = async (expenseId: string) => (await integrationDb().selectFrom("expenses_expense_tag").select("tagId").where("expenseId", "=", expenseId).orderBy("tagId").execute()).map((row) => row.tagId);
    const tagNames = async (householdId: string) => (await integrationDb().selectFrom("expenses_tag").select(["id", "name"]).where("householdId", "=", householdId).orderBy("id").execute()).map((row) => `${row.id}:${row.name}`);
    const codesOf = (report: ImportReport, code: string) => report.anomalies.find((entry) => entry.code === code)?.ids;
    const savedState = async () => (await integrationDb().selectFrom("core_instance_setting").select("value").where("key", "=", "import.killbill").executeTakeFirstOrThrow()).value as unknown as ImportState;

    it("RF-GAS-59 CA2 (etiquetas): la renombrada en fogarr se queda; la borrada no vuelve y sus gastos llegan sin ella; la que se llama como otra usa esa", async () => {
      const ana = await sessionOf("ana");
      await changeKillbill((current) => edit("Tag", {}, [tag("tg_uno", "Uno", "c_pareja"), tag("tg_dos", "Dos", "c_pareja")])({
        ...current,
        ExpenseTag: [...(current["ExpenseTag"] ?? []), { expenseId: "e_old", tagId: "tg_uno" }, { expenseId: "e_old", tagId: "tg_dos" }],
      }));
      await reimport();
      expect(await tagsOf("e_old")).toEqual(["tg_dos", "tg_uno"]);

      await ok(request("PATCH", `${PAREJA}/expenses/tags/tg_uno`, ana, { name: "Primera" }));
      await ok(request("DELETE", `${PAREJA}/expenses/tags/tg_dos`, ana));
      const mine = (await (await request("POST", `${PAREJA}/expenses/tags`, ana, { name: "Tres" })).json()) as { id: string };
      await changeKillbill((current) => edit("Tag", { tg_uno: { name: "Uno kb", color: "#111111" }, tg_dos: { name: "Dos kb" } }, [tag("tg_tres", "Tres", "c_pareja")])({
        ...current,
        ExpenseTag: [...(current["ExpenseTag"] ?? []), { expenseId: "e_nocat", tagId: "tg_tres" }, { expenseId: "e_nocat", tagId: "tg_dos" }],
      }));
      const report = await reimport();
      expect(await tagNames("c_pareja")).toEqual(["tg_cafe1:Café", "tg_uno:Primera", `${mine.id}:Tres`].sort());
      expect((await integrationDb().selectFrom("expenses_tag").select("color").where("id", "=", "tg_uno").executeTakeFirstOrThrow()).color).toBe("#111111");
      expect(await tagsOf("e_old")).toEqual(["tg_uno"]);
      expect(await tagsOf("e_nocat")).toEqual([mine.id]);
      expect(codesOf(report, "A-TAG-KEPT")).toEqual(["tg_uno"]);
      expect(codesOf(report, "A-TAG-DROPPED")).toEqual(["e_nocat", "e_old"]);
      expect(codesOf(report, "A-DELETED-KEPT")).toContain("tg_dos");
      expect(report.load?.replacedTags).toEqual(["tg_tres"]);
      await reimportAgain(report);

      // Renombrada, sus gastos la siguen llevando; borrada, no vuelve la de killbill con el mismo nombre.
      await ok(request("PATCH", `${PAREJA}/expenses/tags/${mine.id}`, ana, { name: "Tercera" }));
      await reimport();
      expect(await tagsOf("e_nocat")).toEqual([mine.id]);
      await ok(request("DELETE", `${PAREJA}/expenses/tags/${mine.id}`, ana));
      const last = await reimport();
      expect(await tagNames("c_pareja")).toEqual(["tg_cafe1:Café", "tg_uno:Primera"]);
      expect(await tagsOf("e_nocat")).toEqual([]);
      expect(codesOf(last, "A-DELETED-KEPT")).toContain("tg_tres");
      await reimportAgain(last);
    });

    it("RF-GAS-59 CA2 · RF-GAS-08: un gasto personal pasado a compartido en fogarr no vuelve al personal ni se duplica; hacia un hogar importado, V-1 detiene la importación", async () => {
      const db = integrationDb();
      const ana = await sessionOf("ana");
      const { id: home } = (await (await request("POST", "/api/v1/households", ana, { name: "Solo en fogarr", type: "GROUP" })).json()) as { id: string };
      await ok(request("POST", "/api/v1/households/p_u_ana/expenses/expenses/e_pers1/share", ana, { targetHouseholdId: home }));
      const everywhere = () => db.selectFrom("expenses_expense").select(["id", "householdId"]).where("amountCents", "=", 900).where("householdId", "in", ["p_u_ana", home]).execute();
      const tombstones = () => db.selectFrom("expenses_import_tombstone").select(["id", "importFingerprint"]).where("householdId", "=", "p_u_ana").orderBy("id").execute();
      const [before, marks] = [await everywhere(), await tombstones()];
      expect(before.map((row) => row.householdId)).toEqual([home]);
      const report = await reimport();
      expect(await everywhere()).toEqual(before);
      expect(await tombstones()).toEqual(marks);
      expect(codesOf(report, "A-EXPENSE-MOVED")).toEqual(["e_pers1"]);
      await reimportAgain(report);

      // Hacia un hogar que sí se importa es un gasto hecho en fogarr: V-1 se detiene, y nada se escribe.
      await ok(request("POST", `${HOME}/status`, ana, { status: "ACTIVE" }));
      await ok(request("POST", "/api/v1/households/p_u_ana/expenses/expenses/e_pers2/share", ana, { targetHouseholdId: "c_pisokb" }));
      const stopped = await importWith();
      expect(stopped.exitCode).toBe(EXIT.VERIFICATION_FAILED);
      expect(stopped.verification?.checks.filter((check) => !check.ok).map((check) => check.code)).toEqual(["V-1"]);
      expect(await db.selectFrom("expenses_expense").select("id").where("id", "=", "e_pers2").execute()).toEqual([]);
      const moved = await db.selectFrom("expenses_shared_expense").select("targetExpenseId").where("expenseId", "=", "e_pers2").executeTakeFirstOrThrow();
      await ok(request("DELETE", `${HOME}/expenses/expenses/${moved.targetExpenseId}`, ana));
      expect(codesOf(await reimport(), "A-EXPENSE-MOVED")).toEqual(["e_pers1", "e_pers2"]);
    });

    it("RF-GAS-59 CA2 · RF-NUC-17: quien borró su cuenta no vuelve, ni su hogar personal, ni su nombre; sus gastos de killbill siguen llegando y cuadran", async () => {
      const db = integrationDb();
      await ok(request("DELETE", "/api/v1/me", await sessionOf("bea"), { password: "fogarr-de-bea-1", memberName: "anonymize" }));
      const card = await member("mb_1");
      expect(card).toMatchObject({ userId: null, displayName: "Antiguo miembro", status: "LEFT" });
      // En killbill sigue: vuelve a su casa, cambia de nombre, paga un gasto, apunta uno suyo y entra en otro hogar.
      await changeKillbill((current) => {
        const next = memberships({ mb_1: { status: "ACTIVE", leftAt: null } }, [membership("mn_bea", "c_nuevo", "u_bea", "OWNER", "2026-12-05 10:00:00"), membership("mn_ana", "c_nuevo", "u_ana", "MEMBER", "2026-12-06 10:00:00")])(current);
        return {
          ...next,
          Couple: [...(next["Couple"] ?? []), { ...(next["Couple"]?.find((row) => row["id"] === "c_pisokb") as RawRow), id: "c_nuevo", name: "Nuevo", code: "codigo-9", createdById: "u_bea" }],
          Expense: [...(next["Expense"] ?? []), expense("e_bea", 1001, "u_bea", "c_pareja", "2026-12-06 12:00:00", { splitStrategy: null }), expense("e_beap", 700, "u_bea", null, "2026-12-06 12:00:00", { splitStrategy: null }), expense("e_nuevoh", 500, "u_ana", "c_nuevo", "2026-12-07 12:00:00")],
          Split: [...(next["Split"] ?? []), split("e_nuevoh", "u_ana", 250), split("e_nuevoh", "u_bea", 250)],
          ShoppingList: [...(next["ShoppingList"] ?? []), { ...(next["ShoppingList"]?.[0] as RawRow), id: "sl_nuevo", name: "Del nuevo", groupId: "c_nuevo", createdById: "u_bea" }],
        };
      }, { u_bea: { name: "Beatriz Nueva" } });
      const report = await reimport();

      expect(await db.selectFrom("core_user").select("id").where("id", "=", "u_bea").execute()).toEqual([]);
      expect(await db.selectFrom("core_account").select("id").where("userId", "=", "u_bea").execute()).toEqual([]);
      expect(await db.selectFrom("core_household").select("id").where("id", "=", "p_u_bea").execute()).toEqual([]);
      expect(await db.selectFrom("expenses_expense").select("id").where("id", "=", "e_beap").execute()).toEqual([]);
      expect(await member("mb_1")).toEqual(card);
      expect(await member("mn_bea")).toMatchObject({ userId: null, displayName: "Antiguo miembro", status: "LEFT", avatar: null });
      // Su hogar nuevo no se queda sin propietario.
      expect(await member("mn_ana")).toMatchObject({ role: "OWNER", status: "ACTIVE" });
      expect(await db.selectFrom("expenses_split").select(["memberId", "amountCents"]).where("expenseId", "=", "e_bea").orderBy("memberId").execute()).toHaveLength(2);
      const balance = report.balances.find((row) => row.memberId === "mb_1");
      expect(balance).toMatchObject({ ok: true, targetLedger: balance?.sourceFormula });
      expect(balance?.sourceFormula).not.toBe(0);
      expect(codesOf(report, "A-ACCOUNT-DELETED")).toEqual(["u_bea"]);
      expect(codesOf(report, "A-HOUSEHOLD-DELETED")).toEqual(["p_u_bea"]);

      // Ni el informe ni lo que se guarda llevan su nombre ni sus huellas: solo que ese id se importó.
      expect(renderReportMarkdown(report) + JSON.stringify(report)).not.toContain("Beatriz");
      const saved = await savedState();
      expect(saved.ids["core_user"]).toContain("u_bea");
      expect(saved.ids["core_account"]).not.toContain("cred_u_bea");
      expect(Object.keys({ ...saved.baseline?.["core_user"], ...saved.baseline?.["core_member"] })).not.toEqual(expect.arrayContaining(["u_bea"]));
      for (const id of ["mb_1", "mn_bea"]) expect(saved.baseline?.["core_member"]).not.toHaveProperty(id);
      await reimportAgain(report);
    });

    it("RF-GAS-59 CA2 · RF-NUC-28: un hogar a la espera de borrarse se deja como está y se retoma si se recupera; una vez borrado, no vuelve", async () => {
      const db = integrationDb();
      const ana = await sessionOf("ana");
      const household = () => db.selectFrom("core_household").select(["name", "removalDueAt"]).where("id", "=", "c_nuevo").executeTakeFirst();
      const remove = () => ok(request("DELETE", "/api/v1/households/c_nuevo", ana, { confirmName: "Nuevo", password: TEST_PASSWORD }));
      await remove();
      await changeKillbill((current) => edit("Couple", { c_nuevo: { name: "Renombrado" } })(edit("Expense", {}, [expense("e_tarde", 300, "u_ana", "c_nuevo", "2026-12-08 12:00:00")])({ ...current, Split: [...(current["Split"] ?? []), split("e_tarde", "u_ana", 300)] })));
      const waiting = await reimport();
      expect(codesOf(waiting, "A-HOUSEHOLD-REMOVAL")).toEqual(["c_nuevo"]);
      expect((await household())?.name).toBe("Nuevo");
      expect((await household())?.removalDueAt).not.toBeNull();
      expect(await db.selectFrom("expenses_expense").select("id").where("householdId", "=", "c_nuevo").execute()).toEqual([{ id: "e_nuevoh" }]);
      await reimportAgain(waiting);

      // Recuperado, sigue donde estaba: llega lo de killbill, sin dudas sobre quién cambió qué.
      await ok(request("POST", "/api/v1/household-removals/c_nuevo/restore", ana));
      const restored = await reimport();
      await changeKillbill(edit("Couple", { c_nuevo: { name: "Nuevo" } }));
      expect((await household())?.name).toBe("Renombrado");
      expect(await db.selectFrom("expenses_expense").select("id").where("householdId", "=", "c_nuevo").orderBy("id").execute()).toEqual([{ id: "e_nuevoh" }, { id: "e_tarde" }]);
      expect(codesOf(restored, "A-HOUSEHOLD-KEPT")).not.toContain("c_nuevo");
      await reimport();

      await remove();
      await removeDueHouseholds({ now: new Date(Date.now() + 8 * 86_400_000) });
      expect(await household()).toBeUndefined();
      const report = await reimport();
      expect(await household()).toBeUndefined();
      expect(await db.selectFrom("expenses_expense").select("id").where("id", "in", ["e_nuevoh", "e_tarde"]).execute()).toEqual([]);
      expect(await list("sl_nuevo")).toBeUndefined();
      expect(codesOf(report, "A-HOUSEHOLD-DELETED")).toEqual(["c_nuevo", "p_u_bea"]);
      const saved = await savedState();
      expect(saved.ids["core_household"]).toContain("c_nuevo");
      expect(saved.ids["expenses_expense"]).not.toContain("e_nuevoh");
      expect(JSON.stringify(saved.baseline)).not.toContain("c_nuevo");
      await reimportAgain(report);
    });

    it("RF-GAS-59 · RF-LIS-33 (versiones de killbill): importa con cada versión admitida, con cantidades decimales, y se niega con una desconocida o a medias", async () => {
      expect(MIGRATIONS.map((migration) => migration.name)).toEqual(KNOWN_KILLBILL_MIGRATIONS.slice(1));
      // killbill exige quitar las etiquetas personales repetidas antes de `scope_check_constraints`.
      await changeKillbill((current) => edit("Tag", { tg_viaje2: null })({ ...current, ExpenseTag: (current["ExpenseTag"] ?? []).filter((row) => row["tagId"] !== "tg_viaje2") }));
      await reimport();
      const admin = await mysql.createConnection({ uri: MYSQL_URL as string, multipleStatements: true, allowPublicKeyRetrieval: true });
      const record = (name: string, finished: boolean) => admin.query("INSERT INTO _prisma_migrations SET ?", [{ id: randomUUID(), checksum: "0".repeat(64), migration_name: name, finished_at: finished ? "2026-12-01 10:00:00.000" : null, applied_steps_count: 1 }]);
      try {
        await admin.query(`USE \`${dbName}\``);
        for (const { name, sql } of MIGRATIONS) {
          await admin.query(sql);
          await record(name, true);
          const report = await reimport();
          expect(report.source?.lastMigration).toBe(name);
          expect(Object.values(report.load?.tables ?? {}).filter((load) => load.created + load.updated > 0), name).toEqual([]);
        }
        await admin.query("UPDATE ShoppingListItem SET quantity = CASE id WHEN 'it_8' THEN 1.5 ELSE 0.333333 END WHERE id IN ('it_8', 'it_9')");
        await admin.query("INSERT INTO AccessToken SET ?", [{ id: "at_1", userId: "u_ana", name: "Mi clave", tokenHash: "f".repeat(64), tokenPrefix: "kb_prueba" }]);
        const decimal = await reimport();
        expect((await item("it_8"))?.quantity).toBe("1.500");
        expect((await item("it_9"))?.quantity).toBe("0.333");
        expect(JSON.stringify(decimal)).not.toContain("kb_prueba");
        await reimportAgain(decimal);

        for (const [name, finished] of [["20261010000000_desconocida", true], ["20270101000000_a_medias", false]] as const) {
          await record(name, finished);
          const refused = await cli(["--source-file", sourceFile, "--skip-uploads", "--dry-run", "--report-dir", reportDir]);
          expect(refused.code, name).toBe(EXIT.CONFIG);
          expect(refused.output).toContain(name);
          await admin.query("DELETE FROM _prisma_migrations WHERE migration_name = ?", [name]);
        }
      } finally {
        await admin.end();
      }
    }, 60_000);
  });

  it("RF-GAS-59 CA6: el cambio definitivo importa, activa y sella; lo que tocaba desde entonces se crea una vez y sin huecos; repetirlo no hace nada y reimportar se rechaza", async () => {
    const db = integrationDb();
    const FINALIZE = ["--finalize", "--source-file", sourceFile, "--uploads", uploadsDir, "--report-dir", reportDir];
    const seriesState = () => db.selectFrom("expenses_recurring_series").select(["id", "status", "awaitsImport", "nextRunDate"]).orderBy("id").execute();
    const rent = async () => (await db.selectFrom("expenses_expense").select("occurrenceDate").where("seriesId", "=", "rs_alq").orderBy("date").execute()).map((row) => row.occurrenceDate);
    const run = async (day: string) => {
      const job = registry.manifests.find((item) => item.descriptor.id === "expenses")?.jobs?.find((item) => item.name === "expenses.recurring.materialize");
      await (await job?.handler())?.(null, { id: "prueba", attempt: 1, signal: new AbortController().signal, now: new Date(`${day}T09:00:00.000Z`) });
    };
    // Las pruebas anteriores dieron de baja a Dani, que entra en el reparto de la serie.
    await db.updateTable("core_member").set({ status: "ACTIVE", leftAt: null }).where("id", "in", ["mp_ana", "mp_carl", "mp_dani"]).execute();
    // Un saldo que no cuadra: no se activa nada.
    const paid = await db.selectFrom("expenses_expense").selectAll().where("id", "=", "e_alq").executeTakeFirstOrThrow();
    const { id: _, seriesId: __, occurrenceDate: ___, ...loose } = paid;
    await db.transaction().execute(async (trx) => {
      await trx.insertInto("expenses_expense").values({ ...loose, id: "e_suelto", seriesId: null, occurrenceDate: null }).execute();
      await trx.insertInto("expenses_split").values({ id: "sp_suelto", householdId: paid.householdId, expenseId: "e_suelto", memberId: "mp_ana", amountCents: paid.amountCents }).execute();
    });
    const failed = await cli(FINALIZE);
    expect(failed.code).toBe(EXIT.VERIFICATION_FAILED);
    expect(failed.output).toContain("Cambio definitivo SIN HACER");
    expect((await seriesState()).every((row) => row.awaitsImport)).toBe(true);
    await db.deleteFrom("expenses_expense").where("id", "=", "e_suelto").execute();

    await run("2027-03-02");
    expect(await rent()).toEqual(["2026-11-01", "2026-12-01"]);
    // Un hogar a la espera de borrarse: tampoco.
    await db.updateTable("core_household").set({ removalRequestedAt: new Date(), removalDueAt: new Date("2100-01-01T00:00:00Z") }).where("id", "=", "c_viaje").execute();
    const closing = await cli(FINALIZE);
    expect([closing.code, closing.output.includes("B-HOUSEHOLD-REMOVAL")]).toEqual([EXIT.BLOCKERS, true]);
    await db.updateTable("core_household").set({ removalRequestedAt: null, removalDueAt: null }).where("id", "=", "c_viaje").execute();
    // Con tickets sin copiar, tampoco: después ya no se podría.
    await db.updateTable("expenses_expense").set({ receiptAttachmentId: null }).where("id", "=", "e_alq").execute();
    expect((await cli([...FINALIZE.filter((arg) => arg !== "--uploads" && arg !== uploadsDir), "--skip-uploads"])).code).toBe(EXIT.FILES_INCOMPLETE);
    expect((await seriesState()).every((row) => row.awaitsImport)).toBe(true);
    // Una que killbill ya no tiene.
    const { tagIds: _tags, ...copy } = await db.selectFrom("expenses_recurring_series").selectAll().where("id", "=", "rs_alq").executeTakeFirstOrThrow();
    await db.insertInto("expenses_recurring_series").values({ ...copy, id: "s_borrada", allParticipants: true, splitStrategy: "EQUAL" }).execute();
    const done = await cli(FINALIZE);
    expect(done.output).toContain("Cambio definitivo HECHO");
    expect(done.code).toBe(EXIT.OK);
    expect((await seriesState()).some((row) => row.awaitsImport)).toBe(false);
    await run("2027-03-02");
    await run("2027-03-02");
    expect(await rent()).toEqual(["2026-11-01", "2026-12-01", "2027-01-01", "2027-02-01", "2027-03-01"]);
    expect((await seriesState()).find((row) => row.id === "s_borrada")).toMatchObject({ status: "PAUSED", awaitsImport: false });
    expect(await db.selectFrom("expenses_expense").select("id").where("seriesId", "=", "s_borrada").execute()).toEqual([]);
    expect((await verifyLedger(db)).reports).toEqual([]);

    const after = await seriesState();
    // Con killbill ya apagado también se puede repetir.
    const gone = path.join(secretDir, "apagado");
    writeFileSync(gone, "mysql://nadie:nada@127.0.0.1:1/x\n", { mode: 0o600 });
    const again = await cli(["--finalize", "--source-file", gone, "--skip-uploads", "--report-dir", reportDir]);
    expect(again.code).toBe(EXIT.OK);
    expect(again.output).toContain("ya estaba hecho");
    expect(await seriesState()).toEqual(after);
    const refused = await cli(["--source-file", sourceFile, "--skip-uploads", "--dry-run", "--report-dir", reportDir]);
    expect(refused.code).toBe(EXIT.CONFIG);
    expect(refused.output).not.toContain(readerPassword);
  });
});
