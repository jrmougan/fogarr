// `fogarr user …`: gestión de cuentas desde el servidor. `reset-password` es
// el modo de recuperar el acceso cuando no hay correo (docs/spec/01-nucleo.md, RF-NUC-13):
// también el del único administrador de una instalación doméstica. `disable-2fa`, el de quien ha
// perdido el teléfono y los códigos de recuperación (RF-NUC-15). `set-email`, el de una cuenta cuyo correo
// ha cambiado otra persona, o el de una instancia que no envía correo (RF-NUC-177).
// TODO(cli): `user create` y `user set-admin` (docs/spec/01-nucleo.md, apartado 9).
import { emailSchema } from "@fogarr/core/contract";
import { PolicyError } from "@fogarr/core/kernel";
import { setEmailByAddress } from "@/core/admin";
import { EnvError, getEnv } from "@/core/config";
import { disconnectRootDb } from "@/core/db/root";
import { createPasswordReset, disableTwoFactorByEmail, PASSWORD_RESET_TTL_MS, passwordResetLink } from "@/core/users";

const USAGE = `Uso: fogarr user <orden> <correo>

  reset-password <correo>   Genera un enlace de un solo uso (caduca en ${PASSWORD_RESET_TTL_MS / 60_000} minutos) para que
                            esa persona fije una contraseña nueva en la web. No pide ni
                            muestra ninguna contraseña. Al usarlo se cierran todas sus sesiones.
                            Un enlace nuevo anula los anteriores de la misma cuenta.
                            No quita el segundo factor.
  disable-2fa <correo>      Quita el segundo factor de esa cuenta, sin pedir ningún código, y
                            cierra todas sus sesiones web. Para quien ha perdido el teléfono
                            y los códigos de recuperación.
  set-email <correo> <nuevo>
                            Cambia el correo de esa cuenta sin enviar ningún enlace. Cierra sus
                            sesiones, desvincula sus dispositivos y revoca sus claves de API.
                            Asegúrate antes de que el nuevo es de esa persona.`;

async function resetPassword(argv: string[]): Promise<number> {
  const [email, ...extra] = argv;
  if (!email || extra.length > 0 || email.startsWith("-")) {
    console.error(`user reset-password: indica un único correo\n\n${USAGE}`);
    return 3;
  }
  let publicUrl: string;
  try {
    publicUrl = getEnv().FOGARR_URL;
  } catch (error) {
    if (!(error instanceof EnvError)) throw error;
    console.error(error.message);
    return 3;
  }
  try {
    const created = await createPasswordReset(email, { now: new Date() });
    if (!created) {
      console.error(`No hay ninguna cuenta con el correo ${email.trim().toLowerCase()}`);
      return 1;
    }
    // El enlace es la credencial: va a la salida estándar de quien ejecuta la orden y a
    // ningún otro sitio (ni registros ni base de datos, que solo guarda su sha256).
    console.log(`Enlace para fijar una contraseña nueva (un solo uso; caduca en ${PASSWORD_RESET_TTL_MS / 60_000} minutos, a las ${created.expiresAt.toISOString()}):`);
    console.log("");
    console.log(`  ${passwordResetLink(publicUrl, created.token)}`);
    console.log("");
    console.log("Entrégalo por un canal privado. Al usarlo se cierran todas las sesiones de esa cuenta.");
    if (created.disabled) {
      console.log("");
      console.log("Esta cuenta está desactivada y el enlace no funcionará. Reactívala en /admin/users y genera otro.");
    }
    if (created.twoFactorEnabled) {
      console.log("");
      console.log("Esta cuenta tiene segundo factor: se le seguirá pidiendo un código al entrar. Si lo ha perdido,");
      console.log(`quítaselo con: fogarr user disable-2fa ${email.trim().toLowerCase()}`);
    }
    return 0;
  } finally {
    await disconnectRootDb();
  }
}

async function disableTwoFactor(argv: string[]): Promise<number> {
  const [email, ...extra] = argv;
  if (!email || extra.length > 0 || email.startsWith("-")) {
    console.error(`user disable-2fa: indica un único correo\n\n${USAGE}`);
    return 3;
  }
  const normalized = email.trim().toLowerCase();
  try {
    const result = await disableTwoFactorByEmail(email, { now: new Date() });
    if (!result) {
      console.error(`No hay ninguna cuenta con el correo ${normalized}`);
      return 1;
    }
    console.log(
      result.wasEnabled
        ? `Segundo factor desactivado en ${normalized}. Sesiones web cerradas: ${result.closedSessions}. Ya puede entrar solo con su contraseña.`
        : `${normalized} no tenía el segundo factor activo: no se ha cambiado nada.`,
    );
    return 0;
  } finally {
    await disconnectRootDb();
  }
}

async function setEmail(argv: string[]): Promise<number> {
  const [from, to, ...extra] = argv;
  if (!from || !to || extra.length > 0 || from.startsWith("-") || to.startsWith("-")) {
    console.error(`user set-email: indica el correo actual y el nuevo\n\n${USAGE}`);
    return 3;
  }
  const next = emailSchema.safeParse(to.trim());
  if (!next.success) {
    console.error(`user set-email: «${to}» no es un correo válido`);
    return 3;
  }
  const current = from.trim().toLowerCase();
  if (next.data === current) {
    console.error("user set-email: los dos correos son el mismo");
    return 3;
  }
  try {
    const result = await setEmailByAddress(current, next.data, { now: new Date() });
    if (!result) {
      console.error(`No hay ninguna cuenta con el correo ${current}`);
      return 1;
    }
    const { sessions, devices, apiKeys } = result.revoked;
    console.log(`Correo cambiado: ${current} → ${next.data}. Sesiones cerradas: ${sessions}. Dispositivos desvinculados: ${devices}. Claves de API revocadas: ${apiKeys}.`);
    console.log("");
    console.log("La contraseña es la de antes. Si alguien más la conoce, genera ya un enlace para cambiarla:");
    console.log(`  fogarr user reset-password ${next.data}`);
    if (result.disabled) console.log("Esta cuenta está desactivada: reactívala antes en /admin/users.");
    return 0;
  } catch (error) {
    if (!(error instanceof PolicyError)) throw error;
    console.error(`Ya hay otra cuenta con el correo ${next.data}: cambia antes el de esa. No se ha cambiado nada.`);
    return 1;
  } finally {
    await disconnectRootDb();
  }
}

export async function userCommand(argv: string[]): Promise<number> {
  const [subcommand, ...rest] = argv;
  switch (subcommand) {
    case "reset-password":
      return resetPassword(rest);
    case "disable-2fa":
      return disableTwoFactor(rest);
    case "set-email":
      return setEmail(rest);
    case undefined:
    case "help":
    case "--help":
    case "-h":
      console.log(USAGE);
      return 0;
    default:
      console.error(`user: orden desconocida «${subcommand}»\n\n${USAGE}`);
      return 3;
  }
}
