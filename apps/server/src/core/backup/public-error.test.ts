import { describe, expect, it } from "vitest";
import { publicBackupError } from "./public-error";

const URL_ = "postgresql://hogar_rw:s3cr%2Fto-Largo@bd.interna.lan:6543/datos_casa?sslmode=require";
const SECRETS = ["hogar_rw", "s3cr%2Fto-Largo", "s3cr/to-Largo", "bd.interna.lan", "datos_casa", "10.20.30.40", "6543"];

describe("publicBackupError", () => {
  it.each([
    'pg_dump terminó con código 1: pg_dump: error: connection to server at "bd.interna.lan" (10.20.30.40), port 6543 failed: FATAL:  password authentication failed for user "hogar_rw"\nconnection to server at "bd.interna.lan" (10.20.30.40), port 6543 failed: FATAL:  no pg_hba.conf entry for host "10.20.30.40", user "hogar_rw", database "datos_casa", no encryption',
    'pg_dump: error: could not translate host name "bd.interna.lan" to address: Name or service not known',
    "getaddrinfo ENOTFOUND bd.interna.lan",
    "connect ECONNREFUSED 10.20.30.40:6543",
    "connect ECONNREFUSED fd00:1234::17:6543",
    `invalid connection string: ${URL_}`,
    "invalid dsn: host=bd.interna.lan user=hogar_rw password=s3cr/to-Largo dbname=datos_casa",
    "la clave es s3cr/to-Largo",
  ])("RF-NUC-133 (error): sin dirección, usuario, contraseña ni base de datos: %s", (message) => {
    const text = publicBackupError(message, URL_);
    // El puerto suelto no identifica nada si no va con la dirección.
    for (const secret of SECRETS.filter((value) => value !== "6543" || !message.includes("port 6543"))) expect(text).not.toContain(secret);
    expect(text).not.toMatch(/fd00/);
    expect(text).not.toContain("\n");
  });

  it("RF-NUC-133 (error): sin conocer la conexión, también tapa lo que va entre comillas y las direcciones", () => {
    expect(publicBackupError('connection to server at "otra" (10.1.1.1) failed for user "pepe"', undefined)).toBe("connection to server at [oculto] ([oculto]) failed for user [oculto]");
  });

  it("RF-NUC-133 (error): sin rutas del servidor", () => {
    const text = publicBackupError("no se ha podido escribir la copia (EACCES: permission denied, open '/srv/casa/backups/x.partial') en /srv/casa/backups", URL_);
    expect(text).not.toContain("/srv");
    expect(text).toContain("EACCES: permission denied");
  });

  it("RF-NUC-133 (error): conserva lo que ayuda a arreglarlo", () => {
    const missing = "no se encuentra pg_dump (la imagen de fogarr lo incluye; fuera de ella hace falta el cliente de PostgreSQL)";
    expect(publicBackupError(missing, "postgresql://fogarr:fogarr@localhost/fogarr")).toBe(missing);
    expect(publicBackupError("server version: 18.1; pg_dump version: 17.2", URL_)).toBe("server version: 18.1; pg_dump version: 17.2");
    expect(publicBackupError('permission denied for table "core_user" at 10:20:30', URL_)).toBe('permission denied for table "core_user" at 10:20:30');
  });

  it("RF-NUC-133 (error): recorta a 300 caracteres", () => {
    expect(Array.from(publicBackupError("error largo ".repeat(100), URL_))).toHaveLength(300);
  });
});
