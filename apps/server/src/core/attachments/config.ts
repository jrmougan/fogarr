import type { ModuleDescriptor, ModuleId } from "@fogarr/core/kernel";
import type { EntityResolver } from "@/core/kernel";
import type { StorageDriver } from "./storage";

/**
 * Lo que el servicio de adjuntos necesita del arranque. El núcleo no importa módulos:
 * `src/bootstrap.ts` le entrega aquí los descriptores y los resolutores de entidades del
 * registro, junto con el almacén y el tope de tamaño (`FOGARR_MAX_UPLOAD_MB`).
 */
export interface AttachmentsConfig {
  storage: StorageDriver;
  /** Tamaño máximo de un fichero subido, en bytes. */
  maxUploadBytes: number;
  descriptors: readonly ModuleDescriptor[];
  /** Resolutor de un tipo de entidad de un módulo (`ServerModuleManifest.resolvers`). */
  resolver(moduleId: ModuleId, entityType: string): (() => Promise<EntityResolver>) | undefined;
}

let current: AttachmentsConfig | null = null;

/** La llama `src/bootstrap.ts` una vez. Las funciones del servicio conservan así las firmas de 02-arquitectura-modular.md, 6.3. */
export function configureAttachments(config: AttachmentsConfig): void {
  current = config;
}

export function attachmentsConfig(): AttachmentsConfig {
  if (!current) throw new Error("El servicio de adjuntos no está configurado (falta `configureAttachments` en el arranque)");
  return current;
}
