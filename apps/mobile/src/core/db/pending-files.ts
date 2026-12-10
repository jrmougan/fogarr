import { Directory, File, Paths } from "expo-file-system";

/**
 * Ficheros pendientes de subir (05-clientes-y-api.md, apartado 6.2): mientras una subida está
 * en la cola, su fichero se COPIA al directorio de documentos de la aplicación (el sistema no
 * lo borra, a diferencia de la caché donde dejan la foto la cámara y el editor) y se borra en
 * cuanto el servidor confirma el adjunto, se descarta o se revoca el dispositivo.
 *
 * Una carpeta por servidor emparejado: `<documentos>/pending-uploads/<serverId>/<id>.<ext>`.
 */
export interface PendingFileStore {
  /** Copia `sourceUri` como `<name>` y devuelve la URI de la copia. */
  adopt(sourceUri: string, name: string): Promise<string>;
  /** Borra una copia (no falla si ya no existe). */
  remove(uri: string): Promise<void>;
  exists(uri: string): Promise<boolean>;
  /** Borra las copias que no estén en `keep` (restos de un cierre a medias). */
  prune(keep: readonly string[]): Promise<void>;
  /** Borra la carpeta entera (desvincular o revocación). */
  clear(): Promise<void>;
}

/** Nombre de una copia: sin rutas ni caracteres raros (lo genera la cola, no el usuario). */
function safeName(name: string): string {
  if (!/^[A-Za-z0-9_-]{1,80}\.[a-z0-9]{1,8}$/.test(name)) throw new Error("Nombre de fichero pendiente no válido");
  return name;
}

function folder(serverId: string): Directory {
  if (!/^[A-Za-z0-9_-]+$/.test(serverId)) throw new Error("Identificador de servidor no válido");
  return new Directory(Paths.document, "pending-uploads", serverId);
}

/** Almacén de ficheros pendientes del servidor emparejado (`expo-file-system`). */
export function pendingFileStore(serverId: string): PendingFileStore {
  const dir = folder(serverId);
  const inside = (uri: string) => uri.startsWith(dir.uri);
  return {
    async adopt(sourceUri, name) {
      dir.create({ intermediates: true, idempotent: true });
      const target = new File(dir, safeName(name));
      if (target.exists) target.delete();
      await new File(sourceUri).copy(target);
      return target.uri;
    },
    async remove(uri) {
      // Solo se borra lo que está en la carpeta de pendientes: nunca la foto original.
      if (!inside(uri)) return;
      const file = new File(uri);
      if (file.exists) file.delete();
    },
    async exists(uri) {
      return new File(uri).exists;
    },
    async prune(keep) {
      if (!dir.exists) return;
      const wanted = new Set(keep);
      for (const entry of dir.list()) {
        if (entry instanceof File && !wanted.has(entry.uri)) entry.delete();
      }
    },
    async clear() {
      if (dir.exists) dir.delete();
    },
  };
}

/** Borra los ficheros pendientes de un servidor (desvincular o revocación, RF-NUC-157). */
export function deletePendingFiles(serverId: string): void {
  const dir = folder(serverId);
  if (dir.exists) dir.delete();
}
