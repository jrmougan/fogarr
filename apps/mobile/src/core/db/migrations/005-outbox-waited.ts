import type { LocalMigration } from "../migrate";

/**
 * Cola de escrituras: si una escritura tuvo que ESPERAR (falló de forma pasajera o quedó detrás
 * de otra de su hogar que no salía). Lo usa quien decide al enviar algo que depende de que no
 * saliera a la primera, como la lectura en segundo plano del ticket (RF-GAS-75 CA2): con el
 * servidor inalcanzable el sistema puede decir «conectado». Solo AÑADE una columna.
 */
export const migration005: LocalMigration = {
  version: 5,
  name: "outbox-waited",
  up(db) {
    db.execSync("ALTER TABLE outbox ADD COLUMN waited INTEGER NOT NULL DEFAULT 0;");
  },
};
