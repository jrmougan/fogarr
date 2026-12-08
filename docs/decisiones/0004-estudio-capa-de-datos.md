# 0004 — Estudio de la capa de datos: Prisma 7, otro ORM o ninguno

- **Estado:** estudio presentado al mantenedor; **sin decidir**. Este documento no cambia nada de la arquitectura vigente.
- **Fecha:** 2026-12-08
- **Ámbito:** ORM o constructor de consultas del servidor, herramienta de migraciones, mecanismo de aislamiento por hogar y su encaje con Better Auth, pg-boss, la imagen Docker y la réplica SQLite de la aplicación.
- **Origen:** cinco alegatos con prototipo (Prisma 7, Drizzle, Kysely, SQL puro, ORM clásico), una medición neutral, un informe neutral de evidencias, una ronda de réplicas y tres jueces (mantenimiento, corrección de datos, operación).
- **Cómo leerlo:** los prototipos y las mediciones se hicieron en directorios temporales fuera del repositorio, que no se conservan. Cada cifra indica quién la midió. «Verificado» significa comprobado ese día en npm, GitHub, documentación oficial o por ejecución; «supuesto» o «estimación» significa que nadie lo comprobó.

## 1. Resumen

1. **Sale mejor parado Kysely 0.29.9 sobre `pg`**, con migraciones SQL por propietario aplicadas por una orden `fogarr migrate` propia y un cliente acotado por hogar hecho como plugin. Es la primera opción de los tres jueces (8, 8 y 8,5 sobre 10).
2. **El margen sobre Drizzle es estrecho** (7, 6,5 y 6,5) y, según el juez de mantenimiento y el propio abogado de Kysely, depende de una preferencia del mantenedor y no de una medición. El margen sobre Prisma 7 con ejecutor propio es mayor (5,5, 5 y 5,5).
3. **Cuatro de los cinco abogados abandonaron su opción** tras las réplicas (Prisma, Drizzle, SQL puro y MikroORM) y pusieron Kysely primero; solo el de Kysely mantuvo la suya, «con menos margen del que defendí».
4. **La alternativa seria es Drizzle.** Ganaría si el mantenedor valora más un esquema declarativo con migraciones por diferencia (CHECK, índices parciales y políticas RLS dentro del esquema) y la herramienta común con expo-sqlite; o si Drizzle 1.0 sale estable antes de empezar gastos; o si fallan las comprobaciones pendientes de Kysely (Better Auth sobre el mismo `Pool`, plugin de hogar contra el esquema real).
5. **Prisma 7 no es un error, pero es la peor de las tres a cinco años** según su propio abogado: la rama 7 es terminal (parches 18 meses desde la 8.0, que es otro ORM sin `$extends`), el cliente acotado actual tiene fugas por relaciones anidadas, y el libro contable iría por `$queryRaw`, sin tipos ni filtro de hogar.
6. **El peso de la imagen no obliga a cambiar de ORM.** Los ~165 MB son de la CLI de Prisma, no del cliente; con un ejecutor propio el árbol de producción de Prisma queda en 11,7 MB recortado (medición neutral). Todos los alegatos lo acabaron reconociendo.
7. **Mejorable aunque se mantenga Prisma:** `fogarr migrate` propio con la CLI fuera de la imagen (alrededor de un día, estimación); claves foráneas compuestas `(householdId, id)` entre tablas de hogar; RLS de PostgreSQL como barrera de base de datos; cerrar los huecos de `scopeArgs`; y escribir el libro con Kysely (que Better Auth ya trae) en vez de `$queryRaw`.
8. **Tres piezas convienen con cualquier opción**, según todos los alegatos: migraciones en SQL plano con ejecutor propio, claves foráneas compuestas por hogar y decidir pronto sobre RLS, la única barrera que también cubre el SQL crudo.
9. **El momento barato es ahora:** hay seis migraciones y cinco repositorios de una consulta. Cambiar hoy se estima en días; con el módulo de gastos escrito, en semanas. Son estimaciones, nadie midió el trabajo.
10. **Sin medir ni probar por nadie:** el tamaño final de la imagen, Better Auth y pg-boss conviviendo con cualquiera de las opciones (y con RLS y roles separados), y el sobrecoste real de memoria de Prisma (entre 35 y 100 MiB según quién mida).

## 2. Mediciones

### 2.1 Medición neutral: mismo escenario en las tres opciones

Escenario común contra PostgreSQL 18.7 en Docker: `core_household`, `core_member` (mínima), `expenses_expense` y `expenses_split`; transacción de gasto con repartos y deshecho al violar un CHECK; dos CHECK, un índice único parcial y una clave foránea RESTRICT; aislamiento entre dos hogares; saldos netos. Las tres opciones lo pasan. Entorno: macOS arm64 (Apple M4) con Node 24.22.2; tamaños y arranque repetidos en `node:24-slim` (linux/arm64, Node 24.23.0). Controlador `pg` 8.23.1 en las tres.

| Medida | Prisma 7.10.1 + CLI | Prisma 7.10.1 + ejecutor propio | Drizzle 0.45.4 | Kysely 0.29.9 |
|---|---|---|---|---|
| CHECK e índice parcial | SQL manual al final de `migration.sql` (3 sentencias) | Igual | Salen del esquema (`check()`, `uniqueIndex().where()`) | No hay esquema: migración a mano, con API tipada |
| Origen de la migración | `prisma migrate diff` + SQL manual | Igual | `drizzle-kit generate`, completa | Escrita a mano |
| `node_modules` de producción, en bruto (Linux) | 336,8 MB | 77,2 MB | 17,7 MB | 4,3 MB |
| `node_modules` de producción, recortado (Linux) | 200,3 MB | 11,7 MB | 2,3 MB | 4,3 MB |
| De eso, solo para migrar al arrancar | unos 188 MB | 0 | 0 | 0 |
| Migrar al arrancar sin pendientes (macOS, mediana de 5): tiempo / RSS máximo | 340 ms / 207 MB | 50 ms / 59 MB | 200 ms / 292 MB | 100 ms / 73 MB |
| Arranque en frío hasta la primera consulta, ORM externo (macOS, n=30, mediana / p90) | 92 / 94 ms | Igual | 185 / 187 ms | 63 / 65 ms |
| Lo mismo, ORM empaquetado con esbuild | 110 / 111 ms | Igual | 37 / 38 ms | 37 / 39 ms |
| RSS tras la primera consulta, externo / empaquetado (macOS) | 108 / 107 MB | Igual | 339 / 60 MB | 73 / 61 MB |
| Arranque en frío en Linux, externo (mediana de 7): tiempo / RSS | 87 ms / 88 MB | Igual | 182 ms / 333 MB | 52 ms / 71 MB |
| Arranque en frío en Linux, empaquetado | no medido | no medido | 27 ms / 53 MB | 27 ms / 55 MB |
| Líneas: esquema | 63 (+8.555 generadas, 368 KB) | Igual | 46 | 43 (interfaces a mano) |
| Líneas: migración | 68 de SQL (64 generadas + 4 manuales) | Igual | 49 de SQL generadas (+ instantánea JSON de 429) | 50 de TypeScript a mano |
| Líneas: acceso acotado | 37 | Igual | 46 | 34 |
| Líneas: agregación | 21 (`$queryRaw`) o 14 (dos `groupBy` + JS) | Igual | 28 | 26 |
| Líneas: transacción | 23 | Igual | 16 | 18 |
| Líneas: migrador al arrancar | 0 (CLI) | 42 | 8 | 12 |
| Tipos de la agregación inferidos | No con `$queryRaw`; sí con `groupBy`, pero son 3 consultas y la resta en JS | Igual | Sí para la forma de la fila; cada `sql<number>` es una afirmación | Sí, con la misma salvedad en `sum(...)::int` |
| Fecha civil (`DATE`) | Llega como `Date` | Igual | `"YYYY-MM-DD"` con `mode: "string"` | `"YYYY-MM-DD"` tras cambiar un analizador de `pg` (1 línea) |

Referencia sin ORM: solo `pg` pesa 0,8 MB y arranca en 33 ms con 59 MB (macOS), 22 ms con 52 MB (Linux).

Hallazgos de la medición que no caben en la tabla:

- **Drizzle 0.45.4 en Node 24:** importar `drizzle-orm/pg-core` cuesta unos 100 ms y más de 100 MB de RSS. El perfil atribuye 99 ms a `package_json_reader`: el `package.json` de la 0.45.4 pesa 179 KB (447 entradas en `exports`). Empaquetado con esbuild desaparece; en la 1.0.0-rc.6 el `package.json` pesa 18,6 KB y la importación baja a unos 22 ms y 21 MB. La regla actual del repositorio (terceros externos al paquete) da el peor caso.
- **Fuga con el cliente acotado de Prisma:** con la misma técnica que `apps/server/src/core/db/tenant.ts` (`$extends` con `$allOperations`) y el cliente acotado al hogar B, `household.findUnique({ where: { id: A }, include: { expenses: true } })` devolvió los 3 gastos de A. `$queryRaw` tampoco pasa por el filtro. Reproducido con una versión reducida, no ejecutado sobre el código del repositorio. El tipo de `create` sigue exigiendo `householdId` aunque la extensión lo inyecte, y la extensión no está tipada.
- **Acotado en Drizzle y Kysely (en la medición):** envoltorio propio que solo acepta tablas con `householdId` (una tabla sin esa columna no compila). Las CTE y uniones pasan por una escotilla donde el filtro va a mano, con comprobación de tipos. Nada impide importar el cliente raíz: la garantía es convención más lint. No se midió RLS.
- **Error de Drizzle que los tipos no detectan:** dos CTE con un campo `sql\`...\`.as("cents")` del mismo alias dan «column reference "cents" is ambiguous» en ejecución.
- **Ejecutor propio de la medición:** usa bloqueo consultivo, una transacción por migración y una tabla `_fogarr_migrations`; no escribe en `_prisma_migrations` y no verificó si ese formato se puede imitar (el abogado de Prisma sí lo hizo, véase 2.3).
- **PostgreSQL 18:** la violación de ON DELETE RESTRICT devuelve SQLSTATE 23001, no 23503. Prisma lo traduce a P2003; en Drizzle y Kysely llega el código crudo.

### 2.2 Peso de `node_modules` según el informe neutral de evidencias

Medido con `npm install --omit=dev --ignore-scripts`; excluye lo que descarguen los scripts de instalación.

| Paquetes | MB |
|---|---|
| `pg` solo | 1 |
| `kysely` + `pg` | 5 |
| `graphile-migrate` | 6 |
| MikroORM 7 (core + postgresql + migrations) | 9 |
| `drizzle-orm` 1.0-rc.6 + `pg` | 12 |
| `node-pg-migrate` + `pg` | 14 |
| `drizzle-orm` 0.45.4 + `pg` | 18 |
| `dbmate` (binario Go) | 31 |
| `typeorm` 1.1.4 + `pg` | 34 |
| `@prisma/orm-postgres` 8 rc (ejecución) | 65 |
| `@prisma/client` 7 + `adapter-pg` | 76 |
| CLI `prisma` 7.10.1 | 230 |
| CLI `prisma` 8 rc.41 | 483 |

`drizzle-kit` (42 MB en 0.31, 8 MB en la rc) no hace falta en producción.

### 2.3 Mediciones de los abogados (propias, no comparables una a una con 2.1)

| Quién | Qué | Resultado |
|---|---|---|
| Prisma | Ejecutor propio de 55 líneas (solo `pg`, mismo bloqueo consultivo y tabla `_prisma_migrations`) con las 6 migraciones reales | 0,20 s y 62 MB de RSS frente a 0,86 s y 223 MB de la CLI (macOS). Intercambiable con `prisma migrate deploy` en los dos sentidos; `pg_dump -s` idénticos |
| Prisma | `prisma migrate diff --exit-code` contra la base con CHECK y únicos parciales manuales | «No difference detected» |
| Prisma | Árbol de producción con `npm install --omit=dev` | `@prisma/client` + `adapter-pg` + `pg` = 76 MB; con `prisma` = 327 MB; tras las reglas de `docker/prune-node-modules.sh`, unos 14,5 MB |
| Prisma | Memoria del cliente 7.10.1 en `node:24-bookworm-slim` (aarch64), 33 modelos, empaquetado | 55 MiB tras importar, 152 MiB tras `SELECT 1`, 163 MiB tras el primer `findMany`, 165 MiB tras 200 consultas |
| Prisma | Aislamiento con extensión equivalente a `tenantDb` | CRUD plano acotado (`findUnique` ajeno → `null`, `update` ajeno → P2025, `deleteMany` ajeno → 0). Huecos: `$queryRaw` ve todos los hogares; `create` anidado con `householdId` ajeno aceptado; gasto de A con categoría y pagador de B aceptado |
| Drizzle | Árbol de producción `drizzle-orm` 0.45.4 + `pg` | 17 MB; paquete esbuild de la prueba con `pg` externo: 279 kB |
| Drizzle | Arranque empaquetado (tres ejecuciones) | carga 3 ms, primera consulta 12-14 ms, RSS 60 MB (Node vacío: 43 MB) |
| Drizzle | `migrate()` de 0.45.4 con una migración de marca de tiempo anterior | Terminó sin error y la tabla no existía (salto silencioso); sin bloqueo consultivo. Con rc.6 sí la aplicó |
| Drizzle | `$dynamic()` con un segundo `.where()` | Sustituye al filtro de hogar: una consulta acotada a h2 devolvió una fila de h1 (0.45.4 y rc.6) |
| Drizzle | RLS con `pgPolicy` y rol sin privilegios | Consulta sin `where`: 1 fila en h1, 0 en h2, 0 sin hogar fijado; inserción cruzada rechazada |
| Kysely | Árbol de producción `kysely` + `pg` | 4,2 MB; prueba empaquetada y minificada: 167 kB |
| Kysely | Arranque (dos ejecuciones) | importar e instanciar 11 ms, primera consulta 15-16 ms, RSS +14 MiB (total 64 MiB) |
| Kysely | Migrator con proveedor propio, 3 migraciones | 92 ms; segunda ejecución 32 ms. Una migración de módulo con marca anterior aborta salvo con `allowUnorderedMigrations` |
| Kysely | Plugin de hogar de 105 líneas | Acota SELECT, uniones, subconsultas, CTE, UPDATE, DELETE, INSERT y ON CONFLICT; rechaza SQL crudo como raíz. `tsc`: 104.522 instanciaciones, 0,22 s |
| Kysely | `eb.fn.sum<number>(...).over(...)` | Devolvió la cadena `'6000'` pese al tipo `number` |
| SQL puro | Árbol `pg` + `@pgtyped/runtime` | 5,8 MB (4,1 MB son `antlr4ts`) |
| SQL puro | Ejecutor propio de 48 líneas, 2 migraciones | 0,11 s y 63 MB de RSS; migración fallida revertida entera; segunda ejecución 3 ms |
| SQL puro | `npm install` de `@pgtyped/cli@2.4.3` con `typescript@6.0.3` | Falla con ERESOLVE (`peer typescript "3.1 - 5"`); con `--legacy-peer-deps` funciona |
| SQL puro | RLS con rol sin BYPASSRLS | 0 filas ajenas sin `WHERE`; escritura cruzada rechazada; 0 filas sin hogar fijado |
| MikroORM | Árbol de producción completo | unos 8,5 MB; migrador 112 kB |
| MikroORM | Arranque y memoria (tres ejecuciones, macOS) | `MikroORM.init` 11 ms; proceso 0,16-0,21 s; unos 92 MB de RSS máximo |
| MikroORM | Filtro global sin RLS | Cubre `find`, `findOne`, `count`, `nativeUpdate`, `nativeDelete`. `filters: false`, `createQueryBuilder` y `getKysely()` vieron las filas de otro hogar |
| Juez de datos | Plugin de Kysely con controlador simulado (sin base) | Acota la CTE y el ON de un LEFT JOIN. Una subconsulta escrita como fragmento `sql` sale sin filtro; `updateTable(...).set({ householdId })` solo lo frena el tipo, no la ejecución |

### 2.4 Limitaciones

- **Tamaño del modelo:** cuatro tablas en la medición neutral. No se midió cómo crecen el cliente generado de Prisma ni el tiempo de `tsc` con decenas de tablas.
- **Tamaños:** medidos con npm, no con pnpm ni dentro de la imagen real. **Nadie reconstruyó la imagen Docker**: toda cifra de imagen final (250-280 MB) es una extrapolación por resta.
- **Peso de la CLI de Prisma:** las cifras difieren porque miden cosas distintas: unos 165 MB (repositorio, pnpm, según `01-stack.md`), unos 188 MB (medición neutral, npm, recortado), 230 MB (informe neutral, CLI sola en bruto) y 251 MB por diferencia en la prueba del abogado (327 − 76).
- **Tamaño actual de la imagen:** el encargo cita 429 MB (arm64); `AGENTS.md` dice 414 MB (amd64) / 433 MB (arm64). No se reconcilió.
- **Arranque en frío:** proceso mínimo, no el servidor real (Hono, oRPC, Better Auth, pg-boss).
- **Muestras:** macOS n=30 con caché caliente; Linux solo 7 repeticiones dentro de la máquina virtual de Docker Desktop.
- **Memoria:** RSS tomado justo tras la primera consulta. El de Drizzle externo es en buena parte basura sin recoger. No se midió el régimen estable ni bajo carga. **La memoria de Prisma no está resuelta:** 88 MB en Linux con 4 tablas (medición neutral) frente a 152-165 MiB con 33 modelos (su abogado).
- **Rendimiento:** no se midieron consultas por segundo ni latencia.
- **Líneas de código:** dependen del estilo de quien midió; los envoltorios acotados son mínimos (sin `update`, sin catálogos). Orden de magnitud.
- **Recorte:** las instalaciones recortadas de macOS ejecutaron migración y escenario; en Linux solo arranque y migraciones.
- **Agregación:** se usó `sum(...)::int`, que desborda por encima de unos 21 millones de euros; el libro real necesitará `bigint`.
- **El índice parcial del escenario** se hizo parcial a propósito; en el repositorio ese índice no lo es.
- **MikroORM y SQL puro** no entraron en la medición neutral: sus cifras son solo las de sus abogados.
- **Sin probar por nadie:** Better Auth y pg-boss en ejecución, la réplica SQLite en un dispositivo, TypedSQL de Prisma, Prisma 8 RC, evolución de esquema (segunda migración, renombrados), restauración del volcado previo, sentencias que no admiten transacción (`CREATE INDEX CONCURRENTLY`, `ALTER TYPE ... ADD VALUE`), y el coste de `set_config` por transacción en hardware modesto.

## 3. Opciones por criterio y puntuaciones

### 3.1 Opciones por criterio

| Criterio | Prisma 7.10.1 + ejecutor propio | Drizzle 0.45.4 | Kysely 0.29.9 | SQL puro (`pg` + pgtyped) | MikroORM 7.2.13 |
|---|---|---|---|---|---|
| 1. Tipos y ergonomía | Esquema `.prisma` único y legible, `include` anidado, diff de esquema; el mantenedor lo conoce. `$queryRaw` sin tipos comprobados. Paso de generación | Esquema TypeScript sin generación; consultas como SQL. `sum()` devuelve cadena, `sql<T>` es una afirmación, sin `include` sin RQB. El mantenedor no lo conoce | Columnas y nulabilidad comprobadas al compilar (casos negativos verificados). Sin relaciones ni esquema declarativo; agregados como afirmación; tipos generados desde una base levantada | Valida el SQL contra la base real al generar, pero con herramienta parada; consultas dinámicas sin constructor; más código repetitivo | `defineEntity` sin decoradores; tipos pesados y errores ilegibles; unidad de trabajo que las convenciones de fogarr no aprovechan |
| 2. Migraciones | SQL plano; CHECK y parciales como SQL manual al final (sin deriva detectada por `migrate diff`, pero dos fuentes de verdad); carpeta lineal única, propietario por convención de nombre; ejecutor propio compatible probado | CHECK, parciales y RLS en el esquema, diff sin deriva; carpeta única o por módulo (probado). `migrate()` de serie no sirve; formato de carpeta cambia en la 1.0 | SQL plano por propietario con todo junto a la tabla; sin diff; Migrator con bloqueo pero orden estricto (se propone ejecutor propio) | SQL plano por propietario con registro `(owner, name, checksum)`; sin diff; ejecutor propio | CHECK y parciales en la entidad; diff global único que se reparte a mano; `migrationsList` sin CLI |
| 3. Aislamiento por hogar | Extensión `$extends`: cubre el CRUD plano; fugas por `include` y escrituras anidadas, `$queryRaw` fuera; lista `TENANT_MODELS` manual | Sin gancho de consultas: fachada propia; CTE y uniones con filtro a mano; trampa de `$dynamic().where()`; RLS declarable con `pgPolicy` | Plugin propio sobre el árbol de consulta: cubre uniones, subconsultas, CTE e inserciones; huecos en fragmentos `sql` y `withoutPlugins()` en `Transaction`; código de seguridad propio sobre AST 0.x | RLS como barrera principal (cubre también el SQL crudo); exige rol separado y transacción por petición | Filtro global que falla en cerrado; sin RLS no cubre `getKysely()`, `createQueryBuilder` ni `filters: false`; genera las políticas RLS desde el filtro |
| 4. Consultas complejas | `groupBy` tipado; CTE, ventanas y bloqueos por `$queryRaw` con `Prisma.sql` (funcionan, sin tipos ni filtro) | CTE, ventanas, `FOR UPDATE` y bloqueos tipados (probado); un error de alias en CTE que compila y falla | CTE, ventanas, FILTER, `FOR UPDATE`, SERIALIZABLE, ON CONFLICT tipados (probado) | SQL directo, tipado por pgtyped contra la base | `em.getKysely()` tipado desde las entidades (con fricción de nombres de columna) |
| 5. Peso, memoria, arranque | 11,7 MB recortado; 87 ms / 88 MB en Linux (neutral) o 152-165 MiB (abogado) | 2,3 MB recortado; 182 ms / 333 MB externo, 27 ms / 53 MB empaquetado | 4,3 MB; 52 ms / 71 MB externo, 27 ms / 55 MB empaquetado | 5,8 MB; solo `pg`: 22 ms / 52 MB | unos 8,5 MB; unos 92 MB de RSS (cifra propia) |
| 6. Encaje | Adaptador oficial de Better Auth (`^5 \|\| ^6 \|\| ^7`, no la 8); Kysely viaja igualmente; nada compartido con el móvil | Adaptador oficial (`^0.45.2 \|\| >=1.0.0-rc.1 <2.0.0`); Kysely viaja igualmente; integración oficial con expo-sqlite (comparte herramienta y API, no tablas) | Adaptador nativo de Better Auth y dependencia directa suya; único con `auth migrate` y `getMigrations`; rango de versión atado; `kysely-expo` dos SDK por detrás | Better Auth con su adaptador Kysely; mismo patrón que la capa del móvil | Sin adaptador oficial de Better Auth; nada compartido con expo-sqlite |
| 7. Madurez y riesgo a 5 años | Rama terminal con fecha; la 8 es otro ORM; trampa de `npx prisma`/`latest` | 1.0 en rc desde abril de 2026 sin fecha; la rc.6 aún rompe cosas | 0.x tras casi seis años, una 0.N incompatible cada 12-16 meses; sin empresa detrás; `kysely-codegen` parado desde febrero de 2026 | `pg` y SQL muy estables; pgtyped parado y sin TypeScript 6 | Un solo mantenedor; rama 7 de nueve meses con tres menores |
| 8. Coste de cambiar (estimaciones) | Ahora: alrededor de un día + 1-2 de endurecimiento. Después: semanas hacia 2028 | Ahora: 1-2 días. Después: subida a 1.0 | Ahora: 1-2 días. Recurrente: DDL a mano, plugin, rango de Better Auth | Ahora: en torno a una semana | Ahora: 3-5 días más aprendizaje |

### 3.2 Puntuaciones de los tres jueces (sobre 10)

| Opción | Mantenimiento | Corrección de datos | Operación |
|---|---|---|---|
| Kysely 0.29.9 + migraciones SQL por propietario + ejecutor propio | **8** | **8** (con FK compuestas y RLS) | **8,5** |
| Drizzle 0.45.4 (constructor, empaquetado) + ejecutor propio | 7 | 6,5 (con RLS) | 6,5 |
| Prisma 7.10.1 con ejecutor propio | 5,5 | 5 | 5,5 |
| Híbrido: Prisma 7 para el CRUD + Kysely para libro y analítica | 5 | 6 | 5 |
| Híbrido: Kysely en ejecución + `.prisma` solo en desarrollo | 5,5 | — | — |
| SQL puro (`pg` + pgtyped) + RLS | 3,5 | 6 | 6 |
| MikroORM 7.2.13 | 4 | 5,5 (con `rls: true`) | 5 |
| Prisma 7.10.1 tal como está (CLI en la imagen) | 3,5 | — | 2,5 |

- **Ganador de los tres:** Kysely.
- **Segundo:** Drizzle para los tres. El juez de datos lo condiciona a «RLS obligatorio, no opcional»; sin RLS lo coloca por detrás del híbrido Prisma + Kysely. El juez de operación lo prefiere «cuando la 1.0 sea estable».
- El juez de mantenimiento: Drizzle «queda muy cerca: la diferencia depende de cuánto valore el mantenedor el esquema declarativo con diff frente a no tener una subida de versión mayor pendiente».

## 4. Las opciones, una a una

### 4.1 Prisma 7 con ejecutor de migraciones propio

- **Paquetes:** `prisma`, `@prisma/client` y `@prisma/adapter-pg` 7.10.1 exactas, `pg` 8.23.1. `prisma` pasa a `devDependencies`. Prisma 8 no se adopta (8.0.0-rc.41, publicada el día del estudio).
- **Ventajas:**
  - El peso se resuelve sin cambiar de ORM (probado por su abogado y por la medición neutral).
  - Coste de adopción casi nulo: el esqueleto, `tenantDb`, las pruebas e `image:check` ya existen.
  - El mantenedor lo conoce; esquema `.prisma` legible, `include` anidado, diff de esquema, `groupBy` tipado.
  - Adaptador oficial de Better Auth. Lo usan hoy Ghostfolio, Umami, Formbricks y Spliit.
  - Las migraciones son SQL plano y sobreviven a un cambio de ORM.
- **Desventajas:**
  - Rama terminal: parches 18 meses desde la 8.0. La 8 cambia la API de consultas, el esquema y las migraciones, y `$extends` «no se va a añadir». El adaptador de Better Auth no admite la 8.
  - Memoria: entre 35 y 100 MiB de sobrecoste según la medición; `01-stack.md` registra 134 MiB en reposo frente a un objetivo de 150, sin Better Auth ni pg-boss.
  - Aislamiento: fugas por `include` desde un modelo sin hogar y por `create` anidado; `$queryRaw` fuera.
  - El libro y la analítica irían por `$queryRaw`, sin tipos comprobados ni filtro.
  - CHECK no se puede declarar; los parciales solo con la vista previa `partialIndexes`. Dos fuentes de verdad.
  - Trampa de `latest`: `npx prisma generate` sin instalación local descargó la 8 y falló (reproducido).
  - `@db.Date` llega como `Date`; nada compartido con el móvil.
- **Migraciones por módulo:** un `.prisma` por propietario y una migración por propietario en una carpeta lineal única; el propietario es convención de nombre. `fogarr migrate` (55-150 líneas sobre `pg`) lee `prisma/migrations/*/migration.sql`, toma el bloqueo consultivo y compara sumas con `_prisma_migrations`.
- **Aislamiento:** se mantiene `tenantDb()` y se endurece: claves foráneas compuestas, prohibir por lint las escrituras anidadas con `ctx.db`, ayudante del núcleo para `$queryRaw`, RLS opcional.
- **Better Auth:** `prismaAdapter` sobre el cliente sin acotar del núcleo. No probado en ejecución.
- **Peso:** árbol de Prisma en unos 12-15 MB recortado; imagen estimada en 250-280 MB (no medida).
- **Coste ahora (estimación):** alrededor de un día para el ejecutor y la imagen; uno o dos días más de endurecimiento.
- **Coste después:** portar todas las consultas de modelo y `tenantDb` a Prisma 8 o a otra biblioteca hacia 2027-2028; «semanas de trabajo con agentes» con decenas de tablas. La guía oficial permite hacerlo ruta a ruta con ambas versiones sobre la misma base.
- **Ganaría si:** el horizonte real fuese de 12-18 meses; o pesa más la velocidad inmediata y se acepta por escrito la portabilidad; o Prisma publica la 8.0 con sucesor de `$extends`, migración mecánica y soporte en Better Auth; o una medición del servidor real muestra que cumple los 150 MiB.

### 4.2 Drizzle

- **Paquetes:** `drizzle-orm` 0.45.4 exacta (solo constructor de consultas, sin RQB), `drizzle-kit` 0.31.11 como `devDependency`, `pg` 8.23.1, `@better-auth/drizzle-adapter` 1.7.30. La 1.0 está en 1.0.0-rc.6.
- **Ventajas:**
  - CHECK, índices únicos parciales y políticas RLS se declaran en el esquema y salen en el SQL generado; regenerar dice «No schema changes».
  - Consultas del libro tipadas (CTE, ventanas, `FOR UPDATE`, bloqueo consultivo).
  - Sin motor, sin paso de generación; empaquetado arranca en 27-37 ms con 53-60 MB.
  - Fechas civiles como cadena con `mode: 'string'`.
  - Única opción con integración oficial con expo-sqlite.
  - Lo más cercano a lo que el mantenedor conoce (esquema declarativo con diff).
- **Desventajas:**
  - La 1.0 no es estable y no tiene fecha; entre rc.1 y rc.6 hay cambios incompatibles; el formato de la carpeta de migraciones cambia (se convierte con `drizzle-kit up`).
  - Sin empaquetar, la 0.45.4 cuesta 182-185 ms y 333-339 MB de RSS en Node 24; `apps/server/build.mjs` externaliza todo lo de terceros, así que exige una excepción.
  - No hay gancho de consultas: `db.select().from(expense)` sin `where` compila. Trampa de `$dynamic().where()` reproducida.
  - El `migrate()` de serie no sirve (sin bloqueo, salto silencioso).
  - Con Better Auth habría dos capas de acceso (Kysely viaja igualmente) y `auth migrate`/`getMigrations` no funcionan.
  - En la rc, `drizzle(pool)` sin tipos ignora el pool y se conecta a `127.0.0.1:5432`.
  - No se midió `tsc` con decenas de tablas.
- **Migraciones por módulo:** esquema TypeScript por propietario; `drizzle-kit generate --name <propietario>_<descripcion>`. Dos variantes probadas: carpeta única o configuración por módulo con carpeta y tabla propias. `fogarr migrate` propio (60-80 líneas) con bloqueo y registro por nombre.
- **Aislamiento:** fachada (`select`, `insert`, `update`, `delete`, `query(fn)`) que combina siempre el predicado de hogar con `and()`; el tipo `TenantTable` sustituye a `TENANT_MODELS`. Segunda barrera: `pgPolicy` y `set_config` por transacción.
- **Better Auth:** adaptador oficial; tablas declaradas en el esquema del núcleo. No montado en la prueba.
- **Peso:** 2,3 MB recortado o unos cientos de kB empaquetado; `drizzle-kit` (30-42 MB con dependencias) solo en desarrollo.
- **Coste ahora (estimación):** uno o dos días con agentes. Suma si se añade RLS (separar roles en Docker Compose).
- **Coste después:** subida de 0.45.4 a 1.0 («tres líneas» en la prueba; más con servicios escritos).
- **Ganaría si:** el mantenedor valora el esquema declarativo con diff por encima de evitar una subida de versión mayor; la 1.0 sale estable antes de empezar gastos; fallan las comprobaciones de Kysely; o el plugin de Kysely no escala al modelo completo. Para el juez de datos, siempre con RLS.

### 4.3 Kysely

- **Paquetes:** `kysely` 0.29.9 (MIT, sin dependencias, Node >= 22), `pg` 8.23.1, `kysely-codegen` 0.20.0 solo en desarrollo y CI. Variante híbrida con `prisma-kysely` 3.2.2: su abogado la degradó a «puente temporal».
- **Ventajas:**
  - Migraciones en SQL plano por módulo con CHECK, parciales, enum y disparador diferido de suma cero en el mismo fichero; las 6 migraciones actuales se reutilizan casi tal cual.
  - Consultas del libro tipadas y acotadas por hogar sin escotilla.
  - Plugin de aislamiento que cubre más que la extensión de Prisma; la lista de tablas de hogar se deduce de la base.
  - Better Auth lo trae como dependencia directa y adaptador nativo.
  - 4,3 MB, sin CLI, sin motor.
  - Sin rama terminal ni versión mayor rupturista pendiente; 239 incidencias abiertas frente a 2.784 de Prisma y 2.119 de Drizzle.
  - Destino documentado de Immich; lo añaden Cal.com, Documenso y Langfuse junto a Prisma.
- **Desventajas:**
  - Sin esquema declarativo ni diff: cada ALTER a mano; la verdad es la base migrada.
  - Sin relaciones: CRUD anidado más verboso.
  - Los tipos de agregados son afirmaciones (`sum<number>` devolvió `'6000'`).
  - El plugin es código de seguridad propio sobre un AST interno de una biblioteca 0.x; huecos: fragmentos `sql`, `withoutPlugins()` en `Transaction`, `set householdId` en UPDATE frenado solo por el tipo.
  - `kysely-codegen` sin publicar desde el 2026-02-16, de una sola persona.
  - Rango de versión atado al de Better Auth (`^0.28.17 || ^0.29.0`).
  - No aporta nada en el móvil. El mantenedor no lo conoce. Sin herramienta visual.
  - `pnpm build` «sin base de datos» obliga a versionar `db.d.ts`.
- **Migraciones por módulo:** `migrations/<propietario>/` con ficheros `.sql`. Tras las réplicas, su abogado propone un ejecutor propio (registro por propietario, nombre y suma, bloqueo consultivo) en lugar del Migrator de Kysely. El abogado de SQL puro, en su posición final, seguía proponiendo el Migrator con `allowUnorderedMigrations`.
- **Aislamiento:** `tenantDb(root, householdId, …)` devuelve `root.withPlugin(...)`; el tipo `TenantDb` hace `householdId` no escribible y oculta `withoutPlugins`. Tras las réplicas: el plugin queda como primera línea y la barrera real serían RLS y claves foráneas compuestas.
- **Better Auth:** mismo `pg.Pool`, adaptador integrado; `generate` emite SQL que entra como migración del núcleo. No ejecutado.
- **Peso:** 4,3 MB; imagen estimada en 250-265 MB (no medida).
- **Coste ahora (estimación):** 1-2 días con agentes.
- **Coste recurrente:** DDL a mano, mantener el plugin ante cada 0.N, vigilar el rango de Better Auth.
- **Dejaría de ganar si:** Better Auth no funciona limpio sobre el esquema `core_*`; el plugin resulta frágil con el esquema real o hay que desactivarlo con frecuencia; la 0.30 rompe el AST o Better Auth tarda en admitirla; o `kysely-codegen` deja de funcionar sin sustituto.

### 4.4 SQL puro (`pg` + pgtyped + RLS)

- **Paquetes:** `pg` 8.23.1, `@pgtyped/cli` 2.4.3, `@pgtyped/runtime` 2.4.2; ejecutor propio (alternativa: dbmate 2.38.2).
- **Ventajas:** el SQL es la fuente de verdad; RLS como barrera que cubre incluso la consulta que olvida el filtro; única opción que valida el SQL del libro contra la base real; 5,8 MB; `pg` y SQL como lo más estable; mismo patrón que la capa del móvil.
- **Desventajas:** pgtyped sin publicar desde marzo de 2025 y con `peer typescript "3.1 - 5"`; consultas dinámicas con `COALESCE` o concatenación; nulabilidad por convención (`AS "col!"`); más código repetitivo; sin diff; «sin constructor» no se cumple porque Better Auth instala Kysely; ejecutor propio como código crítico.
- **Migraciones por módulo:** `migrations/<ownerId>/NNNN_<descripcion>.sql`, registro `(owner, name, checksum)` en `core_schema_migration`. Falta un marcador para sentencias no transaccionales.
- **Aislamiento:** `withHousehold(householdId, fn)` abre transacción con rol `fogarr_app` y `set_config`; un test sobre `pg_policies` sustituye a `TENANT_MODELS`.
- **Better Auth:** adaptador Kysely integrado sobre un `Pool`. No ejecutado.
- **Coste ahora (estimación):** en torno a una semana con agentes.
- **Ganaría si:** fogarr fuese casi solo libro contable y analítica, o si pgtyped tuviera mantenimiento activo.
- **Estado:** su abogado la retiró como recomendación completa. Sus dos piezas (migraciones SQL con ejecutor propio y RLS) se conservan en las demás propuestas.

### 4.5 ORM clásico: MikroORM 7

- **Paquetes:** `@mikro-orm/core`, `@mikro-orm/postgresql` y `@mikro-orm/migrations` 7.2.13 (arrastran `pg` 8.23.1 y `kysely` 0.29.9); `@mikro-orm/cli` solo en desarrollo. Entidades con `defineEntity`. TypeORM 1.1.4 se descartó por `reflect-metadata` y peso.
- **Ventajas:** CHECK y parciales en la entidad; filtro global que falla en cerrado; genera las políticas RLS desde el filtro (`rls: true`); `em.getKysely()`; `migrationsList` sin CLI y compatible con esbuild; modelo cercano a Eloquent/Doctrine.
- **Desventajas:** unidad de trabajo y mapa de identidad que las convenciones de fogarr no aprovechan (y trampas para agentes: flush implícito, fork por petición); sin RLS el filtro no cubre `getKysely()`, `createQueryBuilder` ni `filters: false`; `insertMany` se salta el suscriptor; sin adaptador oficial de Better Auth; nada compartido con el móvil; un solo mantenedor; tipos pesados; diff global único.
- **Coste ahora (estimación):** 3-5 días más aprendizaje.
- **Ganaría si:** se quiere expresamente un modelo de entidades con conjuntos de cambios y RLS generado.
- **Estado:** su abogado la considera «dominada por Kysely en este proyecto».

### 4.6 Híbridos

- **Prisma 7 para el CRUD + Kysely para libro y analítica** (como Cal.com, Documenso y Langfuse): arregla las agregaciones; deja dos API de consulta, dos mecanismos de aislamiento y la caducidad de la rama 7. Los jueces lo ven como puente en un proyecto ya escrito, no en un esqueleto.
- **Kysely en ejecución + `.prisma` solo en desarrollo:** conserva el esquema declarativo, pero hereda en desarrollo la rama 7 terminal y la trampa de `npx prisma`. El juez de datos recomienda no adoptarlo.

## 5. Cambios de opinión, concesiones y desacuerdos abiertos

### 5.1 Cambios de opinión

| Abogado | ¿Mantiene su opción? | Orden final |
|---|---|---|
| Prisma | No | 1. Kysely · 2. Drizzle · 3. Prisma 7 con ejecutor propio («la peor de las tres a cinco años») |
| Drizzle | No | 1. Kysely · 2. Drizzle («muy cerca») · 3. Prisma 7 solo como puente consciente |
| Kysely | Sí | Kysely, «con menos margen del que defendí y con la propuesta corregida» |
| SQL puro | No | Kysely con migraciones SQL y RLS como barrera principal |
| ORM clásico | No | Kysely; MikroORM «dominada» |

### 5.2 Concesiones principales

- **Prisma:** la rama 7 es terminal; el aislamiento con `$extends` queda «reducido al CRUD plano»; su crítica al filtro por hogar de Kysely y Drizzle «era una suposición y resultó errónea en lo esencial»; «mantener Prisma no cuesta nada hoy» es «cierto pero engañoso».
- **Drizzle:** la 1.0 no es estable; sin RLS queda por detrás de Kysely en las consultas del libro; sus cifras de arranque solo valen empaquetado; los 9,8 MB de `drizzle-kit` eran solo el paquete; su crítica de «migrador atado a un formato interno» es débil; la ventaja en el móvil es modesta.
- **Kysely:** no hay esquema declarativo; la generación de tipos es el eslabón débil; el plugin sin RLS «no es hermético»; el peso «deja de ser argumento»; su «+14 MiB» era optimista (unos 35-45 MB de ventaja en el banco neutral); conviene un ejecutor propio y no el Migrator.
- **SQL puro:** la crítica a pgtyped «es correcta y es decisiva»; su afirmación de «deriva segura» contra Prisma era exagerada; «Drizzle 1.0 sigue en beta» era inexacto.
- **ORM clásico:** la unidad de trabajo no aporta casi nada a fogarr; sin RLS el filtro deja fuera lo delicado; sus cifras no son comparables con las neutrales.

### 5.3 Desacuerdos que siguen abiertos

- **¿Son simétricos los riesgos de versión?** Prisma sostiene que el de Drizzle es «simétrico, no menor». Drizzle y Kysely sostienen que no: de 0.45 a 1.0 se conservan el esquema y el constructor; de Kysely 0.29 a 0.30 los cambios son incrementales; de Prisma 7 a 8 cambia todo y hay fecha de fin.
- **Memoria de Prisma.** 152-165 MiB (su abogado, 33 modelos) frente a 88 MB (medición neutral, 4 tablas). El abogado de Prisma dice que «no descalifica»; el de Drizzle, que es «la cifra que no admite arreglo» y que «la memoria no cumple el objetivo».
- **RLS: ¿barrera principal o segunda?** SQL puro y el juez de datos la quieren como barrera principal (para Drizzle, obligatoria). Kysely la acepta como barrera real pero contradice el «RLS no se usa en v1» de `03-tenancy-y-seguridad.md`. El juez de operación la dejaría como endurecimiento opcional si complica la instalación de terceros. Nadie probó su coste operativo.
- **Migrator de Kysely o ejecutor propio.** El abogado de Kysely y los tres jueces: ejecutor propio. El abogado de SQL puro: Migrator con `allowUnorderedMigrations`.
- **Compatibilidad con `_prisma_migrations`.** Solo el abogado de Prisma la probó; la medición neutral usó tabla propia y no lo verificó. El juez de operación la considera verosímil pero de una sola fuente.
- **¿Es el esquema `.prisma` con SQL manual un problema?** Prisma: el diff no detecta deriva. Los demás: sigue habiendo dos fuentes de verdad.
- **Ergonomía de CRUD.** Prisma mantiene que «ningún rival iguala `include` anidado, el diff de esquema y una fuente declarativa única». Kysely responde con líneas comparables en la medición neutral y con que lo delicado es el libro.
- **Cuánto pesa el desconocimiento de la herramienta.** Todos lo reconocen como coste real para un mantenedor en solitario; nadie lo cuantificó.

## 6. Afirmaciones falsas, dudosas o no verificadas

### 6.1 Falsas

- «Drizzle y Kysely no dan un cliente acotado equivalente a `$extends`; el filtro hay que escribirlo en cada consulta» (Prisma). Falsa para Kysely; cierta a medias para Drizzle. Retirada por su autor.
- «Aislamiento por hogar centralizado: la extensión filtra en un solo sitio» (Prisma). Falsa en su premisa según dos jueces, por lectura de `apps/server/src/core/db/tenant.ts`: `scopeArgs` devuelve los argumentos sin tocar si el modelo raíz no es de hogar y solo reescribe `where` y `data` de primer nivel.
- «Drizzle 1.0 sigue en beta» (SQL puro). Está en rc desde el 2026-04-30 (rc.6 el 2026-11-20). Sigue sin ser estable.
- «Sus migraciones generadas no modelan índices parciales con naturalidad» (Kysely, sobre los ORM clásicos). Falsa para MikroORM 7 según su prototipo.
- «Los errores de tipo aparecen en ejecución» (Prisma, sobre SQL puro). Falsa para la opción con pgtyped tal como se propuso.

### 6.2 Exageradas o engañosas

- «El SQL manual al final provoca deriva segura» (Drizzle, Kysely, SQL puro). `prisma migrate diff --exit-code` no detecta diferencias. Lo cierto son las dos fuentes de verdad.
- El peso como argumento contra Prisma como ORM (varios). Es de la CLI.
- «Carga en 3 ms y 60 MB de RSS» (Drizzle). Solo empaquetado.
- «Cambiar a Drizzle es cambiar una versión preliminar por otra» (Prisma). Exagerada según Drizzle.
- «Un migrador propio atado al formato interno de `_prisma_migrations`» (Drizzle, Kysely, SQL puro). Exagerada según Prisma; la atadura es opcional.
- «Kysely deja el criterio 2 sin resolver» (Drizzle). Falta comodidad de autoría, no capacidad.
- «El Migrator de Kysely evita el ejecutor propio» (SQL puro). Contradicha por el propio abogado de Kysely.
- «34 millones de descargas semanales, más que `@prisma/client`» como señal de salud (Kysely). El juez de operación la considera sesgada por arrastre transitivo.

### 6.3 Dudosas

- El sobrecoste de memoria de Prisma 7 («unos 100 MiB»): entre 35 y 100 MiB; sin resolver.
- «+14 MiB de RSS» (Kysely) como ventaja: en el banco neutral es de unos 17-35 MB en Linux.
- Que el plugin de Kysely «falla cerrado»: solo ante SQL crudo como raíz.
- «Misma herramienta en servidor y móvil» (Drizzle): se comparten API y `drizzle-kit`, no las tablas; no ejecutado en un dispositivo.
- «Tipos inferidos en las agregaciones» (Drizzle y Kysely): cierta para columnas y forma de la fila, no para los valores.
- Que el `migrate()` de Drizzle o el Migrator de Kysely sirvan tal cual para migrar al arrancar en instalaciones de terceros con migraciones por módulo.
- «Habrá que portar hacia mediados de 2028»: la 8.0 no ha salido y el plazo anunciado en septiembre («four to eight weeks») venció; la fecha es desconocida. El blog de septiembre cifraba el soporte de la 7 en 12 meses; la documentación, en 18.
- El estado de pgtyped: el informe neutral dice que «el repositorio tiene actividad»; el abogado de SQL puro, que el último commit de la rama principal es de agosto de 2025 y solo de dependencias.

### 6.4 No verificadas por nadie

- Las cifras de imagen final (250-280 MB) y todas las estimaciones de coste («un día», «1-2 días», «3-5 días», «una semana», «semanas»).
- Better Auth en ejecución con cualquier adaptador; Better Auth y pg-boss sobre el mismo `Pool`, y bajo RLS con roles separados.
- El coste de la transacción con `set_config` por petición en una Raspberry Pi o un NAS.
- El plugin de Kysely y `tsc` (en cualquier opción) con decenas de tablas.
- Un dialecto de Kysely para expo-sqlite 58; el importador de killbill con `MysqlDialect`.
- La reversibilidad de las migraciones: todas las propuestas son solo hacia delante con volcado previo, y la restauración no se probó.
- Hueco señalado solo por el juez de datos, por lectura y sin ejecutar: `scopeArgs` no reescribe el `data` de `update`/`updateMany`, de modo que un `householdId` en `data` movería la fila a otro hogar.
- Los cambios incompatibles entre MikroORM 7.0 y 7.2; las capacidades de TypeORM 1.x.
- Los motivos de Cal.com, Documenso y Langfuse para añadir Kysely («presumiblemente consultas complejas»).

### 6.5 Verificadas el día del estudio por más de una parte

- `prisma` `latest` = 8.0.0-rc.41 y 7.10.1 bajo `prev`; `@prisma/client` `latest` = 7.10.1.
- `drizzle-orm` `latest` = 0.45.4, `rc` = 1.0.0-rc.6. `kysely` `latest` = 0.29.9, `next` = 0.30.0-beta.3.
- `kysely-codegen` 0.20.0 sin cambios desde el 2026-02-16. `@pgtyped/cli` 2.4.3 del 2025-03-15.
- `better-auth` 1.7.30 depende de `kysely ^0.28.17 || ^0.29.0`; admite `prisma ^5 || ^6 || ^7` y `drizzle-orm ^0.45.2 || >=1.0.0-rc.1 <2.0.0`.
- `apps/server/build.mjs` externaliza todo lo de terceros. `03-tenancy-y-seguridad.md` descarta RLS en v1.

## 7. Caminos posibles

Todos los esfuerzos son **estimaciones** de los abogados o de los jueces; nadie midió el trabajo.

### Camino A — Mantener Prisma 7 y arreglar lo arreglable

1. Escribir `fogarr migrate` en `apps/server/scripts/cli.ts` con pruebas de integración (base vacía, base ya migrada por la CLI, migración fallida, suma alterada).
2. Mover `prisma` a `devDependencies`; ajustar `docker/entrypoint.sh`, `docker/prune-node-modules.sh`, `scripts/check-image.mjs` y `fogarr pre-migrate`/`post-migrate`.
3. Endurecer: claves foráneas compuestas `(householdId, id)`, ayudante para SQL crudo, reglas de lint contra escrituras anidadas; según el juez de datos, además RLS, cerrar el `data` de `update` en `scopeArgs` y escribir el libro con Kysely en vez de `$queryRaw`.
4. Confinar Prisma a los repositorios de cada módulo y dejar por escrito la portabilidad de 2027-2028.
5. Actualizar `01-stack.md` (apartado 6) y cerrar AR-4 en `docs/spec/99-preguntas-abiertas.md`.

- **Esfuerzo (estimación):** alrededor de un día (pasos 1, 2 y 5) más uno o dos días (paso 3).
- **Coste diferido (estimación):** semanas de trabajo con agentes para portar consultas y `tenantDb` cuando corra el plazo de 18 meses.

### Camino B — Cambiar ahora a Kysely

1. `fogarr migrate` propio sobre `pg`: bloqueo consultivo, registro por (propietario, nombre, sha256), una transacción por migración, aborto si cambia una migración publicada, marcador para sentencias no transaccionales.
2. Mover las 6 migraciones a carpetas por propietario, con los CHECK y parciales junto a su tabla; claves foráneas compuestas desde la primera migración. Borrar los 7 `.prisma` y `prisma.config.ts`.
3. Kysely 0.29.9 exacta; Renovate no la sube a 0.30 hasta que Better Auth la admita.
4. `db.d.ts` versionado, generado con `kysely-codegen --date-parser string` y verificado en CI con `--verify`; dejar escrita la salida a interfaces a mano.
5. `ctx.db` como `TenantDb` estrecho sobre el plugin, con `transaction()` envuelta, rechazo en ejecución de `set householdId` y lint contra fragmentos `sql` que nombren tablas. Traducir `tenant.test.ts` y `tenant.int.test.ts`.
6. Reescribir los cinco repositorios y la paginación por cursor.
7. Una prueba de integración por consulta de agregación, con `bigint` y analizadores de `int8`/`numeric`.
8. Dos comprobaciones previas: Better Auth con su adaptador Kysely sobre el mismo `Pool` y las tablas `core_*` como migración SQL; el plugin contra el esquema real del núcleo.
9. Ejecutar `pnpm image:check` y medir el RSS en reposo tras el cambio.
10. Decidir RLS en un registro aparte antes de la primera versión publicada (el juez de datos: escribir las políticas ya, aunque el rol separado se active después).
11. Documentación en el mismo cambio: `01-stack.md`, `03-tenancy-y-seguridad.md`, `04-convenciones.md`, `AGENTS.md`, catálogo de pnpm, `renovate.json` y una decisión nueva. El móvil se queda como está.

- **Esfuerzo (estimación):** 1-2 días con agentes (abogado de Kysely) más medio día por cada comprobación del paso 8 (juez de mantenimiento). RLS con roles separados no está estimado.

### Camino C — Cambiar a Drizzle

1. Reescribir los 7 `.prisma` (1.260 líneas) como esquemas TypeScript con `check()`, `uniqueIndex().where()` y, si se adopta, `pgPolicy`; regenerar las migraciones iniciales.
2. `fogarr migrate` propio (60-80 líneas) con bloqueo y registro por nombre; no usar `migrate()`.
3. Fachada de hogar que combine el predicado con `and()`; RLS o claves foráneas compuestas como segunda barrera (obligatoria la primera según el juez de datos).
4. Excepción en `build.mjs` para empaquetar `drizzle-orm`.
5. `@better-auth/drizzle-adapter`; Docker, catálogo, Renovate, reglas de dependency-cruiser y documentación.

- **Variante C1 — 0.45.4 ahora:** 1-2 días (estimación del abogado), más la subida posterior a 1.0 (conversión de carpeta con `drizzle-kit up`, firma de `drizzle()`, tipos de la fachada; sin estimar con servicios escritos).
- **Variante C2 — esperar a la 1.0 estable:** sin fecha. Mientras tanto se puede seguir el camino D; lo que los jueces desaconsejan es escribir gastos contra Prisma 7 durante la espera.

### Camino D — Solo las piezas independientes del ORM y aplazar el resto

1. `fogarr migrate` propio y CLI de Prisma fuera de la imagen.
2. Migraciones como SQL plano por propietario; claves foráneas compuestas.
3. Decisión sobre RLS (y, si procede, políticas escritas desde ya).
4. Hacer las comprobaciones pendientes (Better Auth, plugin contra el esquema real, imagen, memoria) y decidir el ORM con esos datos.

- **Esfuerzo (estimación):** alrededor de un día para el paso 1, uno o dos días para el paso 2; el resto sin estimar.
- **Advertencia de los jueces:** el coste de cambiar crece con cada servicio escrito contra Prisma 7.

### Camino E — Híbrido Prisma 7 + Kysely para el libro

1. Camino A completo.
2. Libro contable y analítica con el Kysely que trae Better Auth, con su plugin de hogar.

- **Esfuerzo:** sin estimar. Los jueces lo puntúan entre 5 y 6 y lo consideran puente, no destino: dos API, dos mecanismos de aislamiento, misma caducidad.

SQL puro con pgtyped y MikroORM no se presentan como caminos: sus propios abogados los retiraron.

## 8. Preguntas para el mantenedor

1. **Horizonte.** ¿El proyecto se planifica a cinco años o a 12-18 meses? Con el segundo, los jueces reconocen que Prisma 7 con ejecutor propio gana peso.
2. **Esquema declarativo o SQL como idioma.** ¿Cuánto valoras un esquema único con migraciones por diferencia (Prisma, Drizzle) frente a escribir, o hacer escribir a un agente, el DDL a mano (Kysely)? Es la preferencia que separa a Kysely de Drizzle.
3. **Subida de versión mayor.** ¿Aceptas entrar en Drizzle 0.45.4 sabiendo que habrá una subida a 1.0 sin fecha, o prefieres esperar a la 1.0 estable? ¿Aceptas, con Kysely, una 0.N incompatible cada 12-16 meses y un rango atado al de Better Auth?
4. **RLS.** ¿Estás dispuesto a revisar el «RLS no se usa en v1» y a pedir a las instalaciones de terceros un segundo rol de base de datos en el Compose? ¿Como barrera principal, como segunda, o solo con las políticas escritas y sin exigirlas?
5. **Memoria.** ¿Cuánto de firme es el objetivo de 150 MiB en reposo y cuál es el hardware de referencia (Raspberry Pi, NAS)? ¿Quieres medir el servidor real con Prisma antes de decidir?
6. **Comprobaciones previas.** ¿Quieres que se hagan antes de decidir las pruebas que nadie hizo: Better Auth sobre el mismo `Pool`, el plugin de hogar contra el esquema real, `pnpm image:check` y el RSS tras el cambio?
7. **Familiaridad.** ¿Cuánto pesa para ti revisar código de una herramienta que no dominas (Kysely, Drizzle) frente a una rama de Prisma con fecha de fin?
8. **Móvil.** ¿Te importa compartir herramienta y API con la réplica de expo-sqlite (solo Drizzle), sabiendo que las tablas no se comparten y la ganancia es modesta?
9. **Regla de build.** Si eliges Drizzle 0.45.4, ¿aceptas una excepción a la regla de externalizar terceros en `build.mjs`?
10. **Orden.** ¿El commit del esqueleto se hace antes o después del cambio? ¿Y cuándo piensas empezar el módulo de gastos, que es el punto a partir del cual cambiar deja de ser barato?
11. **Prisma como puente.** Si mantienes Prisma 7, ¿aceptas dejar por escrito la portabilidad de 2027-2028 y escribir el libro con Kysely en lugar de `$queryRaw`?

## 9. Fuentes

Consultadas el 2026-12-08.

- **npm y GitHub:** `npm view` (dist-tags, fechas, dependencias y `peerDependencies`) de `prisma`, `@prisma/client`, `@prisma/prisma7`, `drizzle-orm`, `drizzle-kit`, `kysely`, `kysely-codegen`, `kysely-expo`, `kysely-ctl`, `prisma-kysely`, `better-auth`, `@better-auth/drizzle-adapter`, `pg`, `pg-boss`, `@pgtyped/cli`, `@pgtyped/runtime`, `dbmate`, `graphile-migrate`, `node-pg-migrate`, `@mikro-orm/*`, `better-auth-mikro-orm`, `typeorm`; descargas semanales en `api.npmjs.org` (1 a 7 de diciembre de 2026); API de GitHub de `kysely-org/kysely`, `RobinBlomberg/kysely-codegen`, `adelsz/pgtyped`, `sqlc-dev/sqlc-gen-typescript`, `amacneil/dbmate`, `ts-safeql/safeql` y `mikro-orm/mikro-orm`; `package.json` de los proyectos comparables en `raw.githubusercontent.com`.
- **Prisma:** [estado de versiones](https://prisma.io/docs/orm/release-status?view=full), [¿está lista la 8?](https://www.prisma.io/blog/is-prisma-8-ready-for-long-lived-production-apps), [anuncio de la reescritura](https://prisma.io/blog/the-next-evolution-of-prisma-orm), [venir de Prisma 7](https://www.prisma.io/docs/orm/coming-from-prisma-orm-7), [aplicar una migración](https://www.prisma.io/docs/orm/migrations/applying-a-migration), [PostgreSQL avanzado](https://www.prisma.io/docs/orm/contract-authoring/advanced-postgresql), [changelog del 2-ago-2026](https://www.prisma.io/changelog/2026-08-02), changelog del 11-feb-2026 (índices parciales en 7.4), [incidencia #12735](https://github.com/prisma/prisma/issues/12735).
- **Drizzle:** [versiones](https://github.com/drizzle-team/drizzle-orm/releases), [actualización a v1](https://orm.drizzle.team/docs/upgrade-v1), [RLS](https://orm.drizzle.team/docs/rls), [índices y restricciones](https://orm.drizzle.team/docs/indexes-constraints), [Expo SQLite](https://orm.drizzle.team/docs/connect-expo-sqlite), [migraciones](https://orm.drizzle.team/docs/migrations).
- **Kysely:** [migraciones](https://kysely.dev/docs/migrations); notas de versión de v0.30.0-beta.0 y beta.3.
- **MikroORM:** [versión 7](https://mikro-orm.io/blog/mikro-orm-7-released). **TypeORM:** [versión 1.0](https://typeorm.io/blog/typeorm-1-0).
- **Better Auth:** [base de datos](https://www.better-auth.com/docs/concepts/database), [PostgreSQL](https://www.better-auth.com/docs/adapters/postgresql), [Prisma](https://www.better-auth.com/docs/adapters/prisma); incidencia #9636.
- **Immich:** [PR #12857](https://github.com/immich-app/immich/pull/12857), [reseña de la 1.132](https://linuxiac.com/immich-1-132-brings-smoother-syncing-mobile-ui-enhancements/).
- **Atlas:** [funciones por edición](https://atlasgo.io/features).
- **Repositorio (solo lectura):** `apps/server/src/core/db/tenant.ts`, `apps/server/prisma/schema/`, `apps/server/prisma/migrations/20261207000001_expenses_init/migration.sql`, `apps/server/build.mjs`, `docker/entrypoint.sh`, `docker/prune-node-modules.sh`, `docs/arquitectura/01-stack.md` (apartados 2.1 y 6), `03-tenancy-y-seguridad.md` (apartado 4), `04-convenciones.md` (apartado 5), `apps/mobile/src/core/db/`.
- **Prototipos y mediciones:** cinco prototipos de los abogados, la medición neutral y una comprobación del juez de datos, todos contra PostgreSQL 18 en Docker salvo donde se indica, en directorios temporales fuera del repositorio que no se conservan.
