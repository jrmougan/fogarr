import { ValidationError } from "@fogarr/core/kernel";

/**
 * Cursor de una instantánea a medias: la revisión en la que empezó (la que recibirá el cliente
 * al terminar) y por dónde va el proveedor. Opaco para el cliente. No lleva firma porque no da
 * acceso a nada: el hogar, el permiso y la visibilidad se comprueban en cada página.
 */
export interface SnapshotCursor {
  revision: number;
  position: string;
}

export function encodeSnapshotCursor(scope: string, cursor: SnapshotCursor): string {
  return Buffer.from(JSON.stringify([scope, cursor.revision, cursor.position]), "utf8").toString("base64url");
}

export function decodeSnapshotCursor(scope: string, value: string): SnapshotCursor {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (Array.isArray(parsed) && parsed.length === 3) {
      const [cursorScope, revision, position] = parsed as unknown[];
      if (cursorScope === scope && Number.isSafeInteger(revision) && (revision as number) >= 0 && typeof position === "string" && position !== "") {
        return { revision: revision as number, position };
      }
    }
  } catch {
    // Cae en el mismo error que uno bien formado pero ajeno.
  }
  throw invalidCursor();
}

export const invalidCursor = () => new ValidationError("Cursor de sincronización no válido", { field: "cursor" });
