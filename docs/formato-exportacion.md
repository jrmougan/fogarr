# Formato de la exportación de un hogar

El ZIP que descarga un `OWNER` en **Ajustes → Exportación** (RF-NUC-134). Es un formato
versionado: hoy, versión 1. Nada lo importa todavía (RF-NUC-136).

```
manifest.json          qué lleva el ZIP (se escribe el último)
core.json              hogar, miembros, módulos, contactos, documentos, recordatorios, costes, actividad y adjuntos
<moduleId>.json        uno por módulo, también los desactivados
attachments/<id>.<ext> los ficheros, tal como los guarda fogarr (.webp o .pdf)
```

## Reglas comunes

- JSON en UTF-8. Los importes, en **céntimos enteros** (`…Cents`); las fechas civiles,
  `"YYYY-MM-DD"`; los instantes, ISO 8601 en UTC; los `NUMERIC` (cantidades), cadenas exactas.
- Cada colección es una lista de filas con los nombres de columna de la base de datos. Las
  relaciones van por identificador (`expenseId`, `listId`, `memberId`…), sin anidar.
- Todos los JSON son del **mismo instante** (una transacción `REPEATABLE READ`). Los ficheros se
  copian después.
- Los nombres dentro del ZIP los compone el servidor: minúsculas, cifras, `_`, `-` y `.`. El
  nombre que puso quien subió un fichero está en `core.json` (`originalName`), como dato.

## `manifest.json`

| Campo | Contenido |
|---|---|
| `format`, `formatVersion` | `"fogarr-household-export"` y la versión del formato del ZIP |
| `fogarrVersion`, `createdAt`, `exportId` | Con qué versión, cuándo y en qué petición se generó |
| `household`, `requestedByMemberId` | El hogar (`id`, `name`) y quién la pidió |
| `core`, `modules` | Fichero y `formatVersion` de cada parte |
| `missingModules` | Módulos que **no** se pudieron leer: el ZIP está incompleto |
| `attachments` | `count`, `bytes` y `missing`: adjuntos con ficha en `core.json` cuyo fichero no estaba en el disco |

## `core.json`

`household` (objeto) y las colecciones `members`, `modules` (con sus ajustes), `memberModuleAccess`,
`contacts`, `documents`, `reminders`, `reminderAssignees`, `rotations`, `rotationMembers`, `costs`, `listProposals`, `activity` y `attachments`. Cada adjunto lleva su `path`
en el ZIP y en `references` las entidades a las que está enlazado.

- **Recordatorios:** cada ocurrencia es una fila; las de una misma serie comparten `seriesId` y
  `anchorDate`. Uno creado por un módulo no lleva `title`, sino `titleKey` y `titleParams`.
  `missedPolicy` (`KEEP`, `SKIP` o `CONFIRM`), `showInCalendar` y `overdueNotifyMinutes` son sus
  opciones de rutina; `status` puede ser también `UNCONFIRMED` (una toma que nadie marcó).
- **Turnos:** `rotations` (con `mode` `OCCURRENCE`, `DAY` o `WEEK`; `currentMemberId` es a quién le
  toca en `OCCURRENCE`) y sus miembros en `rotationMembers`, en el orden de `position`. Un recordatorio
  con turno lo señala en `rotationId`. Sin `ref…`, el turno es de un recordatorio manual.
- **Contactos:** todos los de la agenda, archivados incluidos (`archivedAt`). Un módulo los
  enlaza por su `id` en sus propias columnas `<papel>ContactId`.
- **Documentos:** los generales del hogar y los de entidades que el módulo ha exportado; su
  recordatorio de caducidad (`kind` `core.document.expiry`) y sus ficheros (adjuntos con rol
  `document` enlazados a `core`/`document`) salen con ellos. `issuerContactId` apunta a `contacts`.
- **Costes:** `source…` es la entidad que lo originó y `subject…`, a la que se imputa. Con `status`
  `LINKED`, `providerRefId` es el `id` de su gasto en `expenses.json`, que lleva el mismo origen en
  `originModule`, `originType` y `originId`.
- **Propuestas a listas:** `source…` es la entidad que la originó; solo salen las de una entidad
  exportada. Con `status` `ACCEPTED`, `item…` es el elemento creado al aceptarla (en `lists.json`);
  si ese elemento no sale (está en una lista privada de otra persona), la propuesta sale con
  `itemModule`, `itemType` e `itemId` vacíos (`null`): una fila así no cumple la restricción de la
  tabla (aceptada ⇒ con elemento), y un importador futuro debe tratarla como aceptada sin elemento
  conocido. No lleva su clave interna (`dedupeKey`).

## `<moduleId>.json`

`module`, `formatVersion` y las colecciones del módulo. Qué tablas y columnas salen, y por qué no
salen las demás, está declarado en `apps/server/src/modules/<id>/server/export.ts`.

En `maintenance.json` no están las **tareas del hogar** (basura, limpieza…): no tienen tabla. Son los
recordatorios de `core.json` con `refModule` `maintenance` y `refType` `chore`: los de un mismo
`refId` son las veces de una tarea, y la que tiene `status` `PENDING`, la que toca. Salen también las
ya hechas de las que se han quitado. `taskTemplates` solo trae las plantillas propias del hogar.

Las averías van en `issues`, con sus comentarios en `issueComments` (`issueId`); un trabajo de
`interventions` señala la suya en `issueId`. Los contratos van en `contracts`: `holderMemberId` o
`holderName` es el titular, y `details`, los datos de su tipo (la potencia, en **vatios**). Sus recibos
van en `contractBills` (`contractId`), con el consumo en **milésimas** de `consumptionUnit` (`kWh` o
`m3`): 12,345 kWh es `12345`. El coste de un recibo está en `costs`, con el recibo como `source…` y el
contrato como `subject…`. Un gasto imputado a una entidad (RF-NUC-174) está en `costs` con el gasto
como `source…` (`expenses`, `expense`) y la entidad como `subject…`.

## Qué no sale

- Las listas privadas de otras personas y las compartidas con algunas entre las que no está quien exporta, ni sus elementos, ni nada que cuelgue de ellas (adjuntos,
  recordatorios, costes, actividad). El ZIP no dice que existan.
- Correos, contraseñas, segundo factor, códigos de recuperación, vínculo SSO, *tokens*, hashes, claves internas y rutas del disco.
- Lo personal de cada miembro (preferencias, bandeja de avisos), las invitaciones y
  las tablas internas (cola de eventos, idempotencia, sincronización, peticiones de exportación).
- De Gastos, las respuestas del lector de tickets y las huellas de la importación de CSV.
- Los adjuntos borrados y los que no están enlazados a nada.

## Cuándo cambia la versión

Añadir una colección o un campo no la cambia. Quitar, renombrar o cambiar el significado sube la
`formatVersion` de ese fichero; cambiar la estructura del ZIP, la de `manifest.json`.
