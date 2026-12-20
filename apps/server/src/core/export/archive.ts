import type { FileHandle } from "node:fs/promises";
import type { TenantDb } from "@/core/db";
import { openAttachmentForExport } from "@/core/attachments";
import { SERVER_VERSION } from "@/core/config";
import type { HouseholdExportScope } from "@/core/kernel";
import type { ExportableModule } from "./config";
import { CORE_FORMAT_VERSION, writeCore, type AttachmentFile, type IsExported } from "./core-exporter";
import { JsonDocument } from "./json";
import { ZipWriter } from "./zip";

/** Versión del formato del ZIP (`manifest.json`). Cada módulo lleva además la suya. */
export const EXPORT_FORMAT_VERSION = 1;

/** El proveedor de un módulo ha fallado. La transacción ya no sirve: hay que empezar de nuevo. */
export class ModuleExportError extends Error {
  readonly moduleId: string;
  constructor(moduleId: string, cause: unknown) {
    super(`la exportación de «${moduleId}» ha fallado: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
    this.name = "ModuleExportError";
    this.moduleId = moduleId;
  }
}

export class NoSpaceError extends Error {
  constructor() {
    super("no hay espacio en disco para la exportación");
    this.name = "NoSpaceError";
  }
}

export interface ArchiveOptions {
  /** Cliente acotado al hogar, FUERA de transacción: la abre esta función. */
  db: TenantDb;
  householdId: string;
  exportId: string;
  memberId: string;
  now: Date;
  modules: readonly ExportableModule[];
  /** Módulos que se dejan fuera porque ya han fallado demasiadas veces. */
  skip: ReadonlySet<string>;
  freeBytes: () => Promise<number>;
  signal: AbortSignal;
}

/** Lo que debe quedar libre en el disco después de escribir el ZIP. */
const DISK_MARGIN_BYTES = 64 * 1024 * 1024;

/** Copia un fichero del almacén a la entrada, trozo a trozo. */
async function copyAttachment(zip: ZipWriter, file: AttachmentFile, signal: AbortSignal): Promise<boolean> {
  const blob = await openAttachmentForExport(file);
  if (!blob) return false;
  // Sin comprimir: WebP y PDF ya lo están.
  const entry = await zip.entry(file.path, { compress: false });
  for await (const chunk of blob.stream()) {
    signal.throwIfAborted();
    await entry.write(chunk);
  }
  await entry.close();
  return true;
}

/**
 * Escribe el ZIP de un hogar en un fichero abierto y devuelve su tamaño. Los JSON se leen
 * dentro de UNA transacción `REPEATABLE READ` de solo lectura (todos ven el mismo instante); los
 * ficheros se copian después, para no tener la transacción abierta mientras se copia el disco.
 */
export async function writeArchive(file: FileHandle, options: ArchiveOptions): Promise<number> {
  const { householdId, memberId, now, signal, skip } = options;
  const zip = new ZipWriter(file, now);
  const included: { id: string; file: string; formatVersion: number }[] = [];

  const { files, household } = await options.db.transaction(
    async (db) => {
      const household = await db.selectFrom("core_household").select(["id", "name", "type", "status", "timezone", "currency"]).executeTakeFirstOrThrow();
      const scope: HouseholdExportScope = { householdId, household, memberId, db, now };
      const exported = new Map<string, Set<string>>();
      const hidden = new Map<string, Set<string>>();
      const recorder = (target: Map<string, Set<string>>, moduleId: string) => (entityType: string, ids: readonly string[]) => {
        const key = `${moduleId}.${entityType}`;
        const set = target.get(key) ?? new Set<string>();
        for (const entityId of ids) set.add(entityId);
        target.set(key, set);
      };
      const lookup =
        (source: Map<string, Set<string>>): IsExported =>
        (moduleId, entityType, entityId) =>
          source.get(`${moduleId}.${entityType}`)?.has(entityId) ?? false;

      for (const { id, exporter: load } of options.modules) {
        if (skip.has(id)) continue;
        signal.throwIfAborted();
        try {
          const exporter = await load();
          const name = `${id}.json`;
          const document = new JsonDocument(await zip.entry(name, { compress: true }), signal);
          await document.field("module", id);
          await document.field("formatVersion", exporter.formatVersion);
          await exporter.export(scope, {
            collection: (collection, rows) => document.collection(collection, rows),
            entities: recorder(exported, id),
            hidden: recorder(hidden, id),
          });
          await document.close();
          included.push({ id, file: name, formatVersion: exporter.formatVersion });
        } catch (error) {
          signal.throwIfAborted();
          if (isNoSpace(error)) throw new NoSpaceError();
          throw new ModuleExportError(id, error);
        }
      }

      const document = new JsonDocument(await zip.entry("core.json", { compress: true }), signal);
      await document.field("formatVersion", CORE_FORMAT_VERSION);
      const files = await writeCore(scope, document, { isExported: lookup(exported), isHidden: lookup(hidden), skipped: skip });
      await document.close();
      return { files, household };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );

  const expected = files.reduce((total, item) => total + item.sizeBytes, 0);
  if ((await options.freeBytes()) < expected + DISK_MARGIN_BYTES) throw new NoSpaceError();

  const missing: string[] = [];
  let bytes = 0;
  for (const item of files) {
    signal.throwIfAborted();
    if (await copyAttachment(zip, item, signal)) bytes += item.sizeBytes;
    else missing.push(item.id);
  }

  // El manifiesto va al final: dice lo que de verdad ha entrado.
  const manifest = new JsonDocument(await zip.entry("manifest.json", { compress: true }), signal);
  await manifest.field("format", "fogarr-household-export");
  await manifest.field("formatVersion", EXPORT_FORMAT_VERSION);
  await manifest.field("fogarrVersion", SERVER_VERSION);
  await manifest.field("createdAt", now);
  await manifest.field("exportId", options.exportId);
  await manifest.field("household", { id: household.id, name: household.name });
  await manifest.field("requestedByMemberId", memberId);
  await manifest.field("core", { file: "core.json", formatVersion: CORE_FORMAT_VERSION });
  await manifest.field("modules", included);
  await manifest.field("missingModules", [...skip]);
  await manifest.field("attachments", { count: files.length - missing.length, bytes, missing });
  await manifest.close();
  return zip.finish();
}

export function isNoSpace(error: unknown): boolean {
  if (error instanceof NoSpaceError) return true;
  return typeof error === "object" && error !== null && "code" in error && (error.code === "ENOSPC" || error.code === "EDQUOT");
}
