// Lectura defensiva de lo guardado: un valor que no tenga la forma esperada se descarta
// (como si no hubiera credenciales) en lugar de romper la aplicación. Puro.
import { z } from "zod";
import type { StoredCredentials } from "./device-auth";

const storedCredentialsSchema = z.object({
  deviceId: z.string().min(1),
  accessToken: z.string().min(1),
  accessTokenExpiresAt: z.string().min(1),
  refreshToken: z.string().min(1),
  user: z.object({ id: z.string().min(1), name: z.string(), email: z.string().nullable() }),
});

export function parseStoredCredentials(raw: string | null): StoredCredentials | null {
  if (!raw) return null;
  try {
    const parsed = storedCredentialsSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Almacén en memoria con la misma interfaz (pruebas). */
export function memoryCredentialStore(initial: StoredCredentials | null = null) {
  let value: string | null = initial ? JSON.stringify(initial) : null;
  return {
    async load() {
      return parseStoredCredentials(value);
    },
    async save(credentials: StoredCredentials) {
      value = JSON.stringify(credentials);
    },
    async clear() {
      value = null;
    },
    /** Lo que hay guardado, tal cual (para comprobar en las pruebas que se borró). */
    raw: () => value,
  };
}
