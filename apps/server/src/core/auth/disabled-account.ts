import { APIError } from "better-auth/api";
import { getRootDb } from "@/core/db/root";

// Una cuenta desactivada no abre sesión (RF-NUC-18). Se decide al CREAR la fila de `core_session`,
// por donde pasan la contraseña (también con segundo factor: el plugin la crea y la cambia por el
// reto), el segundo paso y la vuelta del SSO: ninguno llega a poner una cookie.

export async function canAccountSignIn(userId: string): Promise<boolean> {
  const user = await getRootDb().selectFrom("core_user").select("disabledAt").where("id", "=", userId).executeTakeFirst();
  return user !== undefined && user.disabledAt === null;
}

/**
 * `databaseHooks.session.create.before` de Better Auth. El error es el MISMO que el de una
 * contraseña incorrecta (o el de un reto muerto, en el segundo paso): no dice que la contraseña
 * fuera buena ni que la cuenta exista. A la vuelta del SSO, la puerta lo convierte en `failed`.
 */
export async function rejectDisabledAccount(session: { userId: string }, context: { path?: string | undefined } | null): Promise<void> {
  if (await canAccountSignIn(session.userId)) return;
  throw context?.path?.startsWith("/two-factor/")
    ? new APIError("UNAUTHORIZED", { message: "Invalid two factor cookie", code: "INVALID_TWO_FACTOR_COOKIE" })
    : new APIError("UNAUTHORIZED", { message: "Invalid email or password", code: "INVALID_EMAIL_OR_PASSWORD" });
}
