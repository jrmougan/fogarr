// `fogarr user …`: gestión de cuentas desde el servidor. Hoy solo `reset-password`, que es
// el modo de recuperar el acceso cuando no hay correo (docs/spec/01-nucleo.md, RF-NUC-13):
// también el del único administrador de una instalación doméstica.
// TODO(cli): `user create` y `user set-admin` (docs/spec/01-nucleo.md, apartado 9).
import { EnvError, getEnv } from "@/core/config";
import { disconnectRootDb } from "@/core/db/root";
import { createPasswordReset, PASSWORD_RESET_TTL_MS, passwordResetLink } from "@/core/users";

const USAGE = `Uso: fogarr user reset-password <correo>

  reset-password <correo>   Genera un enlace de un solo uso (caduca en ${PASSWORD_RESET_TTL_MS / 60_000} minutos) para que
                            esa persona fije una contraseña nueva en la web. No pide ni
                            muestra ninguna contraseña. Al usarlo se cierran todas sus sesiones.
                            Un enlace nuevo anula los anteriores de la misma cuenta.`;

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
    return 0;
  } finally {
    await disconnectRootDb();
  }
}

export async function userCommand(argv: string[]): Promise<number> {
  const [subcommand, ...rest] = argv;
  switch (subcommand) {
    case "reset-password":
      return resetPassword(rest);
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
