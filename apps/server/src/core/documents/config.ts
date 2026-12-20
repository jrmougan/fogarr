import type { ModuleDescriptor, ModuleId } from "@fogarr/core/kernel";
import { configureDocumentAccess } from "@/core/document-access";
import type { EntityResolver } from "@/core/kernel";

// Lo que el archivador necesita del arranque: descriptores (tipos de documento, `attachable`,
// `readPermission`) y resolutores de entidades, para comprobar que una entidad de origen existe.

export interface DocumentsConfig {
  descriptors: readonly ModuleDescriptor[];
  resolver(moduleId: ModuleId, entityType: string): (() => Promise<EntityResolver>) | undefined;
}

let current: DocumentsConfig | null = null;

/** La llama `src/bootstrap.ts` una vez (y las pruebas, con un módulo de mentira). */
export function configureDocuments(config: DocumentsConfig): void {
  current = config;
  // La regla de lectura la usan también adjuntos, recordatorios y actividad (`@/core/document-access`).
  configureDocumentAccess({ descriptors: config.descriptors });
}

export function documentsConfig(): DocumentsConfig {
  if (!current) throw new Error("El archivador no está configurado (falta `configureDocuments` en el arranque)");
  return current;
}
