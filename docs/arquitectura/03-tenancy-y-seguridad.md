# 03 · Tenancy y seguridad

> Prescriptivo (revisión 3: servidor Hono + web Vite + aplicación Expo). Define el modelo de hogar, cómo absorbe los «espacios» de killbill, roles, aislamiento, autenticación de la web (una SPA) y de la aplicación móvil, secretos, subida de archivos y los requisitos de un proyecto open source auto-alojado. El servidor es `apps/server` (Hono sobre Node) y la web, `apps/web` (React + Vite); los flujos de la aplicación se detallan en `05-clientes-y-api.md`.

## 1. Modelo: instancia → usuarios → hogares → miembros

```
Instancia (una instalación de fogarr)
 ├── User            identidad para iniciar sesión (global en la instancia)
 └── Household       INQUILINO: todo dato de negocio pertenece a un hogar
      ├── Member     pertenencia de una persona al hogar (con o sin cuenta)
      └── módulos activos + datos de cada módulo
```

- Una instancia aloja **varios hogares**. Un usuario puede pertenecer a varios (su casa, la de sus padres, un viaje).
- **`householdId` es la frontera de aislamiento.** No existe ningún dato de negocio sin hogar.
- Los módulos referencian **`memberId`**, nunca `userId`. Así un mismo usuario tiene saldos, asignaciones y permisos independientes por hogar, y se pueden tener **miembros sin cuenta** (niños, una persona mayor, un invitado) que participan en repartos y asignaciones sin iniciar sesión.

### Tablas

> **Notación.** Los bloques `prisma` de este documento (aquí y en el apartado 5.2) se conservan solo como notación compacta para describir tablas, columnas y relaciones; el proyecto ya no usa Prisma (`docs/decisiones/0005-capa-de-datos-kysely.md`). La fuente de verdad es el SQL de `apps/server/migrations/core/`. Equivalencias: `@@map("x")` es el nombre real de la tabla o del tipo; `@default(cuid())` significa que el servidor genera el `id` con `createId()` (la base de datos no pone valor por defecto); `@updatedAt` es una columna con `DEFAULT CURRENT_TIMESTAMP` que cada actualización fija de forma explícita; y toda relación entre dos tablas de hogar es una clave foránea **compuesta** `("householdId", <id>)` → `("householdId", "id")` (apartado 4).

```prisma
enum HouseholdType   { PERSONAL HOME GROUP EPHEMERAL  @@map("core_household_type") }
enum HouseholdStatus { ACTIVE SETTLING ARCHIVED       @@map("core_household_status") }
enum MemberRole      { OWNER ADMIN MEMBER LIMITED GUEST @@map("core_member_role") }
enum MemberStatus    { ACTIVE LEFT REMOVED            @@map("core_member_status") }

model Household {
  id            String          @id @default(cuid())
  name          String
  type          HouseholdType
  status        HouseholdStatus @default(ACTIVE)
  timezone      String          // IANA, p. ej. "Europe/Madrid"
  currency      String          @default("EUR")   // ISO 4217
  locale        String          @default("es")
  expiresAt     DateTime?       @db.Timestamptz(3) // solo EPHEMERAL
  archivedAt    DateTime?       @db.Timestamptz(3)
  lastArchivedAt DateTime?      @db.Timestamptz(3) // la última pausa por archivado: las dos o ninguna
  lastReopenedAt DateTime?      @db.Timestamptz(3)
  syncRevision  Int             @default(0)        // revisión de sincronización (05-clientes-y-api.md, apartado 6.3)
  syncFloorRevision Int         @default(0)        // hasta dónde el registro de cambios ya no está completo
  createdByUserId String?
  createdAt     DateTime        @default(now()) @db.Timestamptz(3)
  updatedAt     DateTime        @updatedAt @db.Timestamptz(3)
  @@index([status, expiresAt])
  @@map("core_household")
}

model Member {
  id           String       @id @default(cuid())
  householdId  String
  userId       String?      // NULL = miembro sin cuenta
  displayName  String
  avatar       String?      // emoji o id de adjunto
  color        String?
  role         MemberRole   @default(MEMBER)
  status       MemberStatus @default(ACTIVE)
  joinedAt     DateTime     @default(now()) @db.Timestamptz(3)
  leftAt       DateTime?    @db.Timestamptz(3)
  guestTokenHash String?    @unique   // enlace personal de recuperación del invitado
  syncFloorRevision Int     @default(0) // revisión del hogar al entrar o volver (RF-NUC-161)
  createdAt    DateTime     @default(now()) @db.Timestamptz(3)
  updatedAt    DateTime     @updatedAt @db.Timestamptz(3)
  @@unique([householdId, userId])     // NULL múltiples permitidos
  @@index([householdId, status])
  @@index([userId])
  @@map("core_member")
}
```

`User` (`core_user`): `id`, `name`, `email` (único, anulable para invitados), `emailVerified`, `image`, `isInstanceAdmin`, `isGuest`, `upgradedAt`, `locale`, `createdAt`, `updatedAt`, más las tablas que gestiona Better Auth (`core_session`, `core_account` con el hash de contraseña, `core_verification`), la de claves de API (`core_api_key`, propia; apartado 5.1) y las de dispositivos móviles (`core_device`, `core_device_pairing`; apartado 5.2).

Invitaciones (`core_household_invite`): mismo diseño que `GroupInvite` de killbill: `tokenHash` (sha256, único) + `tokenPrefix`, `kind` (`MEMBER` | `GUEST`), `role` a conceder, `claimMemberId` opcional (para vincular la cuenta a un miembro sin cuenta ya existente), `maxUses`, `usedCount`, `expiresAt` obligatorio, `revokedAt`, `createdByMemberId`. El token en claro se muestra una sola vez. El canje es transaccional con `updateMany` condicional. **Nunca hay unión silenciosa**: `/i/{token}` es la pantalla de consentimiento explícito (una página pública de la SPA que consulta la invitación por la API). Las invitaciones se aceptan en la web; la aplicación abre el enlace en el navegador del sistema.

## 2. Relación con los «espacios» de killbill

En killbill un `Couple` hace de espacio con cuatro modos. En fogarr **cada espacio es un hogar** con un `type`, y la activación de módulos por hogar hace el resto: un viaje con amigos sería un hogar `EPHEMERAL` con solo Gastos y Listas.

> **Hogares efímeros e invitados: aplazados sin fecha** (decisión del usuario en `docs/decisiones/0008-decisiones-de-alcance.md`, punto 4). Quedan fuera del MVP y de v1. El tipo `EPHEMERAL`, el rol `GUEST`, las columnas `expiresAt`, `isGuest` y `guestTokenHash`, la clase de invitación `GUEST` y la variable `FOGARR_EPHEMERAL_ENABLED` siguen en el modelo como **reservados**: nada los crea ni los usa, la variable no tiene efecto y `meta.features.ephemeral` vale `false`. Lo que este documento dice de ellos (tablas de este apartado y del 3, apartados 5.1, 5.2, 6 y 7) describe el diseño previsto para cuando se retomen. Los espacios efímeros que existan en killbill se migran como hogares `GROUP` archivados, y sus invitados, como miembros `LIMITED` (`docs/spec/07-migracion-desde-killbill.md`, apartado 4.1).

| killbill (`SpaceType`) | fogarr (`HouseholdType`) | Cambios |
|---|---|---|
| `INDIVIDUAL` (virtual: sin fila; gastos `PERSONAL` con `ownerId` y `coupleId NULL`) | `PERSONAL` | **Deja de ser virtual.** Cada usuario tiene un hogar personal real, de un solo miembro, creado al registrarse. Desaparecen todas las parejas de columnas anulables «de grupo XOR personal» (`groupId`/`ownerId` en categorías, etiquetas, presupuestos, listas): todo lleva `householdId NOT NULL` |
| `COUPLE` (tope 2) | `HOME` | El hogar familiar. Sin tope de 2: sirve para parejas y para familias. Todos los módulos disponibles |
| `GROUP` (tope 20) | `GROUP` | Grupo de gastos compartidos sin vida doméstica común (compañeros de piso, amigos). Gastos y Listas; Mascotas se puede activar |
| `EPHEMERAL` (tope 20, `expiresAt`, invitados) | `GROUP`, archivado (el tipo `EPHEMERAL` está aplazado) | Diseño previsto para cuando se retome: igual que en killbill, único tipo que admite invitados sin cuenta de acceso, detrás de `FOGARR_EPHEMERAL_ENABLED` |

Política por tipo (fuente única: `packages/core/src/kernel/household-policy.ts`, funciones puras portadas de `space-policy.ts`; las usan el servidor para decidir y los clientes para ocultar opciones):

| | `PERSONAL` | `HOME` | `GROUP` | `EPHEMERAL` |
|---|---|---|---|---|
| Tope de miembros activos | 1 | `FOGARR_MAX_MEMBERS` (por defecto 20) | ídem | ídem |
| Módulos permitidos | expenses, lists, pets | todos | expenses, lists, pets | expenses, lists |
| Módulos activos por defecto | expenses, lists | todos | expenses, lists | expenses |
| Invitaciones | no | sí | sí | sí (solo enlaces) |
| Invitados (`GUEST`) | no | no | no | sí |
| Miembros sin cuenta | no | sí | sí | sí |
| Presupuestos y recurrentes | sí | sí | sí | no |
| Se puede borrar | no (se borra con la cuenta) | sí (OWNER) | sí | sí |
| Cambio de tipo permitido | — | — | `GROUP → HOME` | — |

Permitido no es activo: Mascotas nace desactivado en `PERSONAL` y `GROUP` (RF-NUC-60; confirmado el 2026-12-20). El código aún no lo permite ahí: se cambia al construir el módulo. Vehículos y Mantenimiento, solo en `HOME`.

Ciclo de vida (igual que killbill): `ACTIVE → SETTLING → ARCHIVED`, reabrible. `SETTLING` bloquea gastos nuevos pero permite liquidar; `ARCHIVED` es de solo lectura para **todos** los módulos. `PERSONAL` siempre está `ACTIVE`.

Consecuencias que deben respetar las especificaciones de módulo:

- La visibilidad `PERSONAL`/`SHARED` de un gasto de killbill se traduce en **a qué hogar pertenece**: los personales van al hogar `PERSONAL` del usuario. Dentro de un hogar `HOME` todos los datos son del hogar; la privacidad fina dentro del hogar (p. ej. una lista privada) es decisión de cada módulo mediante una columna `visibility` propia, y no forma parte del aislamiento.
- La interfaz (web y aplicación) muestra el hogar personal como «Personal» en el selector de hogares; no se puede invitar a nadie.
- Migración: `Couple` → `Household` (conservando `id`); `Membership` → `Member` (conservando `id`); por cada `User` no invitado se crea su hogar `PERSONAL` y su `Member`; toda columna `userId` de datos de negocio se reescribe al `memberId` correspondiente **del hogar de esa fila**. Los `InviteCode` de registro y los `Couple.code` eternos no se migran.

## 3. Roles

Dos niveles independientes:

**Instancia**: `User.isInstanceAdmin`. El primer usuario creado en el asistente `/setup` lo es. Puede: gestionar usuarios, ver la lista de hogares (nombre, tipo, número de miembros, tamaño), cambiar ajustes de instancia, lanzar copias, revocar dispositivos de cualquier usuario. **No puede leer datos de hogares a los que no pertenece** desde fogarr. Las rutas `/api/v1/admin/*` llevan `meta({ admin: true })`: exigen la sesión web de un administrador activo, leído de la base de datos en cada petición, y a cualquier otra credencial le responden, antes de leer el cuerpo, el 404 de una ruta desconocida. Cada servicio de `core/admin` lo repite (`requireInstanceAdmin`). Lo que sí PODRÍA hacer es entrar en una cuenta ajena con un enlace de contraseña que él mismo genera (y quitando el segundo factor): no se impide, porque también controla el servidor; queda en el historial de seguridad de la cuenta y la persona recibe un aviso.

**Hogar** (`Member.role`), de mayor a menor:

| Rol | Puede |
|---|---|
| `OWNER` | Todo. Borrar o archivar el hogar, transferir la propiedad, gestionar administradores. Siempre hay al menos uno |
| `ADMIN` | Gestionar miembros e invitaciones, activar módulos, ajustes del hogar y de cada módulo, borrar datos ajenos |
| `MEMBER` | Uso normal: crear y editar datos en los módulos activos |
| `LIMITED` | Pensado para menores o cuidadores: solo los módulos concedidos en `core_member_module_access` (`NONE` \| `READ` \| `WRITE`); por defecto lectura y marcar tareas, listas y recordatorios |
| `GUEST` (aplazado) | Solo en `EPHEMERAL`: ver el grupo, crear gastos (incluida la foto del ticket) y editar o borrar **solo los suyos** |

Permisos del núcleo (los de módulo los define cada descriptor según `02-arquitectura-modular.md`):

| Permiso | Rol mínimo |
|---|---|
| `core.household.read` | GUEST |
| `core.household.update`, `core.household.manageModules`, `core.member.invite`, `core.member.manage`, `core.member.createManaged` | ADMIN |
| `core.household.archive`, `core.household.delete`, `core.household.transferOwnership`, `core.household.export` | OWNER |
| `core.attachment.upload` | GUEST (un invitado fotografía tickets, como en killbill; sujeto al límite de subidas por usuario del apartado 7 y a un tope de 50 subidas al día por hogar para el conjunto de sus invitados) |
| `core.reminder.create`, `core.reminder.complete` | LIMITED |
| `core.attachment.delete` (propios) | GUEST |
| `core.reminder.update`, `core.reminder.delete` | MEMBER, solo los propios o asignados; de `ADMIN` en adelante, todos |
| `core.contact.read` · `core.document.read` (por construir) | LIMITED |
| `core.contact.create`, `core.contact.update` · `core.document.create`, `core.document.update` (por construir) | MEMBER |
| `core.contact.delete` · `core.document.delete` (por construir) | MEMBER, solo los que creó; de `ADMIN` en adelante, todos |
| `core.activity.read`, `core.calendar.read` | LIMITED |
| `core.notification.read` (ver y marcar MIS notificaciones) | GUEST |

Los permisos `core.document.*` rigen todos los documentos. Uno que pertenece a una entidad de un módulo exige **además** acceso a ese módulo (lectura para verlo, escritura para crearlo, cambiarlo o borrarlo) y, si su tipo lo declara, un permiso del módulo (RF-NUC-167); descargar sus ficheros, lo mismo que leerlo. La agenda de contactos la ve todo el que tenga `core.contact.read`; los usos de un contacto, solo los de los módulos a los que tiene acceso. Las propuestas a listas no tienen permiso propio: cuenta el acceso a Listas (RF-NUC-171).

Bajas: un miembro con historial contable **nunca se borra**; pasa a `LEFT` o `REMOVED` y conserva su nombre en el historial. Al borrar una cuenta de usuario, sus `Member` quedan con `userId = NULL` y `displayName` anonimizable.

## 4. Aislamiento de datos entre hogares

Defensa en cuatro capas, todas obligatorias, más un refuerzo en la propia base de datos (claves foráneas compuestas, tras la lista):

1. **El hogar viaja en la URL, no en una cookie ni en la credencial.** Páginas y pantallas en `/h/{householdId}/...` y API en `/api/v1/households/{householdId}/...`. Una credencial de dispositivo identifica a un **usuario**, nunca a un hogar. Se autoriza **contra el hogar del recurso** (lección de killbill: nunca contra la cookie de «grupo activo»). Una preferencia local «último hogar» (`localStorage` en la web, almacén clave-valor en la aplicación) solo decide qué hogar se abre al entrar; el servidor no la conoce.
2. **Resolución única del contexto.** `getHouseholdContext(householdId)` (lo llaman `@/core/http` para toda ruta de la API y las herramientas MCP; la web no tiene otra vía de acceso a los datos) hace: actor autenticado (sesión web, credencial de dispositivo o clave de API; apartado 5.3) → fila `Member` con `status = ACTIVE` **leída de la BD en cada petición** (nunca de un dato guardado en la sesión) → hogar existente → construye `HouseholdContext`. Si el usuario no es miembro, la respuesta es **404**, no 403, para no revelar que el hogar existe.
3. **Cliente acotado.** `ctx.db` es un `TenantDb` (`tenantDb(root, householdId)`, en `apps/server/src/core/db/tenant.ts`): el Kysely del proceso con un **plugin propio** (`tenant-plugin.ts`) que reescribe el árbol de cada consulta antes de compilarla a SQL. Los servicios y repositorios de módulo usan **solo `ctx.db`**.
   - **Interfaz estrecha.** Solo expone `selectFrom`, `insertInto`, `updateTable`, `deleteFrom`, `with`, `withRecursive`, `transaction` y `householdId`. No hay forma de quitar el plugin (`withoutPlugins`), de llegar a la conexión ni de ejecutar SQL crudo: `` sql`…`.execute(ctx.db) `` no compila. `transaction(run)` entrega un cliente igual de acotado y, si ya hay una transacción abierta, se une a ella.
   - **Lecturas.** Cada tabla que aparece como origen (`FROM`, cualquier `JOIN`, `USING`, también dentro de subconsultas, CTE y uniones de conjuntos) se sustituye por una subconsulta filtrada: `(select * from "t" where "householdId" = $1) as "t"`. El filtro no depende del tipo de unión ni de cómo esté escrito el `WHERE` del llamante.
   - **Escrituras.** `INSERT` fija `householdId` (pisa el que mande el llamante); `UPDATE` y `DELETE` añaden `AND "householdId" = $1` con el `WHERE` previo entre paréntesis; `ON CONFLICT … DO UPDATE` solo actualiza filas del hogar; cambiar el `householdId` de una fila no compila y, si se fuerza, se rechaza en ejecución.
   - **Clasificación de tablas** (`tables.ts`, contrastada por el compilador con los tipos generados `schema.ts` y por una prueba con las migraciones): `tenant` (`householdId NOT NULL`: lectura y escritura acotadas); `catalog` (hoy solo `expenses_category`: en lectura, las filas del hogar más las de sistema, con hogar nulo; en escritura, solo las del hogar); `household` (`core_household`: solo lectura y solo la fila propia); `global` (sin hogar: `core_user`, sesiones, dispositivos, ajustes de instancia…).
   - **Falla en cerrado.** Lanzan `TenantScopeError` antes de llegar a la base de datos: una tabla `global` o desconocida, una posición de tabla que el plugin no conoce, `MERGE`, `INSERT … SELECT`, DDL, SQL crudo como consulta y cualquier fragmento `sql` que nombre una tabla o contenga `select` o una subconsulta (el texto de un fragmento es opaco para el plugin; es la fuga reproducida en `docs/decisiones/0004-estudio-capa-de-datos.md`, apartado 2.3). Las tablas y las subconsultas se escriben siempre con el constructor.
   - **Reglas estáticas que lo acompañan.** El Kysely sin acotar (`getRootDb()` de `@/core/db/root`) solo puede importarse desde `apps/server/src/core/**`, `apps/server/src/bootstrap.ts` y `apps/server/scripts/**` (dependency-cruiser, `root-db-only-in-core`); `pg` solo desde `core/db` y `scripts/**` (`server-pg-only-in-db`); en los módulos, oxlint prohíbe importar `Kysely`, `PostgresDialect`, `CompiledQuery` y `Transaction`; y `scripts/check-raw-sql.ts` (parte de `pnpm lint`) prohíbe fuera de `core/**` y `scripts/**` los fragmentos `sql` con tablas o subconsultas y `sql.raw`, `sql.table` y `sql.id`. Única excepción: el `seed` de un módulo recibe el Kysely sin acotar por parámetro, para escribir las filas de sistema de sus propios catálogos.
   - **Límite asumido.** Es código de seguridad propio sobre el árbol interno de consultas de una biblioteca 0.x: cada subida de Kysely exige pasar `tenant.test.ts` y `tenant.int.test.ts` (`01-stack.md`, apartado 7). Es la primera línea, no la única.
4. **Pruebas.** (a) `apps/server/src/core/db/tenant.test.ts` (sin base de datos) comprueba el SQL que genera el plugin y recorre las migraciones: falla si una tabla de módulo no tiene `householdId` NOT NULL (salvo catálogos) o un índice que empiece por esa columna, si la clasificación de `tables.ts` no coincide con las migraciones o si una clave foránea entre tablas de hogar no es compuesta. (b) Cada módulo incluye un test de integración de aislamiento con la utilidad `expectTenantIsolation()`: crea datos en el hogar A y verifica que con el contexto de B cada ruta de lectura devuelve vacío o 404 y cada escritura sobre identificadores de A devuelve 404. (c) `tenant.int.test.ts` repite el aislamiento del cliente acotado contra PostgreSQL real (lecturas, uniones, escrituras, upsert, catálogos, transacciones, rechazo de referencias entre hogares y 404 del contexto).

**Capa de base de datos: claves foráneas compuestas.** Las referencias entre tablas de hogar son `("householdId", <id>)` → `("householdId", "id")` desde la primera migración (las tablas referenciadas declaran `UNIQUE ("householdId", "id")`). Aunque fallase la capa 3 o se escribiera con el cliente sin acotar, PostgreSQL rechaza una fila que apunte a un miembro, una lista o un gasto de otro hogar. Única excepción: `expenses_expense.categoryId` es una clave simple, porque las categorías de sistema tienen `householdId` nulo; ahí la pertenencia se valida en el servicio.

Reglas complementarias:

- Todo identificador recibido del cliente (un `memberId`, un `categoryId`, un `attachmentId`, un `contactId`, una `EntityRef`) se valida como perteneciente al hogar antes de usarlo: `assertMembersBelong`, `assertContact`, `resolveEntities`, o una lectura con `ctx.db`.
- Las tablas nuevas del núcleo `core_contact`, `core_document`, `core_rotation`, `core_rotation_member` y `core_list_proposal` (por construir) son de clase `tenant`: `householdId NOT NULL`, claves compuestas, política RLS escrita y prueba de aislamiento.
- Adjuntos: la ruta en disco incluye el `householdId` y la descarga pasa siempre por `openStream(ctx, ...)`.
- Trabajos y manejadores de eventos reciben `householdId` en el payload y construyen su contexto con `systemContext(householdId)`. De esto existe hoy la parte de los trabajos con `cron`, de otra forma: `forEachHousehold` (`@/core/jobs`) les entrega un `HouseholdJobScope` con la base de datos acotada al hogar y actor `system`, **sin miembro ni permisos** ([`0012`](../decisiones/0012-trabajos-de-hogar.md)). `systemContext` no existe.
- **Row Level Security (RLS) de PostgreSQL: políticas escritas, sin exigirlas** (decisión del usuario en `docs/decisiones/0008-decisiones-de-alcance.md`, punto 1; cierra AR-5 y la decisión abierta de `docs/decisiones/0005-capa-de-datos-kysely.md`, apartado 6).
  - **Qué se escribe.** Toda migración que crea una tabla de hogar (clases `tenant` y `catalog` de `tables.ts`) incluye, en el mismo fichero y junto a la tabla, su política de seguridad a nivel de fila. La política expresa la misma regla que el cliente acotado: una fila solo es visible y escribible para el hogar de la sesión; en un catálogo, las filas de sistema (hogar nulo) son además legibles. Las tablas `global` no llevan política.
  - **Qué no se hace.** El servidor sigue conectándose con **un único rol de base de datos**, el propietario de las tablas, y **no activa las políticas como barrera**: no hay segundo rol, ni variable de entorno nueva, ni cambio en `docker-compose.yml`. Quien instala o actualiza no nota nada. RLS **no es una capa con la que se cuente**: el aislamiento lo siguen dando las cuatro capas anteriores y las claves foráneas compuestas.
  - **Para qué.** Que activarlas más adelante sea un cambio pequeño (separar el rol de la aplicación del rol propietario, exigir las políticas y fijar el hogar de la sesión) y no una reescritura de migraciones. El diseño ya lo permite: el migrador recibe la URL de conexión por parámetro (podrá usar un rol propietario distinto del de la aplicación) y `TenantDb.transaction()` es el punto donde se fijaría la variable de sesión del hogar. Activarlas será una decisión aparte, con su registro.
  - **Forma exacta** (la fija `apps/server/src/core/db/rls.ts`, que las pruebas usan como referencia). La variable de sesión del hogar es `fogarr.household_id` y se lee con `current_setting('fogarr.household_id', true)`: sin fijar vale `NULL`, la comparación no se cumple y no se ve ni se escribe ninguna fila. Una tabla `tenant` lleva **una** política, `<tabla>_household_isolation`, para todas las órdenes: `CREATE POLICY "<tabla>_household_isolation" ON "<tabla>" USING ("householdId" = current_setting('fogarr.household_id', true)) WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));`. Una tabla `catalog` lleva cuatro, porque sus filas de sistema (hogar nulo) se leen pero no se escriben: `<tabla>_household_select` (`FOR SELECT`, `USING ("householdId" IS NULL OR "householdId" = …)`), `<tabla>_household_insert` (`FOR INSERT`, `WITH CHECK`), `<tabla>_household_update` (`FOR UPDATE`, `USING` y `WITH CHECK`) y `<tabla>_household_delete` (`FOR DELETE`, `USING`), las tres últimas solo con el hogar de la sesión.
  - **Cómo quedan inactivas.** Las migraciones crean las políticas con `CREATE POLICY` y **ninguna** ejecuta `ALTER TABLE … ENABLE ROW LEVEL SECURITY` (ni `FORCE`): PostgreSQL ignora las políticas de una tabla que no tiene RLS activado, para cualquier rol. No dependen, por tanto, de que el rol sea el propietario, y nadie fija la variable de sesión. Activarlas será ejecutar `ENABLE ROW LEVEL SECURITY` en cada tabla desde una migración, separar el rol y fijar la variable en `TenantDb.transaction()`.
  - **Comprobación automática.** `apps/server/src/core/db/tenant.test.ts` (sin base de datos) recorre `tables.ts` y falla si una tabla `tenant` o `catalog` no tiene su política, con esa forma exacta, en una migración de su propietario; si sobra una política; o si alguna migración activa RLS. `apps/server/src/core/db/rls.int.test.ts` comprueba lo mismo contra `pg_policies` en la base de datos migrada, que ninguna tabla tiene RLS activado, y, activándolo dentro de una transacción que se deshace y con un rol que no es el propietario, que las políticas aíslan de verdad.
  - **Estado.** Todas las tablas de hogar existentes tienen su política desde las migraciones `0002_household_rls` de cada propietario (`docs/cambios/2026-12-08-autenticacion-web.md`). Una tabla de hogar nueva la lleva en la misma migración que la crea.
- **Datos en el dispositivo**: la aplicación guarda caché y réplicas locales de los hogares del usuario. Se particionan por servidor, se borran al desvincular o revocar el dispositivo, y cuando el servidor responde 404 a un hogar (el usuario ya no es miembro) la aplicación borra de inmediato todo lo local de ese hogar y descarta sus escrituras pendientes.
- La sincronización (`/sync`) pasa por `getHouseholdContext` y por los permisos del módulo como cualquier otra lectura.
- Borrar un hogar elimina en cascada todas sus filas (`onDelete: Cascade` desde `Household`) y un trabajo borra su carpeta de adjuntos.

## 5. Autenticación

Hay tres formas de identificarse ante el servidor, y las tres acaban en el mismo sitio (`resolveActor`, apartado 5.3):

| Cliente | Credencial | Apartado |
|---|---|---|
| Web | Sesión de Better Auth en cookie | 5.1 |
| Aplicación de Android/iOS | Credencial de dispositivo (*token* de acceso + *token* de refresco) obtenida por emparejamiento | 5.2 |
| Scripts y MCP | Clave de API personal | 5.1 |

### 5.1 Web y claves de API

Biblioteca: **Better Auth 1.7.30** con su adaptador de Kysely sobre el mismo `Pool` de `pg` que usa el servidor y con las tablas `core_*` creadas por las migraciones SQL propias (combinación comprobada aparte; la integración sigue pendiente). Configuración en `apps/server/src/core/auth/auth.ts` (`baseURL` = `FOGARR_URL`, `basePath` = `/api/auth`, `trustedOrigins` = solo el origen de `FOGARR_URL`). Se monta en Hono con su manejador estándar, sin adaptador:

```ts
// apps/server/src/app.ts
app.all("/api/auth/*", (c) => auth.handler(c.req.raw));
```

La web usa el cliente de Better Auth (`createAuthClient` de `better-auth/react`, en `apps/web/src/core/auth/`) contra el mismo origen. **Solo la web usa los puntos de entrada de Better Auth**; la aplicación no (no se usa `@better-auth/expo`).

**Cómo se autentica una SPA sin renderizado en servidor.** El servidor entrega `index.html` y los estáticos a cualquiera: la carcasa no contiene datos. Todo dato sale de la API, que exige sesión.

1. Al entrar en cualquier ruta bajo `_app`, la guarda `beforeLoad` pide `GET /api/v1/me` con la cookie. Si responde 401, redirige a `/login` conservando el destino.
2. `/login`, `/register`, `/setup` y el segundo factor son páginas de la SPA que llaman al cliente de Better Auth (`signIn.email`, `twoFactor.verifyTotp`, …). Better Auth fija la cookie de sesión en la respuesta y la SPA navega al destino guardado, que **solo puede ser una ruta relativa del mismo origen** (se valida antes de navegar).
3. SSO por OIDC: el retorno del proveedor llega a `/api/auth/*`, que fija la cookie y redirige a una ruta de la SPA.
4. Si la sesión caduca durante el uso, la primera respuesta 401 `UNAUTHORIZED` de la API hace que el cliente vacíe la caché de consultas y vuelva a `/login`.
5. Cerrar sesión: `signOut()` del cliente y vaciado de la caché.

```tsx
// apps/web/src/routes/_app/route.tsx
import { createFileRoute, redirect } from "@tanstack/react-router";
import { loadSession } from "@/core/auth";
import { AppShell } from "@/core/household";

export const Route = createFileRoute("/_app")({
  beforeLoad: async ({ context, location }) => {
    const me = await loadSession(context);          // null solo ante 401; otros errores se propagan
    if (!me) throw redirect({ to: "/login", search: { redirect: location.href } });
    return { me };
  },
  component: AppShell,
});
```

Esta guarda es **comodidad, no seguridad**: evita pintar una carcasa vacía. La autorización real ocurre siempre en el servidor, en `resolveActor` y `getHouseholdContext`.

| Aspecto | Decisión |
|---|---|
| Sesiones | **En base de datos** (`core_session`), cookie `HttpOnly`, `Secure` (salvo `FOGARR_INSECURE_COOKIES=true` para uso en LAN sin TLS), `SameSite=Lax`, sin atributo `Domain` (solo el anfitrión exacto). La cookie se llama `fogarr_session` (`__Secure-fogarr_session` cuando lleva `Secure`) y su valor va firmado con una clave derivada de `FOGARR_SECRET`. Con una `FOGARR_URL` `http://` que no sea la propia máquina y sin `FOGARR_INSECURE_COOKIES=true`, el servidor arranca pero avisa en el registro: el navegador descartará la cookie. Con `http://localhost` (o `127.0.0.1`) también avisa: Chrome y Firefox aceptan ahí la cookie `Secure`, pero Safari y WebKit —también el navegador del simulador de iOS, el que abre el emparejamiento de la aplicación— la descartan, así que para probar con ellos hace falta `FOGARR_INSECURE_COOKIES=true`. Duración 30 días deslizante (se alarga al usarla pasado un día). Revocables una a una desde `/account` |
| Rutas de Better Auth | `/api/auth/*` es una **lista blanca** (`apps/server/src/core/auth/http.ts`): hoy `POST /sign-in/email`, `POST /sign-out`, el segundo paso (`POST /two-factor/verify-totp` y `/two-factor/verify-backup-code`) y, solo con `FOGARR_OIDC_*`, `POST /sign-in/social`, `POST /link-social` y `GET /callback/oidc`. En el segundo paso y en el SSO la puerta reconstruye el cuerpo: solo pasan el código o la ruta interna de vuelta. Cualquier otra ruta de Better Auth (registro, restablecimiento, verificación de correo, gestión del segundo factor, de sesiones o de cuenta) responde 404 hasta que el cambio que la necesite la añada a la lista. Toda mutación bajo `/api/auth` exige el origen propio y cuerpo JSON, **lleve o no cookie** (no se puede iniciar una sesión desde otra web), y el inicio de sesión tiene su límite de 10 intentos por IP en 5 minutos (IPv6 por `/64`), contado en `core_rate_limit` |
| Método principal | Correo + contraseña. Mínimo 10 caracteres, sin reglas de composición |
| Hash de contraseña | scrypt (el de Better Auth) para las nuevas. Las migradas de killbill conservan su hash bcrypt: la función `verify` detecta el prefijo `$2` y valida con `bcryptjs`; al iniciar sesión con éxito se re-hashea a scrypt |
| Registro | `FOGARR_REGISTRATION` = `invite` (por defecto: solo con invitación a un hogar o creada por el administrador), `open` o `closed`. El primer usuario se crea en `/setup`, que se desactiva en cuanto existe uno. **El registro y `/setup` solo existen en la web** |
| Restablecer contraseña | Por correo si hay SMTP (`/forgot-password`; misma respuesta, y en el mismo tiempo, exista o no la cuenta; el token se crea al enviar y no pasa por la cola); si no, el administrador de la instancia genera un enlace de un solo uso en `/admin/users` (o `fogarr user reset-password <correo>` por CLI). El enlace es `/reset-password#token=…` (el fragmento no llega al servidor), caduca en 1 hora (24 si es la primera contraseña de una cuenta creada por el administrador), y de su token solo se guarda el sha256 en `core_verification`; canjearlo (`POST /api/v1/password-reset`, del contrato propio, no de Better Auth) cierra todas las sesiones de la cuenta |
| Verificar o cambiar el correo | Solo con SMTP. Enlace `/confirm-email#token=…` a la dirección que se quiere probar; el token nace al enviar y solo se guarda su sha256 (`core_account_email`). Vale una vez, con la sesión web de ESA cuenta: quien recibe por error el enlace no se queda con nada. Cambiarlo exige además la contraseña, avisa a la dirección anterior y anula los enlaces de contraseña pendientes; no dice si la dirección es de otra cuenta |
| 2FA | TOTP opcional. El plugin `twoFactor` lleva el segundo paso del inicio de sesión (reto de 10 minutos, 5 fallos por reto, bloqueo de 15 minutos a los 10 fallos seguidos; además, 10 intentos por IP en 5 minutos y 15 por cuenta en 15 minutos, reservados antes de mirar el código). La gestión es propia (contrato, `apps/server/src/core/users/two-factor.service.ts`) y exige sesión web. El secreto se guarda cifrado con la clave `auth` derivada de `FOGARR_SECRET`; los códigos de recuperación (10, de un uso), solo como HMAC; un código TOTP no vale dos veces (`core_two_factor.lastUsedStep`). Se pide también al entrar por SSO. Quitarlo exige contraseña y código, o que lo haga el administrador en `/admin/users` o con `fogarr user disable-2fa <correo>` |
| SSO | OIDC genérico opcional (`FOGARR_OIDC_*`) para Authelia, Authentik, Keycloak, con el plugin `genericOAuth` en una instancia de Better Auth aparte que se crea al primer uso: un proveedor caído no afecta al acceso con contraseña. Código de autorización con `state` ligado al navegador, `nonce`, PKCE S256, ID token obligatorio y emisor idéntico al configurado. El vínculo es `core_account` (`oidc`, `<emisor>#<sub>`), sin guardar tokens del proveedor. Una cuenta existente **nunca** se vincula de forma implícita: se hace con la sesión abierta y con el mismo correo, verificado por el proveedor. El alta automática exige `FOGARR_OIDC_AUTO_REGISTER=true` y `FOGARR_REGISTRATION=open` |
| Invitados (aplazados sin fecha; diseño previsto) | Usuario sombra (`isGuest = true`, sin correo ni contraseña) + `Member` con rol `GUEST`. Sesión de 72 h deslizante con tope en `Household.expiresAt`, revalidada contra la BD en cada petición. Convertirse en cuenta real es un `UPDATE` de la misma fila. Todo ello tras `FOGARR_EPHEMERAL_ENABLED` (por defecto `false`). Los invitados usan solo la web: no pueden emparejar dispositivos |
| Tokens de API / MCP | Claves de API personales, con **implementación propia** (`apps/server/src/core/api-keys/`, tabla `core_api_key`), igual que las credenciales de dispositivo y **sin** el plugin `@better-auth/api-key` (`docs/decisiones/0011-claves-de-api-propias.md`): `fgr_` + 256 bits aleatorios, guardadas solo como sha256 (más un prefijo visible de 8 caracteres), con caducidad obligatoria (30, 90 —por defecto— o 365 días) y ámbito opcional a un hogar. Se validan contra la base de datos en cada petición (revocar es inmediato). Se usan como `Authorization: Bearer` en `/api/v1` y en `/api/mcp`, con un límite común de 120 peticiones por minuto y clave. Actúan con los permisos del usuario (`actor.kind = "api"`), nunca con más; limitadas a un hogar, cualquier otro responde 404 y las rutas sin hogar, salvo `me` y la lista de hogares, 403. Se crean, listan y revocan solo con **sesión web** (`/api/v1/me/api-keys`; la creación exige además el origen propio y sus respuestas llevan `Cache-Control: private, no-store`); los invitados no pueden crearlas. Cambiar o restablecer la contraseña las revoca todas; causar baja en un hogar, las limitadas a él. Una clave que no vale (mal formada, desconocida, revocada, caducada o de una cuenta desactivada) responde siempre el mismo 401 y cuenta para el límite de `Bearer` fallidos por IP |
| Protección de rutas web | En el cliente, la guarda `beforeLoad` descrita arriba. En el servidor no hay nada que proteger fuera de `/api`: los estáticos son públicos y no contienen datos |
| CSRF | Tres capas. (1) Cookie `SameSite=Lax` y ninguna mutación por `GET`. (2) En `@/core/http`, toda petición **autenticada por cookie** con método distinto de `GET`/`HEAD`/`OPTIONS` debe traer una cabecera `Origin` igual al origen de `FOGARR_URL`; si el navegador no la envía, se exige `Sec-Fetch-Site: same-origin`; en otro caso, 403 (`WRONG_ADDRESS`, con la dirección correcta, si `Origin` es otro: suele ser alguien que ha abierto fogarr por la IP en vez del dominio; otra web no puede leerlo, sin CORS). `/setup`, el registro, el canje de invitaciones y las demás rutas de `WEB_ONLY_API_ROUTES` lo exigen también sin cookie. (3) El cuerpo solo puede ser `application/json` o `multipart/form-data` (nunca `text/plain` ni `application/x-www-form-urlencoded`). Better Auth aplica su propia comprobación de origen en `/api/auth/*` contra `trustedOrigins`. Las peticiones con `Authorization: Bearer` (aplicación, claves de API) quedan exentas porque no usan credenciales ambientales. No se usa `hono/csrf`: solo cubre los tipos de contenido de formulario |
| Código de instalación | Mientras no hay usuarios, `/setup` crea la cuenta administradora: con una `FOGARR_URL` que no sea local (`isLocalUrl`: bucle local, IP privada, `.local`, `.lan`, `.home.arpa`…, nombre sin puntos; el rango de Tailscale no cuenta) exige un código (RF-NUC-03). El generado son 80 bits derivados de `FOGARR_SECRET` con HKDF, propósito `setup-code`: igual en cada arranque y réplica, sin guardarlo. **Se escribe en el registro del servidor en cada arranque con el asistente sin completar: es la única excepción a «no se registran secretos»**, porque quien instala no tiene otro canal. Es aceptable porque quien lee ese registro ya controla la máquina, el código no abre nada más, no permite calcular `FOGARR_SECRET` y deja de valer al crearse la primera cuenta. El de `FOGARR_SETUP_TOKEN` no se escribe nunca, y ninguno sale en una respuesta de la API. Comprobarlo y completar el asistente comparten el límite de 10 intentos por IP en 5 minutos |
| CORS | **No se habilita**: la web es del mismo origen (en producción la sirve el propio servidor; en desarrollo, el *proxy* de Vite) y la aplicación nativa no lo necesita |
| Fuerza bruta | Límite de peticiones en inicio de sesión, registro, canje de invitaciones, restablecimiento, **canje de códigos de emparejamiento, renovación de *tokens*** y OCR. Contadores en PostgreSQL (tabla `core_rate_limit`), no en memoria, para que funcionen con varias réplicas. IP del cliente: la de la conexión (`getConnInfo` de `@hono/node-server/conninfo`), o `X-Forwarded-For` solo si `FOGARR_TRUST_PROXY=true` |

Cabeceras de seguridad: las pone `secureHeaders` de `hono/secure-headers` en **todas** las respuestas (API y estáticos), con esta política:

```ts
// apps/server/src/core/http/security-headers.ts
export const securityHeaders = (env: Env) => ({
  contentSecurityPolicy: {
    defaultSrc: ["'self'"],
    scriptSrc: ["'self'"],                  // Vite no genera scripts en línea; index.html tampoco los lleva
    styleSrc: ["'self'"],
    styleSrcAttr: ["'unsafe-inline'"],      // colores dinámicos y gráficas usan el atributo `style`
    imgSrc: ["'self'", "blob:", "data:"],
    connectSrc: ["'self'"],
    objectSrc: ["'none'"],
    baseUri: ["'self'"],
    formAction: ["'self'"],
    frameAncestors: ["'none'"],
  },
  permissionsPolicy: { camera: ["self"] },
  xFrameOptions: "DENY",
  referrerPolicy: "same-origin",
  strictTransportSecurity: env.isHttps ? "max-age=31536000" : false,   // HSTS solo si FOGARR_URL es https
});
```

**Estilos y primitivas de Radix.** `style-src 'self'` bloquea cualquier elemento `<style>` creado en tiempo de ejecución, y una SPA estática con un `index.html` fijo no puede dar un `nonce` por respuesta. Comprobado en `radix-ui` 1.8.4: **`Select` y `ScrollArea` inyectan un `<style>`** (ocultan la barra de desplazamiento de su *viewport*) y solo admiten `nonce`. Salida elegida: **no se usan**. En `apps/web/src/ui` los selectores son `<select>` nativo (mejor además en móvil) y el desplazamiento es el nativo; `oxlint` prohíbe importar esas dos primitivas en `apps/web` (`no-restricted-imports`). No se relaja la CSP con *hashes*: habría que mantenerlos a mano en cada subida de Radix. El resto de primitivas (diálogos, menús, pestañas, *popovers*) solo usan el atributo `style`, que `style-src-attr 'unsafe-inline'` permite. Al añadir una primitiva nueva al sistema de diseño se añade un caso e2e que la abre, porque las pruebas e2e fallan ante cualquier error de consola, incluidas las infracciones de la CSP.

Además, el *middleware* añade por defecto `X-Content-Type-Options: nosniff` y retira `X-Powered-By`. **Ninguna función de la web depende de un contexto seguro ni de aislamiento entre orígenes** (COOP/COEP): la web no usa `SharedArrayBuffer`, `crypto.subtle` ni `getUserMedia` (la captura es `<input capture>`), de modo que funciona también por `http://` en una red local con `FOGARR_INSECURE_COOKIES=true`.

### 5.2 Dispositivos móviles: emparejamiento y credenciales

Principio: **la aplicación nunca ve la contraseña**. El usuario inicia sesión en la web del servidor (navegador del sistema) y autoriza el dispositivo; así contraseña, 2FA y SSO se implementan una sola vez. Flujos paso a paso en `05-clientes-y-api.md`, apartado 4. Código en `apps/server/src/core/devices/`.

```prisma
enum DevicePlatform     { IOS ANDROID            @@map("core_device_platform") }
enum DevicePushProvider { EXPO                   @@map("core_device_push_provider") }   // UNIFIED_PUSH y RELAY se añadirán al final

model Device {
  id                    String    @id @default(cuid())
  userId                String                       // relación a User, onDelete: Cascade
  name                  String                       // "Pixel 9 de Ana"
  platform              DevicePlatform
  appVersion            String
  appBuild              String?
  osVersion             String?
  apiRevision           Int                          // revisión del contrato con la que se compiló la aplicación
  accessTokenHash       String    @unique            // sha256
  accessTokenExpiresAt  DateTime  @db.Timestamptz(3)
  refreshTokenHash      String    @unique            // sha256; rota en cada renovación
  prevRefreshTokenHash  String?   @unique            // aceptado hasta prevRefreshValidUntil
  prevRefreshValidUntil DateTime? @db.Timestamptz(3)
  pushProvider          DevicePushProvider?
  pushToken             String?                      // secreto: no se registra ni se devuelve por la API
  pushTokenUpdatedAt    DateTime? @db.Timestamptz(3)
  locale                String?
  lastSeenAt            DateTime? @db.Timestamptz(3)
  lastIp                String?
  revokedAt             DateTime? @db.Timestamptz(3)
  revokedReason         String?                      // USER | ADMIN | REUSE_DETECTED | EXPIRED | USER_DELETED | USER_DISABLED | PASSWORD_CHANGED | PASSWORD_RESET
  createdAt             DateTime  @default(now()) @db.Timestamptz(3)
  updatedAt             DateTime  @updatedAt @db.Timestamptz(3)
  @@index([userId, revokedAt])
  @@map("core_device")
}

model DevicePairing {
  id            String    @id @default(cuid())
  codeHash      String    @unique                    // sha256 del código de un solo uso
  userId        String                               // usuario con sesión web que autoriza (flujo A) o que genera el código (flujo B)
  codeChallenge String?                              // PKCE S256 (solo flujo A)
  deviceName    String?
  platform      DevicePlatform?
  expiresAt     DateTime  @db.Timestamptz(3)         // creación + 5 minutos
  consumedAt    DateTime? @db.Timestamptz(3)
  createdAt     DateTime  @default(now()) @db.Timestamptz(3)
  @@index([expiresAt])
  @@map("core_device_pairing")
}

// sha256 de los tokens de refresco ya retirados de un dispositivo (más antiguos que
// `prevRefreshTokenHash`): sirven para reconocer la reutilización de CUALQUIERA de ellos.
// Se borran con el dispositivo y, por limpieza, a los 90 días.
model DeviceRefreshHistory {
  tokenHash String   @id
  deviceId  String                                   // FK a core_device, ON DELETE CASCADE
  retiredAt DateTime @db.Timestamptz(3)
  @@index([deviceId])
  @@map("core_device_refresh_history")
}
```

Reglas:

| Aspecto | Decisión |
|---|---|
| Emparejamiento A (desde el móvil) | Código de autorización con **PKCE (S256)** y parámetro `state`. La página `/pair` de la SPA exige sesión web, muestra el nombre y la plataforma del dispositivo y pide confirmación explícita. Al confirmar, llama a `POST /api/v1/devices/pairings` con el `codeChallenge` y navega a `fogarr://pair?code=…&state=…`. El destino está **fijo en el código de la web** (`fogarr://pair`): no se lee de la URL ni lo devuelve el servidor, así que no hay redirecciones configurables |
| Emparejamiento B (QR) | Lo genera un usuario con sesión web en `/account/devices`. El QR contiene la URL del servidor y un código de un solo uso; el mismo código se muestra en texto (8 caracteres sin ambigüedades) |
| Códigos | Aleatorios, guardados solo como sha256, de un solo uso (`updateMany` condicional sobre `consumedAt`), caducan a los 5 minutos. Canje limitado a 10 intentos por IP cada 10 minutos; creación, a 30 por usuario cada 10 minutos. El del flujo A tiene 256 bits y un canje con el verificador incorrecto o ausente lo quema; un QR nuevo anula los anteriores sin canjear del mismo usuario. Todo código que no sirve responde el mismo 403 `PAIRING_CODE_INVALID` |
| *Token* de acceso | Opaco, 32 bytes aleatorios, prefijo `fgd_a_`, válido 1 hora. Solo se guarda su sha256 |
| *Token* de refresco | Opaco, 32 bytes aleatorios, prefijo `fgd_r_`, **rota en cada uso**, caduca a los 90 días sin uso. El anterior sigue valiendo 60 segundos (tolerancia a respuestas perdidas). Dentro de ese margen se emite un par nuevo y vale la última respuesta. Presentar el anterior pasado el margen, o uno más antiguo (`core_device_refresh_history`), revoca el dispositivo (`REUSE_DETECTED`) y notifica al usuario (hoy solo queda en el historial de seguridad). Renovar: 30 por IP cada 10 minutos |
| Validación por petición | Búsqueda de `accessTokenHash` en `core_device`, comparación en tiempo constante, comprobación de `revokedAt` y caducidad. No hay JWT ni validación sin estado: **revocar es inmediato**. Un `Bearer` que no vale responde 401 sin distinguir el motivo (salvo `DEVICE_REVOKED`); tras 20 fallos por IP en 5 minutos, 429 (los aciertos no cuentan) |
| Almacenamiento en el dispositivo | Keychain (iOS) / Keystore (Android) mediante `expo-secure-store`, sin copia de seguridad ni migración a otro dispositivo. Nunca en registros |
| Revocación | Por el usuario (web `/account/devices` o «Desvincular» en la aplicación), por el administrador de la instancia, automática por reutilización, por 90 días sin uso, al eliminar o desactivar al usuario, al restablecer la contraseña y —opcional, marcado por defecto— al cambiarla |
| Efecto de revocar | Siguiente petición → 401 `DEVICE_REVOKED`; la aplicación borra credenciales, base de datos local, cola de escrituras e imágenes pendientes. El *token* push se borra en el servidor |
| Transporte | HTTPS obligatorio; `http://` solo hacia redes locales y con aviso (lo impone la aplicación). No existe la opción de ignorar errores de certificado |
| Quién puede emparejar | Usuarios con cuenta. Los invitados no. `FOGARR_DEVICE_PAIRING=off` desactiva el emparejamiento en toda la instancia |
| Auditoría | Emparejar y revocar se registran en el historial de seguridad del usuario (visible en `/account`). Por correo solo se avisa de una credencial reutilizada (RF-NUC-172) |

Rutas (todas en el contrato del núcleo): `GET /api/v1/meta` (pública), `POST /api/v1/devices/pairings` (solo con sesión web, nunca con credencial de dispositivo ni clave de API: crea el código de un solo uso; en el flujo A recibe además `codeChallenge`, nombre y plataforma del dispositivo), `POST /api/v1/devices/token` (pública; canjea un código o renueva), `GET /api/v1/me/devices`, `DELETE /api/v1/me/devices/{deviceId}`, `DELETE /api/v1/me/devices/current`, `PUT` y `DELETE /api/v1/me/devices/current/push-token`.

### 5.3 Resolución del actor

`resolveActor(request)` (`apps/server/src/core/auth/`) es el único código que lee credenciales de una petición:

1. Si hay cabecera `Authorization: Bearer`: prefijo `fgd_a_` → dispositivo (`actor.kind = "user"`, con `deviceId`); prefijo `fgr_` → clave de API (`actor.kind = "api"`, validada contra `core_api_key` en cada petición). **La cookie se ignora.** Un *token* inválido, caducado o revocado devuelve 401 sin probar otras vías, y cuenta para el límite de `Bearer` fallidos por IP.
2. Si no, cookie de sesión de Better Auth (`auth.api.getSession({ headers })`) → usuario o invitado, con las comprobaciones de CSRF del apartado 5.1 en mutaciones.
3. Si no, 401 (salvo rutas marcadas `public` en el contrato).

A partir del actor, todo es común: `getHouseholdContext` lee la pertenencia en la BD en cada petición y los servicios no saben por qué vía llegó la llamada. Una credencial de dispositivo da exactamente los mismos permisos que la sesión web del usuario, con dos excepciones que exigen sesión web: administrar la instancia y gestionar la seguridad de la cuenta (contraseña, 2FA, claves de API, emparejar otros dispositivos).

Una **clave de API** resuelve a `{ kind: "api", userId, apiKey: { id, householdId } }`: actúa como el miembro de su usuario (mismos permisos, leídos en cada petición) con las mismas dos excepciones y, además, sin listar ni desvincular dispositivos ni canjear invitaciones. Si está limitada a un hogar, `getHouseholdContext` responde 404 en cualquier otro —el mismo que para un hogar ajeno o inexistente— y la cadena de guardas responde 403 en las rutas sin hogar que no sean `me` y la lista de hogares (lista cerrada `SCOPED_API_KEY_ACCOUNT_ROUTES` de `core/http/api.ts`).

## 6. Secretos y configuración

Toda la configuración es por **variables de entorno**, validadas con zod en `apps/server/src/core/config/env.ts` al arrancar. Si falta algo obligatorio o es inseguro, **el proceso no arranca** y explica por qué. Prefijo `FOGARR_` salvo las estándar (`DATABASE_URL`, `TZ`, `PORT`, `NODE_ENV`, `NODE_OPTIONS`). Se rechazan también los valores de ejemplo de `.env.example` (el secreto, la contraseña de la base de datos y el anfitrión `casa.ejemplo.org` en `FOGARR_URL`), y los mensajes de error salen en español. Toda variable admite la variante `<NOMBRE>_FILE` (ruta a un fichero) para secretos de Docker.

| Variable | Obligatoria | Por defecto | Descripción |
|---|---|---|---|
| `FOGARR_URL` | sí | — | URL pública, p. ej. `https://casa.ejemplo.org` |
| `FOGARR_SECRET` | sí | — | Secreto maestro, mínimo 32 bytes aleatorios (`openssl rand -base64 48`). Se rechazan los valores de ejemplo |
| `DATABASE_URL` | sí | — | `postgresql://fogarr:...@db:5432/fogarr` |
| `PORT` | no | `3000` | Puerto en el que escucha el proceso (dentro del contenedor). El puerto publicado en la máquina es `FOGARR_PORT`, de Compose |
| `FOGARR_DATA_DIR` | no | `/data` | Adjuntos y copias |
| `FOGARR_WEB_DIR` | no | `/app/public` en la imagen; vacío fuera de ella | Carpeta con los estáticos compilados de la web. Vacío = el servidor no sirve la web (desarrollo: la sirve Vite) |
| `FOGARR_INSECURE_COOKIES` | no | `false` | `true` permite la cookie de sesión sin `Secure`, para uso por `http://` en red local |
| `FOGARR_DEFAULT_LOCALE` | no | `es` | `es` \| `gl` \| `en` |
| `FOGARR_DEFAULT_TIMEZONE` | no | `Europe/Madrid` | Zona por defecto de hogares nuevos |
| `FOGARR_DEFAULT_CURRENCY` | no | `EUR` | |
| `FOGARR_SETUP_TOKEN` | no | generado | Código de instalación (RF-NUC-03), de 16 a 256 caracteres. Sin ella, si `FOGARR_URL` no es local el servidor usa uno derivado de `FOGARR_SECRET` y lo escribe en su registro; si es local, `/setup` no pide código. Definida, se pide siempre. Sin efecto una vez completado el asistente. Admite `_FILE` |
| `FOGARR_REGISTRATION` | no | `invite` | `invite` \| `open` \| `closed` |
| `FOGARR_MAX_MEMBERS` | no | `20` | Tope de miembros por hogar |
| `FOGARR_MAX_UPLOAD_MB` | no | `15` | |
| `FOGARR_DISABLED_MODULES` | no | vacío | Módulos retirados en toda la instancia |
| `FOGARR_EPHEMERAL_ENABLED` | no | `false` | Reservada: hogares efímeros e invitados, aplazados sin fecha. Sin efecto en el MVP ni en v1 |
| `FOGARR_WORKER` | no | `inline` | `inline` \| `off` (el servidor solo encola; ejecuta `fogarr worker` en otro contenedor) |
| `FOGARR_TRUST_PROXY` | no | `false` | Fiarse de `X-Forwarded-*` |
| `FOGARR_OCR_PROVIDER` | no | `none` | Lista ordenada con respaldo: `gemini,openrouter` \| `openai-compatible` \| `none` |
| `FOGARR_GEMINI_API_KEY`, `FOGARR_GEMINI_MODEL` | no | —, `gemini-flash-latest` | La clave es obligatoria si `gemini` está en la lista (si falta, el servidor no arranca). Admite `_FILE` |
| `FOGARR_OPENROUTER_API_KEY`, `FOGARR_OPENROUTER_MODEL` | no | —, `xiaomi/mimo-v2.6-flash` | Igual que la anterior, para `openrouter` |
| `FOGARR_OCR_BASE_URL`, `FOGARR_OCR_API_KEY`, `FOGARR_OCR_MODEL` | no | — | Proveedor compatible con la API de OpenAI (p. ej. Ollama local). Con `openai-compatible` en la lista, la URL base (http o https, sin credenciales, consulta ni fragmento) y el modelo son obligatorios; la clave, opcional. La URL solo sale del entorno: ninguna petición la puede cambiar, y no se siguen redirecciones |
| `FOGARR_OCR_TIMEOUT_MS` | no | `30000` | Tiempo máximo por proveedor (1000 a 55000). La cadena entera no pasa de 55 s |
| `FOGARR_OCR_USER_LIMIT`, `FOGARR_OCR_HOUSEHOLD_LIMIT` | no | `10/5m`, `100/24h` | Lecturas de tickets por usuario y por hogar: `<número>/<ventana>` con `s`, `m`, `h` o `d` |
| `FOGARR_OCR_IMAGE_FORMAT` | no | según proveedor | `webp` \| `jpeg`. Formato de la imagen que se envía al OCR. Por defecto WebP (el adjunto almacenado) a `gemini` y `openrouter`, y JPEG convertido en memoria a `openai-compatible` (`02-gastos.md` RF-GAS-22 CA6) |
| `FOGARR_SMTP_URL`, `FOGARR_MAIL_FROM` | no | — | Correo opcional (RF-NUC-92): las dos o ninguna. `smtp://` (STARTTLS exigido) o `smtps://`; sin ruta ni opciones. La URL lleva la clave: admite `_FILE` |
| `FOGARR_HERMES_URL`, `FOGARR_HERMES_SECRET` | no | — | Avisos en Telegram a través de Hermes (RF-NUC-178): las dos o ninguna. La dirección, `http(s)://anfitrión:puerto` sin ruta, por una red privada; el secreto, de 32 caracteres o más, firma cada aviso y admite `_FILE` |
| `FOGARR_SMTP_TLS` | no | `required` | `off` envía sin cifrar, también la clave: solo para un servidor de la propia red |
| `FOGARR_DEVICE_PAIRING` | no | `on` | `on` \| `off`. Permite emparejar la aplicación móvil |
| `FOGARR_PUSH` | no | `expo` | `expo` \| `off`. `expo` usa el servicio push de Expo: **un tercero, sin acuerdo de nivel de servicio**. Con `off` el servidor no envía notificaciones push ni llama a ningún servicio externo por este motivo. `GET /api/v1/meta` anuncia el valor en `features.push`. La URL del servicio está fija en el código (sin variable que la cambie) |
| `FOGARR_PUSH_CONTENT` | no | `generic` | `generic` (el aviso no lleva nombres, importes ni textos del usuario) \| `full` (lleva el texto real, que transita por Expo, Google y Apple) |
| `FOGARR_PUSH_EXPO_ACCESS_TOKEN` | no | — | Solo para quien compila su propia aplicación con su propio proyecto de Expo. **Pendiente**: hoy el servidor no la lee |
| `FOGARR_OIDC_ISSUER`, `FOGARR_OIDC_CLIENT_ID`, `FOGARR_OIDC_CLIENT_SECRET` | no | — | SSO: las tres o ninguna (a medias, el servidor no arranca). El emisor debe ser `https://` (salvo en la propia máquina o con `FOGARR_INSECURE_COOKIES=true`) e idéntico al que publica el proveedor. URL de retorno: `<FOGARR_URL>/api/auth/callback/oidc`. El secreto admite `_FILE` |
| `FOGARR_OIDC_AUTO_REGISTER` | no | `false` | Crear la cuenta en el primer acceso por SSO. Solo tiene efecto con `FOGARR_REGISTRATION=open` |
| `FOGARR_BACKUP_CRON`, `FOGARR_BACKUP_KEEP` | no | `0 3 * * *`, `7` | Copia programada (cron de cinco campos en la zona horaria del proceso, `TZ`) y cuántas automáticas se conservan (1 a 365); `FOGARR_BACKUP_CRON=off` la desactiva y el servidor lo avisa al arrancar |
| `FOGARR_ACTIVITY_RETENTION_DAYS` | no | `730` | |
| `FOGARR_LOG_LEVEL` | no | `info` | |

**Variables que no lee el proceso.** Las de la tabla las valida el servidor. Estas otras solo las interpreta `docker-compose.yml` y no llegan a la aplicación (o llegan vacías):

| Variable de Compose | Por defecto | Para qué |
|---|---|---|
| `POSTGRES_PASSWORD` | — (obligatoria) | Contraseña del usuario `fogarr` de PostgreSQL. Compose la mete en `DATABASE_URL`. PostgreSQL la fija **solo al crear el volumen**: por eso el servicio `db` se niega a arrancar con el valor de ejemplo, y `fogarr db-wait` explica qué hacer si la contraseña no coincide con la del volumen |
| `FOGARR_BIND` | `0.0.0.0` | Dirección de la máquina en la que se publica el puerto. Por defecto, toda la red, sin cifrar (Docker publica los puertos por delante de `ufw`); `127.0.0.1` si hay un proxy inverso en la misma máquina. `docker-compose.https.yml` lo limita siempre a `127.0.0.1` |
| `FOGARR_DOMAIN` | — | Dominio que sirve Caddy con `docker-compose.https.yml` (obligatoria solo con ese fichero) |
| `FOGARR_PORT` | `3000` | Puerto publicado en la máquina (el proceso sigue escuchando en `PORT`) |
| `FOGARR_MEM_LIMIT` | `512m` | `mem_limit` del contenedor `app` (`01-stack.md`, apartado 6) |
| `FOGARR_IMAGE` | `fogarr:local` | Imagen publicada que se usa en lugar de compilar desde el repositorio |

Solo en desarrollo, y tampoco las lee el servidor: `FOGARR_DEV_LAN=true` (Vite escucha en todas las interfaces en vez de solo en `localhost`) y `FOGARR_WEB_SOURCEMAPS=true` (genera los mapas de fuente de la web).

Reglas:

- De `FOGARR_SECRET` se derivan con HKDF claves separadas por propósito (`auth`, `guest`, `settings`, `pairing`, `recovery-codes`); nunca se usa directamente.
- Los tokens al portador (invitaciones, claves de API, enlaces de invitado, códigos de emparejamiento, *tokens* de acceso y de refresco de dispositivos) se guardan **solo como sha256** y se comparan en tiempo constante.
- Las claves de proveedores externos viven solo en el entorno; nunca se envían al cliente ni se registran. `pino` se configura con redacción de `authorization`, `cookie`, `password`, `token`, `*.apiKey`.
- El repositorio nunca contiene `.env`; sí `.env.example` completo y comentado en español.
- **Sin telemetría**, ni en el servidor ni en la aplicación móvil (sin analítica ni informes de fallos a terceros). El servidor no llama a servicios externos salvo los que el administrador configure (OCR, SMTP, OIDC) y **una excepción activa por defecto**: el servicio push de Expo (un tercero sin acuerdo de nivel de servicio), al que solo se llama cuando hay dispositivos emparejados con notificaciones activadas, con contenido genérico por defecto, y que se desactiva con `FOGARR_PUSH=off` (`05-clientes-y-api.md`, apartado 5.4). El asistente `/setup` y la pantalla de administración lo explican.
- La aplicación móvil solo se comunica con el servidor emparejado y con los servicios push del sistema (FCM/APNs a través de Expo). No lleva ninguna clave ni secreto del servidor.

## 7. Subida de archivos

1. **Destino**: `${FOGARR_DATA_DIR}/attachments/<householdId>/<aaaa>/<mm>/<attachmentId>.<ext>` y miniatura `<attachmentId>.thumb.webp`. **Nunca dentro de la carpeta de estáticos de la web** (en killbill los tickets son URL públicas adivinables; aquí no). La interfaz `StorageDriver` (`put`, `get`, `delete`, `stat`) deja preparado un controlador S3 futuro; v1 solo implementa `local`.
2. **Entrada única**: `POST /api/v1/households/{householdId}/attachments` (`multipart/form-data`, permiso `core.attachment.upload`), igual para web y aplicación; acepta `Idempotency-Key` para que los reintentos de la cola de subida del móvil no dupliquen. Ningún módulo acepta ficheros por su cuenta.
3. **Validación**: tamaño ≤ `FOGARR_MAX_UPLOAD_MB` (lo corta primero `bodyLimit` de Hono, antes de leer el cuerpo entero, y lo comprueba después el servicio); tipo detectado por **bytes mágicos** con `file-type` (se ignoran la extensión y el `Content-Type` del cliente); lista blanca: `image/jpeg`, `image/png`, `image/webp`, `application/pdf`. HEIC no se acepta en servidor: el cliente convierte y comprime a JPEG antes de subir, a 2560 px de lado mayor (web: `<input accept="image/*" capture="environment">` + reescalado en `canvas`; aplicación: cámara nativa + `expo-image-manipulator`).
4. **Normalizado**: las imágenes se recodifican con `sharp` (rotación según EXIF, **eliminación de metadatos** incluida la ubicación, lado mayor 2560 px, WebP calidad 82) y se genera miniatura de 400 px. Los PDF se guardan tal cual.
5. **Nombre en disco** = identificador generado; el nombre original solo se guarda en BD y se sanea al devolverlo. La clave solo admite minúsculas, cifras y guion bajo (de 8 a 64 caracteres por identificador), sin puntos ni separadores. El guion bajo lo llevan los identificadores que da la importación de killbill (`07-migracion-desde-killbill.md` §3.1: hogares personales `p_<userId>` y tickets `kb_<hash>`). Los tickets importados pasan por este mismo normalizado (apartado 4), con `storeImportedImage` de `@/core/attachments`.
6. **Descarga**: `GET .../attachments/{id}/content` con actor autenticado (cookie en la web, `Authorization` en la aplicación) y pertenencia al hogar; nunca hay URL públicas ni firmadas; cabeceras `Content-Type` de la BD, `X-Content-Type-Options: nosniff`, `Content-Disposition: inline` para imágenes y `attachment` para PDF, `Cache-Control: private, max-age=31536000, immutable`. Se comprueba que la ruta resuelta queda dentro de `FOGARR_DATA_DIR`.
7. **Límites**: 30 subidas por minuto y usuario (el vaciado de la cola sin conexión de la aplicación respeta el 429 y reintenta). Los miembros `GUEST` comparten además un tope de 50 subidas al día por hogar. Cuota opcional por hogar, o para todos en los ajustes de la instancia (`/admin`): 413 `QUOTA_EXCEEDED`.
8. **Limpieza**: adjuntos sin enlace tras 24 h y adjuntos con borrado lógico tras 30 días se eliminan en el trabajo `core.attachments.purge`.
9. **OCR**: el módulo de Gastos envía al proveedor la imagen normalizada (WebP) leída con `openStream`, o una conversión a JPEG hecha en memoria para los proveedores que no aceptan WebP (`02-gastos.md` RF-GAS-22 CA6); la respuesta del modelo se trata como **entrada no fiable** y se valida con zod antes de mostrarla para confirmación.

## 8. Requisitos de proyecto open source auto-alojado

### 8.1 Licencia

**AGPL-3.0-or-later** para todo el repositorio: servidor, aplicación móvil y paquetes compartidos (fichero `LICENSE`, campo `"license"` de cada `package.json` y cabecera SPDX solo en ficheros de entrada). Motivo: es una aplicación de servidor; la AGPL garantiza que quien la ofrezca modificada como servicio publique sus cambios, y es la elección habitual en este nicho. Todas las dependencias fijadas en `01-stack.md` son compatibles. **Confirmada por el usuario** junto con el permiso adicional para tiendas (`docs/decisiones/0008-decisiones-de-alcance.md`, punto 8); la alternativa MIT queda descartada.

**Publicación en tiendas.** Las condiciones de la App Store imponen restricciones de uso que chocan con las licencias GPL/AGPL cuando quien publica no es titular de todo el código. Para poder publicar la aplicación sin depender de cada contribuyente:

- El repositorio incluye `LICENSE-APP-STORE.md` con un **permiso adicional (AGPL, sección 7)** que autoriza distribuir `apps/mobile` y `packages/` a través de tiendas de aplicaciones aunque sus condiciones añadan restricciones.
- `CONTRIBUTING.md` exige que toda contribución se haga bajo AGPL-3.0-or-later **con ese permiso adicional**. La firma DCO en cada commit (`Signed-off-by`) **no se exige por ahora**: el usuario la ha retirado hasta que haya colaboradores externos (`docs/decisiones/0008-decisiones-de-alcance.md`, punto 8).
- Las dependencias de la aplicación son MIT, ISC, BSD o Apache-2.0; no se admite ninguna dependencia GPL/AGPL de terceros en `apps/mobile` ni en `packages/`.

La licencia y el permiso están decididos. Queda una tarea: la **revisión legal** del texto del permiso, y decidir cómo se acredita el origen de las contribuciones (DCO u otra fórmula), antes de aceptar la primera contribución externa.

Ficheros de comunidad en la raíz: `README.md` (instalación en 5 minutos), `CONTRIBUTING.md`, `SECURITY.md` (cómo comunicar vulnerabilidades en privado), `CHANGELOG.md` (formato Keep a Changelog), `CODE_OF_CONDUCT.md`.

### 8.2 Instalación

Requisito de producto: **dos ficheros y un comando**.

```yaml
# docker-compose.yml
services:
  app:
    image: ghcr.io/OWNER/fogarr:1
    restart: unless-stopped
    ports: ["${FOGARR_BIND:-0.0.0.0}:3000:3000"]
    environment:
      FOGARR_URL: ${FOGARR_URL}
      FOGARR_SECRET: ${FOGARR_SECRET}
      DATABASE_URL: postgresql://fogarr:${POSTGRES_PASSWORD}@db:5432/fogarr
    volumes: ["fogarr_data:/data"]
    depends_on: { db: { condition: service_healthy } }
    healthcheck: { test: ["CMD", "node", "/app/healthcheck.js"], interval: 30s }
    mem_limit: 512m          # recomendado; el montón de Node va limitado a 256 MB por defecto
  db:
    image: postgres:18-alpine
    restart: unless-stopped
    environment: { POSTGRES_USER: fogarr, POSTGRES_DB: fogarr, POSTGRES_PASSWORD: "${POSTGRES_PASSWORD}" }
    volumes: ["fogarr_db:/var/lib/postgresql"]
    healthcheck: { test: ["CMD-SHELL", "pg_isready -U fogarr"], interval: 10s }
volumes: { fogarr_data: {}, fogarr_db: {} }
```

- `.env` mínimo: `FOGARR_URL`, `FOGARR_SECRET`, `POSTGRES_PASSWORD`.
- La imagen contiene el servidor compilado (`apps/server/dist`), **un único árbol** de dependencias de producción y los estáticos de la web (`apps/web/dist` en `/app/public`); la aplicación móvil no forma parte de ella. No lleva pnpm, `tsx`, código fuente ni dependencias de desarrollo. Imagen multi-arquitectura (`amd64`, `arm64`), usuario no root (uid 1001), volumen nombrado `/data` con propietario correcto (lección del `EACCES` de killbill). Construcción, presupuesto de tamaño (≤ 350 MB, el CI falla por encima de 450 MB) y objetivos de memoria: `01-stack.md`, apartado 6.
- **Requisitos mínimos**: se publican en [`docs/instalacion.md`](../instalacion.md) a partir de mediciones reales en una Raspberry Pi 4 o un NAS equivalente, antes de la primera versión pública.
- El proxy inverso y el TLS son responsabilidad del usuario; [`docs/instalacion.md`](../instalacion.md) trae Caddy ya preparado (`docker-compose.https.yml`), un ejemplo de Nginx y lo que debe cumplir cualquier otro (entre otras cosas, no registrar accesos: `/i/{token}` lleva el token en la URL y se repite en el *referer*). **HTTPS es lo recomendado y es obligatorio fuera de casa**: la aplicación móvil solo acepta `http://` hacia redes locales. La web funciona también por `http://` en una red local (con `FOGARR_INSECURE_COOKIES=true`): ninguna de sus funciones exige un contexto seguro. Para usar la aplicación fuera de casa, el servidor debe ser alcanzable desde el móvil (dominio público con TLS, o VPN tipo WireGuard/Tailscale).
- El proxy inverso debe dejar pasar la cabecera `Authorization`, las respuestas en *streaming* (SSE) y cuerpos de hasta `FOGARR_MAX_UPLOAD_MB`.
- **La aplicación móvil no se instala con el servidor**: se descarga de App Store, Google Play o GitHub Releases y se empareja desde `/account/devices` (código QR). El final de `/setup` lo indica.
- **La web va dentro de la imagen**: no hay un segundo contenedor ni un servidor web aparte; el proceso de Node sirve los estáticos y devuelve `index.html` para las rutas de la SPA. Quien ponga delante un proxy con caché no debe cachear `index.html`.
- Primer arranque: `/setup` crea al administrador de la instancia y su primer hogar `HOME`.
- `GET /api/health` devuelve `{ status, version, db }` sin autenticación. `GET /api/v1/meta` (también pública) es la que usa la aplicación para reconocer el servidor y negociar versiones.

### 8.3 Copias de seguridad

Qué hay que guardar: **la base de datos y el volumen `/data`**. Nada más tiene estado.

- **Automática**: trabajo `core.backup.run` según `FOGARR_BACKUP_CRON` (por defecto a las 03:00). Genera `${FOGARR_DATA_DIR}/backups/fogarr-<versión>-<fecha>.sql.gz` con `pg_dump` (la imagen incluye `postgresql-client` de la misma versión mayor) y conserva las últimas `FOGARR_BACKUP_KEEP` (la rotación solo cuenta y borra las automáticas). El fichero se escribe como `.partial`, se comprueba entero y se renombra: una copia fallida no deja ningún fichero con nombre de copia ni borra las anteriores, y el resultado de la última queda en `core_instance_setting` (`lastBackup`). Carpeta 700, ficheros 600; la contraseña de la base de datos viaja a `pg_dump` y `psql` por el entorno (`PGPASSWORD`), nunca en los argumentos ni en los registros. El esquema `pgboss` (colas) no entra en la copia. Los adjuntos ya están en `/data`: copiar ese volumen fuera de la máquina es tarea del usuario (se documenta con restic y rsync).
- **Manual**: `docker compose exec app fogarr backup [--with-attachments]` (con adjuntos produce un `.tar` con volcado + ficheros; se llaman `fogarr-manual-<versión>-<fecha>` y la rotación no las borra) y `fogarr restore <fichero>`, con el servidor parado: `docker compose stop app && docker compose run --rm --no-deps --entrypoint fogarr app restore /data/backups/<fichero>`. Dice qué va a hacer y pide confirmación (sin terminal, `--yes`; sobre una base con usuarios u hogares, además `--overwrite`), restaura en una transacción (si falla, la base queda como estaba), aparta los adjuntos anteriores en vez de borrarlos y rechaza copias corruptas, ajenas, de una versión posterior o con migraciones desconocidas ([`0009`](../decisiones/0009-trabajos-y-copias.md)).
- **Pedida en `/admin/backups`**: `fogarr-web-<versión>-<fecha>.sql.gz`, solo la base de datos. Se conservan las 5 últimas; la rotación de cada clase solo borra de las suyas, y solo tras una copia correcta.
- **Previa a cada actualización**: véase 8.4.
- **Exportación por hogar** (portabilidad, permiso `core.household.export`): ZIP con un JSON por módulo (cada módulo implementa `providers.export`) y los adjuntos. Sirve también como vía de salida de la plataforma.
- El procedimiento de restauración está probado: una prueba de integración del CI (`apps/server/scripts/backup/backup.int.test.ts`, con `pg_dump` y `psql` 18) hace copia → base vacía → restauración y compara todas las tablas fila a fila y los adjuntos byte a byte; `pnpm image:check` repite el ciclo dentro del contenedor y comprueba que un usuario anterior inicia sesión.

### 8.4 Actualizaciones y migraciones automáticas

- Versionado **SemVer** del servidor (etiquetas de git `v1.4.2`). La aplicación móvil tiene su propio SemVer y sus propias etiquetas (`mobile-v1.6.0`); la compatibilidad entre ambos la gobierna la revisión de la API, no el número de versión (`05-clientes-y-api.md`, apartado 3). Etiquetas de imagen: `1.4.2` (inmutable), `1.4`, `1` y `latest`. Se recomienda fijar la mayor (`:1`). Actualizar es `docker compose pull && docker compose up -d`.
- `docker/entrypoint.sh`, en este orden: (1) valida el entorno; (2) espera a PostgreSQL; (3) compara la versión guardada en `core_instance_setting` con la de la imagen: si es **mayor** que la de la imagen, aborta (no hay degradaciones; hay que restaurar copia); (4) si hay migraciones pendientes, hace **volcado previo** a `/data/backups/pre-migrate-<versiónAnterior>-<fecha>.sql.gz` (se conservan 3); (5) `fogarr migrate` aplica las migraciones SQL pendientes de `/app/migrations` (toma un bloqueo consultivo de sesión, seguro con varias réplicas; una transacción por migración; aborta sin tocar nada si una migración ya aplicada ha cambiado, si la base de datos tiene una que la imagen no conoce o si aparece una anterior a la última aplicada de su propietario; reglas en `04-convenciones.md`, apartado 5) y, si termina bien, `fogarr post-migrate` guarda la versión del servidor; (6) `fogarr seed`, idempotente, con los datos de sistema de cada módulo; (7) arranca `node /app/dist/main.js`. Todos los pasos usan el mismo paquete compilado y el mismo `node_modules`: `fogarr` es `node /app/dist/cli.js`, y la migración la aplica esa misma CLI con `pg`, sin herramientas de terceros. Si un paso falla, el contenedor termina con error legible y **no arranca**; los datos quedan como estaban más el volcado previo.
- Migraciones **solo hacia delante**, con el patrón expandir/contraer cuando hay cambios incompatibles (reglas en `04-convenciones.md`). Las migraciones de datos largas se ejecutan como trabajos en segundo plano, no en el arranque.
- Saltos entre versiones mayores: el `CHANGELOG.md` indica si hay que pasar por una versión intermedia; el punto 3 lo hace cumplir con una versión mínima de origen.
- **Subir de versión mayor de PostgreSQL** no es cambiar la etiqueta de la imagen `db`: el directorio de datos no es compatible entre versiones mayores. El procedimiento documentado y probado en CI es `fogarr backup` → parar → levantar la versión nueva con un volumen vacío → `fogarr restore`. La imagen de fogarr lleva `postgresql-client` de la versión mayor recomendada (18) y `pg_dump` exige que el cliente no sea más antiguo que el servidor: el arranque comprueba la versión del servidor de base de datos y **avisa con claridad** si es más nueva que el cliente incluido (las copias automáticas fallarían).
- Aviso de nueva versión: **desactivado por defecto** (no se llama a ningún servidor). Opcional con `FOGARR_UPDATE_CHECK=true`, que consulta la API pública de versiones del repositorio.
- **Actualizar el servidor nunca debe romper las aplicaciones ya instaladas**: dentro de `/api/v1` solo hay cambios aditivos, verificados en CI con `pnpm api:check`. A la inversa, una aplicación más nueva que el servidor oculta lo que este no soporta y, si el servidor queda fuera del margen de 12 meses, pide actualizarlo.
- CI del proyecto: lint, límites de módulos y paquetes, tipos, compatibilidad del contrato de API, pruebas unitarias y de integración, e2e web contra el servidor compilado, pruebas de la aplicación (`jest-expo`), construcción de la imagen con **comprobación del presupuesto de tamaño** y prueba de humo (arranca con una base vacía, migra y responde a `/api/health` y a `/`), construcción multi-arquitectura y publicación en GHCR al etiquetar `v*`; compilación y envío a tiendas con EAS al etiquetar `mobile-v*`.

### 8.5 Migración desde killbill

Comando `fogarr import-killbill --source mysql://... --uploads /ruta/a/uploads [--dry-run]` (código en `apps/server/scripts/import-killbill/`):

- Idempotente: conserva los identificadores de killbill, de modo que relanzarlo no duplica.
- Orden: usuarios → hogares (`Couple`) y hogares personales → miembros → datos de Gastos y Listas → ficheros de `public/uploads` convertidos en adjuntos enlazados.
- Verificación obligatoria al final: para cada espacio, los saldos por miembro calculados en fogarr deben coincidir al céntimo con los de killbill, y la suma por hogar debe ser cero; si no, la importación se revierte.
- Las contraseñas (bcrypt) siguen siendo válidas; las sesiones y los tokens MCP de killbill no se migran. Tras migrar, cada persona empareja su móvil con el servidor de fogarr.
- **Cuándo**: la migración definitiva es un hito propio, sin fecha ni fase, cuando haya una versión final que satisfaga al usuario y se cumplan sus condiciones mínimas (`docs/decisiones/0014-nucleo-amplio-y-hoja-de-ruta.md`, decisión 7); antes solo hay migraciones de ensayo.
- Los espacios efímeros se migran como hogares `GROUP` archivados; las liquidaciones de 0 € no se migran y se listan en el informe.
- El detalle campo a campo pertenece a la especificación del módulo de Gastos.

## 9. Decisiones abiertas para el usuario

1. ~~Licencia: AGPL-3.0-or-later frente a MIT~~ **Decidido** (`0008`, punto 8): AGPL-3.0-or-later.
2. **`COUPLE` → `HOME`**: se asume que el espacio de pareja actual es «la casa». Si algún espacio de pareja de la instancia no lo es, tras migrar se queda igualmente como `HOME` (se pueden desactivar módulos).
3. **Hogar personal real** en lugar del modo individual virtual: simplifica el modelo, pero el usuario verá «Personal» como un hogar más en el selector. *Confirmado el 2026-12-20, también para las cuentas `LIMITED`.*
4. **Privacidad dentro del hogar** (p. ej. gastos que un miembro no quiere mostrar a la familia). *Confirmado el 2026-12-20: solo Listas tiene registros privados.* v1 lo resuelve enviándolos al hogar personal; no hay registros privados dentro de un hogar `HOME` salvo que un módulo lo especifique.
5. ~~Licencia y tiendas~~ **Decidido** (`0008`, punto 8): AGPL con el permiso adicional para tiendas de aplicaciones (apartado 8.1). La revisión legal del permiso queda como tarea antes de aceptar contribuciones externas.
6. ~~Notificaciones push a través del servicio de Expo~~ **Decidido** (`0008`, punto 7): activas por defecto con contenido genérico. Es la única llamada saliente no configurada por el administrador y depende de un tercero sin acuerdo de nivel de servicio (`05-clientes-y-api.md`, apartado 5.4); `FOGARR_PUSH=off` la evita.
7. **Sin inicio de sesión dentro de la aplicación**: el emparejamiento pasa siempre por la web del servidor. Es más seguro y evita duplicar 2FA y SSO, a cambio de un paso por el navegador la primera vez.
