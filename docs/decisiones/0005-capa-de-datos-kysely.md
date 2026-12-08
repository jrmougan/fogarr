# 0005 — Capa de datos: Kysely sobre `pg`, migraciones SQL propias

- **Estado:** decidido por el mantenedor.
- **Fecha:** 2026-12-08
- **Ámbito:** acceso a datos del servidor, migraciones y aislamiento por hogar en la capa de aplicación. Sustituye a Prisma 7 (punto 4 de la decisión de [`0003`](./0003-servidor-hono-y-web-vite.md)). No cambia el contrato de la API, el modelo de datos (mismas tablas y columnas), la web ni la aplicación móvil.
- **Origen:** el estudio [`0004-estudio-capa-de-datos.md`](./0004-estudio-capa-de-datos.md); esta decisión aplica su **Camino B**.

## 1. Contexto

- El esqueleto usaba Prisma 7: esquema declarativo en ficheros `.prisma`, cliente generado y la CLI de Prisma dentro de la imagen solo para `migrate deploy`.
- El estudio `0004` midió lo que eso costaba: unos 165 MB de la imagen eran la CLI, la imagen pesaba 410 MB (amd64) y 429 MB (arm64) frente a un objetivo de 350 MB, los CHECK y los índices parciales vivían como «SQL manual» al final de cada migración, y la rama 8 de Prisma obligaba a una migración mayor a corto plazo. La pregunta AR-4 de `docs/spec/99-preguntas-abiertas.md` (tamaño de la imagen) seguía abierta.
- El mismo estudio reprodujo los riesgos de la alternativa: los tipos de los agregados de Kysely son afirmaciones (`sum<number>` devolvió `'6000'`) y un plugin de aislamiento ingenuo deja pasar una subconsulta escrita como fragmento `sql` (apartados 2.3 y 4.3).
- Better Auth, que es la autenticación prevista, trae Kysely como dependencia directa y declara el rango que admite.

## 2. Decisión

1. **El servidor accede a PostgreSQL con Kysely 0.29.9 sobre `pg`**, versión exacta en el catálogo de pnpm. Se elige la rama 0.29 y no la 0.30 porque Better Auth 1.7 declara `kysely ^0.28.17 || ^0.29.0`: con la 0.30 se instalarían dos copias. Renovate limita `kysely` a `<0.30.0`; subir de versión menor exige comprobar antes el rango de Better Auth y pasar las pruebas del cliente acotado.
2. **Las migraciones son SQL plano, una carpeta por propietario**: `apps/server/migrations/<ownerId>/NNNN_<descripcion>.sql` (`core` y cada módulo). Cada tabla lleva junto a ella sus CHECK, sus índices (también los parciales) y sus claves foráneas. Las seis migraciones iniciales se han reescrito desde las de Prisma con las mismas tablas y columnas.
3. **Las aplica una orden propia, `fogarr migrate`**, sobre `pg` (`apps/server/scripts/migrate/`): bloqueo consultivo de sesión, tabla de registro `core_schema_migration` por (propietario, nombre, sha256), una transacción por migración que incluye su registro, y aborto antes de tocar nada si una migración ya aplicada ha cambiado, si la base de datos tiene una que la imagen no conoce o si aparece una anterior a la última aplicada de su propietario. Las sentencias que no caben en una transacción se declaran con `-- fogarr:no-transaction` en la primera línea. El arranque del contenedor conserva el bloqueo de versiones anteriores y el volcado previo.
4. **Claves foráneas compuestas `("householdId", id)`** entre tablas de hogar desde la primera migración: la base de datos rechaza que una fila apunte a un miembro, una lista o un gasto de otro hogar, la escriba quien la escriba. Única excepción: `expenses_expense.categoryId`, porque las categorías de sistema no pertenecen a ningún hogar.
5. **Los tipos de la base de datos se generan** con `kysely-codegen` 0.20.0 a partir de una base migrada (`pnpm db:types`), se versionan en `apps/server/src/core/db/schema.ts` y CI comprueba que están al día (`pnpm db:types:check`). `pnpm build` y `pnpm test` siguen sin necesitar base de datos.
6. **Tipos de PostgreSQL con tratamiento explícito** (`core/db/pg-types.ts`, por pool, no global): `DATE` llega y se escribe como `"YYYY-MM-DD"`; `int8` (recuentos y sumas de enteros) llega como `number` y lanza un error si no cabe en un entero seguro; `numeric` llega como cadena exacta. Las sumas de céntimos se escriben con `sumInt()`, que convierte a `int8` en la propia consulta.
7. **`ctx.db` es un `TenantDb` estrecho** construido sobre un plugin de Kysely (`core/db/tenant.ts`, `tenant-plugin.ts`, `tables.ts`):
   - en lecturas, cada tabla que aparece como origen (`FROM`, cualquier `JOIN`, `USING`, subconsultas, CTE) se sustituye por una subconsulta filtrada por hogar, de modo que el filtro no depende de cómo esté escrito el `WHERE`;
   - en escrituras, `INSERT` fija `householdId`, `UPDATE` y `DELETE` añaden el filtro con el `WHERE` previo entre paréntesis, y `ON CONFLICT … DO UPDATE` solo actualiza filas del hogar;
   - cambiar `householdId` no compila y además se rechaza en ejecución;
   - falla en cerrado: tablas sin hogar o sin clasificar, `merge`, `insert … select`, SQL crudo como consulta y fragmentos `sql` que nombren una tabla o contengan una subconsulta lanzan `TenantScopeError` antes de llegar a la base de datos;
   - no expone `withoutPlugins()`, `withPlugin()` ni forma de ejecutar SQL crudo; `transaction()` devuelve otro cliente igual de acotado.
   El Kysely sin acotar (`@/core/db/root`) y el controlador `pg` siguen restringidos a `core/**` y `scripts/**` por reglas de fronteras, y `pnpm lint` rechaza fuera de ahí los fragmentos `sql` que nombren tablas (`scripts/check-raw-sql.ts`).
8. **Se retira Prisma por completo**: paquetes, `prisma.config.ts`, cliente generado, `postinstall`, reglas de Renovate y de fronteras, pasos de CI y la CLI de la imagen.

## 3. Alternativas consideradas

Están descritas, medidas y puntuadas en [`0004`](./0004-estudio-capa-de-datos.md); aquí solo el motivo por el que no se eligieron:

| Alternativa | Dónde | Por qué no |
|---|---|---|
| Mantener Prisma 7 con ejecutor de migraciones propio (Camino A) | `0004` §4.1 y §7 | Resuelve el tamaño de la imagen, pero conserva la migración pendiente a la rama 8, el SQL manual fuera del esquema y una extensión de aislamiento con menos cobertura |
| Drizzle (Camino C) | `0004` §4.2 | Coste de carga medido en Node 24 y una rama mayor en curso |
| SQL puro con `pg` + pgtyped + RLS | `0004` §4.4 | Obliga a decidir RLS y roles ahora; se pierde el tipado de consultas compuestas |
| MikroORM u otro ORM clásico | `0004` §4.5 | No encaja con el cliente acotado ni con los módulos aislados |
| Híbrido Prisma + Kysely (Camino E) | `0004` §4.6 | Dos capas que mantener; su propio defensor lo dejó en «puente temporal» |
| `Migrator` de Kysely en lugar de ejecutor propio | `0004` §4.3 | No registra la suma de comprobación ni separa por propietario |

## 4. Consecuencias

**A favor**

- Imagen del servidor: **229 MB (amd64) y 248 MB (arm64)**, medidos con `pnpm image:check`, frente a 410 y 429 MB. El árbol de dependencias de producción pasa de unos 200 MB a 14 MB. Cierra AR-4: se cumple el objetivo de 350 MB con margen para Better Auth, pg-boss y `sharp`.
- Memoria del servidor en reposo: **84 MiB** de RSS (arm64 nativo, en un portátil, misma medición que antes daba 134 MiB).
- Los CHECK, los índices parciales y las claves foráneas compuestas están en el mismo fichero que su tabla.
- Comprobado antes del cambio, fuera del repositorio: Better Auth 1.7.30 funciona con su adaptador de Kysely sobre el mismo `Pool` de `pg`, con las tablas `core_*` creadas por SQL propio y con una sola copia de Kysely. Better Auth sigue sin integrar.

**En contra (costes que se aceptan)**

- **No hay esquema declarativo ni «diff»**: cada cambio de esquema es SQL escrito a mano y la verdad es la base de datos migrada. Tras cada migración hay que regenerar `schema.ts` y clasificar las tablas nuevas en `core/db/tables.ts` (si falta, no compila).
- **El plugin de hogar es código de seguridad propio** sobre el árbol interno de una biblioteca 0.x. Cada subida de Kysely exige pasar `tenant.test.ts` y `tenant.int.test.ts`. Es la primera línea, no la única: detrás están las claves foráneas compuestas.
- **Límite conocido del plugin**: un fragmento `sql` que llame a una función capaz de ejecutar SQL dinámico (por ejemplo `query_to_xml`) con el texto como parámetro no se detecta. El plugin protege de errores, no de código malicioso dentro del propio servidor; la barrera frente a eso sería RLS.
- `updatedAt` ya no se actualiza solo: tiene valor por defecto al insertar y cada actualización lo fija de forma explícita. Los identificadores los genera el servidor (`createId()`).
- Sin relaciones ni escrituras anidadas: las lecturas con hijos se escriben con `jsonArrayFrom` y las escrituras de varias tablas con `ctx.db.transaction()`.
- `kysely-codegen` lo mantiene una sola persona. **Salida prevista**: `schema.ts` son interfaces de TypeScript sin dependencia del generador; si dejase de funcionar, se mantiene a mano y `tables.ts` y las pruebas de integración siguen contrastándolo.
- La versión de Kysely queda atada al rango que declare Better Auth.

## 5. Desviaciones respecto al Camino B de `0004`

- El fichero de tipos se llama `schema.ts`, no `db.d.ts`: un `.d.ts` no lo resuelven las reglas de fronteras.
- La lista de tablas de hogar no se deduce de la base en ejecución: está escrita en `core/db/tables.ts` y el compilador la contrasta con los tipos generados. Una tabla sin clasificar no compila y, si se colase, el plugin la rechaza.
- La regla contra fragmentos `sql` es un guion propio (`scripts/check-raw-sql.ts`, parte de `pnpm lint`) con sus casos de prueba, porque oxlint no permite expresarla.
- No hay todavía consultas de agregación en los módulos: lo que se prueba contra PostgreSQL es `sumInt`, `count` y los analizadores de `int8` y `numeric`.

## 6. Decisión abierta: RLS de PostgreSQL

RLS **no se activa** en este cambio ni se añade un segundo rol. Queda como pregunta AR-5 en `docs/spec/99-preguntas-abiertas.md` y debe decidirse en un registro aparte antes de la primera versión publicada (`0004`, Camino B, paso 10). El diseño no lo impide:

- las migraciones son SQL plano: las políticas y los roles se crean como una migración más;
- `TenantDb.transaction()` es el único punto por el que pasa toda transacción de un módulo: ahí se fijaría la variable de sesión del hogar (`set_config(…, true)`);
- el ejecutor de migraciones usa su propia conexión, que puede ser la de un rol propietario distinto del rol de la aplicación.
