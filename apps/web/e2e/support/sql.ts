import { execFileSync } from "node:child_process";
import path from "node:path";
import { SERVER_ENV } from "../../playwright.config";

// La web no tiene `pg`: lo ejecuta un Node aparte, desde la carpeta del servidor, que sí.
const SERVER_DIR = path.resolve(import.meta.dirname, "../../../server");
const SCRIPT = `
import pg from "pg";
import { readFileSync } from "node:fs";
const statements = JSON.parse(readFileSync(0, "utf8"));
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  await client.query("BEGIN");
  for (const { text, values } of statements) await client.query(text, values);
  await client.query("COMMIT");
} finally {
  await client.end();
}
`;

export interface SqlStatement {
  text: string;
  values: ReadonlyArray<string | number | null>;
}

/**
 * Prepara datos que ninguna ruta de la API sabe crear todavía, en una transacción contra la
 * base de datos de estas pruebas. No es una vía para comprobar resultados: eso, por la API.
 */
export function runSql(statements: readonly SqlStatement[]): void {
  execFileSync(process.execPath, ["--input-type=module", "-e", SCRIPT], {
    cwd: SERVER_DIR,
    env: { ...process.env, DATABASE_URL: SERVER_ENV.DATABASE_URL },
    input: JSON.stringify(statements),
  });
}
