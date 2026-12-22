import path from "node:path";

/** Administrador que crea el asistente en la base de datos de estas pruebas (valores solo de prueba). */
export const ADMIN = {
  name: "Ana",
  email: "ana@fogarr.test",
  password: "e2e-contraseña-larga",
  household: "Casa de Ana",
};

/** Código de instalación del servidor de estas pruebas (`FOGARR_SETUP_TOKEN`; solo de prueba). */
export const SETUP_TOKEN = "e2e-codigo-de-instalacion";

/** Sesión del administrador que deja `auth.setup.ts` para el resto de pruebas. */
export const ADMIN_STATE = path.resolve(import.meta.dirname, "../../test-results/.auth/admin.json");

/** Estado de un navegador sin sesión. */
export const SIGNED_OUT = { cookies: [], origins: [] };
