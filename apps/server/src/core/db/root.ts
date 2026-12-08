import { PrismaPg } from "@prisma/adapter-pg";
import { getDatabaseUrl } from "@/core/config";
import { PrismaClient } from "@/generated/prisma/client";

// Un cliente por proceso.
const KEY = Symbol.for("fogarr.prisma");
type GlobalWithPrisma = typeof globalThis & { [KEY]?: PrismaClient };

/**
 * Cliente Prisma SIN acotar. Solo puede importarse desde `apps/server/src/core/**` y
 * `apps/server/scripts/**` (regla de dependency-cruiser); los módulos usan `ctx.db`.
 *
 * Se crea de forma perezosa: importar este fichero no abre conexiones ni exige
 * `DATABASE_URL`, de modo que las pruebas unitarias no dependen de la BD.
 */
export function getRootDb(): PrismaClient {
  const holder = globalThis as GlobalWithPrisma;
  if (!holder[KEY]) {
    const connectionString = getDatabaseUrl();
    if (!connectionString) throw new Error("DATABASE_URL (o DATABASE_URL_FILE) no está definida");
    holder[KEY] = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  }
  return holder[KEY];
}

/** Comprobación barata de conexión para `GET /api/health`. */
export async function pingDb(): Promise<boolean> {
  try {
    await getRootDb().$queryRaw`SELECT 1`;
    return true;
  } catch {
    return false;
  }
}

/** Cierra las conexiones si el cliente llegó a crearse (parada ordenada del proceso). */
export async function disconnectRootDb(): Promise<void> {
  const holder = globalThis as GlobalWithPrisma;
  const client = holder[KEY];
  if (!client) return;
  delete holder[KEY];
  await client.$disconnect();
}
