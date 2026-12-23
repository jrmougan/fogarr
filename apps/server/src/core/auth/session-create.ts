import { APIError } from "better-auth/api";
import { getRootDb } from "@/core/db/root";

// Lo que se decide al abrir una sesión (RF-NUC-18): una cuenta desactivada no la abre, y volver a entrar
// confirma a quien administra sin contraseña. Se hace al CREAR la fila de `core_session`,
// por donde pasan la contraseña (también con segundo factor: el plugin la crea y la cambia por el
// reto), el segundo paso y la vuelta del SSO: ninguno llega a poner una cookie.

export async function canAccountSignIn(userId: string): Promise<boolean> {
  const user = await getRootDb().selectFrom("core_user").select("disabledAt").where("id", "=", userId).executeTakeFirst();
  return user !== undefined && user.disabledAt === null;
}

/**
 * ¿Administra y no tiene contraseña? Entonces solo ha podido entrar por SSO, y acabar de hacerlo es su
 * manera de confirmar quién es antes de una acción delicada (`@/core/admin`).
 */
async function confirmsBySigningIn(userId: string): Promise<boolean> {
  const user = await getRootDb()
    .selectFrom("core_user as u")
    .select("u.id")
    .where("u.id", "=", userId)
    .where("u.isInstanceAdmin", "=", true)
    .where((eb) => eb.not(eb.exists(eb.selectFrom("core_account as a").select("a.id").whereRef("a.userId", "=", "u.id").where("a.providerId", "=", "credential").where("a.password", "is not", null))))
    .executeTakeFirst();
  return user !== undefined;
}

/**
 * `databaseHooks.session.create.before` de Better Auth. El error es el MISMO que el de una
 * contraseña incorrecta (o el de un reto muerto, en el segundo paso): no dice que la contraseña
 * fuera buena ni que la cuenta exista. A la vuelta del SSO, la puerta lo convierte en `failed`.
 */
export async function beforeSessionCreate(session: { userId: string }, context: { path?: string | undefined } | null): Promise<{ data: { adminConfirmedAt: Date } } | undefined> {
  if (await canAccountSignIn(session.userId)) return (await confirmsBySigningIn(session.userId)) ? { data: { adminConfirmedAt: new Date() } } : undefined;
  throw context?.path?.startsWith("/two-factor/")
    ? new APIError("UNAUTHORIZED", { message: "Invalid two factor cookie", code: "INVALID_TWO_FACTOR_COOKIE" })
    : new APIError("UNAUTHORIZED", { message: "Invalid email or password", code: "INVALID_EMAIL_OR_PASSWORD" });
}
