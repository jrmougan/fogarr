# killbill — Listas de la compra, servidor MCP, experiencia de usuario y despliegue

Especificación por ingeniería inversa del comportamiento **actual** de killbill en estas cuatro áreas. Las rutas de archivo son relativas a la raíz del repositorio de killbill.

Convención de fiabilidad usada en todo el documento:

- **[V]** verificado leyendo el código (y, cuando se indica, sus tests).
- **[D]** solo aparece en documentación (`AGENTS.md`, `docs/plan-*.md`); no contrastado o no contrastable en código.
- **[S]** suposición o inferencia mía.

Si no se indica nada, la afirmación es [V].

---

## 1. Resumen funcional

| Área | Qué hace hoy |
|---|---|
| Listas de la compra | Listas de **planificación** de la compra física, de un espacio (compartidas) o personales. Captura rápida de artículos por nombre, pasillo de supermercado autoasignado, marcado idempotente de "comprado", "vaciar comprados", agrupación por pasillo y refresco casi en vivo por sondeo. **No generan gastos**: el gasto lo crea el OCR del ticket. |
| Servidor MCP | Endpoint HTTP `/api/mcp` (Streamable HTTP, con sesión) que expone 18 herramientas, 2 recursos y 3 prompts. No reimplementa lógica: cada herramienta llama por HTTP local a la API REST existente con la identidad del usuario. Se autentica con un token Bearer de larga duración emitido desde Ajustes. |
| Experiencia de usuario | Aplicación web pensada para móvil (columna de ancho máximo `md`), instalable como PWA mínima (manifiesto sin service worker), tema único claro "papel cálido" con acento terracota, barra de navegación inferior de 4 pestañas, selector de espacio en hoja inferior. Marca visible: **EQUIL**. |
| Despliegue | Imagen Docker multi-etapa (Next.js `standalone`) que aplica migraciones de Prisma al arrancar; CI en GitHub Actions (pruebas unitarias + lint + e2e como puertas) que publica en GHCR y dispara un webhook de Coolify. Base de datos MySQL/MariaDB externa al `docker-compose.yml`. |

---

## 2. Listas de la compra

### 2.1 Entidades y campos

Definidas en `prisma/schema.prisma` (modelos `ShoppingList` y `ShoppingListItem`).

**`ShoppingList`**

| Campo | Tipo | Notas |
|---|---|---|
| `id` | String (cuid) | PK |
| `name` | String | Obligatorio, 1–60 caracteres tras `trim`. **Sin unicidad**: se permiten duplicados. |
| `description` | String? | Hasta 200 caracteres; vacío se guarda como `null`. |
| `sortOrder` | Int (def. 0) | Asignado por el servidor: `max + 1` dentro del ámbito. |
| `groupId` | String? | FK a `Couple` (el espacio), `onDelete: Cascade`. |
| `ownerId` | String? | FK a `User`, `onDelete: Cascade` (lista personal). |
| `createdById` | String? | FK a `User`, `onDelete: SetNull` (auditoría). |
| `createdAt`, `updatedAt` | DateTime | |

Índices: `groupId`, `ownerId`. La exclusión mutua `groupId` XOR `ownerId` **solo se garantiza en la capa de aplicación** (unión discriminada `ListWriteScope`); no hay restricción CHECK en el esquema de Prisma [V en schema; no he revisado las migraciones SQL por si añaden un CHECK manual].

**`ShoppingListItem`**

| Campo | Tipo | Notas |
|---|---|---|
| `id` | String (cuid) | PK |
| `listId` | String | FK a `ShoppingList`, `onDelete: Cascade`. |
| `name` | String | Obligatorio, 1–80 caracteres. Sin unicidad `(listId, name)`. |
| `quantity` | Int? | Entero positivo, máximo 100000. No admite decimales. |
| `unit` | String? | Texto libre, hasta 20 caracteres. |
| `note` | String? | Hasta 200 caracteres. |
| `aisle` | String? | Clave de pasillo (vocabulario estático, ver 2.3). |
| `checked` | Boolean (def. false) | |
| `checkedById` | String? | FK a `User`, `onDelete: SetNull`. |
| `checkedAt` | DateTime? | |
| `sortOrder` | Int (def. 0) | `max + 1` dentro de la lista. |
| `createdAt`, `updatedAt` | DateTime | |

Índices: `listId`, `checkedById`. **No existe campo de precio** ni relación con `Expense`.

### 2.2 Reglas de negocio

| ID | Regla | Origen |
|---|---|---|
| RN-01 | Una lista pertenece a un espacio (`groupId`) **o** a un usuario (`ownerId`), nunca a ambos ni a ninguno. Al escribir, el discriminante contrario se fija a `null`. | `src/lib/list-crud.ts` (`ListWriteScope`, `scopeOwnership`) |
| RN-02 | La lista es una herramienta de planificación. No hay puente lista→gasto ni precios; el gasto lo materializa el OCR del ticket. (El plan original preveía un "checkout"; el plan v2 lo eliminó.) | Cabecera de `src/lib/list-crud.ts`; `docs/plan-listas-v2.md` §2; test "no price field" en `src/lib/list-crud.test.ts` |
| RN-03 | En listas de espacio, **cualquier miembro ACTIVE no invitado** puede crear, editar, borrar y reordenar listas y artículos. No hay control por rol (OWNER/ADMIN/MEMBER son equivalentes). | Rutas `src/app/api/spaces/[id]/lists/**` (llaman a `requireSpaceAccess` sin `roles`) |
| RN-04 | Los invitados (rol `GUEST` o sesión `kind:'guest'`) quedan fuera: las rutas no pasan `allowGuest`, por lo que reciben 403; además el proxy no incluye `/lists` entre las rutas permitidas a invitados. | `src/lib/authz.ts`, `src/proxy.ts` |
| RN-05 | Las escrituras en listas de espacio exigen que el espacio esté `ACTIVE`. En `SETTLING` o `ARCHIVED` responden 409 `SPACE_NOT_WRITABLE`. Las lecturas (GET) sí se permiten en esos estados (`allowArchived: true`). | Rutas de espacio; `src/lib/space-policy.ts` (`assertSpaceWritable`) |
| RN-06 | La autorización se hace contra el espacio del **recurso** (el `id` de la URL), revalidando la fila `Membership` en base de datos; la cookie `active_group` solo decide qué se muestra en la interfaz. | `src/lib/authz.ts` |
| RN-07 | Defensa en profundidad frente a IDOR: además de autorizar el espacio, la librería comprueba que la lista pertenece al ámbito (403 `LIST_OUT_OF_SCOPE`) y que el artículo pertenece a la lista (404 `ITEM_NOT_FOUND`). | `loadListInScope`, `loadItemInScope` en `src/lib/list-crud.ts` |
| RN-08 | Las listas personales se autorizan solo por la sesión; no dependen de ningún espacio ni de su estado. | `src/app/api/me/lists/**` |
| RN-09 | Nombre de lista: cadena no vacía tras `trim`, máximo 60. Descripción: opcional, máximo 200, vacío → `null`. | `validateName`, `validateOptionalText` |
| RN-10 | Artículo: solo `name` es obligatorio (1–80). `quantity` debe ser `number` entero, > 0 y ≤ 100000 (`null`, `undefined` o `""` → `null`). `unit` ≤ 20, `note` ≤ 200. | `validateItemName`, `validateQuantity` |
| RN-11 | `sortOrder` lo asigna siempre el servidor como `max(existente) + 1` (primera fila = 1), por ámbito para listas y por lista para artículos. | `nextListSortOrder`, `nextItemSortOrder` |
| RN-12 | Pasillo al crear: si el cuerpo trae la propiedad `aisle`, se valida contra el vocabulario (clave inválida → 400; `null`/`""` → sin pasillo, **sin autoasignar**). Si la propiedad no viene, se autoasigna a partir del nombre. | `createItemForScope` |
| RN-13 | Autoasignación de pasillo: se normaliza el nombre (sin tildes, minúsculas) y se busca cada palabra clave como **subcadena**; gana la palabra clave más larga; en empate de longitud gana la primera en el orden de la tabla. Si nada coincide queda `null` (nunca se fuerza `otros`). | `autoAssignAisle` en `src/lib/aisles.ts`; `src/lib/aisles.test.ts` |
| RN-14 | Al editar un artículo **no se vuelve a autoasignar** el pasillo aunque cambie el nombre; solo cambia si el parche incluye `aisle` (clave válida o `null`/`""` para quitarlo). | `updateItemForScope` |
| RN-15 | Marcar/desmarcar es idempotente y sin lectura previa del estado: `updateMany where {id, listId, checked: !deseado}`. Si ya estaba en el estado pedido devuelve `changed:false` con 200. Al marcar se guardan `checkedById` (quien llama) y `checkedAt`; al desmarcar se ponen a `null`. | `setItemChecked`; test "condition-by-id updateMany" |
| RN-16 | En `PATCH` de artículo, si el cuerpo contiene `checked` booleano se entra en **modo conmutación** y se ignora cualquier otro campo del cuerpo. | `src/app/api/spaces/[id]/lists/[listId]/items/[itemId]/route.ts` (y su equivalente en `me`) |
| RN-17 | "Vaciar comprados" **borra** (no desmarca) los artículos marcados de la lista y conserva la lista. Idempotente: devuelve `cleared: 0` si no había ninguno. | `clearCheckedForScope` |
| RN-18 | Borrar una lista elimina en cascada sus artículos. Borrado con `deleteMany` filtrado por ámbito: si no borra nada devuelve 404 (también cuando la lista existe pero es de otro ámbito). | `deleteListForScope` |
| RN-19 | Reordenar exige enviar **exactamente** el conjunto de identificadores del ámbito (listas) o de la lista (artículos); se reescribe `sortOrder` 1..n en una transacción. | `reorderListsForScope`, `reorderItemsForScope` |
| RN-20 | Orden de lectura: `sortOrder` ascendente y, a igualdad, `createdAt` ascendente. El índice devuelve por lista `itemCount` y `checkedCount`. | `src/lib/list-read.ts` |
| RN-21 | Un `PATCH` de lista o de artículo sin ningún campo reconocido devuelve 400 `NOTHING_TO_UPDATE`. | `updateListForScope`, `updateItemForScope` |
| RN-22 | Colaboración "casi en vivo" sin tiempo real: la pantalla de detalle refresca los datos del servidor cada 6 s mientras la pestaña está visible y al recuperar el foco. | `src/app/lists/[listId]/client.tsx` (`POLL_MS = 6000`) |
| RN-23 | Al darse de baja un usuario, sus listas personales se borran (Cascade); en las de espacio solo se anulan `createdById` y `checkedById` (SetNull). | `prisma/schema.prisma` |

### 2.3 Vocabulario de pasillos

Tabla estática en `src/lib/aisles.ts` (no está en base de datos; no es editable por el usuario). Es deliberadamente distinta de las categorías de gasto.

| `key` | Etiqueta | Emoji | Orden |
|---|---|---|---|
| `fruta_verdura` | Fruta y verdura | 🥦 | 1 |
| `lacteos` | Lácteos y huevos | 🥛 | 2 |
| `carne_pescado` | Carne y pescado | 🥩 | 3 |
| `panaderia` | Panadería | 🥖 | 4 |
| `congelados` | Congelados | 🧊 | 5 |
| `despensa` | Despensa | 🥫 | 6 |
| `bebidas` | Bebidas | 🧃 | 7 |
| `drogueria` | Droguería e higiene | 🧼 | 8 |
| `otros` | Otros | 🛒 | 99 (sin palabras clave) |

Cada pasillo tiene una lista de palabras clave en español sin tildes (entre 8 y 31 por pasillo; la lista completa está en el archivo y conviene copiarla tal cual). `normalizeAisle` acepta la clave con mayúsculas o espacios alrededor y la devuelve normalizada.

### 2.4 Endpoints

Dos familias simétricas que comparten toda la lógica (`src/lib/list-crud.ts`, `src/lib/list-read.ts`) y solo difieren en la autorización:

- Espacio: prefijo `/api/spaces/{id}/lists` (`id` = identificador del espacio).
- Personal: prefijo `/api/me/lists`.

Todos consumen y devuelven JSON. Formato de error de lista: `{ "error": "<mensaje en español>", "code": "<CÓDIGO>" }` (`src/lib/list-http.ts`).

| Método y ruta (relativa al prefijo) | Entrada | Salida correcta |
|---|---|---|
| `GET /` | — | 200 `{ lists: [{ id, name, description, sortOrder, itemCount, checkedCount }] }` |
| `POST /` | `{ name, description? }` | 201 `{ list }` (fila completa de `ShoppingList`) |
| `PATCH /` | `{ order: string[] }` | 200 `{ reordered: n }` |
| `PATCH /{listId}` | `{ name?, description? }` | 200 `{ list }` |
| `DELETE /{listId}` | — | 200 `{ deleted: listId }` |
| `GET /{listId}/items` | — | 200 `{ list: { id, name, description }, items: [fila completa] }` |
| `POST /{listId}/items` | `{ name, quantity?, unit?, note?, aisle? }` | 201 `{ item }` |
| `PATCH /{listId}/items/{itemId}` (conmutar) | `{ checked: boolean }` | 200 `{ changed: boolean, checked: boolean }` |
| `PATCH /{listId}/items/{itemId}` (editar) | `{ name?, quantity?, unit?, note?, aisle? }` | 200 `{ item }` |
| `DELETE /{listId}/items/{itemId}` | — | 200 `{ deleted: itemId }` |
| `PATCH /{listId}/items/reorder` | `{ order: string[] }` | 200 `{ reordered: n }` |
| `POST /{listId}/clear-checked` | — | 200 `{ cleared: n }` |

No existe `GET /{listId}` (el detalle se obtiene con `GET /{listId}/items`).

**Códigos de error**

| HTTP | `code` | Cuándo |
|---|---|---|
| 400 | `INVALID_NAME` | Nombre de lista vacío, no cadena o > 60 |
| 400 | `INVALID_DESCRIPTION` | Descripción no cadena o > 200 |
| 400 | `INVALID_ITEM_NAME` | Nombre de artículo vacío, no cadena o > 80 |
| 400 | `INVALID_QUANTITY` | No es `number` entero en (0, 100000] |
| 400 | `INVALID_UNIT` / `INVALID_NOTE` | No cadena o supera el máximo |
| 400 | `INVALID_AISLE` | Clave fuera del vocabulario |
| 400 | `INVALID_ORDER` | `order` no es array de cadenas o no coincide exactamente con el conjunto |
| 400 | `NOTHING_TO_UPDATE` | Parche sin campos |
| 400 | `INVALID_LIST` / `INVALID_ITEM` | Identificador vacío |
| 403 | `LIST_OUT_OF_SCOPE` | La lista existe pero pertenece a otro ámbito |
| 404 | `LIST_NOT_FOUND` / `ITEM_NOT_FOUND` | No existe (o, en borrado de lista, es de otro ámbito) |
| 500 | (sin `code`) | Cualquier otro error, incluido cuerpo JSON mal formado: `{ error: "Error en las listas" }` |

Errores de autorización (sin `code` salvo el 409):

| HTTP | Mensaje | Familia |
|---|---|---|
| 401 | `Unauthorized` | Ambas (sin sesión) |
| 403 | `No perteneces a este espacio` | Espacio |
| 403 | `Acción no permitida para invitados` | Espacio |
| 404 | `Espacio no encontrado` | Espacio |
| 409 | `SPACE_NOT_WRITABLE` | Escrituras en espacio `SETTLING`/`ARCHIVED` |

### 2.5 Pantallas y flujos de usuario

**Puntos de entrada a `/lists`** (no está en la barra inferior):

1. Inicio (`/dashboard`) → bloque "Accesos rápidos" → "Listas de la compra" (oculto para invitados).
2. Ajustes (`/settings`) → enlace "Listas de la compra".
3. Página del espacio (`/spaces/{id}`) → sección "Listas".

**Índice `/lists`** (`src/app/lists/page.tsx`, `client.tsx`)

1. El servidor carga a la vez las listas del espacio activo (cookie `active_group` validada, o el espacio más antiguo) y las personales.
2. Si el usuario tiene espacio, aparece un conmutador segmentado "Común" / "Personal" (por defecto "Común"); sin espacio solo se muestran las personales.
3. Tarjeta "Nueva lista": campo de nombre + botón "Crear" (también con Intro). Texto de ayuda: "Compartida con el grupo." o "Solo tú ves esta lista.".
4. Cada lista es una tarjeta con nombre, descripción y "x/y comprados" o "Sin artículos"; enlaza a `/lists/{listId}`.
5. Estado vacío: "Sin listas aún".
6. La flecha de volver lleva a `/settings` (no a Inicio).

**Detalle `/lists/{listId}`** (`src/app/lists/[listId]/page.tsx`, `client.tsx`)

1. El servidor resuelve el ámbito a partir de la propia lista: si es de espacio exige `Membership` ACTIVE; si es personal exige ser el propietario. En cualquier otro caso redirige a `/lists`.
2. Captura rápida: campo "Añadir artículo…" + Intro. Solo se envía `name`; el pasillo lo asigna el servidor.
3. Los artículos se agrupan por pasillo en el orden de la tabla, con el grupo "Sin pasillo" al final. Las cabeceras de pasillo solo se muestran si hay más de un grupo o si el único grupo tiene pasillo.
4. Cada fila: casilla circular (actualización optimista con reversión si falla), emoji de pasillo, nombre (tachado si está comprado), meta "cantidad unidad — nota", botón de editar y botón de borrar (**sin confirmación**).
5. Edición en línea: nombre, cantidad, unidad, selector de pasillo ("Sin pasillo" + los 9), nota.
6. Si hay artículos marcados aparece fijo abajo "Vaciar comprados (n)", que abre un diálogo de confirmación ("Se borrarán los n artículos marcados. La lista se conserva.").
7. Refresco automático cada 6 s y al recuperar el foco (RN-22).

### 2.6 Casos límite

| Caso | Resolución actual |
|---|---|
| Dos personas marcan el mismo artículo a la vez | Ambas reciben 200; una con `changed:true` y otra con `changed:false`. `checkedById` es el de la primera. |
| Una persona marca y otra desmarca a la vez | Gana la última escritura; no hay conflicto ni versión. |
| Artículo borrado por otro miembro mientras se edita | 404 `ITEM_NOT_FOUND`; la interfaz muestra un error genérico y el siguiente sondeo lo retira. |
| Dos altas simultáneas | Pueden recibir el mismo `sortOrder` (lectura de máximo + inserción sin transacción); el desempate es `createdAt`. |
| Nombre duplicado de lista o artículo | Permitido a propósito. |
| "Tomate frito" | Pasillo `despensa` (gana la palabra clave más larga frente a `tomate`). |
| Cantidad decimal en la interfaz ("1,5") | El cliente la trunca a entero (`Math.trunc`) antes de enviar. |
| Lista de un espacio distinto del activo | Se puede abrir por URL directa si se es miembro ACTIVE; el índice solo muestra las del espacio activo. |
| Usuario expulsado del espacio | Pierde acceso en la siguiente petición (se revalida `Membership`). |
| Espacio archivado | API: lectura permitida, escritura 409. La interfaz **no** oculta los controles de edición: el usuario ve un error al intentar escribir. |
| Edición local en curso durante un sondeo | El sondeo sustituye la lista local por la del servidor; el formulario de edición en línea conserva su estado propio [S: no probado en ejecución]. |

### 2.7 Deuda técnica y rarezas (listas)

1. **Funciones de API sin interfaz**: renombrar lista, editar su descripción, borrar lista y reordenar (listas y artículos) existen en la API pero **ninguna pantalla las usa**. Hoy un usuario no puede borrar ni renombrar una lista desde la aplicación.
2. La captura rápida no permite indicar cantidad ni unidad; hay que crear y luego editar.
3. La coincidencia por subcadena produce falsos positivos: `te` (despensa), `sal`, `pan`, `ajo`, `gel`, `cola`, `pera`, `polo`... coinciden dentro de otras palabras (p. ej. "tomate" contiene `te`, aunque gana `tomate` por longitud; "pañuelos" no, pero "empanada"/"pantalón" contienen `pan`). No hay límites de palabra.
4. El pasillo no se recalcula al renombrar un artículo (RN-14).
5. Un cuerpo JSON mal formado produce 500 en vez de 400.
6. El borrado de una lista de otro ámbito devuelve 404, mientras que su edición devuelve 403 (inconsistencia menor).
7. La página de detalle solo comprueba `Membership` ACTIVE: un invitado con la URL podría llegar al componente de servidor, pero el proxy lo redirige antes a `/dashboard` [V en `src/proxy.ts`].
8. Vocabulario de pasillos y palabras clave fijados en código y solo en español; el orden de pasillos no se adapta a cada supermercado.
9. `quantity` es entero: no se puede anotar "1,5 kg".
10. Nombre heredado: el espacio es el modelo `Couple` y la relación se llama `group`/`groupId`.
11. Los tres documentos `docs/plan-listas*.md` describen fases ya superadas: `plan-listas.md` propone un puente lista→gasto que `plan-listas-v2.md` elimina; el código sigue la versión 2 y además ya incluye pasillos (que la versión 2 dejaba para más adelante).

---

## 3. Servidor MCP

### 3.1 Arquitectura

- Dependencia: `@modelcontextprotocol/sdk` ^1.29 con `WebStandardStreamableHTTPServerTransport` (`src/app/api/mcp/route.ts`).
- `createServer(jwt)` (`src/mcp/server.ts`) crea un `McpServer` de nombre `killbill`, versión `1.0.0`, y registra la herramienta `ping` más cuatro módulos (`tools/finance.ts`, `tools/budget-shopping.ts`, `tools/ocr.ts`, `resources-prompts.ts`).
- `InternalApiClient` (`src/mcp/internal-client.ts`) llama a `http://localhost:${PORT || 3000}` inyectando el token recibido como cookie `session_token`. Así se reutilizan validación, autorización y errores de las rutas REST.
- Resultado de herramienta: si la API responde 2xx, un bloque de texto con el JSON indentado; si no, `isError: true` con `API error (<status>): <campo error o "HTTP <status>">`. Un fallo de red se devuelve como estado 500.
- Sesiones: `Map` en memoria del proceso, indexado por `Mcp-Session-Id` (UUID). Depende de que el servidor sea un único proceso de larga vida.

### 3.2 Reglas de negocio

| ID | Regla | Origen |
|---|---|---|
| RN-30 | El endpoint MCP solo acepta `Authorization: Bearer <jwt>` con firma válida, `userId` de tipo cadena y `kind === 'mcp'`. Los tokens de navegador (sin `kind`) y los de invitado se rechazan. | `src/lib/mcp-auth.ts`, `src/lib/mcp-auth.test.ts` |
| RN-31 | El token MCP es un JWT HS256 firmado con `JWT_SECRET`, con los datos `{ userId, email, isAdmin, kind: 'mcp' }` y caducidad de `MCP_TOKEN_TTL_DAYS` días (por defecto 90; valores no numéricos, ≤ 0 o > 365 vuelven a 90). | `src/lib/jwt.ts` (`signMcpToken`), `src/app/api/me/mcp-token/route.ts` |
| RN-32 | Solo una sesión de navegador normal puede emitir tokens MCP: cualquier sesión con `kind` definido (invitado o el propio token MCP) recibe 403. | `src/app/api/me/mcp-token/route.ts` y su test |
| RN-33 | El token se muestra una única vez; **no se almacena** en base de datos (ni en claro ni como hash). La respuesta lleva `Cache-Control: private, no-store`. | Ídem |
| RN-34 | Toda herramienta actúa como el usuario dueño del token y está sujeta a las mismas reglas que la interfaz web (pertenencia al espacio, estado del espacio, etc.). | `src/mcp/server.ts`, `src/mcp/internal-client.ts` |
| RN-35 | La primera petición `POST` sin `Mcp-Session-Id` crea transporte y servidor; las siguientes deben enviar la cabecera. Una sesión desconocida devuelve 404 "Session not found. Re-initialize.". | `src/app/api/mcp/route.ts` |
| RN-36 | Las herramientas de gasto reciben importes en **euros** y los convierten a céntimos solo para `customSplits`; las lecturas devuelven céntimos tal como los da la API. | `src/mcp/tools/finance.ts` |

### 3.3 Endpoints

**`POST /api/me/mcp-token`**

| Aspecto | Detalle |
|---|---|
| Autenticación | Cookie de sesión de navegador |
| Entrada | Sin cuerpo |
| 201 | `{ token, expiresInDays, expiresAt }` (`expiresAt` en ISO 8601) |
| 401 | `{ error: "Unauthorized" }` sin sesión |
| 403 | `{ error: "Forbidden" }` si la sesión tiene `kind` |
| 500 | `{ error: "Internal server error" }` si falla la firma |

**`/api/mcp`**

| Método | Comportamiento | Errores |
|---|---|---|
| `POST` | Mensajes JSON-RPC (`initialize`, `tools/list`, `tools/call`...). Crea sesión si no hay cabecera de sesión. | 401 sin token válido; 404 sesión desconocida |
| `GET` | Flujo SSE de una sesión existente. | 401; 405 si no hay sesión |
| `DELETE` | Cierra la sesión y la retira del mapa. | 401; 404 si no existe |

### 3.4 Catálogo de herramientas (18)

| Herramienta | Parámetros | Ruta interna |
|---|---|---|
| `ping` | — | Ninguna; devuelve `pong` |
| `list_spaces` | — | `GET /api/spaces` |
| `get_balance` | `groupId` | `GET /api/spaces/{groupId}/balance` |
| `list_expenses` | `scope?` (`shared`\|`personal`), `limit?` (1–200), `cursor?` | `GET /api/expenses` |
| `create_expense` | `description`, `amount` (euros), `category`, `paidById?`, `customSplits?` `[{userId, amount}]`, `beneficiaryId?`, `isPersonal?`, `notes?`, `receiptUrl?`, `isRecurring?`, `recurringInterval?` (`weekly`\|`monthly`\|`yearly`) | `POST /api/expenses` |
| `update_expense` | `id` + los mismos campos opcionales (sin `beneficiaryId` ni `isPersonal`) | `PATCH /api/expenses/{id}` |
| `delete_expense` | `id` | `DELETE /api/expenses/{id}` |
| `create_settlement` | `amount` (euros, ≥ 0), `toUserId`, `method?` (`CASH`\|`BIZUM`\|`TRANSFER`) | `POST /api/settle` |
| `confirm_settlement` | `id`, `status` (`CONFIRMED`\|`REJECTED`) | `PATCH /api/settle/{id}/status` |
| `get_expense_receipt_breakdown` | `expenseId` | `GET /api/expenses/{expenseId}/receipt-lines` |
| `get_budgets` | `scope?` (`shared`\|`personal`) | `GET /api/budget` |
| `get_categories` | `groupId?`, `personal?` | `GET /api/me/categories` o `GET /api/spaces/{groupId}/categories` |
| `list_shopping_lists` | `groupId?` | `GET` del índice de listas (espacio o personal) |
| `create_shopping_list` | `groupId?`, `name`, `description?` | `POST` del índice de listas |
| `add_shopping_item` | `groupId?`, `listId`, `name`, `quantity?` (**cadena**), `unit?`, `note?`, `aisle?` | `POST .../{listId}/items` |
| `check_shopping_item` | `groupId?`, `listId`, `itemId`, `checked` | `PATCH .../items/{itemId}` |
| `clear_checked_items` | `groupId?`, `listId` | `POST .../{listId}/clear-checked` |
| `parse_receipt` | `imageBase64` (sin prefijo data URI), `mimeType?` (por defecto `image/jpeg`) | `POST /api/ocr` (multipart, campo `image`, nombre de archivo fijo `receipt.jpg`) |

En las herramientas de listas, omitir `groupId` significa "ámbito personal". He comprobado que todas las rutas internas citadas existen en `src/app/api`; su contrato detallado corresponde a los documentos de gastos, liquidaciones, presupuestos y OCR.

**Recursos**: `kb://spaces` (→ `GET /api/spaces`) y `kb://budget-summary` (→ `GET /api/budget?scope=shared`), ambos `application/json`.

**Prompts**: `monthly_report(month)`, `settle_up_guide(groupId)`, `shopping_trip(groupId)`. Son plantillas de texto en inglés que indican al agente qué herramientas encadenar.

### 3.5 Flujo de usuario (conectar un agente)

1. Ajustes → sección "Acceso MCP" → "Generar token MCP" (disponible con o sin espacio).
2. Se abre un diálogo; al confirmar se llama a `POST /api/me/mcp-token`.
3. Se muestra el token una sola vez, con su fecha de caducidad, un botón de copiar y un fragmento YAML listo para `~/.hermes/config.yaml` (`mcp_servers.killbill.url = <origen>/api/mcp` y cabecera `Authorization`). Aviso visible: "Trátalo como una contraseña".
4. Al cerrar el diálogo el token se descarta del estado del navegador.

La interfaz nombra expresamente a "Hermes Agent" como cliente.

### 3.6 Casos límite y rarezas (MCP)

| # | Hallazgo | Estado |
|---|---|---|
| 1 | **`add_shopping_item` con `quantity` falla siempre**: el esquema lo declara cadena y la API exige `number` entero → 400 `INVALID_QUANTITY`. Solo funciona omitiéndolo. | [V] leyendo ambos lados; no ejecutado |
| 2 | **No hay herramienta para leer los artículos de una lista**: `list_shopping_lists` solo devuelve resúmenes y recuentos. Un agente no puede descubrir `itemId` salvo los que él mismo acaba de crear, de modo que `check_shopping_item` y el prompt `shopping_trip` ("presenta los artículos por pasillo") no son realizables en la práctica. | [V] |
| 3 | `get_categories` sin `groupId` ni `personal` llama a `/api/spaces/undefined/categories` (la descripción dice que omitirlo lee las personales, pero el código no lo hace). | [V] |
| 4 | Los argumentos de los prompts `monthly_report.month` y `shopping_trip.groupId` se describen como opcionales pero el esquema los declara obligatorios. | [V] |
| 5 | **Tokens no revocables**: al no persistirse, no se pueden listar ni anular individualmente; la única revocación es rotar `JWT_SECRET` (que cierra todas las sesiones de todos). No hay nombre, último uso ni ámbitos. | [V] |
| 6 | **El token MCP sirve como sesión completa de navegador** durante 90 días: `getSession` y el proxy solo verifican la firma, así que puesto en la cookie `session_token` da acceso a toda la API (incluida administración si `isAdmin`). El único límite es que no puede emitir otro token MCP. No hay permisos de solo lectura. | [V] en `src/lib/auth.ts`, `src/proxy.ts`, `src/lib/authz.ts` |
| 7 | Tras bloquear o borrar al usuario, el token sigue verificando; el acceso real depende de que cada ruta consulte la base de datos. | [S] no revisado ruta a ruta |
| 8 | Las sesiones MCP en memoria no caducan ni se limpian si el cliente no envía `DELETE`; se pierden en cada reinicio o despliegue (el cliente recibe 404 y debe reinicializar). No se comprueba que la sesión pertenezca al mismo usuario que el token de la petición. | [V] |
| 9 | La herramienta `ping` promete devolver "la identidad del llamante" pero solo devuelve `pong`. | [V] |
| 10 | Las herramientas `create_settlement`, `list_expenses` (compartido) y `get_budgets` operan sobre el "espacio activo", que en la web depende de la cookie `active_group`; el cliente interno no la envía, así que se usa siempre el espacio más antiguo del usuario. No hay forma de elegir espacio desde MCP en esas herramientas. | [V] para el cliente; [S] para el comportamiento exacto de cada ruta |
| 11 | La llamada interna va a `localhost:PORT`, lo que impide separar el servidor MCP del proceso web y duplica el coste de cada operación (HTTP + verificación de JWT). | [V] |
| 12 | Pruebas: `src/mcp/server.test.ts` solo comprueba que las herramientas están registradas y tienen descripción; `src/mcp/internal-client.test.ts` cubre el cliente HTTP con `fetch` simulado. Ninguna prueba ejecuta una herramienta de extremo a extremo, lo que explica los fallos 1–3. | [V] |

---

## 4. Experiencia de usuario

### 4.1 Estructura general

- `src/app/layout.tsx`: `<html lang="es">`, contenedor `main` de altura mínima de pantalla; en pantallas ≥ `sm` se limita a `max-w-md` centrado con bordes laterales (aspecto de móvil en escritorio). No hay diseño específico de escritorio.
- La raíz lee la sesión una vez para saber si es un invitado y adaptar la barra inferior.
- Idioma único: español, textos escritos directamente en los componentes (sin sistema de traducción).
- Marca visible "EQUIL - Finanzas Compartidas" / "EQUIL - Economía Familiar"; el repositorio, la imagen y el servidor MCP se llaman `killbill`; `AGENTS.md` habla de "Kill Bill".

### 4.2 Navegación

**Barra inferior** (`src/components/nav/bottom-nav.tsx`): fija, con desenfoque de fondo y margen de zona segura.

| Pestaña | Ruta | Icono (lucide) |
|---|---|---|
| Inicio | `/dashboard` | Home |
| Presupuestos | `/budget` | PiggyBank |
| Análisis | `/analytics` | BarChart2 |
| Ajustes | `/settings` | Settings |

- Solo se muestra en esas cuatro rutas y sus subrutas; el resto de pantallas (alta de gasto, detalle, liquidar, listas, acceso) son flujos a pantalla completa con flecha de volver.
- Invitado: dos pestañas, "Inicio" y "Crear cuenta" (`/guest/upgrade`).

**Selector de espacio** (`src/components/nav/space-switcher.tsx`): botón en la cabecera de Inicio con icono, nombre y subtítulo del espacio activo. Abre una hoja inferior con: espacios vivos (Personal + grupos), sección "Archivados" atenuada, y "Crear o unirse a un espacio" (`/spaces/new`). Elegir "Personal" navega a `/dashboard?scope=personal`; elegir un grupo ejecuta la acción de servidor `setActiveGroup` (cookie `active_group`) y navega a `/dashboard?scope=comun`. Bloqueado para invitados.

**Mapa de pantallas** (archivos `page.tsx` bajo `src/app`):

| Ruta | Propósito |
|---|---|
| `/` | Página de presentación pública |
| `/login`, `/register`, `/setup`, `/welcome` | Acceso, registro con código de invitación, instalación inicial, bienvenida |
| `/dashboard` | Inicio: balance, gastos recientes, accesos rápidos |
| `/personal` | Economía personal |
| `/expenses/new`, `/expenses/list`, `/expenses/import` | Alta (con foto de ticket), listado, importación CSV bancaria |
| `/expense/{id}`, `/expense/{id}/edit` | Detalle y edición de gasto |
| `/settle`, `/settle/history`, `/settle/{id}`, `/settle/{id}/edit` | Liquidaciones |
| `/budget`, `/analytics`, `/categories`, `/tags` | Presupuestos, análisis, categorías, etiquetas |
| `/lists`, `/lists/{listId}` | Listas de la compra |
| `/spaces/new`, `/spaces/{id}`, `/spaces/{id}/close` | Crear, gestionar y cerrar espacios |
| `/i/{token}` | Pantalla de consentimiento de invitación |
| `/guest/upgrade` | Conversión de invitado en cuenta |
| `/settings`, `/admin` | Ajustes y administración |

Nótese la mezcla `/expense/{id}` (singular) frente a `/expenses/...` (plural).

**Protección de rutas** (`src/proxy.ts`, el antiguo `middleware.ts` en Next.js 16): exige cookie con JWT válido en `/dashboard`, `/admin`, `/api/admin`, `/expenses`, `/personal`, `/settle`, `/settings`, `/lists`; si falta, redirige a `/login` (o 401 JSON en API). `/budget`, `/analytics`, `/categories`, `/tags`, `/spaces` y casi toda `/api` **no** pasan por el proxy y se protegen por su cuenta [S: no he verificado cada una]. `/i/*` solo recibe la cabecera `Referrer-Policy: no-referrer`.

### 4.3 Sistema visual

Definido en `src/app/globals.css` (Tailwind CSS 4 con `@theme`, variables HSL al estilo shadcn).

| Elemento | Valor |
|---|---|
| Tema | Único, claro. `ThemeProvider` es un componente vacío que siempre devuelve `light`; el conmutador claro/oscuro se retiró. |
| Fondo (papel) | `#F3EFE6` |
| Superficie de tarjeta | `#FBF9F3`; superficie elevada `#efe9dc` |
| Texto | Tinta `#26231d`; cuerpo `#57534a`; atenuado `#8B8477`; tenue `#a39c8c` |
| Acento / primario | Terracota `#BD5D3A` (hover `#9c4a2d`) |
| Positivo / negativo | `#3F6F52` / `#C0554E` (con variantes translúcidas al 12 %) |
| Bordes | Líneas finas de tinta translúcida: 9 %, 7 % y 14 % |
| Radio base | `0.8rem`; tarjetas `rounded-2xl`, botones `rounded-xl` |
| Tipografías | Instrument Sans (texto) y Spline Sans Mono (importes), cargadas con `next/font/google` |
| Colores de categoría | 10 variables `--cat-*` |
| Iconos | `lucide-react`; emojis para avatares, pasillos y tipos de espacio |
| Estilo | Plano: sin sombras decorativas ni desenfoques salvo la barra inferior y los velos de los diálogos |

**Componentes base** (`src/components/ui`):

- `Button`: variantes `primary`, `secondary`, `ghost`, `destructive`; tamaños `sm` (36 px), `md` (44 px), `lg` (56 px), `icon`; estado `isLoading` con indicador giratorio; efecto de pulsación `active:scale-95`.
- `Input`: 48 px de alto, borde fino, anillo de foco en color primario.
- `GlassCard`: pese al nombre, es una tarjeta plana (fondo de superficie + borde fino).
- `NoGroupState`: estado vacío para pantallas que requieren espacio, con variantes `wall` e `invite`.
- `AvatarPicker`: emoji (28 predefinidos o uno escrito) o imagen subida a `/api/upload`.
- `member-balance-list`, `visual-balance` (+ carga diferida): visualización de balances (pertenecen al área de gastos).

**Patrones recurrentes**: cabecera con flecha de volver + título; títulos de sección en mayúsculas pequeñas y atenuadas; diálogos como hoja inferior en móvil y centrados en escritorio; mensajes de error en línea en rojo; en algunos sitios se usan `alert()` y `confirm()` nativos (avatar, salir de un espacio). Páginas globales `error.tsx` ("Algo salió mal" + Reintentar), `loading.tsx` ("Cargando") y `not-found.tsx` (404 + volver al inicio).

### 4.4 PWA

- `src/app/manifest.ts`: nombre "EQUIL - Finanzas Compartidas", `short_name` "EQUIL", `start_url: "/"`, `display: standalone`, `orientation: portrait`, iconos de 192 px (maskable) y 512 px en `public/`.
- Metadatos de Apple (`appleWebApp.capable`) y `formatDetection.telephone: false` en `layout.tsx`.
- **No hay service worker** (ninguna referencia a `serviceWorker`, `next-pwa` ni `serwist`): la aplicación es instalable pero **no funciona sin conexión** ni tiene notificaciones push.

### 4.5 Rarezas de experiencia de usuario

1. El manifiesto declara `background_color` y `theme_color` `#0a0a0a` (resto del antiguo tema oscuro), mientras el `viewport` usa `#F3EFE6`: la pantalla de arranque de la PWA sale negra.
2. `start_url` es `/`, la página pública de presentación, no `/dashboard`: al abrir la aplicación instalada hay que pulsar "Empezar ahora".
3. La página pública contiene textos comerciales ("Gratis durante la beta", "Todos los derechos reservados") impropios de un proyecto autoalojado.
4. Tres nombres para el mismo producto (EQUIL, killbill, Kill Bill).
5. `GlassCard` y las utilidades `glass` conservan el nombre de un estilo que ya no existe; `ThemeProvider`/`useTheme` son código muerto de compatibilidad.
6. Las listas no están en la navegación principal (decisión razonada en `docs/plan-listas-acceso.md`), y su flecha de volver lleva a Ajustes aunque se entre desde Inicio.
7. Las listas sin conexión serían el caso de uso natural en un supermercado con mala cobertura, y hoy no funcionan.
8. Sin modo oscuro ni internacionalización.
9. `public/` conserva los SVG de la plantilla de Next.js (`next.svg`, `vercel.svg`...).

---

## 5. Despliegue

### 5.1 Imagen Docker (`Dockerfile`)

Cuatro etapas sobre `node:20-alpine` (con `libc6-compat` y `openssl`):

1. `deps`: `npm ci`.
2. `builder`: copia el código, fija `DATABASE_URL` ficticia, ejecuta `prisma generate` y `npm run build` (`next.config.ts` usa `output: "standalone"`).
3. `runner`: usuario no root `nextjs` (uid 1001); copia `public/`, `.next/standalone`, `.next/static` y `src/generated`; crea `public/uploads` con propietario `nextjs`.
4. Directorio aparte `/prisma-tools` con `prisma/`, `prisma.config.ts`, `scripts/` y una instalación propia de `prisma`, `tsx`, `@prisma/client` y `mysql2` (**sin versiones fijadas**).

Arranque: `cd /prisma-tools && prisma migrate deploy && cd /app && exec node server.js`. Puerto 3000, `HOSTNAME=0.0.0.0`.

| ID | Regla | Origen |
|---|---|---|
| RN-40 | Las migraciones pendientes se aplican en cada arranque; si fallan, el servidor no arranca. | `Dockerfile` (CMD) |
| RN-41 | Los archivos subidos (tickets, avatares) se guardan en disco en `/app/public/uploads` y se sirven como estáticos bajo `/uploads/...`; requieren un volumen persistente con nombre (un montaje de carpeta del anfitrión quedaría como root y fallaría con EACCES). | `Dockerfile`, `docker-compose.yml`, `src/app/api/upload/route.ts` |
| RN-42 | Sin `JWT_SECRET` la firma y verificación fallan de forma explícita en tiempo de ejecución (no hay valor por defecto). | `src/lib/jwt.ts` |
| RN-43 | El despliegue a producción solo ocurre si pasan pruebas unitarias, lint y e2e. | `.github/workflows/deploy.yml` |

### 5.2 `docker-compose.yml`

Define **solo** el servicio `app` (imagen `ghcr.io/jrmougan/killbill:latest`), con:

- Variables de base de datos apuntando a un host `mysql` que **no está definido en el archivo**.
- Redes externas `mysql_network` y `traefik` (deben existir previamente).
- Etiquetas de Traefik con el dominio `finanzas.mougan.es` y el resolvedor de certificados escritos a mano.
- Volumen con nombre `killbill_uploads`.
- Sin `healthcheck`, sin servicio de base de datos, sin copias de seguridad.

Contradice a `AGENTS.md`, que afirma que `docker compose up -d` levanta "app + MySQL". Según `AGENTS.md` [D], producción usa Coolify con MySQL 8.0 dedicado (usuario con `mysql_native_password`, exigido por `@prisma/adapter-mariadb`) tras Traefik; la CI usa MariaDB 10.11.

### 5.3 Integración y entrega continuas (`.github/workflows`)

| Flujo | Disparador | Pasos |
|---|---|---|
| `test.yml` | PR a `main` y llamada desde `deploy.yml` | `npm ci` → `npm audit --audit-level=high` (no bloquea) → `prisma generate` → `npx vitest run` → `npm run lint` (oxlint) |
| `e2e.yml` | PR a `main` y llamada desde `deploy.yml` | Servicio MariaDB 10.11 → `npm ci` → instalar Chromium → `prisma migrate deploy` → `prisma generate` → `npm run build` → `prisma db seed` → copiar `static` y `public` dentro de `standalone` → `npm run test:e2e` → subir informe (7 días) |
| `deploy.yml` | Push a `main` o manual | Requiere `e2e` y `test` → construye y publica en GHCR con etiquetas `latest` y SHA → `curl` al webhook de Coolify (`COOLIFY_WEBHOOK`, `COOLIFY_TOKEN`) |

Además, `renovate.json` agrupa actualizaciones menores y de parche los lunes antes de las 6:00, con un máximo de 5 PR simultáneas.

### 5.4 Variables de entorno

| Variable | Obligatoria | Uso | Origen |
|---|---|---|---|
| `DATABASE_URL` | Sí | CLI de Prisma (migraciones) y `prisma/seed.ts` (que la analiza con una expresión regular `mysql://usuario:clave@host:puerto/bd`) | `prisma.config.ts`, `prisma/seed.ts` |
| `DATABASE_HOST`, `DATABASE_USER`, `DATABASE_PASSWORD`, `DATABASE_NAME` | Sí | Conexión en tiempo de ejecución (adaptador MariaDB, 10 conexiones) | `src/lib/db.ts` |
| `DATABASE_PORT` | No (3306) | Ídem | `src/lib/db.ts` |
| `JWT_SECRET` | Sí | Firma de sesiones, tokens de invitado y tokens MCP | `src/lib/jwt.ts` |
| `GEMINI_API_KEY` | Una de las dos claves de OCR | Proveedor principal de OCR | `.env.example` |
| `OPENROUTER_API_KEY` | Opcional | Proveedor de respaldo de OCR | `.env.example` |
| `OPENROUTER_OCR_MODEL` | No (`xiaomi/mimo-v2.6-flash`) | Modelo de respaldo | `.env.example`, `docker-compose.yml` |
| `EPHEMERAL_SPACES_ENABLED` | No (`false`) | Activa espacios efímeros e invitados | `src/lib/flags.ts` |
| `CRON_SECRET` | No | Habilita `POST /api/cron/purge` (cabecera `x-cron-secret`); sin ella el endpoint responde 503 | `src/app/api/cron/purge/route.ts` |
| `PURGE_ARCHIVED_AFTER_DAYS` | No (90) | Antigüedad para purgar espacios archivados | Ídem |
| `MCP_TOKEN_TTL_DAYS` | No (90, máx. 365) | Caducidad del token MCP | `src/app/api/me/mcp-token/route.ts` |
| `PORT` | No (3000) | Puerto del servidor y destino del cliente interno MCP | `Dockerfile`, `src/mcp/internal-client.ts` |
| `HOSTNAME` | No (`0.0.0.0` en la imagen) | Interfaz de escucha | `Dockerfile` |
| `NODE_ENV` | — | Cookie `secure` solo en producción; registro de consultas en desarrollo | `src/lib/auth.ts`, `src/lib/db.ts` |
| `TEST_ROUTES_ENABLED` | No | Con `true` activa `/api/test/*` y **desactiva todo el limitador de peticiones** | `src/lib/rate-limit.ts`, `src/app/api/test/*` |
| `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD`, `SEED_ADMIN_PIN` | No | Credenciales del administrador sembrado; por defecto `admin@killbill.app` / `password123` / `1234` con aviso en consola | `prisma/seed.ts` |
| `MYSQL_ROOT_PASSWORD`, `MYSQL_PASSWORD` | Solo compose | Figuran en `.env.example` para un contenedor MySQL que el compose actual no define | `.env.example` |
| `TEST_BASE_URL`, `CI` | Solo pruebas | Configuración de pruebas | `playwright.config.ts` y pruebas |

Las claves de OCR, `SEED_*` y `TEST_ROUTES_ENABLED` no las he localizado con el patrón `process.env.X` en todos los casos (algunas se leen de otra forma); su semántica detallada corresponde al documento de OCR.

### 5.5 Deuda técnica y rarezas (despliegue)

1. El compose no es autosuficiente (falta la base de datos, redes externas, dominio personal fijo): **no sirve como instalación para terceros**.
2. Doble configuración de base de datos (`DATABASE_URL` más cuatro variables sueltas) que puede desincronizarse.
3. `/prisma-tools` instala Prisma sin fijar versión: la CLI de migraciones puede diferir de la versión con la que se generó el cliente.
4. Sin `HEALTHCHECK` ni endpoint de salud.
5. Estado en memoria del proceso (limitador de peticiones, sesiones MCP): impide escalar a más de una réplica y se pierde al reiniciar.
6. Archivos subidos dentro de `public/`: se sirven sin control de acceso (cualquiera con la URL ve el ticket) [S: no he comprobado si los nombres son impredecibles].
7. No hay procedimiento de copia de seguridad ni de restauración documentado.
8. El primer administrador depende de ejecutar `prisma db seed` a mano (o de la pantalla `/setup`) [S: no he revisado `/setup`]; con las credenciales por defecto si no se definen las variables.
9. La raíz del repositorio contiene restos (`build.log`, `tsc_output*.txt`, `test-db.js`, `playwright-report/`, `test-results/`).
10. `@types/papaparse`, `prisma` y `tsx` figuran como dependencias de producción.
11. Solo se publica la etiqueta `latest` y el SHA: no hay versiones semánticas ni imágenes multi-arquitectura.

---

## 6. Estrategia de pruebas

| Nivel | Herramienta | Configuración | Alcance real |
|---|---|---|---|
| Unitarias | Vitest 4 + jsdom + Testing Library | `vitest.config.ts` (solo `src/**/*.{test,spec}.{ts,tsx}`, alias `@`), `vitest.setup.ts` | Archivos `.test.ts` junto al código, casi todos en `src/lib`. Prisma se simula con dobles; no hay pruebas de integración contra base de datos real en este nivel. |
| Extremo a extremo | Playwright (solo Chromium, 1 trabajador, sin paralelismo, 2 reintentos en CI) | `playwright.config.ts`; servidor `node .next/standalone/server.js` en CI o `npm run dev` en local | 8 especificaciones (unas 550 líneas) en `e2e/`: acceso, registro, creación de pareja, balance, alta de gasto, gasto personal, liquidación y listas. |
| Lint | oxlint | `npm run lint` | Bloqueante en CI. |

Detalles relevantes:

- **Datos de prueba por API**: `POST /api/test/seed` con `{ scenario }` (p. ej. `admin-with-invite`, `solo-user`, `couple-with-debt`) crea usuarios con correos únicos y devuelve sus credenciales; `POST /api/test/reset` vacía tablas. Ambos responden 404 salvo que `TEST_ROUTES_ENABLED=true`; hay una prueba unitaria de ese candado (`src/app/api/test/gating.test.ts`).
- Utilidades e2e: `loginAs` (usa atributos `data-testid` del formulario de acceso) y `seedScenario`.
- **Cobertura de listas**: `src/lib/list-crud.test.ts` (unas 30 pruebas: ámbito, validaciones, idempotencia del marcado, vaciado, reordenación) y `src/lib/aisles.test.ts`. El e2e `e2e/shopping/smoke.spec.ts` es en realidad una **prueba de API** con sesión iniciada: no pulsa ningún elemento de las pantallas de listas.
- **Cobertura de MCP**: autenticación Bearer, emisión de token, cliente interno y registro de herramientas. Ninguna ejecución real de herramientas.
- No hay pruebas de componentes de las pantallas de listas, ni pruebas visuales, ni medición de cobertura.
- `AGENTS.md` [D] señala `finance.ts` y `splits.ts` como lo más crítico de mantener probado.

---

## 7. Recomendaciones para fogarr

### 7.1 Conservar tal cual

- **Listas**
  - Separación entre lista (planificación) y gasto (ticket): sin precios ni puente automático.
  - Captura rápida con solo el nombre e Intro.
  - Marcado idempotente por condición (`updateMany` con el estado contrario) y registro de quién y cuándo marcó.
  - "Vaciar comprados" como borrado con confirmación, conservando la lista.
  - Pasillo opcional, autoasignado, con la regla de la palabra clave más larga; agrupación por pasillo con "Sin pasillo" al final.
  - Permitir nombres duplicados; `sortOrder` asignado por el servidor.
  - Una sola librería de dominio compartida por todas las rutas, con errores tipados `{ error, code }` y estado HTTP.
- **Autorización**: contra el recurso y revalidando la pertenencia en base de datos en cada petición.
- **MCP**: la idea de exponer el dominio a agentes con la identidad y los permisos del usuario, y el diálogo de "token mostrado una sola vez" con fragmento de configuración.
- **Experiencia**: enfoque móvil primero, barra inferior, hoja inferior para cambiar de contexto, flujos a pantalla completa sin barra, paleta cálida y tipografía monoespaciada para importes, estados vacíos con llamada a la acción.
- **Operación**: migraciones automáticas al arrancar con fallo ruidoso, usuario no root, secreto JWT sin valor por defecto, puertas de CI (unitarias + lint + e2e), sembrado de escenarios e2e por API protegido por variable.

### 7.2 Generalizar

- **Listas → módulo de Listas genérico**: tipo de lista (compra, tareas, equipaje, deseos...) donde los pasillos sean un "agrupador" propio del tipo compra. Ámbito `householdId` con visibilidad (todo el hogar, algunos miembros, privada) en lugar del XOR grupo/propietario.
- **Hogares de N personas**: asignar artículos a un miembro ("lo compra Ana"), filtros por persona, y permisos por rol (p. ej. menores que pueden marcar pero no borrar listas). Hoy todos los miembros son equivalentes.
- **Pasillos**: vocabulario configurable por hogar (orden, etiquetas, palabras clave), coincidencia por palabra completa en lugar de subcadena, aprendizaje del último pasillo usado para cada nombre y soporte de varios idiomas.
- **Cantidades**: admitir decimales y unidades normalizadas; permitir "2 leche" o "leche x2" en la captura rápida.
- **Completar la interfaz**: renombrar, borrar y reordenar listas y artículos (la API ya lo contempla), y deshabilitar controles cuando el contexto es de solo lectura.
- **Sincronización**: sustituir el sondeo de 6 s por SSE o WebSocket, y añadir service worker con cola de escrituras sin conexión (el uso en el supermercado lo justifica).
- **MCP por módulo**: cada módulo registra sus herramientas (el patrón de registradores ya existe) y se exponen solo las de los módulos activos en el hogar. Añadir las que faltan (leer artículos de una lista, editar y borrar artículo) y un parámetro explícito de hogar en todas.
- **Tokens de acceso**: persistidos como hash, con nombre, último uso, caducidad, revocación individual y ámbitos (solo lectura, por módulo). Rechazarlos como cookie de sesión.
- **Despliegue para terceros**: `docker-compose.yml` autosuficiente (aplicación + base de datos + volúmenes), sin dominio ni proxy inverso fijados, con endpoint de salud, una única variable de conexión a base de datos, asistente de primera ejecución para crear el administrador, almacenamiento de archivos fuera de `public/` y servido con control de acceso, imágenes versionadas y multi-arquitectura, y guía de copias de seguridad.
- **Marca y tema**: nombre, colores y textos configurables; valorar modo oscuro e internacionalización desde el principio (al menos extraer los textos).
- **Navegación**: la barra inferior debe construirse a partir de los módulos activos del hogar, no de una lista fija centrada en gastos.

### 7.3 Descartar

- El nombre `Couple` y derivados (`coupleId`, `/api/couple/*`) y la mezcla de marcas EQUIL/killbill.
- El cliente interno MCP por HTTP a `localhost`: llamar directamente a la capa de servicios.
- Sesiones MCP en un mapa en memoria sin caducidad y limitador de peticiones en memoria (o, si se mantienen por sencillez, documentar el límite de una réplica y añadir caducidad).
- Tokens MCP sin estado y con poder de sesión completa.
- El esquema defectuoso de las herramientas (`quantity` como cadena, `get_categories` sin argumentos, prompts con argumentos "opcionales" obligatorios) y la referencia a un cliente concreto ("Hermes Agent") en la interfaz.
- El manifiesto con colores del tema oscuro, `start_url` hacia la página comercial y la propia página comercial ("Gratis durante la beta").
- `ThemeProvider` vacío, el nombre `GlassCard`, los `alert()`/`confirm()` nativos y los SVG de plantilla.
- El compose ligado a Traefik, Coolify y a un dominio personal; la instalación sin versión de Prisma en `/prisma-tools`.
- Las credenciales de administrador por defecto del sembrado.
- La doble familia de rutas (`/api/spaces/{id}/lists` y `/api/me/lists`) duplicada archivo a archivo: una sola familia con el ámbito resuelto en un único punto.
- La prueba "e2e" de listas que solo llama a la API: sustituirla por pruebas de integración de API reales más una prueba de interfaz que sí recorra la pantalla.

### 7.4 Notas para la migración de datos

- `ShoppingList` y `ShoppingListItem` migran casi uno a uno: `groupId` → hogar; `ownerId` → lista privada del usuario; `aisle` conserva sus 9 claves; `checkedById` y `createdById` pueden ser nulos.
- Los tokens MCP no se pueden migrar (no están almacenados y dependen de `JWT_SECRET`): los usuarios tendrán que emitir uno nuevo.
- Los archivos de `public/uploads` deben copiarse junto con la base de datos; las URL guardadas son relativas (`/uploads/<archivo>`).

### 7.5 Dudas abiertas

1. ¿Las listas de fogarr deben seguir siendo solo de la compra o ya un módulo genérico de listas y tareas desde la primera versión?
2. ¿Se quiere mantener el acceso MCP en la primera versión de fogarr? Si es así, ¿con qué cliente se usa hoy realmente (el código apunta a Hermes Agent)?
3. ¿Hay listas personales en uso real o solo las compartidas? Condiciona el modelo de visibilidad.
4. ¿Es requisito el uso sin conexión en el supermercado?
5. ¿Existe alguna restricción CHECK en las migraciones SQL para el XOR `groupId`/`ownerId`? No lo he verificado y afecta a la limpieza previa a la migración.
