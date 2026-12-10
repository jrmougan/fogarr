// Migraciones locales, en orden. Añadir una es crear `NNN-<nombre>.ts` y listarla aquí.
import type { LocalMigration } from "../migrate";
import { migration001 } from "./001-init";
import { migration002 } from "./002-outbox-retries";

export const migrations: readonly LocalMigration[] = [migration001, migration002];
