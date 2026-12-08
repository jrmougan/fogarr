# 04 · Espacios, autenticación y autorización en killbill

Ingeniería inversa del comportamiento **actual** de killbill (`/Users/jeromo/Dev/killbill`) en el área de espacios, sesión, invitaciones, invitados, instalación inicial, administración y reglas de permisos. Todas las rutas de archivo son relativas a la raíz de killbill.

**Convención de fiabilidad**

- **[C]** Verificado leyendo el código de producción.
- **[T]** Además cubierto por un test (unitario Vitest junto al código).
- **[S]** Suposición o inferencia no confirmada en ejecución.

No se ha ejecutado la aplicación ni los tests: todo lo marcado [C]/[T] procede de lectura de código, no de pruebas dinámicas.

---

## 1. Resumen funcional

killbill es una instancia **cerrada** (no hay registro libre) en la que cada usuario puede pertenecer a **varios espacios** a la vez. Un espacio es la unidad que agrupa gastos, liquidaciones, presupuestos, categorías y listas compartidas.

- **Cuatro tipos de espacio**, elegidos al crear y nunca inferidos del número de miembros: `INDIVIDUAL` (virtual, sin fila en base de datos), `COUPLE` (máximo 2), `GROUP` (máximo 20) y `EPHEMERAL` (máximo 20, con fecha orientativa de fin, único tipo que admite invitados sin cuenta).
- **Ciclo de vida**: `ACTIVE` → `SETTLING` → `ARCHIVED`. Solo `ACTIVE` admite escrituras; `ARCHIVED` es terminal en la política.
- **Pertenencia** mediante `Membership` (rol `OWNER`/`ADMIN`/`MEMBER`/`GUEST`, estado `ACTIVE`/`LEFT`/`REMOVED`). Nunca se borra físicamente una pertenencia: salir es `LEFT`, expulsar es `REMOVED`.
- **Sesión**: JWT HS256 firmado con `JWT_SECRET`, guardado en la cookie HttpOnly `session_token`. Tres clases de token: sesión normal (7 días), sesión de invitado (`kind:'guest'`, 72 h deslizantes con tope en la fecha de fin del espacio) y token MCP (`kind:'mcp'`, 90 días por defecto).
- **Tres mecanismos de invitación** que conviven:
  1. `InviteCode`: código de 8 hex creado por el administrador de la instancia; autoriza **crear una cuenta** (un solo uso, 7 días).
  2. `Couple.code`: código clásico de 6 hex, permanente y rotable, para **unirse a un espacio** `COUPLE`/`GROUP`.
  3. `GroupInvite`: enlace con token de 256 bits guardado solo como hash, con caducidad obligatoria, usos máximos y revocación. Clase `MEMBER` (usuarios registrados) o `GUEST` (crea un usuario sombra).
- **Consentimiento explícito**: iniciar sesión o registrarse con un código en la URL nunca une a nadie a un espacio en silencio; se pasa por la pantalla `/i/[token]`.
- **Primera instalación**: `/setup` crea el primer usuario administrador solo si la tabla de usuarios está vacía.
- **Administración de instancia**: el único poder de `User.isAdmin` es gestionar los `InviteCode` en `/admin`.
- Todo el flujo de invitados y efímeros está detrás de la variable `EPHEMERAL_SPACES_ENABLED` (apagada por defecto).

---

## 2. Entidades y campos

Fuente: `prisma/schema.prisma` [C].

### 2.1 `Couple` (el espacio; nombre heredado)

| Campo | Tipo | Notas |
|---|---|---|
| `id` | cuid | |
| `name` | string nulo | Por defecto según tipo al crear |
| `code` | string único | 6 hex en mayúsculas (`randomBytes(3)`), código clásico de unión |
| `type` | `SpaceType` | Por defecto `COUPLE` |
| `status` | `SpaceStatus` | Por defecto `ACTIVE` |
| `archivedAt` | fecha nula | Se sella al archivar y se limpia al volver a `ACTIVE` |
| `expiresAt` | fecha nula | Solo `EPHEMERAL`; sugerencia de cierre, sin cron |
| `createdById` | FK `User` nula | Auditoría; `onDelete: SetNull` |
| `createdAt` | fecha | |

Índice `(status, expiresAt)`. Relaciones en cascada desde el espacio: memberships, expenses, settlements, tags, budgets, categories, recurringSeries, accounts, ledgerTransactions, groupInvites, shoppingLists.

### 2.2 `Membership`

| Campo | Tipo | Notas |
|---|---|---|
| `groupId` | FK `Couple` | `onDelete: Cascade` |
| `userId` | FK `User` | `onDelete: Cascade` |
| `role` | `OWNER` \| `ADMIN` \| `MEMBER` \| `GUEST` | Por defecto `MEMBER`. `GUEST` va al final del enum (no reordenar) |
| `status` | `ACTIVE` \| `LEFT` \| `REMOVED` | Por defecto `ACTIVE` |
| `guestTokenHash` | string nulo, único | sha256 del enlace personal de recuperación del invitado |
| `joinedAt` | fecha | Determina el orden de miembros |
| `leftAt` | fecha nula | |

Único `(groupId, userId)`; índices por `groupId`, `userId` y `(groupId, status)`.

### 2.3 `User` (campos relevantes al área)

`id`, `name`, `email` (nulo, único), `password` (nulo, hash bcrypt de coste 10), `pin` (nulo; solo lo escribe el seed, ningún código lo lee [C]), `avatar` (emoji), `isAdmin` (administrador de instancia), `isGuest` (usuario sombra: `email`/`password` nulos), `upgradedAt` (momento en que un invitado pasó a cuenta real), `createdAt`.

### 2.4 `GroupInvite`

`id`, `groupId` (cascada), `tokenHash` (único, sha256 hex), `tokenPrefix` (8 primeros caracteres del token), `kind` (`MEMBER` \| `GUEST`), `maxUses`, `usedCount` (por defecto 0), `expiresAt` (obligatorio), `revokedAt` (nulo), `createdById`, `createdAt`.

### 2.5 `InviteCode` (invitación de registro del administrador)

`id`, `code` (único, 8 hex mayúsculas), `createdAt`, `usedAt`, `expiresAt` (nulo), `createdById`, `usedById` (nulo, único).

### 2.6 Enumerados

- `SpaceType`: `INDIVIDUAL`, `COUPLE`, `GROUP`, `EPHEMERAL`.
- `SpaceStatus`: `ACTIVE`, `SETTLING`, `ARCHIVED`.
- `InviteKind`: `MEMBER`, `GUEST`.
- `MembershipRole`: `OWNER`, `ADMIN`, `MEMBER`, `GUEST`.
- `MembershipStatus`: `ACTIVE`, `LEFT`, `REMOVED`.

### 2.7 Cookies

| Cookie | Contenido | Atributos |
|---|---|---|
| `session_token` | JWT | HttpOnly, `secure` solo en producción, `sameSite=lax`, `path=/`, `maxAge` 7 días (normal) o 72 h (invitado) |
| `active_group` | id del espacio activo | HttpOnly, `sameSite=lax`, `path=/`, 1 año. **Sin** atributo `secure`. Es solo preferencia de interfaz |
| `user_id` | (heredada, insegura) | Solo se **borra** en login, registro, logout, canje de invitado y upgrade |

### 2.8 Carga del JWT

| Clase | Claims | Caducidad |
|---|---|---|
| Sesión normal | `userId`, `email`, `isAdmin`, `iat`, `exp` | 7 días fijos |
| Invitado | `userId`, `kind:'guest'`, `groupId`, `role`, `hardCap?` (segundos epoch = `expiresAt` del espacio), `iat`, `exp` | `min(ahora + 72 h, hardCap)` |
| MCP | los de sesión normal + `kind:'mcp'` | `MCP_TOKEN_TTL_DAYS` días (90 por defecto, máximo 365) |

---

## 3. Reglas de negocio

### 3.1 Tipos de espacio y límites

- **RN-01** [C][T] El tipo se elige al crear y nunca se deduce del número de miembros. Tipos creables por API: `COUPLE`, `GROUP`, `EPHEMERAL`. `INDIVIDUAL` es virtual: no existe fila `Couple`; se representa con gastos de `visibility=PERSONAL` y `ownerId`. — `src/app/api/spaces/route.ts`, `src/lib/space-policy.ts`.
- **RN-02** [C][T] Máximo de miembros `ACTIVE` por tipo: `INDIVIDUAL` 1, `COUPLE` 2, `GROUP` 20, `EPHEMERAL` 20 (`MAX_GROUP_MEMBERS = 20`). — `src/lib/space-policy.ts` (`SPACE_CAPS`), `src/lib/membership.ts`.
- **RN-03** [C][T] El único cambio de tipo permitido es `COUPLE` → `GROUP` («Convertir en grupo»). Cualquier otro devuelve `INVALID_UPGRADE` (400). — `space-policy.ts` (`assertTypeUpgrade`), `src/app/api/spaces/[id]/route.ts`.
- **RN-04** [C][T] Solo `EPHEMERAL` admite invitados (`allowsGuests`). — `space-policy.ts`.
- **RN-05** [C][T] La unión como miembro registrado (código clásico o enlace `MEMBER`) solo se permite en espacios `COUPLE`/`GROUP` en estado `ACTIVE` (`joinByCodeAllowed`). `EPHEMERAL` solo admite entrada por enlace `GUEST`. — `space-policy.ts`.
- **RN-06** [C][T] La política declara que `EPHEMERAL` veta presupuestos y gastos recurrentes (`allowsBudgetsAndRecurring`), pero **ningún handler invoca ese predicado**: es una regla declarada y probada, no aplicada. Lo mismo ocurre con `assertHasRoom` y `capFor`: las rutas comparan directamente contra `SPACE_CAPS`. — `space-policy.ts`; búsqueda en `src/` sin llamadas fuera del propio módulo y su test.
- **RN-07** [C] Al crear un espacio el creador recibe una pertenencia `OWNER`/`ACTIVE` en la misma transacción, y el espacio pasa a ser el activo (cookie `active_group`). Nombre por defecto: «Mi pareja» (`COUPLE`), «Mi viaje» (`EPHEMERAL`), «Mi grupo» (resto). — `src/app/api/spaces/route.ts`.
- **RN-08** [C] `expiresAt` solo se acepta en `EPHEMERAL`; en otros tipos se ignora. No se valida que esté en el futuro y no se puede modificar después (el `PATCH` no lo admite). Es una sugerencia de cierre: no hay cron que archive al vencer. — `src/app/api/spaces/route.ts`, `src/lib/space-ui.ts` (`daysUntil`).
- **RN-09** [C] Un usuario puede crear o pertenecer a un número ilimitado de espacios; no hay bloqueo «ya estás en un grupo». — `src/app/api/couple/route.ts`, `src/app/api/couple/join/route.ts`.

### 3.2 Ciclo de vida

- **RN-10** [C][T] Transiciones permitidas: `ACTIVE` → `SETTLING` | `ARCHIVED`; `SETTLING` → `ACTIVE` | `ARCHIVED`; `ARCHIVED` → ninguna (terminal). La identidad (mismo estado) se rechaza. Error `INVALID_TRANSITION` (400). — `space-policy.ts`.
- **RN-11** [C][T] Un espacio solo es escribible en `ACTIVE`. En otro estado, `assertSpaceWritable` lanza `SPACE_NOT_WRITABLE` con HTTP **409** y mensaje distinto para `SETTLING` («se está liquidando») y `ARCHIVED` («archivado (solo lectura)»). — `space-policy.ts`.
- **RN-12** [C] Al pasar a `ARCHIVED` se sella `archivedAt = ahora`; al volver a `ACTIVE` se pone a nulo. — `src/app/api/spaces/[id]/route.ts`.
- **RN-13** [C] «Cerrar para liquidar» (`settle-up`): pasa `ACTIVE` → `SETTLING` y crea liquidaciones `PENDING` (método `CASH`) solo por lo que debe **quien llama**, calculadas desde el ledger. Es idempotente (no duplica una `PENDING` igual al mismo acreedor) y se puede relanzar estando ya en `SETTLING`. En `ARCHIVED` devuelve 409. — `src/app/api/spaces/[id]/settle-up/route.ts`.
- **RN-14** [C] Si el último miembro `ACTIVE` sale por la ruta heredada `couple/unlink`: con historial (algún gasto o liquidación) el espacio se **archiva**; sin historial se **borra físicamente**. Esto no ocurre por la ruta nueva `DELETE members` (ver RN-22). — `src/app/api/couple/unlink/route.ts`.
- **RN-15** [C] Los espacios archivados se conservan indefinidamente. Existe un endpoint de purga (`/api/cron/purge`) funcional pero sin programador que lo invoque. — `src/app/api/cron/purge/route.ts`.

### 3.3 Roles y pertenencia

- **RN-16** [C] Roles de espacio: `OWNER`, `ADMIN`, `MEMBER`, `GUEST`. **No existe ningún endpoint ni acción que asigne `ADMIN` ni que transfiera `OWNER`**: `ADMIN` se comprueba en muchas puertas pero en la práctica nadie lo obtiene desde la aplicación. — búsqueda en `src/`; solo hay lecturas del rol.
- **RN-17** [C] Asignación de rol al entrar: creador → `OWNER`; unión por código o enlace → `MEMBER`; canje de enlace `GUEST` → `GUEST`; registro con código de un espacio que tiene 0 miembros activos → `OWNER`. — `spaces/route.ts`, `couple/join/route.ts`, `invites/claim/route.ts`, `src/app/register/actions.ts`.
- **RN-18** [C] Operaciones reservadas a `OWNER`/`ADMIN`: cambiar estado, convertir tipo, renombrar, rotar código, crear/listar/revocar enlaces, cerrar para liquidar, expulsar miembros y gestionar categorías del espacio. — `src/app/api/spaces/[id]/**`.
- **RN-19** [C] Cualquier miembro `ACTIVE` no invitado puede abandonar el espacio (estado → `LEFT`, `leftAt = ahora`), también en `SETTLING`/`ARCHIVED`. — `src/app/api/spaces/[id]/members/[userId]/route.ts`.
- **RN-20** [C] Expulsar a otro miembro (estado → `REMOVED`) exige `OWNER` o `ADMIN`; solo un `OWNER` puede quitar a otro `OWNER`. — ídem.
- **RN-21** [C] Nunca se borra físicamente una pertenencia ni un usuario con contabilidad asociada. Al expulsar con `?anonymize=true` se sustituye el nombre por «Invitado», **solo** si el usuario objetivo es sombra (`isGuest=true`); en cuentas reales no hace nada aunque la respuesta diga `anonymized: true`. — ídem.
- **RN-22** [C] La ruta nueva de salida no comprueba si quien sale es el último `OWNER` ni el último miembro: un espacio puede quedar sin propietario o sin miembros activos y en estado `ACTIVE`. — ídem.
- **RN-23** [C] El orden de miembros es `joinedAt` ascendente y luego `userId` ascendente. Es crítico: el reparto determinista de céntimos sobrantes depende de él. — `src/lib/membership.ts` (`getGroupMembers`).
- **RN-24** [C] Espacio activo: el de la cookie `active_group` si el usuario tiene pertenencia `ACTIVE` en él; si no, el «primario» (pertenencia activa más antigua, desempate por `groupId`). Una cookie manipulada u obsoleta se ignora. — `membership.ts` (`getActiveGroup`, `getPrimaryGroup`).
- **RN-25** [C] Cambiar de espacio activo valida pertenencia `ACTIVE`, escribe la cookie (1 año) y revalida todo el layout. — `src/app/actions/group.ts`.

### 3.4 Autorización

- **RN-26** [C] Diseño declarado: se autoriza **contra el espacio del recurso**, nunca contra la cookie `active_group`, y el rol se lee de la fila `Membership`, nunca del JWT. — `src/lib/authz.ts` (`requireSpaceAccess`).
- **RN-27** [C] Orden de comprobaciones de `requireSpaceAccess(ctx, groupId, opciones)` y resultado:
  1. Sin sesión → 401 «Unauthorized».
  2. `groupId` vacío → 400.
  3. Sesión de invitado y `allowGuest` falso → 403 «Acción no permitida para invitados».
  4. Sesión de invitado y `groupId` distinto del de su JWT → 403.
  5. Espacio inexistente → 404.
  6. Sin pertenencia o pertenencia no `ACTIVE` → 403 «No perteneces a este espacio».
  7. Rol `GUEST` en base de datos y `allowGuest` falso → 403.
  8. `roles` indicado y el rol no está incluido → 403 «No tienes permisos para esta acción».
  9. `allowArchived` falso y espacio no `ACTIVE` → 409 `SPACE_NOT_WRITABLE`.
  10. Correcto → `{ userId, space, membership, role, isGuest }`.
- **RN-28** [C] Valores por defecto: `allowGuest=false` (los invitados se deniegan salvo permiso explícito) y `allowArchived=false` (se exige `ACTIVE`). Si no se pasa `roles`, vale cualquier miembro activo.
- **RN-29** [C] Los únicos handlers que admiten invitados (`allowGuest: true`) son: saldo del espacio (`GET /api/spaces/[id]/balance`), lectura de categorías del espacio (`GET /api/spaces/[id]/categories`) y líneas de ticket (`/api/expenses/[id]/receipt-lines`).
- **RN-30** [C] **La regla RN-26 no se cumple en todo el código.** Las rutas centrales de gastos, liquidaciones, presupuestos, etiquetas, subida, OCR e importación usan `getSession()` + `getActiveGroup()` (cookie + comprobación de pertenencia), no `requireSpaceAccess`. Consecuencias verificadas por lectura: no pasan por la revalidación de invitado de `getSessionCtx`, no aplican puerta de rol ni `allowGuest`, y operan sobre el espacio activo en lugar del espacio del recurso. — `src/app/api/expenses/route.ts`, `settle/route.ts`, `budget/route.ts`, `tags/route.ts`, `upload/route.ts`, `ocr/route.ts`, `expenses/import/route.ts`.
- **RN-31** [C] Administrador de instancia: `checkAdmin` verifica el JWT y **relee `User.isAdmin` de la base de datos** (no se fía del claim). Sin sesión → 401 «No autorizado»; sin privilegio → 403 «Acceso denegado». — `src/app/api/admin/invites/route.ts`.

### 3.5 Sesión y JWT

- **RN-32** [C][T] Firma HS256 con `JWT_SECRET`. Si la variable falta, firmar o verificar lanza un error (no hay secreto por defecto). La comprobación es perezosa: ocurre al firmar/verificar, no al arrancar. — `src/lib/jwt.ts`.
- **RN-33** [C][T] `verifyToken` devuelve `null` ante cualquier fallo (firma, caducidad, formato); solo acepta HS256. — `jwt.ts`.
- **RN-34** [C] La sesión normal dura 7 días **fijos** y no se renueva. `updateSession` existe en `src/lib/auth.ts` pero no se invoca desde ningún sitio. (`AGENTS.md` afirma que la sesión se refresca en cada llamada: es falso según el código.)
- **RN-35** [C] No hay revocación de sesiones normales: cerrar sesión solo borra la cookie; un JWT copiado sigue siendo válido hasta caducar. Cambios en `isAdmin` o el borrado del usuario no invalidan el token (salvo donde se relee la base de datos). — `src/app/api/auth/logout/route.ts`.
- **RN-36** [C][T] Sesión de invitado: 72 h, con `exp = min(ahora + 72 h, hardCap)`, donde `hardCap` es el `expiresAt` del espacio grabado como claim al emitir. — `jwt.ts` (`signGuestToken`).
- **RN-37** [C][T] Renovación deslizante del invitado: en cada petición a una ruta protegida y permitida, el proxy vuelve a firmar el token con 72 h nuevas respetando el `hardCap` original. Si el `hardCap` ya pasó no renueva. No consulta la base de datos. — `jwt.ts` (`refreshGuestToken`), `src/proxy.ts`.
- **RN-38** [C] Revocación de invitado sin lista negra: `getSessionCtx` revalida en **cada petición** que la pertenencia siga `ACTIVE` y que el espacio no esté `ARCHIVED`; si no, la sesión se trata como inexistente. (Un espacio en `SETTLING` no revoca.) Solo protege los handlers que usan `getSessionCtx` (ver RN-30). — `src/lib/authz.ts`.
- **RN-39** [C] Las sesiones registradas no consultan la base de datos en `getSessionCtx`; `isAdmin` sale del claim.
- **RN-40** [C][T] Token MCP: solo lo puede emitir una sesión cuyo `kind` sea indefinido (ni invitado ni otro token MCP → 403). El endpoint MCP solo acepta tokens `kind:'mcp'` por cabecera `Authorization: Bearer`. — `src/app/api/me/mcp-token/route.ts`, `src/lib/mcp-auth.ts`.
- **RN-41** [C] El cliente interno del MCP reenvía ese JWT como cookie `session_token` a las rutas normales, y `getSession` no distingue el `kind`: por tanto un token MCP **es aceptado como sesión de navegador** si se coloca en la cookie. — `src/mcp/internal-client.ts`, `src/lib/auth.ts`.

### 3.6 Proxy (middleware de borde)

- **RN-42** [C] Prefijos protegidos (exigen JWT válido): `/dashboard`, `/admin`, `/api/admin`, `/expenses`, `/personal`, `/settle`, `/settings`, `/lists`. Sin token válido: las rutas `/api` responden 401 JSON; las páginas redirigen a `/login`. — `src/proxy.ts`.
- **RN-43** [C] El proxy solo comprueba que el JWT sea válido; **no** comprueba `isAdmin` para `/admin` (lo hace la API con relectura de base de datos).
- **RN-44** [C] Confinamiento de invitado: dentro de los prefijos protegidos, un invitado solo puede cargar rutas que empiecen por `/dashboard`, `/expenses`, `/expense`, `/settle` o `/guest`, y nunca `/expenses/import`. En otro caso: 403 JSON en `/api` o redirección a `/dashboard`.
- **RN-45** [C] Las páginas `/i/*` quedan fuera de la protección y reciben la cabecera `Referrer-Policy: no-referrer` para que el token de la URL no se filtre.
- **RN-46** [C] El resto de páginas (`/budget`, `/analytics`, `/tags`, `/categories`, `/spaces/*`, `/welcome`, `/expense/*`, `/setup`) y **todas las rutas `/api` salvo `/api/admin`** no pasan por el proxy: cada página o handler hace su propia comprobación de sesión.

### 3.7 Invitaciones

- **RN-47** [C][T] Token de enlace: `base64url(randomBytes(32))` (43 caracteres, 256 bits). Se persiste solo `sha256` en hexadecimal (`tokenHash`) y los 8 primeros caracteres (`tokenPrefix`). El texto plano se devuelve **una sola vez** al crearlo. — `src/lib/invite-token.ts`.
- **RN-48** [C][T] Validez de un enlace, por orden de severidad: revocado (`REVOKED`) → caducado (`EXPIRED`, el instante exacto de caducidad ya cuenta como caducado) → agotado (`EXHAUSTED`, `usedCount >= maxUses`). — `invite-token.ts` (`evaluateInvite`).
- **RN-49** [C][T] Crear enlace: solo `OWNER`/`ADMIN` y espacio `ACTIVE`. Clase por defecto `MEMBER`.
  - `MEMBER`: exige espacio `COUPLE`/`GROUP` activo; `expiresAt` **obligatorio**; `maxUses` por defecto 1.
  - `GUEST`: exige la bandera activada y espacio `EPHEMERAL` activo; `expiresAt` por defecto +30 días; `maxUses` por defecto 10.
  - En ambos: `expiresAt` en el futuro y a 30 días como máximo; `maxUses` entero entre 1 y 50.
  — `src/app/api/spaces/[id]/invites/route.ts`.
- **RN-50** [C][T] Listar enlaces nunca expone el token (solo prefijo y metadatos). Revocar marca `revokedAt` y solo afecta a enlaces del propio espacio aún no revocados. Listar y revocar funcionan también en espacios no activos. — ídem.
- **RN-51** [C][T] El consumo de un uso es atómico: `updateMany` condicional (`revokedAt` nulo, no caducado, `usedCount < maxUses`) dentro de la transacción; si afecta a 0 filas se revierte todo con `EXHAUSTED`. — `invites/claim/route.ts`, `register/actions.ts`.
- **RN-52** [C][T] Canjear siendo ya miembro activo es idempotente: devuelve `alreadyMember: true` y **no** consume uso. — `invites/claim/route.ts`.
- **RN-53** [C][T] El límite de miembros se recomprueba dentro de la transacción (`SPACE_FULL`). — `invites/claim/route.ts`, `couple/join/route.ts`, `register/actions.ts`.
- **RN-54** [C] Reingreso: quien salió (`LEFT`) **o fue expulsado (`REMOVED`)** puede volver con un código o enlace válido; no existe veto. Por enlace (`claim`) el rol se restablece a `MEMBER`; por código clásico (`couple/join`) se conserva el rol anterior. `joinedAt` no se actualiza, de modo que recupera su posición original en el orden de miembros.
- **RN-55** [C][T] Código clásico `Couple.code`: 6 hex en mayúsculas, sin caducidad ni límite de usos. La búsqueda normaliza a mayúsculas. Rotarlo (solo `OWNER`/`ADMIN`, solo `COUPLE`/`GROUP`) invalida el anterior; se reintenta hasta 5 veces ante colisión. — `src/app/api/spaces/[id]/rotate-code/route.ts`.
- **RN-56** [C] Seguridad anti-autounión: el login nunca une a un espacio. Si llega con `?code=`, tras autenticar redirige a `/i/[código]`. — `src/app/login/actions.ts`.
- **RN-57** [C] Los enlaces antiguos `/login?code=X` con código clásico siguen funcionando porque `/i/[token]`, la previsualización y el canje resuelven primero `GroupInvite` por hash y, si no hay, `Couple.code`. — `src/app/i/[token]/page.tsx`, `invites/[token]/preview/route.ts`, `invites/claim/route.ts`.

### 3.8 Registro e inicio de sesión

- **RN-58** [C] El registro exige nombre, correo, contraseña (mínimo 8 caracteres) y **un código**. No hay registro libre. — `register/actions.ts`.
- **RN-59** [C] Resolución del código en el registro, por este orden: (1) token `GroupInvite` de clase `MEMBER` → crea cuenta y une al espacio; (2) `InviteCode` del administrador → crea cuenta sin espacio; (3) `Couple.code` clásico → crea cuenta y une al espacio. Un token `GUEST` se rechaza («Este enlace no es una invitación de miembro»). — ídem.
- **RN-60** [C] Consecuencia de RN-59: **cualquier código de espacio válido permite crear una cuenta**, sin intervención del administrador. La instancia es «cerrada» solo frente a quien no conoce ningún código.
- **RN-61** [C] `InviteCode`: un solo uso (consumo atómico por `usedById` nulo), caduca a los 7 días. Errores: «Este código ya fue utilizado», «Este código ha expirado».
- **RN-62** [C] El usuario registrado recibe avatar `👤`, `isAdmin=false`, y se le abre sesión de 7 días con redirección a `/dashboard`.
- **RN-63** [C] Login: busca por correo exacto (solo `trim`), compara con bcrypt, y responde siempre «Credenciales incorrectas» tanto si no existe el usuario como si la contraseña falla o el usuario no tiene contraseña (invitado sombra). — `login/actions.ts`.
- **RN-64** [C] No existe recuperación ni cambio de contraseña, ni verificación de correo, ni segundo factor. El perfil solo permite cambiar nombre y avatar. — `src/app/api/user/profile/route.ts`; ausencia confirmada por búsqueda.

### 3.9 Invitados (usuarios sombra)

- **RN-65** [C][T] Entrar como invitado no requiere sesión: con un enlace `GUEST` válido y un nombre (recortado a 40 caracteres, obligatorio) se crea en una transacción un `User` sombra (`isGuest=true`, sin correo ni contraseña) y una pertenencia `GUEST`, y se consume un uso. — `invites/claim/route.ts` (`claimAsGuest`).
- **RN-66** [C][T] Al entrar se genera un **enlace personal de recuperación** (mismo formato de token; solo se guarda su hash en `Membership.guestTokenHash`) que se muestra una vez como `/i/<token>`. Canjearlo en otro dispositivo reabre la sesión del mismo usuario sombra. No caduca ni se puede rotar (no hay endpoint), y deja de valer si la pertenencia no es `GUEST` activa o el espacio está archivado (403 `GUEST_REVOKED`). — ídem (`resolveGuestRecovery`).
- **RN-67** [C][T] Convertir invitado en cuenta: sobre la **misma fila** `User` se fijan correo (normalizado a minúsculas) y contraseña (mínimo 8), `isGuest=false`, `upgradedAt=ahora`; la pertenencia `GUEST` pasa a `MEMBER` y se anula el enlace de recuperación; la sesión de 72 h se sustituye por una normal de 7 días. Toda la contabilidad se conserva sin fusión de identidades. — `src/app/api/guest/upgrade/route.ts`.
- **RN-68** [C][T] Si el correo ya pertenece a otra cuenta: 409 `EMAIL_TAKEN` («inicia sesión»); no hay fusión. Si la fila ya no es de invitado: 409. — ídem.
- **RN-69** [C] Tras el upgrade, el usuario es `MEMBER` de un espacio `EPHEMERAL`, que según RN-05 no admite miembros registrados por ninguna otra vía: es la única forma de tener miembros no invitados (aparte del creador) en un efímero.
- **RN-70** [C] OCR para invitados: permitido, con tope adicional de 50 escaneos por espacio y día (además del límite por usuario). — `src/app/api/ocr/route.ts`.
- **RN-71** [C] Interfaz de invitado: navegación inferior reducida, selector de espacio bloqueado, ámbito forzado a «común», sin datos personales, y aviso (`GuestBanner`) que invita a crear cuenta. — `src/app/layout.tsx`, `src/app/dashboard/page.tsx`.

### 3.10 Bandera de función

- **RN-72** [C][T] `EPHEMERAL_SPACES_ENABLED` debe valer exactamente `"true"`. Apagada: crear enlaces `GUEST`, canjearlos y el upgrade responden 403 `FEATURE_DISABLED`; la recuperación de invitado se ignora; la previsualización devuelve `UNSUPPORTED`. **No impide crear espacios `EPHEMERAL`** (`POST /api/spaces` no consulta la bandera). — `src/lib/flags.ts` y rutas citadas.

### 3.11 Limitación de tasa

- **RN-73** [C] Limitador de ventana fija en memoria del proceso (no sobrevive a reinicios ni se comparte entre instancias). Se desactiva por completo si `TEST_ROUTES_ENABLED=true`. La IP sale de `x-forwarded-for` (primer valor), luego `x-real-ip`, y si no hay ninguna, la constante `unknown` (todos comparten cubo). — `src/lib/rate-limit.ts`.

| Clave | Límite | Ventana | Dónde |
|---|---|---|---|
| `login:<ip>` | 10 | 5 min | `login/actions.ts` |
| `register:<ip>` | 20 | 5 min | `register/actions.ts` |
| `couple-join:<ip>` | 10 | 5 min | `couple/join/route.ts` |
| `invite-preview:<ip>` | 30 | 5 min | `invites/[token]/preview/route.ts` |
| `guest-claim:<ip>` | 10 | 10 min | `invites/claim/route.ts` (solo rama invitado) |
| `ocr:user:<userId>` | 10 | 5 min | `ocr/route.ts` |
| `ocr:space:<groupId>` | 50 | 24 h | `ocr/route.ts` (solo invitados) |

### 3.12 Instalación inicial y administración

- **RN-74** [C] `/setup` solo funciona si `User.count() === 0`. Crea un usuario con `isAdmin=true` y avatar `👑`; exige nombre, correo y contraseña de al menos 8 caracteres. No inicia sesión ni crea ningún espacio: redirige a `/login`. — `src/app/api/setup/route.ts`, `src/app/setup/page.tsx`.
- **RN-75** [C] Alternativa por línea de comandos: `prisma db seed` crea o actualiza el administrador (`SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD`, `SEED_ADMIN_PIN`; por defecto `admin@killbill.app` / `password123` / `1234`) y siembra las 8 categorías de sistema. — `prisma/seed.ts`.
- **RN-76** [C] El administrador gestiona códigos de registro en `/admin`: listar (con quién lo usó), crear (8 hex, 7 días) y borrar. La interfaz copia el enlace `/register?code=<código>`. — `src/app/api/admin/invites/route.ts`, `src/app/admin/page.tsx`.
- **RN-77** [C] No existe gestión de usuarios (listar, desactivar, borrar, ascender a administrador) ni de espacios ajenos. El administrador de instancia no tiene acceso especial a espacios de los que no es miembro.

---

## 4. Endpoints

Salvo indicación, los errores tienen la forma `{ error: string, code?: string }`.

### 4.1 Espacios

#### `GET /api/spaces`
- **Auth**: sesión (`getSession`).
- **Salida 200**: `{ spaces: [{ id, name, code, type, status, archivedAt, expiresAt, createdAt, role, memberCount }], userId }`. Solo espacios con pertenencia `ACTIVE`, ordenados por `joinedAt` y `groupId`. `memberCount` cuenta solo activos. Incluye el `code` para cualquier rol.
- **Errores**: 401.

#### `POST /api/spaces`
- **Entrada**: `{ type: "COUPLE"|"GROUP"|"EPHEMERAL", name?: string, expiresAt?: fecha ISO }`.
- **Salida 200**: `{ success: true, space }` (fila completa) y cookie `active_group`.
- **Errores**: 401; 400 «Cuerpo inválido»; 400 `type` obligatorio o no creable; 400 «expiresAt inválido».

#### `PATCH /api/spaces/[id]`
- **Auth**: `OWNER`/`ADMIN`, cualquier estado.
- **Entrada** (combinables en una sola petición): `{ status?, type?, name? }`.
- **Salida 200**: `{ success: true, space }`.
- **Errores**: 401; 403 (no miembro, invitado o rol insuficiente); 404; 400 «status inválido» / «type inválido» / «name inválido» / «Nada que actualizar»; 400 `INVALID_TRANSITION`; 400 `INVALID_UPGRADE`.

#### `POST /api/spaces/[id]/rotate-code`
- **Auth**: `OWNER`/`ADMIN`, cualquier estado.
- **Salida 200**: `{ success: true, code }`.
- **Errores**: 401/403/404; 400 si el tipo no es `COUPLE`/`GROUP`; 500 si no logra un código único en 5 intentos.

#### `DELETE /api/spaces/[id]/members/[userId]`
- **Auth**: miembro activo no invitado, cualquier estado. Query opcional `?anonymize=true`.
- **Salida 200**: `{ success: true, status: "LEFT"|"REMOVED", anonymized: boolean }`.
- **Errores**: 401/403/404 de acceso; 404 «Ese miembro no está en el espacio»; 403 sin permiso para expulsar; 403 «Solo un propietario puede quitar a otro propietario».

#### `POST /api/spaces/[id]/settle-up`
- **Auth**: `OWNER`/`ADMIN`.
- **Salida 200**: `{ success: true, status: "SETTLING", suggested: [{ toUserId, amount }] }` (importes en céntimos; solo las creadas en esta llamada).
- **Errores**: 401/403/404; 409 `SPACE_NOT_WRITABLE` si está archivado.

#### `GET /api/spaces/[id]/balance`
- **Auth**: cualquier miembro activo, **incluido invitado**, cualquier estado.
- **Salida 200**: `{ spaceId, type, status, members: [{ id, name }], balances, myDebts }`.

(El detalle financiero de `settle-up` y `balance`, y las subrutas `categories` y `lists`, corresponden a los documentos de liquidaciones, categorías y listas.)

### 4.2 Enlaces de invitación

#### `POST /api/spaces/[id]/invites`
- **Auth**: `OWNER`/`ADMIN`, espacio `ACTIVE` (si no, 409 `SPACE_NOT_WRITABLE`).
- **Entrada**: `{ kind?: "MEMBER"|"GUEST", expiresAt?: fecha ISO, maxUses?: entero }`.
- **Salida 200**: `{ success: true, token, invite: { id, tokenPrefix, kind, maxUses, usedCount, expiresAt, createdAt } }`.
- **Errores**: 400 «Tipo de invitación no válido»; 403 `FEATURE_DISABLED`; 400 `GUESTS_NOT_ALLOWED`; 400 `JOIN_NOT_ALLOWED`; 400 «expiresAt es obligatorio» / «inválido» / «debe estar en el futuro» / «no puede superar los 30 días»; 400 `maxUses` fuera de 1–50.

#### `GET /api/spaces/[id]/invites`
- **Auth**: `OWNER`/`ADMIN`, cualquier estado.
- **Salida 200**: `{ invites: [{ id, tokenPrefix, kind, maxUses, usedCount, expiresAt, revokedAt, createdAt }] }`, más recientes primero. Incluye revocados y caducados.

#### `DELETE /api/spaces/[id]/invites`
- **Entrada**: `?inviteId=` en la query o `{ inviteId }` en el cuerpo.
- **Salida 200**: `{ success: true }`.
- **Errores**: 400 «Falta inviteId»; 404 «Invitación no encontrada o ya revocada».

#### `GET /api/invites/[token]/preview` (público)
- **Límite**: 30 por 5 min e IP (429).
- **Salida 200** (válido o no): `{ valid: boolean, reason?, error?, kind?, legacyCode?, space?: { name, type } }`. `reason` ∈ `REVOKED`, `EXPIRED`, `EXHAUSTED`, `NOT_JOINABLE`, `UNSUPPORTED`.
- **Salida 404**: `{ valid: false, reason: "NOT_FOUND", error }`.
- Añade `Referrer-Policy: no-referrer`. Nunca expone miembros.
- [C] Ningún componente de la interfaz llama a este endpoint: la página `/i/[token]` resuelve la invitación en servidor con lógica duplicada.

#### `POST /api/invites/claim`
- **Entrada**: `{ token: string, name?: string }`.
- **Resolución** en este orden:
  1. El token corresponde a un `GroupInvite` `GUEST` → entrada como invitado (sin sesión).
  2. No hay `GroupInvite` y la bandera está activa → se prueba como enlace de recuperación de invitado (sin sesión).
  3. En otro caso → unión como miembro; exige sesión; resuelve `GroupInvite` `MEMBER` o, si no, `Couple.code`.
- **Salida 200 (miembro)**: `{ success: true, groupId, alreadyMember }` + cookie `active_group`.
- **Salida 200 (invitado)**: `{ success: true, guest: true, groupId, recoveryToken }` + cookies `session_token` (72 h) y `active_group`.
- **Salida 200 (recuperación)**: `{ success: true, guest: true, recovered: true, groupId }` + cookies.
- **Errores**: 400 cuerpo inválido o falta token; 401 sin sesión (rama miembro); 404 «Enlace de invitación no encontrado»; 400 `REVOKED`/`EXPIRED`/`EXHAUSTED`; 400 `JOIN_NOT_ALLOWED`; 400 `SPACE_FULL`; 403 `FEATURE_DISABLED`; 400 `GUESTS_NOT_ALLOWED`; 400 «Escribe tu nombre para entrar»; 429 (solo invitado); 403 `GUEST_REVOKED`; 500.

#### `POST /api/guest/upgrade`
- **Auth**: sesión de invitado viva (revalidada en base de datos) y bandera activa.
- **Entrada**: `{ email, password }`.
- **Salida 200**: `{ success: true, groupId }` + cookie `session_token` de 7 días.
- **Errores**: 403 `FEATURE_DISABLED`; 403 «Solo un invitado puede convertir su cuenta»; 400 campos obligatorios / «Email inválido» / contraseña corta; 409 «Esta cuenta ya no es de invitado»; 409 `EMAIL_TAKEN`; 500.

### 4.3 Rutas heredadas `couple`

#### `GET /api/couple`
- **Salida 200**: `{ couple: { ...fila, members: User[] } | null, userId }` para el espacio **activo**. Los `members` son filas `User` completas [C]: incluyen el hash de la contraseña y el correo de cada miembro.

#### `POST /api/couple` (obsoleta)
- **Entrada**: `{ name? }`. Crea siempre un espacio `COUPLE` (nombre por defecto «Mi grupo»).
- **Salida 200**: `{ success: true, couple }`. Un cuerpo no JSON provoca 500 no controlado.

#### `POST /api/couple/join`
- **Límite**: 10 por 5 min e IP (se comprueba antes que la sesión).
- **Entrada**: `{ code }`.
- **Salida 200**: `{ success: true, couple: { id } }` + cookie `active_group`.
- **Errores**: 429; 401; 404 «Código inválido»; 400 «Este espacio no admite unirse por código»; 400 «Ya estás en este grupo»; 400 `SPACE_FULL`; 500 (también si falta `code`).

#### `POST /api/couple/unlink`
- **Entrada**: `{ groupId? }`; sin él, el espacio activo.
- **Salida 200**: `{ success: true }`.
- **Errores**: 401; 403 «No perteneces a este grupo»; 400 «No estás en ningún grupo»; 500.
- Efecto: pertenencia → `LEFT`; si no quedan activos, archiva (con historial) o borra el espacio (sin historial). Es la ruta que usa hoy la pantalla de ajustes.

### 4.4 Cuenta, sesión, instalación y administración

| Endpoint | Entrada | Salida | Errores |
|---|---|---|---|
| Acción `loginAction` (formulario `/login`) | `email`, `password`, `inviteCode?` | Cookie + redirección a `/dashboard` o `/i/<código>` | `{ error }`: demasiados intentos; campos obligatorios; «Credenciales incorrectas»; error genérico |
| Acción `registerAction` (formulario `/register`) | `name`, `email`, `password`, `inviteToken?` (de la URL), `inviteCode?` (manual) | Cookie + redirección a `/dashboard` | `{ error }`: ver RN-58 a RN-61; «Ya existe un usuario con este email»; «Este espacio ya está completo» |
| `POST /api/auth/logout` | — | `{ success: true }`, borra `session_token` y `user_id` | — (no borra `active_group`) |
| `PATCH /api/user/profile` | `{ name, avatar? }` | `{ success, user: { id, name, email, avatar, isAdmin } }` | 401; 400 «El nombre es obligatorio»; 500 |
| `GET /api/setup` (público) | — | `{ setupRequired: boolean, userCount: number }` | 500 |
| `POST /api/setup` (público) | `{ name, email, password }` | `{ success, message, user: { id, name, email } }` | 403 si ya hay usuarios; 400 campos; 400 contraseña corta; 500 |
| `GET /api/admin/invites` | — | Lista de `InviteCode` con `usedBy { id, name, email }` | 401; 403; 500 |
| `POST /api/admin/invites` | — | El `InviteCode` creado | 401; 403; 500 |
| `DELETE /api/admin/invites` | `{ id }` | `{ success: true }` | 401; 403; 500 (también si el id no existe) |
| `POST /api/me/mcp-token` | — | 201 `{ token, expiresInDays, expiresAt }`, `Cache-Control: private, no-store` | 401; 403 si la sesión tiene `kind`; 500 |
| `POST /api/cron/purge` | Cabecera `x-cron-secret`; `?dryRun` | Resumen de espacios purgados | 503 sin `CRON_SECRET`; 401 secreto incorrecto |
| Acción `setActiveGroup(groupId)` | id | `{ ok: boolean }` | `ok: false` sin sesión o sin pertenencia |

---

## 5. Flujos de usuario

### 5.1 Primera instalación
1. Se despliega con base de datos vacía y `JWT_SECRET` definido.
2. Alguien abre `/setup`; la página consulta `GET /api/setup` y, si `setupRequired`, muestra el formulario.
3. Envía nombre, correo y contraseña → se crea el administrador.
4. A los 2 segundos se redirige a `/login`; el administrador inicia sesión.
5. En `/dashboard` aún no tiene espacio: trabaja en modo personal o crea uno.

### 5.2 Alta de un nuevo usuario por el administrador
1. El administrador abre `/admin`, crea un código y copia el enlace `/register?code=XXXXXXXX`.
2. El invitado abre el enlace, rellena nombre, correo y contraseña.
3. Se crea la cuenta **sin espacio**, se consume el código y entra en `/dashboard`.

### 5.3 Crear un espacio e invitar a un miembro registrado
1. Usuario → `/spaces/new` → elige tipo → `POST /api/spaces`. Pasa a ser `OWNER` y el espacio queda activo.
2. En `/spaces/[id]` crea un enlace (`POST …/invites` con caducidad) o comparte el código clásico.
3. El destinatario abre `/i/<token>`:
   - Con sesión: ve el nombre del espacio y el botón de unirse → `POST /api/invites/claim` → `/dashboard`.
   - Sin sesión: elige «Iniciar sesión» (`/login?code=<token>`, que tras autenticar vuelve a `/i/<token>`) o «Crear una cuenta» (`/register?code=<token>`, que crea la cuenta y lo une directamente).
4. También puede pegar el enlace o teclear el código en la tarjeta «unirse a un grupo» del panel (`join-group-card.tsx`), que no une directamente: navega a `/i/<token>` para confirmar. `POST /api/couple/join` sigue existiendo, pero ninguna pantalla lo llama [C].

### 5.4 Entrar como invitado a un viaje (con la bandera activa)
1. El `OWNER` de un espacio `EPHEMERAL` crea un enlace `GUEST`.
2. El invitado abre `/i/<token>`, escribe su nombre → `POST /api/invites/claim`.
3. Recibe sesión de 72 h y se le muestra **una vez** su enlace personal de recuperación.
4. Usa el panel, los gastos (incluido el escaneo de tickets) y las liquidaciones de ese único espacio.
5. Desde otro dispositivo abre su enlace de recuperación → se reabre su sesión.
6. Opcionalmente, en `/guest/upgrade` indica correo y contraseña y pasa a cuenta real conservando todo su historial.

### 5.5 Cerrar un espacio
1. `OWNER` pulsa cerrar → `POST …/settle-up`: el espacio pasa a `SETTLING` (sin gastos nuevos) y se crean las liquidaciones pendientes de quien llama.
2. Cada deudor registra o confirma sus liquidaciones.
3. `OWNER` archiva (`PATCH { status: "ARCHIVED" }`) o reabre (`PATCH { status: "ACTIVE" }`).
4. Archivado: solo lectura e irreversible; las sesiones de invitado quedan revocadas.

### 5.6 Salir o expulsar
- Salir: ajustes → `POST /api/couple/unlink` (archiva o borra el espacio si era el último) o `DELETE …/members/<mi id>`.
- Expulsar: `OWNER` en la lista de miembros → `DELETE …/members/<id>`. El parámetro `?anonymize=true` existe en la API, pero ninguna pantalla lo envía [C].

### 5.7 Cambiar de espacio
Selector de espacios → `setActiveGroup` → se actualiza la cookie y se recarga la interfaz en el nuevo contexto.

---

## 6. Casos límite y cómo se resuelven

| Caso | Resolución actual |
|---|---|
| Dos personas canjean a la vez el último uso de un enlace | El `updateMany` condicional deja ganar a una; la otra recibe `EXHAUSTED` y su transacción se revierte [T] |
| Dos personas entran a la vez en el último hueco | El recuento se hace dentro de la transacción; no hay bloqueo de fila, así que con aislamiento por defecto de MySQL el sobrecupo es **teóricamente posible** [S] |
| Canjear un enlace siendo ya miembro | Éxito idempotente, sin consumir uso [T] |
| Enlace `MEMBER` de un espacio que pasó a `SETTLING` | `JOIN_NOT_ALLOWED`; la pantalla muestra «ya no admite nuevos miembros» [T] |
| Pareja completa (2) e intento de un tercero | `SPACE_FULL`; el mensaje de política sugiere convertir en grupo |
| Cookie `active_group` apunta a un espacio ajeno o abandonado | Se ignora y se usa el espacio primario |
| Invitado expulsado con JWT aún vigente | Denegado en la siguiente petición a un handler con `getSessionCtx`; en handlers con `getSession` depende de que `getActiveGroup` no encuentre pertenencia |
| Espacio archivado con invitados conectados | Sus sesiones dejan de ser válidas y su enlace de recuperación devuelve `GUEST_REVOKED` [T] |
| El `expiresAt` del efímero es anterior a 72 h | El JWT de invitado caduca en esa fecha y no se renueva más allá [T] |
| Efímero sin `expiresAt` | Sin tope: la sesión de invitado se renueva indefinidamente mientras haya actividad |
| El invitado quiere una cuenta con un correo ya registrado | 409 `EMAIL_TAKEN`; sin fusión [T] |
| Doble envío del upgrade | 409 «ya no es de invitado» [T] |
| Dos peticiones simultáneas a `/api/setup` con la base vacía | Sin transacción ni bloqueo: podrían crearse dos administradores [S] |
| `JWT_SECRET` ausente | Toda firma o verificación lanza error; el login falla con mensaje genérico |
| Rotar código con colisión | Hasta 5 reintentos; después, 500 |
| Sale el último miembro por `couple/unlink` | Se archiva si hay gastos o liquidaciones; si no, se borra el espacio (aunque tenga listas, etiquetas o presupuestos) |
| Sale el último miembro por `DELETE members` | El espacio queda `ACTIVE` y huérfano |
| Código en minúsculas | Se normaliza a mayúsculas para `Couple.code` e `InviteCode`; los tokens de enlace distinguen mayúsculas |
| Bandera apagada con invitados ya convertidos | Siguen funcionando como cuentas normales |

---

## 7. Variables de entorno

| Variable | Obligatoria | Por defecto | Efecto |
|---|---|---|---|
| `JWT_SECRET` | Sí | — | Clave HS256 de sesiones, invitados y tokens MCP. Sin longitud mínima exigida |
| `EPHEMERAL_SPACES_ENABLED` | No | apagada | `"true"` activa enlaces `GUEST`, entrada de invitados, recuperación y upgrade |
| `NODE_ENV` | — | — | `production` añade `secure` a `session_token` |
| `TEST_ROUTES_ENABLED` | No | apagada | `"true"` habilita `/api/test/*` y **desactiva toda la limitación de tasa** |
| `MCP_TOKEN_TTL_DAYS` | No | 90 | Vida del token MCP (1–365; fuera de rango vuelve a 90) |
| `CRON_SECRET` | No | — | Habilita y protege `/api/cron/purge`; sin ella, 503 |
| `PURGE_ARCHIVED_AFTER_DAYS` | No | 90 | Antigüedad mínima de `archivedAt` para purgar |
| `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` / `SEED_ADMIN_PIN` | No | `admin@killbill.app` / `password123` / `1234` | Credenciales del administrador sembrado |
| `DATABASE_URL`, `DATABASE_HOST`, `DATABASE_USER`, `DATABASE_PASSWORD`, `DATABASE_NAME`, `DATABASE_PORT` | Sí | — | Conexión a la base de datos |

`docker-compose.yml` solo propaga las de base de datos, `JWT_SECRET` y las de OCR: `EPHEMERAL_SPACES_ENABLED`, `CRON_SECRET` y `MCP_TOKEN_TTL_DAYS` no llegan al contenedor con el compose actual [C].

---

## 8. Deuda técnica y rarezas detectadas

Todo verificado por lectura de código salvo indicación.

### Nombres heredados
1. La tabla del espacio se llama `Couple`, pero `Membership.groupId` y `GroupInvite.groupId` la llaman «group», los gastos usan `coupleId`, la API nueva dice `spaces` y la antigua `couple`. Cuatro vocabularios para lo mismo.
2. Mensajes como «No Couple» o «toUserId is not a member of your couple» siguen en la API de gastos y liquidaciones.
3. La marca visible en las pantallas es «EQUIL», no «Kill Bill».
4. `User.pin` se siembra pero no se usa. La cookie `user_id` solo se borra.

### Seguridad
5. `GET /api/couple` devuelve filas `User` completas de todos los miembros, **incluido el hash de la contraseña**.
6. Un token MCP de 90 días sirve como cookie de sesión de navegador (RN-41).
7. Sin revocación de sesiones normales ni rotación al cambiar privilegios (RN-35).
8. Cualquier código de espacio permite registrarse (RN-60); el código clásico tiene solo 24 bits y no caduca.
9. `POST /api/invites/claim` acepta el código clásico **sin limitación de tasa** en la rama de miembro (la tiene `couple/join`, no esta).
10. Un miembro expulsado puede volver con el mismo código o enlace (RN-54).
11. La autorización «contra el recurso» no se aplica en gastos, liquidaciones, presupuestos ni etiquetas (RN-30). En concreto, `POST /api/expenses` no contiene ninguna comprobación de invitado: un invitado podría crear gastos personales llamando a la API directamente [S: deducido de la ausencia de comprobación, no probado].
12. El confinamiento de invitado del proxy no cubre `/budget`, `/analytics`, `/tags`, `/categories` ni `/spaces/*` (no están en el `matcher`), pese a que el comentario del código los da por vetados; esas páginas no comprueban `kind` [C]. Qué datos llega a ver un invitado ahí no se ha probado [S].
13. La cookie `active_group` no lleva `secure`.
14. El limitador de tasa es en memoria y confía en `x-forwarded-for` sin validar el proxy; sin cabeceras, todos los clientes comparten el cubo `unknown`.
15. `/api/setup` tiene condición de carrera, no normaliza ni valida el correo, y `GET` expone el número de usuarios públicamente.
16. Los correos se normalizan de forma desigual: minúsculas en el upgrade de invitado, solo `trim` en registro, login y setup. Que el login sea insensible a mayúsculas depende de la intercalación de la base de datos [S].
17. Sin recuperación ni cambio de contraseña.

### Inconsistencias funcionales
18. Dos rutas para abandonar un espacio con efectos distintos (RN-14 frente a RN-22).
19. El rol `ADMIN` no se puede asignar y la propiedad no se puede transferir (RN-16).
20. Reglas de política declaradas y no aplicadas: veto de presupuestos y recurrentes en efímeros, `assertHasRoom` (RN-06).
21. La bandera no impide crear espacios `EPHEMERAL` (RN-72); con ella apagada, un efímero solo puede tener a su creador.
22. `AGENTS.md` dice que el ciclo de vida es «reopenable» de forma general y que la sesión se refresca en cada llamada; el código hace `ARCHIVED` terminal y no refresca sesiones normales.
23. En `/i/[token]`, un enlace `GUEST` ofrece «¿Prefieres una cuenta? Regístrate» con ese mismo token, pero el registro rechaza los tokens `GUEST`: es un callejón sin salida.
24. La lógica de resolución de invitaciones está triplicada (página, previsualización, canje) y la previsualización no la usa nadie.
25. El canje señala internamente el agotamiento lanzando `SpacePolicyError("SPACE_FULL", "exhausted")` y distinguiendo por el mensaje.
26. `?anonymize=true` responde `anonymized: true` aunque el objetivo sea una cuenta real y no se haya cambiado nada.
27. El enlace de recuperación de invitado está documentado como «rotable» en el esquema, pero no hay forma de rotarlo ni caduca.
28. `PATCH /api/spaces/[id]` permite convertir o renombrar un espacio archivado, y no permite cambiar `expiresAt`.
29. `POST /api/test/reset` no borra memberships, invitaciones ni el resto de tablas de forma explícita (depende de las cascadas).
30. `DELETE /api/admin/invites` no valida la entrada; un id inexistente da 500.
31. Código de API sin llamadas desde la interfaz: `POST /api/couple/join`, `GET /api/invites/[token]/preview` y el parámetro `?anonymize=true`.
32. El comentario de cabecera de `/i/[token]/page.tsx` dice que la entrada de invitados está ausente, pero está implementada.

---

## 9. Recomendaciones para fogarr

### 9.1 Conservar tal cual

- **Modelo de pertenencia** `Membership` con rol + estado y borrado lógico (`LEFT`/`REMOVED`): preserva la contabilidad y es la base correcta para N personas.
- **Autorización centralizada con resultado discriminado** (`requireSpaceAccess`): autorizar contra el recurso, rol leído de base de datos, invitados denegados por defecto y escritura bloqueada por estado. Conservar el orden de comprobaciones de RN-27 y los códigos de error legibles por máquina.
- **Módulo de política puro** (sin base de datos, totalmente testeado) como única fuente de límites, transiciones y predicados.
- **Enlaces de invitación** con token de 256 bits guardado solo como hash, prefijo para listarlos, caducidad obligatoria, usos máximos, revocación y consumo atómico condicional.
- **Consentimiento explícito** para unirse y `Referrer-Policy: no-referrer` en la pantalla de invitación.
- **Idempotencia** al canjear siendo ya miembro.
- **Orden estable de miembros** (`joinedAt`, id): es un requisito del reparto de céntimos y debe migrarse intacto.
- **Ciclo de vida** `ACTIVE` / `SETTLING` / `ARCHIVED` para el módulo de gastos.
- **Fallo ruidoso sin secreto** y relectura de `isAdmin` en base de datos para acciones de administración.
- **Asistente de primera instalación** basado en «no hay usuarios».

### 9.2 Generalizar a hogares de N personas

- **Renombrar el agregado**: `Couple` → `Household` (hogar), con `household_id` uniforme en todas las tablas. Eliminar los cuatro vocabularios.
- **Separar hogar de libro de gastos.** En killbill el espacio es a la vez la unidad de pertenencia y el libro contable. En fogarr el hogar es el inquilino del núcleo (miembros, permisos, módulos activos) y el ciclo `SETTLING`/`ARCHIVED` debería pertenecer al módulo de Gastos (por ejemplo, un «libro» o «periodo» dentro del hogar), porque archivar las cuentas no debe dejar en solo lectura las mascotas o los vehículos. [Propuesta de diseño, a validar.]
- **Eliminar el tipo `COUPLE` con tope 2.** Un hogar admite N miembros desde el principio; «pareja» es un hogar de dos. El tope pasa a ser configurable por variable de entorno. Los espacios `COUPLE` existentes se migran como hogares normales.
- **Roles completos**: implementar lo que killbill dejó a medias — asignar y retirar `ADMIN`, transferir la propiedad, impedir que el último `OWNER` salga sin sucesor. Valorar un rol de solo lectura y un perfil para **menores o personas sin cuenta** (frecuente en familias), que encaja con el concepto de usuario sombra ya existente.
- **Permisos por módulo**: extender las opciones de `requireSpaceAccess` con el módulo y la acción (por ejemplo `requireHouseholdAccess(ctx, householdId, { module: 'vehicles', action: 'write' })`) y comprobar que el módulo está activado en ese hogar.
- **Unificar invitaciones** en un solo modelo de enlace con hash, que cubra las tres necesidades actuales: alta en la instancia, unión a un hogar e invitado temporal.
- **Registro configurable por variable de entorno** al ser autoalojado: `cerrado` (solo invitación), `abierto` o `solo primer usuario`.
- **Sesiones revocables**: tabla de sesiones o versión de token por usuario, renovación deslizante real, cierre de sesión efectivo y revocación al cambiar contraseña o privilegios. Tokens de API (MCP) como credenciales separadas, con alcance y revocables, nunca válidas como cookie.
- **Limitación de tasa** con almacén persistente o compartido y configuración explícita de proxies de confianza.
- **Gestión de cuenta**: cambio y recuperación de contraseña (con SMTP opcional y, sin él, restablecimiento por el administrador o por línea de comandos), normalización del correo a minúsculas en todos los puntos.
- **Administración de instancia**: listado y desactivación de usuarios y visión de hogares, imprescindible cuando otras personas instalen la aplicación.
- **Aplicar un único camino de autorización** a todas las rutas de todos los módulos, sin excepciones basadas en el «espacio activo».

### 9.3 Descartar

- El código clásico de 6 hex permanente (`Couple.code`) y sus rutas `couple/*`. En la migración, no trasladar códigos: generar enlaces nuevos.
- `InviteCode` como modelo separado.
- El espacio `INDIVIDUAL` «virtual» sin fila: en fogarr lo personal debería modelarse de forma explícita (ámbito personal dentro del hogar, o un hogar unipersonal), no como ausencia de espacio.
- La cookie `active_group` como fuente de autorización (mantenerla solo como preferencia de interfaz, o llevar el hogar en la URL).
- `User.pin`, la cookie `user_id` y `updateSession` (código muerto).
- Las reglas declaradas y no aplicadas: o se aplican o no se escriben.
- La triplicación de la lógica de resolución de invitaciones y el endpoint de previsualización sin uso.
- Devolver filas `User` completas en ninguna respuesta.

### 9.4 Decisiones que requieren al usuario

1. **Invitados efímeros**: en killbill están apagados por defecto. ¿Se necesitan en fogarr (viajes con amigos ajenos al hogar) o se aplazan? Condiciona mantener el tipo `EPHEMERAL`, el JWT de invitado y el upgrade.
2. **Hogar frente a libro de gastos**: ¿se acepta separar el ciclo de liquidación y archivado del hogar? Afecta al modelo de datos del núcleo y a la migración.
3. **Varios hogares por usuario**: killbill lo permite. ¿Se mantiene (por ejemplo, hogar propio y casa de los padres)?
4. **Miembros sin cuenta** (menores, personas dependientes): ¿deben poder figurar en repartos de gastos sin iniciar sesión?
5. **Política de registro por defecto** en una instalación nueva.

### 9.5 Notas para la migración de datos

- `Couple` → hogar, conservando `id`, `name`, `type` (para decidir el destino), `status`, `archivedAt`, `expiresAt`, `createdById`, `createdAt`.
- `Membership` se migra íntegra, **incluidas las filas `LEFT` y `REMOVED`** (la contabilidad histórica las referencia) y con `joinedAt` exacto.
- `User`: conservar `id` y el hash bcrypt (coste 10) para que las contraseñas sigan valiendo; conservar `isGuest` y `upgradedAt`.
- `GroupInvite` e `InviteCode`: no es necesario migrarlos; basta con emitir enlaces nuevos. [Propuesta.]
- Los JWT de killbill dejarán de valer: todos los usuarios tendrán que iniciar sesión de nuevo y los tokens MCP habrá que reemitirlos.
- Comprobar antes de migrar si existen espacios `ACTIVE` sin miembros activos o sin `OWNER` (posibles por RN-22) y decidir su tratamiento.
