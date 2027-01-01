# Cambios del contrato de la API (`/api/v1`)

Dentro de `/api/v1` solo se admiten cambios aditivos (`docs/arquitectura/05-clientes-y-api.md`, apartado 3.2). Cada cambio del contrato sube `API_REVISION` (`src/revision.ts`), se anota aquí y regenera `openapi.json` (`pnpm api:generate`). Al publicar una versión se guarda la instantánea `snapshots/v1-r<N>.json`.

## Cliente tipado (sin cambio de revisión)

Cola de escrituras de la aplicación (`docs/cambios/2026-12-10-app-adjuntos-y-cola.md`). El contrato no cambia: `createApiClient` acepta un contexto por llamada (`ApiCallContext { idempotencyKey? }`) que envía `Idempotency-Key` solo en esa petición; exporta `IDEMPOTENCY_KEY_HEADER`, `IDEMPOTENT_REPLAYED_HEADER` e `isOfflineProcedure(path)`. Sin contexto, el cliente se comporta igual que antes.

## Revisión 62

Pago de un gasto concreto (`docs/cambios/2027-01-01-pago-de-un-gasto.md`; RF-GAS-79).

- `settlements.create` admite `expenseId`: 422 `SETTLEMENT_EXPENSE_INVALID` si el pago no encaja con ese gasto.
- `Settlement` gana `expense` (`{ id, description }` o nulo).
- `Expense` gana `payments` al leer uno solo, al crearlo y al editarlo: lo pagado y lo pendiente de la parte de cada uno.

## Revisión 61

Aviso de gasto nuevo (`docs/cambios/2026-12-31-aviso-de-gasto-nuevo.md`; RF-GAS-60 CA5 y RF-NUC-94).

- `notificationPreferences.set` admite el ámbito `expenses.expense.created`, y `.get` lo devuelve como una fila más, tras la de Gastos.

## Revisión 60

Datos del comercio y del ticket en un gasto (`docs/cambios/2026-12-26-gastos-datos-del-comercio.md`; RF-GAS-01 CA8 y CA9).

- `expenses.create` y `.update` admiten `purchase` (comercio, dirección, NIF, número de ticket y hora): 422 `INVALID_PURCHASE`.
- `Expense` gana `purchase` y, al leer uno solo, al crearlo y al editarlo, `possibleDuplicateId`.
- El CSV de gastos gana cinco columnas, detrás de las que había.

## Revisión 59

Recordatorios que no se omiten (`docs/cambios/2026-12-29-recordatorios-que-no-se-omiten.md`; RF-NUC-175 e).

- `Reminder` gana `canSkip`. `reminders.skip` responde 409 `REMINDER_NOT_SKIPPABLE` cuando es `false`.

## Revisión 58 (sin publicar)

Avisos en Telegram a través de Hermes (`docs/cambios/2026-12-26-avisos-por-hermes.md`; RF-NUC-178).

- `notificationPreferences.get` y `.set` ganan `chat` en los canales y en cada fila.
- Las cuentas de `adminUsers` ganan `chatProfile` (solo si la instancia usa Hermes) y `adminUsers.update` lo admite: 403 `FEATURE_DISABLED` y 409 `CHAT_PROFILE_TAKEN`.
- Nuevo `adminUsers.testChat` (409 `CHAT_PROFILE_MISSING`).

## Revisión 57 (sin publicar)

Verificar y cambiar el correo de la cuenta (`docs/cambios/2026-12-25-flecos-del-correo.md`; RF-NUC-176 y RF-NUC-177).

- Nuevos `me.sendEmailVerification`, `me.changeEmail` (409 `EMAIL_UNCHANGED`) y `me.confirmEmail` (403 `EMAIL_LINK_INVALID`). Los tres exigen sesión web.
- `me.security` gana `email`: dirección, si está verificada y la que espera confirmación.
- El historial de seguridad gana `email.verificationRequested`, `email.verified`, `email.changeRequested` y `email.changed`.

## Revisión 56 (sin publicar)

Listas: organizar (`docs/cambios/2026-12-24-listas-organizar.md`; RF-LIS-20 a 23, 26 y 29).

- Nuevos `lists.templates.list` · `create` · `get` · `update` · `delete` (404 `TEMPLATE_NOT_FOUND`; 422 `TEMPLATE_LIMIT_REACHED` y `TEMPLATE_EXPOSES_LIST`) y `lists.lists.applyTemplate` (422 `TEMPLATE_TYPE_MISMATCH`).
- Nuevos `lists.recurrence.get` · `set` · `remove`.
- Nuevo `lists.lists.setMembers` (422 `INVALID_MEMBERS` y `NOT_RESTRICTED`). `lists.create` y `lists.update` admiten `visibility: "RESTRICTED"` y `sharedWithMemberIds`; las listas ganan `sharedWithMemberIds`, también en `/sync`.
- `lists.create` admite `id` (repetirla no crea otra; 409 `ID_CONFLICT`) y `templateId`.
- Los elementos ganan `dueDate`; `items.create` e `items.update` lo admiten en listas de tareas.
- Nuevos `lists.suggestions.listHidden` y `restore`.

## Revisión 55 (sin publicar)

Las series de killbill esperan al cambio definitivo (`docs/cambios/2026-12-24-importador-solo-killbill-crea.md`; RF-GAS-59).

- Cada serie de `expenses.recurring` y la `recurrence` de un gasto ganan `awaitsImport`: sus gastos los crea killbill y llegan con cada importación.
- `expenses.recurring.recreate` responde 409 `SERIES_AWAITS_IMPORT` con una de ellas; antes, ese caso no se daba.

## Revisión 54 (sin publicar)

Panel y barra inferior de cada miembro, y prioridad de las tareas (`docs/cambios/2026-12-24-panel-acciones-rapidas-y-mcp.md`; RF-NUC-65 y RF-MAN-27).

- Nuevo `core.members.setPreferences` (`PUT …/members/{memberId}/preferences`): `dashboard` (`{ order, hidden }`) y `bar` (módulos en orden: se enseñan los tres primeros que se puedan ver; hasta 20, para que uno desactivado conserve su hueco); lo omitido no cambia y `null` vuelve a lo original. Solo las propias: 403 con las de otro miembro.
- `core.households.get` y las rutas que devuelven el hogar ganan `preferences`.
- `maintenance.tasks.list` admite `priority`.

## Revisión 53 (sin publicar)

Listas: comprar mejor (`docs/cambios/2026-12-24-listas-comprar-mejor.md`; RF-LIS-19, 20, 24, 25, 27 y 28).

- Nuevos `lists.sections.create` · `reorder` · `update` · `delete` (404 `SECTION_NOT_FOUND`; 422 `SECTION_LIMIT_REACHED`); `lists.lists.get` devuelve ya las secciones.
- Nuevos `lists.suggestions.list` · `hide` y `lists.aisles.upsert` · `reorder` · `delete` (422 `AISLE_LIMIT_REACHED`). `lists.aisles.list` devuelve el vocabulario del hogar y gana `keywords`.
- Los elementos ganan `sectionId`, `url`, `estimatedPriceCents` y `photoAttachmentId` (opcionales). `items.create` y `items.update` admiten los tres primeros (422 `INVALID_SECTION`); `items.update`, además, `photoAttachmentId` (422 `INVALID_PHOTO`).
- `/sync` del ámbito `lists`: tipos de entidad nuevos `listSection`, `listAisle` e `itemHistory`.

## Revisión 52 (sin publicar)

Gastos, comodidad (`docs/cambios/2026-12-24-gastos-comodidad.md`; RF-GAS-50 y 52).

- Nuevos `expenses.recurring.update` (`PUT …/expenses/recurring/{seriesId}`; 409 `SERIES_CONFLICT` y `SERIES_ENDED`, 422 `INVALID_END_DATE`), `.pause` y `.resume` (`POST …/pause` y `…/resume`; 409 `SERIES_ENDED` y `SERIES_PAST_END`).
- Cada presupuesto de `expenses.budgets.list` gana `members`: la parte de cada miembro en lo gastado.
- Cada serie gana `firstDate`: la fecha de su primer gasto. `startDate` es el ancla y cambia con cada cuánto se repite.

## Revisión 51 (sin publicar)

Gastos, dinero entre personas (`docs/cambios/2026-12-20-gastos-dinero-entre-personas.md`; RF-GAS-08, 19 y 42).

- Nuevo `expenses.expenses.share` (`POST …/expenses/expenses/{expenseId}/share`): pasa un gasto del hogar personal a otro del mismo usuario. 409 `EXPENSE_ALREADY_SHARED` (con `data.targetHouseholdId` y `data.expenseId`), `EXPENSE_HAS_DOCUMENTS` y `EXPENSE_CONFLICT`; 422 `CATEGORY_REQUIRED` y `SHARE_TARGET_INVALID`.
- `expenses.expenses.create`: reenviar con su `id` un gasto que ya se pasó a otro hogar responde 409 `EXPENSE_ALREADY_SHARED`, con los mismos `data`; antes de existir `share`, ese caso no se daba.
- Nuevo `expenses.memberProfiles.setGuardians` (`PUT …/expenses/member-profiles/{memberId}/guardians`; 422 `DEPENDENT_HAS_ACCOUNT`, `GUARDIAN_INVALID`). Los perfiles de reparto ganan `guardianMemberIds`.
- Las partes de un gasto ganan `chargedTo`; los saldos, `guardianMemberIds` y `assumed`; los pagos, `origin` (`DECLARED`, `CLOSING`).

## Revisión 50 (sin publicar)

Borrar un hogar con 7 días para arrepentirse (`docs/cambios/2026-12-23-borrar-hogar-con-plazo.md`; RF-NUC-28 y 35).

- `core.households.remove` cierra el hogar en el acto y lo borra a los 7 días: la salida gana `dueAt`. Un hogar cerrado responde 404 en todas sus rutas y no sale en `households.list` ni en `me.get`; no hay ningún `status` nuevo.
- Nuevos `core.householdRemovals.list` (`GET /household-removals`) y `restore` (`POST /household-removals/{targetHouseholdId}/restore`; 404 si no soy `OWNER` o ya se ha borrado). Solo con sesión web.
- `core.members.update` y `core.members.remove` admiten `password`: dar el rol `OWNER`, quitárselo a otra persona o expulsarla exige sesión web y responde 403 `PASSWORD_INCORRECT` o `CONFIRMATION_REQUIRED`.
- `core.me.removalCheck` gana `pendingRemovals`; `core.adminHouseholds`, `removalDueAt`.

## Revisión 49 (sin publicar)

Correo opcional y preferencias de avisos (`docs/cambios/2026-12-20-correo-y-preferencias.md`; RF-NUC-05, 13, 49, 92 y 94).

- Nuevos `core.notificationPreferences.get` y `.set` (`GET` y `PUT /me/notification-preferences`): por hogar, silenciarlo y una fila por «Recordatorios» y módulo con sus canales `push` y `email`. `set` exige sesión web o dispositivo.
- Nuevo `core.passwordReset.request` (`POST /password-reset/request`, pública, 202): responde lo mismo exista o no la cuenta; 403 `FEATURE_DISABLED` si la instancia no envía correo.
- Nuevo `core.adminMail.test` (`POST /admin/mail/test`) y motivos `mailUntested`, `mailOk`, `mailFailing` y `mailInsecure` en `adminStatus.get`.
- `core.invites.create` admite `email` y responde `emailSent`; cada invitación trae `sentToEmail`.
- `core.meta.get` gana `features.mail`.

## Revisión 47 (sin publicar)

Cuenta, sesiones y ciclo de vida del hogar (`docs/cambios/2026-12-20-cuenta-y-ciclo-de-vida-del-hogar.md`; RF-NUC-14, 17, 26, 28, 33, 35, 141, 156 y 172).

- Nuevos `core.sessions.list` · `remove` (409 `CURRENT_SESSION`) · `removeOthers` y `core.me.securityEvents`. Solo con sesión web.
- Nuevos `core.me.removalCheck` y `core.me.remove` (403 `PASSWORD_INCORRECT`, `CONFIRMATION_REQUIRED`; 409 `SOLE_OWNER`, `LAST_ADMIN`). Solo con sesión web.
- Nuevos `core.households.setType` (409 `INVALID_TYPE_CHANGE`), `transferOwnership` y `remove` (los dos con sesión web; 422 `CONFIRM_NAME_MISMATCH`; 403 `PASSWORD_INCORRECT`, `CONFIRMATION_REQUIRED`).
- `core.members.update`: una clave de API no puede dar el rol `OWNER` (403).
- `core.apiKeys.create` admite `readOnly` y las claves lo devuelven. Toda escritura con una de ellas responde 403 `API_KEY_READ_ONLY`, nuevo error común.
- `core.invites.create` admite `claimMemberId` (409 `MEMBER_ALREADY_CLAIMED`); las invitaciones devuelven `claimMember`. `invites.preview` gana `claim`, `claimMember` y el estado `claimed`; `invites.claim`, 409 `MEMBER_ALREADY_CLAIMED` y `CLAIM_HAS_MEMBERSHIP`.

## Revisión 46 (sin publicar)

Actividad visible y búsqueda (`docs/cambios/2026-12-20-actividad-y-busqueda.md`; RF-NUC-111, 112 y 120 a 122).

- `core.search.query` (`GET /api/v1/households/{householdId}/search?q&limit`), con el permiso nuevo `core.search.use` (`LIMITED`; vale con el hogar archivado): resultados por grupo y `errors` con las fuentes que no respondieron.
- `core.activity.list`: cada entrada trae `details` (opcional), sus cambios ya traducidos y con formato. `changes` no cambia, salvo que el de un documento borrado ya no se entrega.
- `expenses.expenses.list`, `core.contacts.list` y `core.documents.list`: `q` busca cada palabra, en cualquier orden; en Gastos, también en las líneas del ticket.

## Revisión 45 (sin publicar)

Instalación (`docs/cambios/2026-12-20-instalar-sin-conocer-al-autor.md`; RF-NUC-03 y RF-NUC-04).

- `core.setup.status` gana `tokenRequired` (solo mientras `required`) y `core.setup.run`, `setupToken` y el error 403 `SETUP_TOKEN_REQUIRED`.
- Nuevo `core.setup.checkCode` (`POST /setup/code`): `{ setupToken }` → `{ valid: true }` o 403 `SETUP_TOKEN_REQUIRED`, sin crear nada; comparte el límite de intentos con `run`.
- Una escritura de la web desde una dirección distinta de `FOGARR_URL` responde 403 `WRONG_ADDRESS` (antes, `FORBIDDEN`), con la dirección correcta en `message`. `POST /setup` exige también el origen propio.
- Nuevos `core.firstSteps.get` (`GET H/first-steps`) y `core.firstSteps.close` (`POST H/first-steps/close`): `{ open, steps: [{ id, done }] }`.
- `core.households.get` gana `firstSteps`: si mi tarjeta de primeros pasos sigue abierta.

## Revisión 44 (sin publicar)

Administración de la instancia (`docs/cambios/2026-12-20-administracion-de-la-instancia.md`; RF-NUC-05, 18, 22, 67, 68, 77 y 133). Todo lo de `/admin` exige la sesión WEB de un administrador activo; a cualquier otra credencial, o sin ninguna, responde el mismo 404 que una ruta desconocida.

- Nuevos `core.adminUsers.list` · `get` · `create` (409 `EMAIL_TAKEN`) · `update` (un cambio por petición; 409 `LAST_ADMIN`, `USER_DISABLED`, `CANNOT_DISABLE_SELF`) · `createResetLink` (409 `USER_DISABLED`).
- Nuevo `core.adminConfirmation.confirm` (403 `PASSWORD_INCORRECT`). `adminUsers.create` · `update` · `createResetLink` y `adminDevices.revoke` responden 403 `CONFIRMATION_REQUIRED` (`data: { method: "password" | "signIn" }`) sin una confirmación de los últimos 10 minutos en esa sesión.
- Nuevos `core.adminDevices.list` · `revoke`, `core.adminHouseholds.list` · `update` y `core.adminSettings.get` · `set`.
- Nuevos `core.adminBackups.list` · `run` (202; 409 `BACKUP_IN_PROGRESS`, `WORKER_UNAVAILABLE`) y `core.adminStatus.get`.
- `core.adminBackups.list` dice cuántas se conservan (`keep`, las automáticas; `webKeep`, las pedidas aquí, `kind: "web"`).
- `core.me.get` gana `canCreateHouseholds`; `core.households.get`, `attachmentUsage`.
- `core.households.create` responde 403 a quien no administra si `householdCreation` es `adminOnly`; `core.attachments.upload`, 413 `QUOTA_EXCEEDED` si el fichero no cabe en la cuota del hogar.

## Revisión 43 (sin publicar)

Módulo Mascotas, segunda parte (`docs/cambios/2026-12-22-mascotas-seguros-y-suministros.md`; `docs/spec/04-mascotas.md` §5). Rutas bajo `H/pets`.

- Nuevos `insurancePolicies.*` (con `renew`), `diets.*` (409 `PET_DIET_OVERLAP`), `supplies.*` (con `requestRestock`), `supplyPurchases.*`, `serviceRecords.*` y `costs.summary`. `COST_LOCKED_*` al cambiar o borrar lo que lleva coste.
- Nuevo `pets.remove`: borrado definitivo, con `confirmName` y `deleteExpenses` (por defecto `false`: los gastos se conservan). Error: 422 `CONFIRM_NAME_MISMATCH`.
- Nuevos `pets.healthRecord` y `pets.careSheet` (imprimibles), `carePlans.copy` y `vaccinations.createMany`.
- Lo que se puede borrar lleva `documentCount` y, si arrastra gastos de varios registros (mascota y suministro), `expenseDocumentCount`.
- `supplyPurchases.create` y `serviceRecords.create` admiten el `id` del formulario: repetir el envío devuelve lo guardado; con otros datos, 409 `PET_RECORD_ALREADY_SAVED`.
- `serviceRecords.*` admite reservas (`startDate` futura) y gana `cancel` (`{ refunded? }`), `cancelledOn` y `canCancel`. Errores: 409 `PET_SERVICE_NOT_CANCELLABLE`, `PET_SERVICE_CANCELLED`.
- `core.reminders`: cada recordatorio gana `completionForm` (`{ path }` o `null`). `complete` de uno que lo lleva responde 409 `REMINDER_NEEDS_RECORD` (`data: { path }`) sin cambiar nada (RF-NUC-175). Hoy, solo las pautas de Mascotas, que son de la revisión 42.
- `core.reminders.complete` admite `doneAt`, cuándo se dio una toma (422 en los demás). Sin él, una `UNCONFIRMED` queda a su hora prevista (antes, a la de ahora).
- `pets.costs` desglosa también suministros, servicios y seguro; `upcoming.list` trae renovaciones (`INSURANCE`) y reposiciones (`RESTOCK`).

## Revisión 42 (sin publicar)

Módulo Mascotas, primera parte (`docs/cambios/2026-12-20-modulo-mascotas.md`; `docs/spec/04-mascotas.md` §5). Rutas bajo `H/pets`; un id de otro hogar responde 404; borrar devuelve `{ id, deleted: true }`.

- `pets.pets.list` gana `scope` (`CURRENT`, por defecto; `FORMER`; `ALL`) y cada mascota, especie traducida, foto, último peso, `nextCare`, `overdueCount` y `missingIdentification`.
- Nuevos `pets.create` · `get` · `update` · `setStatus` · `timeline` · `costs`, `weights.*`, `settings.get` · `update` y `entities.locate`. Errores: 409 `PET_MICROCHIP_DUPLICATED`, `PET_NOT_ACTIVE`.
- Nuevos `carePlanTemplates.list` (vacío: no hay conjunto revisado), `carePlans.*`, `vaccinations.*` y `dewormings.*`.
- Nuevos `medications.*` (con `pause`, `resume` y `finish`; 409 `PET_MEDICATION_NOT_ACTIVE`) y `medicationDoses.*`.
- Nuevos `visits.*` (con `complete` y `cancel`; 409 `PET_VISIT_ALREADY_COMPLETED`; `COST_LOCKED_*` al cambiar o borrar lo que lleva coste).
- Nuevos `careTasks.*`, `careLogs.create` · `remove`, `today.get` y `upcoming.list`.
- Las visitas y las vacunas llevan `documentCount`: los documentos del archivador que se borran con ellas (0 a quien no puede borrarlas).
- `medicationDoses.create` y `careLogs.create` son `offline: true` y de intención: responden 200 con la marca que haya; `alreadyLogged` dice si era de otra petición. Un `id` de cliente reutilizado con otra toma u ocurrencia, 409 `CONFLICT` (`data.reason = "log-id-reused"`).

## Revisión 41 (sin publicar)

Documentos de un gasto (`docs/cambios/2026-12-22-documentos-huerfanos-e-importes.md`; RF-GAS-05 CA7).

- `expenses.expenses.get` y las escrituras que devuelven UN gasto ganan `documentCount`: los documentos del archivador que se borran con él, los pueda leer o no quien mira.
- El enlace al gasto de un coste (`link` de `core.costs.*` y de los registros de los módulos) gana `documentCount` (0 si el gasto se conservaría al borrar su registro); `vehicles.vehicles.get` y `maintenance.contracts.get`, para quien puede borrarlos, `expenseDocumentCount`, la suma de los de sus registros.

## Revisión 40 (sin publicar)

Módulo Vehículos, segunda parte (`docs/cambios/2026-12-22-vehiculos-averias-multas-y-coste-total.md`; `docs/spec/05-vehiculos.md` §5). Rutas bajo `H/vehicles`.

- Nuevos `issues.*` (`create` y `addAttachment`, `offline: true`), `taxPayments.*` y `fines.*` (con `pay`), `otherCosts.*`, `papers.get`, `timeline.list`, `tco.get`, `serviceTemplates.list` y `exports.download` (CSV). Errores: 409 `TAX_YEAR_EXISTS`.
- Nuevo `vehicles.remove`: borrado definitivo, con `confirmName` y `deleteExpenses` (por defecto `false`: los gastos se conservan). Error: 422 `CONFIRM_NAME_MISMATCH`.
- `vehicles.create` admite `plans`; el vehículo gana `openIssueCount` y su ficha, `openIssues` y `canRemove`; `overview.get`, `openIssues`. Las intervenciones admiten `issueId` y ganan `issue`.
- La póliza gana `paidOn`, opcional al crear, renovar y editar (por defecto, hoy; 422 si es futura): es la fecha de su coste, que antes era `startDate`. El gasto ya no se queda sin crear si la póliza empieza después.
- Ajustes: `odometerNudgeDays` y las antelaciones y gastos por defecto de impuesto, multas y otros costes.
- Nuevo `core.costs.similar` — `GET H/costs/similar?subjectModule&subjectType&subjectId&amountCents&date`: registros propios de una entidad con ese importe y fecha a tres días o menos (RF-NUC-174).

## Revisión 39 (sin publicar)

Módulo Vehículos, primera parte (`docs/cambios/2026-12-20-modulo-vehiculos.md`; `docs/spec/05-vehiculos.md` §5). Rutas bajo `H/vehicles`; un id de otro hogar, o de otro vehículo, responde 404; borrar devuelve `{ id, deleted: true }`.

- `vehicles.vehicles.list` gana `archived` y `mine`, y cada vehículo, secciones, conductores, foto, fecha de la última lectura, `status` y `nextDue`.
- Nuevos `vehicles.create` · `get` · `update` · `archive` · `restore` y `drivers.replace`. Errores: 409 `VEHICLE_PLATE_TAKEN`, `VEHICLE_ARCHIVED`, `SECTION_DISABLED`.
- Nuevos `odometerReadings.*` (`create`, `offline: true`; `replaceOdometer`, cambio de cuentakilómetros). Errores: 422 `ODOMETER_INCONSISTENT` (`data`: `readingDate`, `odometerKm`, `relation`), 409 `READING_IS_DERIVED`.
- Nuevos `refuels.*` (`create` y `addAttachment`, `offline: true`; `create` no lleva el coste entero sino `expenseNotCreated`) y `consumption.get`. Errores: 422 `REFUEL_AMOUNTS_MISMATCH`, `ENERGY_NOT_ALLOWED`.
- Nuevos `servicePlans.*` (422 `PLAN_REQUIRES_ODOMETER`), `serviceRecords.*`, `inspections.*` e `insurancePolicies.*` (con `renew`). `COST_LOCKED_*` al editar o borrar lo que lleva coste.
- Las altas que admiten `id` de cliente responden 409 `CONFLICT` (`data.reason = "log-id-reused"`) si se reutiliza con otros datos.
- Nuevos `overview.get`, `settings.get` · `update`, `entities.locate` y `costs.get`.

## Revisión 38 (sin publicar)

Imputar un gasto ya creado a una entidad de un módulo (`docs/cambios/2026-12-20-imputar-gasto.md`; RF-NUC-174).

- Nuevos `core.costs.targets` — `GET H/costs/targets?q&limit`: entidades a las que el miembro puede imputar un gasto; `core.costs.allocate` — `POST H/costs/allocate`: `{ expenseId, subject, expectedSubject? }` → coste; `core.costs.deallocate` — `POST H/costs/deallocate`: `{ expenseId, expectedSubject? }`. Errores: 409 `COST_PROVIDER_INACTIVE`, `EXPENSE_HAS_ORIGIN`, `COST_ALLOCATION_CONFLICT`.
- Borrar el gasto borra también su coste imputado; el que registró un módulo sigue quedando `DETACHED`.
- `core.costs.list` admite `sourceModule` (opcional).
- El gasto gana `allocation` (opcional): a qué está imputado; sin permiso para verlo, solo el módulo. El filtro `originModule` incluye los imputados.
- `maintenance.reports.costs`: cada fila gana `allocatedCents` (opcional), incluido en `totalCents`.

## Revisión 37 (sin publicar)

Mantenimiento, segunda parte (`docs/cambios/2026-12-21-mantenimiento-incidencias-y-contratos.md`). Rutas bajo `H/maintenance`.

- Nuevos `issues.*`: `create` (`offline: true`, admite el `id` del cliente), `update`, `setStatus`, `resolve` (registra el trabajo y su coste) y `addComment`. Error: 409 `INVALID_ISSUE_TRANSITION`.
- Nuevos `contracts.*` (`renew` con la fecha que se vio, `end`, `reopen`) y `bills.*`. Errores: 409 `CONTRACT_ENDED`, `CONTRACT_RENEWAL_CHANGED`, `CONTRACT_WITHOUT_RENEWAL`; `COST_LOCKED_*` en los recibos.
- Nuevos `contacts.history` y `reports.costs` (`groupBy`: `asset`, `category`, `year`, `property`).
- `interventions.*` ganan `issueId` e `issueTitle`; `assets.history`, entradas `ISSUE`; `overview.get`, `openIssues` y `expiringContracts` (`null` sin permiso); `settings`, `contractLeadTimes`.

## Revisión 36 (sin publicar)

Módulo Mantenimiento, primera parte (`docs/cambios/2026-12-20-modulo-mantenimiento.md`; `docs/spec/06-mantenimiento.md` §5.1). Rutas bajo `H/maintenance`; un id de otro hogar responde 404; los importes son `null` sin `maintenance.intervention.readCosts`; borrar devuelve `{ id, deleted: true }`.

- `maintenance.properties.list` gana `includeArchived`, y cada vivienda, dirección, referencia catastral, año, superficie, notas, `rooms`, recuentos e `isEmpty`.
- Nuevos `properties.create` · `get` · `update` · `archive` · `unarchive` · `setDefault` · `remove` y `rooms.create` · `update` · `reorder` · `remove`. Errores: 409 `PROPERTY_NOT_EMPTY`, `PROPERTY_ARCHIVED`, `DEFAULT_PROPERTY_REQUIRED`, `ROOM_NAME_TAKEN`.
- Nuevos `assets.*` (alta con garantía, adjuntos y tareas desde plantilla; `retire`, `replace`, `duplicate`, `history`) y `warranties.*`. Errores: 409 `ASSET_HAS_HISTORY`, `ASSET_RETIRED`.
- Nuevos `tasks.*`: `complete` (`offline: true`, con la `occurrenceSeq` que se vio), `skip`, `reschedule`, `pause`, `resume`, `addSuppliesToList`. Errores: 409 `OCCURRENCE_ALREADY_CLOSED` (`data`: `outcome`, `interventionId`, `performedOn`, `performedByMemberId`), `TASK_NOT_ACTIVE`, `TASK_ALREADY_ACTIVE`, `LISTS_UNAVAILABLE`.
- `tasks.complete` devuelve `{ intervention, task, expenseNotCreated }`: la respuesta se guarda 30 días para repetirla y no lleva el coste entero (sí `costCents`); el coste, en `interventions.get`.
- `CalendarEntry` gana `done` (opcional): ya ocurrió; sale en la agenda y no en «Próximamente».
- Nuevos `templates.*` (403 `SYSTEM_TEMPLATE_READ_ONLY`), `interventions.*` (`list` con `totalCostCents`; `COST_LOCKED_*` al editar o borrar) y `overview.get`, `settings.get` · `set`.
- Nuevos `chores.*` («Tareas del hogar»): cada una lleva su `reminder`; se marcan con `core.reminders.complete` y `.skip`. Error: 422 `CHORE_LIMIT_REACHED`.

## Revisión 35 (sin publicar)

Agenda del hogar (RF-NUC-100 a RF-NUC-104; `docs/cambios/2026-12-20-agenda-del-hogar.md`). Exige `core.calendar.read` (desde `LIMITED`).

- Nuevo `core.calendar.list` — `GET H/calendar?from&to&modules&member&includeOverdue`: `{ items, errors, truncated }`. Recordatorios pendientes y elementos de los `providers.calendar` de los módulos activos y accesibles, fusionados y ordenados; cada elemento (`CalendarEntry`) con `id` estable, `source` (`reminder` o `module`, enumerado abierto), `moduleId`, `kind`, `title` traducido, `date`, `allDay`, `startsAt`, `endsAt`, `icon`, `memberIds`, `ref`, `path`, `overdue`, `amount` y, si es un recordatorio, `reminder`. `from` y `to` (días incluidos) son obligatorios y abarcan como mucho 366 días (si no, 422). `modules`: lista de fuentes (`core` y los módulos); `member`: «solo lo mío», SOLO lo asignado a ese miembro (lo que no tiene a nadie asignado no sale). `errors: [{ moduleId, code }]` (`TIMEOUT`, `FAILED`): proveedores que fallaron o tardaron más de 2 s. Como mucho 2000 elementos (`truncated`). De los recordatorios, solo los pendientes con `showInCalendar`: las tomas `UNCONFIRMED` no salen (las da `reminders.list?status=UNCONFIRMED`); uno por turnos lleva su `reminder.rotation` y su asignado es el del turno.

## Revisión 34 (sin publicar)

Propuestas a listas (RF-NUC-170, RF-NUC-171 y RF-LIS-36; `docs/cambios/2026-12-20-propuestas-a-listas.md`). Las crean los módulos en el servidor (`@/core/list-proposals`); los clientes solo las ven y las deciden. Permisos de Listas: `lists.list.read` para verlas y `lists.item.create` para decidirlas; sin Listas activo, la lista sale vacía y decidir responde 404.

- Nuevo `core.listProposals.list` — `GET /households/{householdId}/list-proposals?status=&sourceModule=&sourceType=&sourceId=&cursor=&limit=`: `{ items, nextCursor, targets: [{ listId, name, isDefault }], canDecide }`. Por defecto, las pendientes. `source` es `null` para quien no tiene acceso a su módulo; `item`, `null` si quien pregunta no ve el elemento creado.
- Nuevo `core.listProposals.accept` — `POST …/list-proposals/{proposalId}/accept` con `{ listId?, text?, quantity? }`: añade UN elemento con los permisos de quien confirma y devuelve `{ proposal, href }`. Errores: 409 `PROPOSAL_ALREADY_DECIDED` (`data: { status, decidedByYou }`: un reintento propio tras perder la respuesta se reconoce como éxito), 404 `LIST_NOT_FOUND` (la lista no es un destino), 422 `ITEM_LIMIT_REACHED`, 403 sin permiso; en todos, la propuesta sigue pendiente.
- Nuevo `core.listProposals.dismiss` — `POST …/list-proposals/{proposalId}/dismiss`: la descarta sin tocar ninguna lista. Error: 409 `PROPOSAL_ALREADY_DECIDED`.
- `core.sync.pull` con `scope=lists`: nuevo tipo `listProposal` (las PENDIENTES, con la forma de `listProposalSchema`); al aceptarla, descartarla o retirarla llega como `DELETE`.

## Revisión 33 (sin publicar)

Turnos y recordatorios de rutina (RF-NUC-168, RF-NUC-169; `docs/cambios/2026-12-20-turnos-y-rutinas.md`). Sin rutas nuevas; todo es aditivo.

- `Reminder` gana `rotation` (`{ id, mode, memberIds, anchorDate, currentMemberId, nextMemberId } | null`), `missedPolicy` (`KEEP`, `SKIP`, `CONFIRM`; enumerado abierto), `showInCalendar`, `overdueNotifyMinutes` y `canComplete`; `recurrence` gana `weekdays` (1 = lunes … 7 = domingo). `status` puede valer `UNCONFIRMED` (toma sin confirmar).
- `reminders.create` y `reminders.update` admiten `rotation` (`{ mode, memberIds, anchorDate? }`, solo si se repite; `null` en `update` lo quita), `missedPolicy` (`KEEP` o `SKIP`; `CONFIRM` solo lo declaran los módulos), `showInCalendar`, `overdueNotifyMinutes` (solo con `dueAt`) y `recurrence.weekdays` (solo con `unit: "WEEK"`). Errores nuevos: 422 en las combinaciones no válidas.
- `reminders.list` admite `status=UNCONFIRMED` (de la más antigua a la más reciente) e `inCalendar=true` (solo los que salen en el calendario).
- `reminders.complete` y `reminders.skip` cierran también una ocurrencia sin confirmar (sin crear otra); `reminders.snooze` sobre ella responde 409 `REMINDER_NOT_PENDING`. Completar, omitir o posponer una rutina o toma de un módulo exige escritura en él: con acceso `READ`, 403.

## Revisión 32 (sin publicar)

Agenda de contactos y archivador de documentos del hogar (RF-NUC-75, RF-NUC-76, RF-NUC-165 a RF-NUC-167; `docs/cambios/2026-12-20-contactos-y-archivador.md`). Un contacto o un documento de otro hogar, o un documento que el miembro no puede leer, responde 404.

- Nuevos `core.contacts.list` · `get` · `create` · `update` · `remove` · `usages` — `GET/POST H/contacts`, `GET/PATCH/DELETE H/contacts/{contactId}`, `GET H/contacts/{contactId}/usages`. Permisos `core.contact.read` (desde `LIMITED`), `.create` y `.update` (desde `MEMBER`) y `.delete` (`ADMIN`; un `MEMBER`, los que creó). `kinds` es un enumerado abierto (catálogo de `contact-kinds.ts`). `update` cambia solo lo enviado e incluye `archived`. `usages` da `{ totalCount, incomplete, groups[] }`.
- Nuevos `core.documents.list` · `get` · `create` · `update` · `remove` — `GET/POST H/documents`, `GET/PATCH/DELETE H/documents/{documentId}`. Permisos `core.document.*`; con entidad de origen, además, acceso al módulo y permiso del tipo. `list` devuelve entradas `{ type: "document", document }` o `{ type: "attachment", attachment, role, ref }` (adjuntos `document` e `invoice` de las entidades de los módulos). `create` y `update` reciben `attachmentIds`, nunca ficheros.
- `ModuleDescriptor.documentKinds` y `EntityDef.readPermission` (descriptor compartido, no cambia rutas).

## Revisión 31 (sin publicar)

Sincronización por revisión de hogar (RF-NUC-161; `docs/cambios/2026-12-20-sincronizacion-y-replica.md`).

- Nuevo `core.sync.pull` — `GET /households/{householdId}/sync?scope=&since=&cursor=&limit=` (`core.household.read` y el permiso de lectura del módulo del ámbito; hoy solo `scope=lists`, con `lists.list.read`): `{ revision, changes: [{ entityType, id, op, data? }], hasMore, reset, nextCursor }`. Un ámbito desconocido o inactivo, 404; un `cursor` no válido, 422 con `data.field = "cursor"`.
- Incremental (`reset: false`): `revision` es el `since` de la siguiente petición, también con `hasMore`. Lo borrado y lo que el miembro ya no ve llega como `DELETE`, sin `data`.
- Instantánea completa (`reset: true`), sin `since` o si el registro ya no lo cubre (90 días, copia restaurada): se continúa con `nextCursor`; `revision` vale como `since` al recibir la última página, y entonces sobra de la réplica lo que la instantánea no haya traído.
- `data` en el ámbito `lists`: `list`, una lista sin `itemCount`, `checkedCount`, `myPendingCount` ni `pendingAssigneeIds`; `listItem`, el elemento de siempre (`LISTS_SYNC_SCHEMAS` en `@fogarr/module-lists/domain/types`). Un cliente ignora los tipos que no conoce.

## Revisión 30 (sin publicar)

Exportación del hogar a un ZIP (RF-NUC-134; `docs/cambios/2026-12-20-exportacion-por-hogar.md`). Las tres rutas exigen `core.household.export` (`OWNER`) y valen también con el hogar archivado.

- Nuevo `core.exports.create` — `POST H/exports`: pide la exportación y responde 202 con su estado (`HouseholdExport`: `id`, `status`, `failureCode`, `requestedBy`, `canDownload`, `missingModules`, `sizeBytes`, `createdAt`, `readyAt`, `expiresAt`). Sustituye a la anterior, cuyo fichero se borra. Con otra en preparación, 409 `EXPORT_IN_PROGRESS`; más de 5 por hogar y hora, 429 con `Retry-After`. No es `offline`.
- Nuevo `core.exports.getCurrent` — `GET H/exports/current`: `{ export }`, la última pedida o `null`. `status` es un enumerado abierto: `PENDING`, `RUNNING`, `READY`, `FAILED`, `EXPIRED`.
- Nuevo `core.exports.download` — `GET H/exports/{exportId}/download`: el ZIP (`application/zip`, siempre como descarga y sin caché). Solo para quien la pidió y mientras siga siendo `OWNER`; para cualquier otra persona, caducada o sin terminar, 404.

## Revisión 29 (sin publicar)

Costes de los módulos y «gasto asociado» (RF-NUC-125 a RF-NUC-129, RF-GAS-57; `docs/cambios/2026-12-20-costes-y-gasto-asociado.md`).

- Nuevo `core.costs.list` — `GET H/costs?subjectModule&subjectType&subjectId&from&to&cursor&limit` (`core.household.read`, más el permiso `costs.readPermission` del descriptor del módulo): costes imputados a una entidad, del más reciente al más antiguo, con `summary { count, totalCents, linkableCount }` del filtro completo. Entidad que no existe, de otro hogar, de un módulo inactivo o que no se puede ver → 404.
- Nuevo `core.costs.link` — `POST H/costs/link` («Pasar a Gastos»): `{ costIds }` (1 a 100) o `{ subject }` (todos los pendientes de la entidad, 100 por petición), nunca los dos → `{ linked, failed: [{ costId, reason }], remaining }`. Repetible: no duplica gastos. 409 `COST_PROVIDER_INACTIVE` si Gastos no está activo; 409 `HOUSEHOLD_NOT_WRITABLE` si el hogar no admite gastos; 403 si el miembro no puede crearlos. No es `offline`.
- El gasto (listado y detalle) trae `origin: { moduleId, entityType, entityId, title?, subtitle?, icon?, href? } | null`: la entidad de otro módulo de la que procede; los campos opcionales, solo si quien mira puede verla. `expenses.list` ya admitía `originModule`.

## Revisión 28 (sin publicar)

Segundo factor y SSO (RF-NUC-15, RF-NUC-16; `docs/cambios/2026-12-20-segundo-factor-y-sso.md`). Todas exigen sesión web (403 con un dispositivo o una clave de API) y sus respuestas llevan `Cache-Control: private, no-store`.

- Nuevo `me.security` — `GET /me/security`: `{ hasPassword, twoFactor: { enabled, recoveryCodesLeft }, sso: { available, linked } }`.
- Nuevo `twoFactor.start` — `POST /me/two-factor` `{ password }` → 201 `{ secret, otpauthUri }`. No activa nada. 403 `PASSWORD_INCORRECT`; 409 `PASSWORD_NOT_SET` o `TWO_FACTOR_ALREADY_ENABLED`.
- Nuevo `twoFactor.confirm` — `POST /me/two-factor/confirm` `{ code }` → `{ recoveryCodes, revokedSessions }`. 403 `TWO_FACTOR_CODE_INVALID`; 409 `TWO_FACTOR_NOT_STARTED`.
- Nuevos `twoFactor.disable` — `POST /me/two-factor/disable` → `{ disabled }` y `twoFactor.regenerateRecoveryCodes` — `POST /me/two-factor/recovery-codes` → `{ recoveryCodes }`, con `{ password, code }` (`code`: de la aplicación o de recuperación). 403 `PASSWORD_INCORRECT` o `TWO_FACTOR_CODE_INVALID`; 409 `TWO_FACTOR_NOT_ENABLED`.
- Nuevo `sso.unlink` — `POST /me/sso/unlink` `{ password }` → `{ unlinked }`. 403 `PASSWORD_INCORRECT`; 409 `PASSWORD_NOT_SET` o `SSO_NOT_LINKED`.
- `meta.features.oidc` ya puede valer `true`: hay un proveedor configurado. Sin cambio de forma.

## Revisión 27 (sin publicar)

Recordatorios del núcleo (RF-NUC-80 a RF-NUC-87; `docs/cambios/2026-12-20-recordatorios.md`). `H` = `/api/v1/households/{householdId}`.

- Nuevo `core.reminders.list` — `GET H/reminders` y `.get` — `GET H/reminders/{reminderId}` (`core.calendar.read`). Sin `status`, los pendientes por vencimiento; `CLOSED` son los hechos y omitidos. Filtros `from`, `to`, `refModule`, `refType`, `refId` y `assignee`. Fechas de 1900 a 2199. En un hogar archivado la lista sale vacía y `get` responde 404; los de un módulo inactivo o sin acceso no existen (404).
- Nuevos `.create` — `POST H/reminders` (`core.reminder.create`, 201), `.update` — `PATCH H/reminders/{reminderId}` (`core.reminder.update`) y `.remove` — `DELETE H/reminders/{reminderId}` (`core.reminder.delete`, permiso NUEVO): solo los manuales; los de módulo, 409 `REMINDER_NOT_MANUAL`. Por debajo de `ADMIN`, solo los propios o asignados (403).
- Nuevo `.complete` — `POST H/reminders/{reminderId}/complete` (`core.reminder.complete`; `offline`, acepta `Idempotency-Key`): `{ completedOn? }` → `{ reminder, next }`. Uno ya hecho devuelve lo mismo, sin crear otro siguiente; omitido, 409 `REMINDER_NOT_PENDING`; borrado o cancelado, 404.
- Nuevos `.skip` y `.snooze` — `POST H/reminders/{reminderId}/skip` · `/snooze` (`core.reminder.complete`). `snooze` admite `until` como día (09:00 del hogar) o instante.
- Aviso nuevo en la bandeja y por push: `core.reminder.due`. Los recordatorios emiten ya `core.reminder.completed` y `core.reminder.skipped`, que aparecen en la actividad.

## Revisión 26 (sin publicar)

«Terminar y crear otra igual» (RF-GAS-51 CA12, decisión D9; `docs/cambios/2026-12-11-gastos-terminar-y-crear-otra.md`).

- Nuevo `expenses.recurring.recreate` — `POST E/recurring/{seriesId}/recreate` (`expenses.recurring.manage`; exige además `expenses.expense.create`): termina la serie y crea, en la misma transacción, otra con el contenido enviado (`description`, `amountCents`, `categoryId?`, `paidByMemberId?`, `notes?`, `tagIds?`, `split?`, `unit`, `every?`, `startDate?`). Responde 201 `{ ended, created }` (dos `RecurringSeries`). La serie nueva NO crea gasto al nacer: su primera ocurrencia es `startDate` (por defecto, el `nextRunDate` de la que termina) y la crea el trabajo `expenses.recurring.materialize` cuando llega (si ya ha pasado, en su siguiente pasada, con las atrasadas). `startDate` anterior al `nextRunDate` de la antigua o más de un año por delante de esa fecha o de hoy → 422 `INVALID_START_DATE`. Sin `split`, «todos» con la estrategia predeterminada del hogar (como un alta recurrente sin reparto); `ITEMIZED` → 422 `SPLIT_INVALID`. Serie ya terminada → 409 `SERIES_ENDED` (también el segundo envío de una doble pulsación). Hogar no activo → 409 `HOUSEHOLD_NOT_WRITABLE`. Emite `expenses.recurringSeries.ended` y `expenses.recurringSeries.created`. No es `offline`.

## Revisión 25 (sin publicar)

Lápida al borrar un gasto importado (RF-GAS-05 CA6, RF-GAS-53 CA2; `docs/cambios/2026-12-11-gastos-lapida-al-borrar.md`).

- Nuevo `expenses.imports.preview` — `POST E/imports/preview` (`expenses.import.run`): `{ rows: [{ date, amountCents, description }] }` (hasta 10 000) → `{ rows: [{ status }] }`, un estado por fila y en el mismo orden: `NEW`, `IMPORTED` (un gasto del hogar ya tiene su huella, o se pasó a otro hogar), `DELETED` (se importó y se borró después) o `INVALID` (la importación la rechazaría). La huella se calcula igual que en `imports.create` con esas mismas filas. No escribe nada. 409 `HOUSEHOLD_NOT_WRITABLE` si el hogar no está activo; 429 con `Retry-After` (60 vistas previas por usuario cada 10 minutos).
- `imports.create`: cada fila admite `includeDeleted?: boolean`; con él, una fila `DELETED` se vuelve a crear con la misma huella y su lápida desaparece. Sin él, se salta como hasta ahora. No afecta a las filas `IMPORTED`.
- `imports.create` responde además `reincluded`: de los `created`, cuántos se habían borrado antes. El evento `expenses.import.completed` no cambia (`{ created, skipped }`).
- Sin cambio de forma: `expenses.remove` de un gasto importado escribe su lápida, así que reimportar el mismo extracto ya no lo vuelve a crear (`skipped`).

## Revisión 24 (sin publicar)

`CUSTOM` recuerda lo tecleado (RF-GAS-17 CA4 y CA5; `docs/cambios/2026-12-11-gastos-custom-recuerda-lo-tecleado.md`). Ni rutas ni esquemas cambian de forma.

- En las partes de un gasto (`splits[]` del detalle y del listado) y de una serie recurrente, `inputValue` también viene en `CUSTOM`: los céntimos que se teclearon. Al cambiar el importe sin enviar reparto, el servidor reescala desde ese valor y lo conserva, así que puede diferir de `amountCents` y no tiene por qué sumar el importe actual; solo cambia cuando se envía un reparto nuevo. Recalcular A → B → A devuelve el reparto de origen.
- Los gastos `CUSTOM` guardados antes (y los importados de killbill) traen `inputValue: null` hasta su primer recálculo, que reescala desde las partes y las guarda como lo tecleado.
- La entrada no cambia: en `CUSTOM`, `participants[].value` ya era el importe tecleado en céntimos. Un cliente que reproduzca el recálculo para la vista previa debe usar `recalculateSplit` del dominio de esta revisión; uno anterior verá una vista previa distinta de lo que guarda el servidor, que es lo que vale.

## Revisión 23 (sin publicar)

Estado «saldando cuentas» del hogar (RF-NUC-25, RF-GAS-09; `docs/cambios/2026-12-10-hogar-saldando-cuentas.md`).

- `households.setStatus` admite `status: "SETTLING"` en la entrada (valor nuevo del enumerado). Transiciones válidas: `ACTIVE→SETTLING`, `SETTLING→ACTIVE`, `SETTLING→ARCHIVED`, además de las que ya había (`ACTIVE→ARCHIVED`, `ARCHIVED→ACTIVE`); `ARCHIVED→SETTLING` y la identidad, 409 `INVALID_TRANSITION`. Mismo permiso (`core.household.archive`, `OWNER`) y mismo evento (`core.household.statusChanged`). La salida ya admitía `SETTLING`. Con el hogar en `SETTLING`, las escrituras de gastos responden 409 `HOUSEHOLD_NOT_WRITABLE` como hasta ahora; las liquidaciones siguen admitidas.

## Revisión 22 (sin publicar)

Aviso al editar o borrar un gasto anterior a una liquidación (RF-GAS-04 CA6, RF-GAS-05 CA5; `docs/cambios/2026-12-10-gastos-editar-tras-liquidar.md`).

- El gasto (detalle: `get`, `create`, `update`, `setReceipt`) trae `affectsSettledBalance: boolean`: `true` si existe una liquidación `CONFIRMED` en la que paga o cobra quien pagó el gasto o alguien con parte en él y que es posterior al gasto (confirmada después de registrarlo, o con fecha posterior a la suya). Los clientes avisan de que editarlo o borrarlo cambiará un saldo ya liquidado; el servidor no impide nada. Solo con `expenses.settlement.read`; en el listado no viene.
- Sin cambio de esquema del evento: la actividad de `expenses.expense.updated` y `expenses.expense.deleted` anota en `changes.balanceByMember` `{ from, to }` la aportación del gasto al saldo de cada miembro que cambia (ids de miembro y céntimos; delta = `to − from`).

## Revisión 21 (sin publicar)

Liquidaciones idempotentes y con versión (RF-GAS-37 CA6, RF-GAS-38 CA5, RF-GAS-39 CA4; `docs/cambios/2026-12-10-liquidaciones-idempotentes.md`). Ninguna ruta de liquidaciones pasa a ser `offline`.

- `expenses.settlements.create` admite `id?` (cuid2 generado por el cliente). Si ya existe en el hogar una liquidación con ese `id` y el mismo contenido explícito, se devuelve la existente (201) sin escribir nada; con otro contenido, o si el `id` ya lo usa otro hogar, 409 `CONFLICT` con `data.reason = "settlement-id-reused"`. Un `id` que no es cuid2, 422 `INVALID_ID`.
- `expenses.settlements.update`, `.confirm` y `.reject` admiten `expectedUpdatedAt?` (el `updatedAt` que el cliente cargó). Si la liquidación ha cambiado desde entonces, 409 `SETTLEMENT_CONFLICT` con `data.updatedAt` y no se cambia nada. Sin el campo, igual que en la revisión 20. Si ya no está pendiente, sigue respondiendo 409 `SETTLEMENT_NOT_PENDING`.
- Editar una pendiente vuelve a avisar al receptor (`expenses.settlement.requested`, texto «Pago corregido»), un aviso por versión.

## Revisión 20 (sin publicar)

Ticket sin conexión leído en segundo plano (RF-GAS-75 CA2; `docs/cambios/2026-12-10-gastos-ocr-al-volver.md`). Ninguna ruta devuelve secretos ni la respuesta original del modelo.

- `expenses.expenses.setReceipt` admite `scanInBackground?: boolean` (opcional). Con `true`, si la instancia lee tickets, el ticket pasa a ser ese adjunto y ese adjunto no tiene ya una lectura, el servidor lo lee en un trabajo de la cola (nunca dentro de la petición) y avisa a quien hizo la foto (`expenses.receiptScan.ready`, o `expenses.receiptScan.failed` si no se pudo leer). Repetir la llamada no lanza otra lectura. Sin la marca, igual que en la revisión 19.
- El gasto (detalle: `get`, `create`, `update`, `setReceipt`) trae `pendingReceiptReview: { scanId, status, createdAt } | null`: la lectura hecha en segundo plano que aún no se ha revisado. Solo para quien hizo la foto y solo mientras ese adjunto siga siendo el ticket del gasto; en el listado no viene.
- `expenses.receipts.dismissReview` — `POST /api/v1/households/{householdId}/expenses/receipt-scans/{scanId}/dismiss` (`expenses.receipt.scan`) → `{ id }`. Descarta la revisión; repetible. 404 si la lectura no existe, es de otro hogar o no es una revisión de quien llama. Guardar el gasto con esa lectura (`receipt.scanId` en `update`) también la cierra.
- Entidad `receiptReview` en el descriptor de Gastos (`href`: `/expenses/{expenseId}/review`), destino del aviso.

## Revisión 19 (sin publicar)

Ticket de Gastos en la aplicación (RF-GAS-75 CA2; `docs/cambios/2026-12-10-app-gastos-ticket.md`).

- `expenses.expenses.setReceipt` — `PUT /api/v1/households/{householdId}/expenses/expenses/{expenseId}/receipt` (`expenses.expense.updateOwn`; el gasto de otro miembro exige `expenses.expense.update`; `offline: true`): `{ attachmentId, replacesAttachmentId: id | null }` → el gasto (detalle). Compara y sustituye: si el ticket ya es `attachmentId`, devuelve el gasto sin cambiar nada (se puede repetir, también sin `Idempotency-Key`); si el ticket actual no es `replacesAttachmentId`, 409 `RECEIPT_CONFLICT` con `data.receiptAttachmentId`. El adjunto se enlaza con rol `receipt` y el anterior se desenlaza; emite `expenses.expense.updated`. Errores: 404 (gasto inexistente o de otro hogar), 422 `RECEIPT_ATTACHMENT_INVALID` (adjunto ajeno, borrado o que no es imagen), 409 `HOUSEHOLD_NOT_WRITABLE`, 403. No devuelve secretos.

## Revisión 18 (sin publicar)

Avisos push nativos (RF-NUC-91; `docs/cambios/2026-12-10-app-notificaciones-y-push.md`). Ninguna ruta devuelve nunca el *token* push.

- `devices.setPushToken` — `PUT /api/v1/me/devices/current/push-token` (solo credencial de dispositivo; con sesión web, 403): `{ token }` con forma `ExponentPushToken[…]` o `ExpoPushToken[…]` (256 caracteres como mucho) → `{ pushEnabled: true }`. Idempotente; el mismo *token* se borra de cualquier otro dispositivo. Error: 403 `FEATURE_DISABLED` con `FOGARR_PUSH=off`; un *token* mal formado responde 400 sin repetirlo.
- `devices.clearPushToken` — `DELETE /api/v1/me/devices/current/push-token` (solo credencial de dispositivo) → `{ pushEnabled: false }`. Idempotente; funciona también con `FOGARR_PUSH=off`.
- `devices.testPush` — `POST /api/v1/me/devices/{deviceId}/test-push` (actor autenticado; solo dispositivos propios: el de otra persona, 404) → 202 `{ queued }`. Se envía en el trabajo `core.notifications.testPush`. Errores: 403 `FEATURE_DISABLED`, 409 `PUSH_NOT_ENABLED` (el dispositivo no tiene *token*), 429 (5 cada 10 minutos por usuario).
- `GET /api/v1/meta` anuncia en `features.push` el valor real de `FOGARR_PUSH` (antes, siempre `off`).

## Revisión 17 (sin publicar)

Listas: listas, elementos y colaboración del MVP (`docs/cambios/2026-12-10-listas.md`). `L` = `/api/v1/households/{householdId}/lists`. Una lista PRIVADA de otro miembro responde exactamente igual que una inexistente (404 `LIST_NOT_FOUND`) en todas las rutas, sea cual sea el rol. Las escrituras responden 409 `HOUSEHOLD_NOT_WRITABLE` si el hogar no está `ACTIVE`; las de una lista archivada, 409 `LIST_ARCHIVED`. Los campos de error van en `data.field`.

- `lists.lists.list` — `GET L/lists` (desde la revisión 1) admite `type` y `archived=true|false` y cada lista trae, además, `description`, `ownerMemberId`, `createdByMemberId`, `myPendingCount`, `pendingAssigneeIds`, `revision`, `createdAt` y `updatedAt`. Devuelve todas las listas que el miembro ve (`nextCursor: null`; `cursor` y `limit` se aceptan y se ignoran).
- `lists.lists.create` — `POST L/lists` (`lists.list.create`): `{ name, type?, description?, icon?, color?, visibility?: HOUSEHOLD|PRIVATE }` → la lista (201). Error: 422 `LIST_LIMIT_REACHED` (200 activas por hogar).
- `lists.lists.get` — `GET L/lists/{listId}` (`lists.list.read`): `{ list, items, sections: [], revision }`.
- `lists.lists.update` — `PATCH L/lists/{listId}` (`lists.list.update`): `{ name?, description?, icon?, color?, visibility? }`. A `PRIVATE`, solo quien la creó o un ADMIN/OWNER (y pasa a ser suya); a `HOUSEHOLD`, solo su propietario: si no, 403. Errores: 422 `NOTHING_TO_UPDATE`, 422 `LIST_TYPE_IMMUTABLE`.
- `lists.lists.delete` — `DELETE L/lists/{listId}` (`lists.list.delete`; MEMBER solo las suyas) → `{ deleted }`.
- `lists.lists.archive` y `.restore` — `POST L/lists/{listId}/archive|restore` (`lists.list.update`) → la lista. Idempotentes.
- `lists.lists.reorder` — `PUT L/lists/order` (`lists.list.update`, `offline: true`): `{ order: [id] }` → `{ reordered }`. Las visibles no incluidas van al final; los desconocidos se ignoran.
- `lists.lists.clearChecked` — `POST L/lists/{listId}/clear-checked` (`lists.item.delete`) → `{ cleared, revision }`.
- `lists.lists.reset` — `POST L/lists/{listId}/reset` (`lists.item.check`) → `{ reset, revision }`.
- `lists.items.create` — `POST L/lists/{listId}/items` (`lists.item.create`, `offline: true`): `{ id?, name, quantity?, unit?, note?, aisleKey?, assignedToMemberId? }` → `{ item, revision }` (201). `quantity` es texto decimal (`"1.5"`). Un `id` de cliente (cuid2) ya usado por la misma alta devuelve el elemento; usado por otra cosa, 409 `ID_CONFLICT`. Sin `aisleKey`, el pasillo se autoasigna en las listas de la compra. Errores: 422 `INVALID_AISLE`, `FIELD_NOT_ALLOWED_FOR_TYPE`, `ASSIGNEE_NOT_ALLOWED`, `ITEM_LIMIT_REACHED`, `INVALID_ID`.
- `lists.items.update` — `PATCH L/lists/{listId}/items/{itemId}` (`lists.item.update`, `offline: true`): campo a campo; `null` borra el campo → `{ item, revision }`. 404 `ITEM_NOT_FOUND` si ya no existe.
- `lists.items.delete` — `DELETE L/lists/{listId}/items/{itemId}` (`lists.item.delete`, `offline: true`) → `{ deleted, revision }`.
- `lists.items.check` y `.uncheck` — `POST L/lists/{listId}/items/{itemId}/check|uncheck` (`lists.item.check`, `offline: true`) → `{ changed, isChecked, revision }`. Repetirlo devuelve `changed: false`.
- `lists.items.reorder` — `PUT L/lists/{listId}/items/order` (`lists.item.update`, `offline: true`) → `{ reordered, revision }`.
- `lists.aisles.list` — `GET L/aisles` (`lists.list.read`): `{ items: [{ key, label, emoji, sortOrder, isSystem, isHidden }], nextCursor: null }`; hoy, los 9 pasillos de sistema (`label: null`: el texto sale de `lists.aisle.<key>`).
- Eventos nuevos en la actividad (solo de listas del hogar; de una privada no se anota nada): `lists.list.updated` (con `changes`), `.archived`, `.restored` y `.checkedCleared`.
- `core.entities.resolve` resuelve `list` y `listItem` de `lists` aplicando la visibilidad.

## Revisión 16 (sin publicar)

Gastos: importación y exportación CSV y analítica (`docs/cambios/2026-12-10-gastos-csv-y-analitica.md`). `E` = `/api/v1/households/{householdId}/expenses`. Ninguna de las rutas nuevas es `offline: true`.

- `expenses.imports.create` — `POST E/imports` (`expenses.import.run`): `{ rows: [{ date, amountCents, description, categoryId? }], defaultCategoryId? }` → `{ created, skipped }`. Todo o nada; 2000 filas como mucho. Errores: 422 `IMPORT_EMPTY`, `IMPORT_TOO_MANY_ROWS`, `IMPORT_ROW_INVALID` (`data: { row, reason }`, con `reason` `INVALID_DATE`, `INVALID_AMOUNT` o `INVALID_DESCRIPTION`), `INVALID_CATEGORY`; 409 `HOUSEHOLD_NOT_WRITABLE`; 429 con `Retry-After`.
- `expenses.exports.csv` — `GET E/export.csv?from&to&includeSettlements&bom` (declara `expenses.expense.read`; el servicio exige `expenses.export.run`, también en un hogar archivado): fichero `text/csv;charset=utf-8` con `Content-Disposition: attachment`. Errores: 422 `INVALID_DATE`, 422 `EXPORT_TOO_LARGE` (más de 50 000 gastos en el rango).
- `expenses.analytics.summary` — `GET E/analytics/summary?from&to&memberId` (`expenses.analytics.read`; `from` y `to` son meses `YYYY-MM`, 24 como mucho; por defecto los 6 últimos y el miembro que consulta): `{ currency, from, to, currentMonth, memberId, months: [{ month, totalCents, shareCents, count }], categories: [{ categoryId, totalCents, shareCents, count }], totalCents, shareCents, count, monthlyAverageCents, month: { month, totalCents, shareCents, count, topCategoryId, previousTotalCents }, balance: [{ month, balanceCents }], topExpenses }`. `balance` va vacío en el hogar personal. Errores: 422 `INVALID_MONTH`, 404 (miembro de otro hogar).
- `expenses.analytics.topProducts` — `GET E/analytics/top-products?months=3` (`expenses.analytics.read`; de 1 a 12): `{ items: [{ description, totalCents, quantity, averagePriceCents, count }], nextCursor: null, currency, from, to }`; `quantity` es texto decimal.
- `expenses.expenses.list` admite `originModule` (con él no se devuelven liquidaciones).
- Evento nuevo en la actividad: `expenses.import.completed`.
- El widget `expenses.monthSummary` del descriptor pasa a exigir `expenses.analytics.read`.

## Revisión 15 (sin publicar)

Gastos: presupuestos y gastos recurrentes (`docs/cambios/2026-12-10-gastos-presupuestos-y-recurrentes.md`). `E` = `/api/v1/households/{householdId}/expenses`. Ninguna de las rutas nuevas es `offline: true`. Las escrituras responden 409 `HOUSEHOLD_NOT_WRITABLE` si el hogar no está `ACTIVE` y 403 `NOT_AVAILABLE_IN_EPHEMERAL` en un hogar `EPHEMERAL`.

- `expenses.budgets.list` — `GET E/budgets?month=YYYY-MM` (`expenses.budget.read`; sin `month`, el mes en curso en la zona del hogar): `{ items, nextCursor: null, month, currentMonth, unbudgeted }`. Cada elemento: `{ budget: { id, categoryId, amountCents, validFrom, validTo, createdByMemberId, createdAt, updatedAt }, spentCents, percentage, status }`; `status` es `OK`, `WARNING` (del 80 % al 100 %) u `OVER` (enumerado abierto). `unbudgeted`: `[{ categoryId, spentCents }]`, el resto de categorías. Un mes mal escrito: 422 `INVALID_MONTH`.
- `expenses.budgets.set` — `PUT E/budgets/{categoryId}` (`expenses.budget.manage`): `{ amountCents, fromMonth? }` → el presupuesto vigente desde ese mes. Errores: 404 (categoría que el hogar no ve), 422 `INVALID_AMOUNT`, 422 `INVALID_MONTH` (mal escrito o anterior al mes en curso).
- `expenses.budgets.remove` — `DELETE E/budgets/{categoryId}` (`expenses.budget.manage`): cierra la regla desde el mes en curso → `{ id }` (el de la categoría). Sin presupuesto vigente ni futuro: 404.
- `expenses.recurring.list` y `.get` — `GET E/recurring` y `GET E/recurring/{seriesId}` (`expenses.recurring.read`): la serie, `{ id, description, amountCents, currency, categoryId, paidByMemberId, splitStrategy, allParticipants, splits: [{ memberId, amountCents, inputValue }], notes, tagIds, unit, every, anchorDay, startDate, endDate, nextRunDate, status, failureCode, failedAt, createdByMemberId, createdAt, updatedAt }`. `unit` es `WEEK`, `MONTH` o `YEAR`; `status`, `ACTIVE`, `PAUSED` o `ENDED`; `failureCode`, `PAYER_LEFT`, `PARTICIPANT_LEFT`, `NO_PARTICIPANTS` o `SPLIT_INVALID` (enumerados abiertos).
- `expenses.recurring.end` — `POST E/recurring/{seriesId}/end` (`expenses.recurring.manage`): la deja `ENDED` y la devuelve; repetirlo no falla.
- `expenses.expenses.create` admite `recurrence: { unit, every? }` (exige además `expenses.recurring.manage`): crea la serie con el gasto como primera ocurrencia. Sin `split`, la serie reparte cada ocurrencia entre los participantes por defecto vigentes ese día. `expenses.expenses.update` admite `recurrence`: `null` termina la serie del gasto; una regla lo convierte en la primera ocurrencia de una serie nueva (409 `ALREADY_RECURRING` si su serie sigue viva con otra regla). Error nuevo: 422 `INVALID_RECURRENCE`.
- Cada gasto trae `seriesId` y `occurrenceDate`; el detalle, además, `recurrence: { seriesId, unit, every, status, nextRunDate }` (o `null`) para quien tiene `expenses.recurring.read`.
- `expenses.categories.remove`: error nuevo 409 `BUDGET_CONFLICT` (la categoría de destino tiene un presupuesto que comparte meses con uno de la borrada).
- `core.entities.resolve` resuelve las entidades `recurringSeries` y `budget` de `expenses`.

## Revisión 14 (sin publicar)

Gastos: ticket, OCR y reparto por líneas (`docs/cambios/2026-12-10-gastos-ticket-ocr.md`). `E` = `/api/v1/households/{householdId}/expenses`.

- `expenses.expenses.receiptLines` — `GET E/expenses/{expenseId}/receipt-lines` (`expenses.expense.read`): `{ items }`, las líneas del ticket por posición, en céntimos, con `quantity` (texto decimal) y `assigneeMemberIds`. Sin desglose: lista vacía.
- `expenses.receipts.scan` — `POST E/receipt-scans` (`expenses.receipt.scan`; 201; `offline: true`, acepta `Idempotency-Key`): `{ id?, attachmentId }` → la lectura, **también si falla** (`status`: `OK`, `PARTIAL`, `EMPTY` o `FAILED`, con `failureCode`: `TIMEOUT`, `INVALID_RESPONSE` o `PROVIDER_ERROR`). Trae `store`, `date`, `totalCents`, `linesTotalCents`, `mismatchCents`, `suggestedCategoryId` y `lines`. Un `id` repetido devuelve la lectura existente sin llamar otra vez al proveedor. Errores: 404 (adjunto ajeno), 422 `ATTACHMENT_NOT_IMAGE`, 409 `OCR_NOT_CONFIGURED`, 409 `SCAN_CANCELLED`, 429 con `Retry-After`, `data.retryAfterSeconds` y `data.scope` (`user` o `household`).
- `expenses.receipts.getScan` — `GET E/receipt-scans/{scanId}` (`expenses.receipt.scan`): quien la hizo o un administrador; si no, 404.
- `expenses.receipts.ocrStatus` — `GET E/ocr-status` (`expenses.expense.read`): `{ enabled, providers }`, sin secretos.
- `expenses.expenses.create` y `.update` admiten `receipt: { attachmentId?, scanId?, lines? }` y `split.strategy: "ITEMIZED"`. En `update`, `lines: []` vacía el desglose y `attachmentId: null` quita la imagen. Errores 422 nuevos: `RECEIPT_LINES_INVALID`, `RECEIPT_ASSIGNEE_INVALID`, `RECEIPT_ATTACHMENT_INVALID`, `RECEIPT_SCAN_INVALID`, `SPLIT_NEGATIVE`. `ITEMIZED` sin líneas responde 422 `SPLIT_INVALID`.
- Cada gasto trae `receiptAttachmentId` y `receiptLineCount`; el detalle, además, `receiptLines` y, solo para administradores, `receiptScan: { provider, model }`.
- `expenses.expenses.list` admite `hasReceipt=true`.
- Todo 429 de la API cuyo error lleva `data.retryAfterSeconds` responde ahora con la cabecera `Retry-After`.

## Revisión 13 (sin publicar)

Gastos: liquidaciones (`docs/cambios/2026-12-10-gastos-liquidaciones.md`). `E` = `/api/v1/households/{householdId}/expenses`. Ninguna de las rutas nuevas es `offline: true`. Las escrituras responden 409 `HOUSEHOLD_NOT_WRITABLE` solo con el hogar `ARCHIVED`: con el hogar «cerrado para liquidar» se puede seguir saldando.

- `expenses.settlements.list` — `GET E/settlements` (`expenses.settlement.read`): `cursor`, `limit` y `status` (lista, OR) → `{ items, nextCursor }`, por fecha descendente. Cada liquidación: `{ id, fromMemberId, toMemberId, amountCents, currency, date, method, status, note, rejectionReason, createdByMemberId, resolvedByMemberId, resolvedAt, createdAt, updatedAt, can: { update, cancel, confirm, reject, void } }`. `status` es `PENDING`, `CONFIRMED`, `REJECTED`, `CANCELLED` o `VOIDED`; `method`, `CASH`, `BIZUM`, `TRANSFER` u `OTHER` (enumerados abiertos).
- `expenses.settlements.create` — `POST E/settlements` (`expenses.settlement.create`; 201): `{ fromMemberId?, toMemberId, amountCents, date?, method?, note? }`. `fromMemberId` es por defecto quien llama; un pago entre terceros exige `expenses.settlement.manage` (403). Nace `CONFIRMED` si lo registra el receptor, o un gestor que no es el deudor cuando el receptor no tiene cuenta o ya no es miembro; si no, `PENDING`. Errores 422: `INVALID_AMOUNT`, `INVALID_DATE`, `INVALID_METHOD`, `INVALID_NOTE`, `SETTLEMENT_SELF`, `SETTLEMENT_MEMBER_INVALID`.
- `expenses.settlements.get` — `GET E/settlements/{settlementId}` (`expenses.settlement.read`).
- `expenses.settlements.update` — `PATCH E/settlements/{settlementId}` (`expenses.settlement.create`; el deudor, quien la registró o `manage`; si no, 403): `{ amountCents?, date?, method?, note? }`. Resuelta: 409 `SETTLEMENT_NOT_PENDING`.
- `expenses.settlements.confirm` y `.reject` — `POST E/settlements/{settlementId}/confirm` y `/reject` (`expenses.settlement.confirm`; el receptor, o `manage` si el receptor no puede actuar; si no, 403). `reject` admite `{ reason? }` (422 `INVALID_REASON`). Resuelta: 409 `SETTLEMENT_NOT_PENDING`.
- `expenses.settlements.cancel` — `POST E/settlements/{settlementId}/cancel` (`expenses.settlement.create`; los mismos que `update`). Resuelta: 409 `SETTLEMENT_NOT_PENDING`.
- `expenses.settlements.void` — `POST E/settlements/{settlementId}/void` (`expenses.settlement.confirm`; el receptor o `manage`). Si no está confirmada: 409 `SETTLEMENT_NOT_CONFIRMED`.
- `expenses.expenses.update` admite `expectedUpdatedAt` (opcional): si el gasto cambió desde entonces, 409 `EXPENSE_CONFLICT`.
- `expenses.expenses.list` admite `include=settlements` y devuelve entonces `settlements`: los pagos `PENDING` y `CONFIRMED` del tramo de fechas de la página (vacío con filtro de texto, categoría o etiqueta; `paidByMemberId` filtra por deudor).
- `expenses.balances.get`: `pendingOutCents`, `pendingInCents` y `projectedCents` reflejan ya los pagos pendientes, y `plan` y `myDebts` se calculan sobre el saldo proyectado.
- `expenses.settings.get` y `.set`: campo nuevo `settlementMethods` (los métodos activos en el hogar; al menos uno).
- `core.entities.resolve` resuelve la entidad `settlement` de `expenses`.

## Revisión 12 (sin publicar)

Gastos: alta, reparto, saldos, categorías, etiquetas y ajustes (`docs/cambios/2026-12-09-gastos-base.md`). `E` = `/api/v1/households/{householdId}/expenses`. Los errores propios del módulo llevan su `code` y su texto traducido (`expenses.errors.<CODE>`); un cuerpo con forma inválida sigue respondiendo 400, como en el resto del contrato. Toda escritura responde 409 `HOUSEHOLD_NOT_WRITABLE` si el hogar no está `ACTIVE`.

- `expenses.expenses.list` — `GET E/expenses` (`expenses.expense.read`; existía desde la revisión 1 como ejemplo): admite ahora `cursor`, `limit`, `q`, `categoryIds`, `tagIds`, `paidByMemberId`, `from` y `to`, y devuelve además `summary: { count, totalCents }` de todo lo que cumple el filtro. Cada gasto trae ya sus partes (`splits`), su `splitStrategy` y sus etiquetas.
- `expenses.expenses.create` — `POST E/expenses` (`expenses.expense.create`; 201; `offline: true`, acepta `Idempotency-Key`): `{ id?, description, amountCents, date?, categoryId?, paidByMemberId?, notes?, tagIds?, split? }`. `split` es `{ strategy: "EQUAL" | "CUSTOM" | "PERCENT" | "SHARES" | "EXCLUSIVE", participants: [{ memberId, value? }] }`; sin él se aplica el reparto predeterminado del hogar. Un `id` de cliente repetido devuelve el gasto existente si el contenido coincide y 409 `CONFLICT` (`data.reason = "expense-id-reused"`) si no. Errores 422: `INVALID_DESCRIPTION`, `INVALID_AMOUNT`, `INVALID_CATEGORY`, `INVALID_DATE`, `INVALID_PAYER`, `INVALID_TAG` y los del reparto (`SPLIT_*`).
- `expenses.expenses.get` — `GET E/expenses/{expenseId}` (`expenses.expense.read`).
- `expenses.expenses.update` — `PATCH E/expenses/{expenseId}` (`expenses.expense.updateOwn`; el gasto de otro miembro exige `expenses.expense.update`): los campos del alta, todos opcionales. Si cambia el importe y no se envía `split`, las partes se recalculan con la estrategia guardada.
- `expenses.expenses.remove` — `DELETE E/expenses/{expenseId}` (`expenses.expense.deleteOwn`; el de otro miembro exige `expenses.expense.delete`): `{ id }`.
- `expenses.balances.get` — `GET E/balances` (`expenses.balance.read`): `{ currency, members: [{ memberId, displayName, status, hasAccount, balanceCents, pendingOutCents, pendingInCents, projectedCents }], plan: [{ fromMemberId, toMemberId, amountCents }], myDebts }`. Sin liquidaciones todavía, los pendientes valen 0 y `projectedCents` es igual a `balanceCents`.
- `expenses.categories.list` — `GET E/categories` (`expenses.category.read`): `{ items, nextCursor: null }` con el conjunto efectivo; cada categoría lleva `system`, `editable`, `key`, `name` (el de las de sistema, ya traducido), `emoji`, `icon`, `color` y `sortOrder`.
- `expenses.categories.create` (`POST E/categories`, 201), `.update` (`PATCH E/categories/{categoryId}`), `.reorder` (`PUT E/categories/order`), `.duplicate` (`POST E/categories/{categoryId}/duplicate`, 201) y `.remove` (`DELETE E/categories/{categoryId}` con `{ reassignTo }` en el cuerpo → `{ id }`), todas con `expenses.category.manage`. Errores: `RESERVED_KEY` (422), `DUPLICATE_KEY` (409), `SYSTEM_CATEGORY` (403), `REASSIGN_REQUIRED`, `REASSIGN_SELF` y `TARGET_NOT_FOUND` (422), `INVALID_ORDER` (422).
- `expenses.tags.list` — `GET E/tags` (`expenses.tag.read`); `.create` (`POST E/tags`, 201), `.update` (`PATCH E/tags/{tagId}`) y `.remove` (`DELETE E/tags/{tagId}` → `{ id }`), con `expenses.tag.manage`. Nombre repetido sin distinguir mayúsculas: 409 `DUPLICATE_TAG`.
- `expenses.memberProfiles.list` — `GET E/member-profiles` y `.get` — `GET E/member-profiles/{memberId}` (`expenses.expense.read`); `.set` — `PUT E/member-profiles/{memberId}` (`expenses.settings.manage`): `{ includeInSplit?, defaultShares? }`.
- `expenses.settings.get` — `GET E/settings` (`expenses.expense.read`) y `.set` — `PUT E/settings` (`expenses.settings.manage`): `{ defaultSplitStrategy: "EQUAL" | "SHARES" }`.
- `core.entities.resolve` resuelve ya las entidades `expense` y `category` (solo las personalizadas) de `expenses`.

## Revisión 11 (sin publicar)

Claves de API personales y resolución de entidades (`docs/cambios/2026-12-09-claves-de-api.md`). `H` = `/api/v1/households/{householdId}`:

- **`Authorization: Bearer fgr_…`** autentica ya en todo `/api/v1` (antes, 401): la petición actúa como el usuario de la clave, con sus permisos, sin cookie ni `Origin`. Una clave mal formada, desconocida, revocada, caducada o de una cuenta desactivada responde siempre el mismo 401 `UNAUTHORIZED` y cuenta para el límite de `Bearer` fallidos por IP (429 `RATE_LIMITED`). Una clave limitada a un hogar recibe 404 `NOT_FOUND` en cualquier otro hogar, solo ve el suyo en `core.me.get` y en `core.households.list`, y recibe 403 `FORBIDDEN` en el resto de rutas sin hogar. Con cualquier clave responden 403: `core.apiKeys.*`, `core.me.changePassword`, `core.devices.createPairing`, `core.devices.list`, `core.devices.remove`, `core.devices.removeCurrent` y `core.invites.claim`.
- `core.apiKeys.list` — `GET /api/v1/me/api-keys` (sesión web): `{ items, nextCursor: null }` con mis claves sin revocar, la más reciente primero. Cada clave: `{ id, name, prefix, household: { id, name } | null, createdAt, lastUsedAt: string | null, expiresAt, expired }`. Nunca la clave ni su hash.
- `core.apiKeys.create` — `POST /api/v1/me/api-keys` (sesión web; exige el origen propio; 201): `{ name, expiresInDays?: 30 | 90 | 365, householdId? }` (90 días por defecto; sin `householdId`, todos mis hogares) → lo mismo que en la lista más `key`, la clave en claro, **solo en esta respuesta**. Errores propios: `API_KEY_LIMIT` (409; 25 claves vivas). Un `householdId` del que no soy miembro activo: 404. Más de 10 creaciones por usuario en 10 minutos: 429.
- `core.apiKeys.remove` — `DELETE /api/v1/me/api-keys/{keyId}` (sesión web): `{ id, revoked: true }`. La clave de otra persona responde 404, igual que una que no existe. Repetirlo es inocuo.
- Las respuestas de `/api/v1/me/api-keys` llevan `Cache-Control: private, no-store`.
- `core.entities.resolve` — `POST H/entities/resolve` (`core.household.read`) con `{ refs: [{ moduleId, entityType, entityId }] }` (de 1 a 100): `{ items: [{ ref, title, subtitle?, icon, href }], nextCursor: null }`, una entrada por cada entidad que existe y que el miembro puede ver, en el orden pedido y sin repetidas. `href` es la ruta completa (`/h/{householdId}/…`). Lo que no existe, es de otro hogar, de un módulo inactivo o sin acceso, o de un tipo desconocido se omite sin error.
- `core.me.changePassword` devuelve además `revokedApiKeys` (opcional): cambiar la contraseña revoca todas las claves de API de la cuenta. `core.passwordReset.complete` también las revoca (su respuesta no cambia).

## Revisión 10 (sin publicar)

Idempotencia de los procedimientos `offline: true` (`docs/cambios/2026-12-09-idempotencia-y-sincronizacion.md`). No hay rutas nuevas:

- Todo procedimiento `offline: true` acepta la cabecera `Idempotency-Key` (texto imprimible sin espacios, de 1 a 128 caracteres; mal formada, 422 `VALIDATION_ERROR`). `openapi.json` la declara en esas operaciones, que llevan además la marca `x-fogarr-offline: true`. Hoy solo lo es `core.attachments.upload`; en cualquier otro procedimiento la cabecera se ignora.
- Reenviar la misma petición con la misma clave devuelve la respuesta guardada (mismo estado y mismo cuerpo, durante 30 días) con la cabecera de respuesta nueva `Idempotent-Replayed: true`, sin repetir el efecto. Las peticiones simultáneas con la misma clave ejecutan una sola vez y reciben todas esa respuesta.
- Un error (4xx o 5xx) no se guarda: el reintento con la misma clave vuelve a ejecutar.
- La misma clave usada por otro usuario del hogar, o con otra entrada (otro fichero, otros campos), responde 409 `CONFLICT` con `data.reason = "idempotency-key-reused"`. **Cambia** respecto a la revisión 6 (sin publicar), donde `core.attachments.upload` devolvía el primer adjunto aunque el reintento trajera otro fichero.
- Si la petición anterior con esa clave sigue en curso pasados 10 segundos: 409 `CONFLICT` con `data.reason = "idempotency-in-progress"` y `data.retryAfterSeconds`. Es transitorio: se reintenta.
- La clave vale dentro de un hogar y de un procedimiento: la misma en otro hogar o en otra ruta es otra operación.

## Revisión 9 (sin publicar)

Notificaciones, canal `IN_APP` (`docs/cambios/2026-12-09-notificaciones-en-la-web.md`). `H` = `/api/v1/households/{householdId}`. Las cuatro rutas exigen `core.notification.read` (todos los roles; vale con el hogar archivado) y tratan SOLO las notificaciones del miembro que llama:

- `core.notifications.list` — `GET H/notifications?cursor&limit&unread`: `{ items, nextCursor }`, de la más reciente a la más antigua. Cada notificación: `{ id, type, module, title, body, path: string | null, ref: { moduleId, entityType, entityId } | null, readAt: string | null, createdAt }`. `title` y `body` llegan traducidos al idioma de la petición; `path` es la ruta de destino (`/h/{householdId}/…`). `unread=true` deja solo las no leídas. No se enseñan las de un módulo inactivo o al que el miembro no tiene acceso.
- `core.notifications.unreadCount` — `GET H/notifications/unread-count`: `{ count }`.
- `core.notifications.get` — `GET H/notifications/{notificationId}`: una notificación; 404 si no existe o es de otra persona (la misma respuesta).
- `core.notifications.markRead` — `POST H/notifications/read` con `{ ids? }` (de 1 a 100; sin `ids`, todas): `{ marked, unreadCount }`. Si algún identificador no es del miembro, 404 y no se marca ninguna. Repetirlo es inocuo.
- `core.households.list` devuelve además `hasUnreadNotifications` (`boolean`, opcional) en cada hogar. `core.households.create` no lo trae.
- Permiso nuevo en `households.get.permissions`: `core.notification.read`.
- No hay rutas para crear, editar o borrar notificaciones. No se publican `notificationPreferences.*` ni nada de push.

## Revisión 8 (sin publicar)

Eventos y actividad (`docs/cambios/2026-12-09-eventos-y-actividad.md`). `H` = `/api/v1/households/{householdId}`:

- `core.activity.list` — `GET H/activity?cursor&limit&module&member&refModule&refType&refId` (`core.activity.read`): `{ items, nextCursor }`, de la entrada más reciente a la más antigua. Cada entrada: `{ id, event, module, actorKind, actor: { memberId, displayName } | null, summary, ref: { moduleId, entityType, entityId } | null, changes: { campo: { from, to } } | null, createdAt }`. `summary` llega traducido al idioma de la petición; `actorKind` es un enumerado abierto (`user`, `guest`, `api`, `system`); `module` y `refModule` filtran por `core` o un identificador de módulo (otro valor, 400). No se enseñan las entradas de un módulo al que el miembro no tiene acceso.
- No hay, ni habrá en `/api/v1`, rutas para crear, editar o borrar entradas de actividad.

## Revisión 7 (sin publicar)

Dispositivos y emparejamiento (`docs/cambios/2026-12-09-dispositivos-y-emparejamiento.md`):

- `core.devices.createPairing` — `POST /api/v1/devices/pairings` (sesión web; exige el origen propio; 201): sin entrada crea el código del QR (8 caracteres); con `{ codeChallenge, codeChallengeMethod?: "S256", deviceName, platform }` (los tres juntos o ninguno), el del flujo PKCE de `/pair`. Devuelve `{ code, expiresAt, serverUrl }`. Errores propios: `FEATURE_DISABLED` (403). Una credencial de dispositivo recibe 403.
- `core.devices.token` — `POST /api/v1/devices/token` (pública, con límite por IP): `{ grant: "pairing_code", code, codeVerifier?, device?: { name?, platform?, appVersion?, appBuild?, osVersion?, apiRevision?, locale? } }` o `{ grant: "refresh_token", refreshToken }` → `{ deviceId, accessToken, accessTokenExpiresAt, refreshToken, user: { id, name, email, locale } }`. Errores propios: `PAIRING_CODE_INVALID` (403; el mismo para cualquier código que no sirva) y `FEATURE_DISABLED` (403; solo el canje). La renovación responde 401 `UNAUTHORIZED` (token desconocido) o 401 `DEVICE_REVOKED`.
- `core.devices.list` — `GET /api/v1/me/devices` (actor autenticado): `{ items: [{ id, name, platform, appVersion, lastSeenAt, createdAt, pushEnabled, current }], nextCursor: null }`. `platform` es un enumerado abierto.
- `core.devices.remove` — `DELETE /api/v1/me/devices/{deviceId}` (actor autenticado): `{ id, revoked: true }`; 404 si no es del usuario.
- `core.devices.removeCurrent` — `DELETE /api/v1/me/devices/current` (credencial de dispositivo; con sesión web, 403): `{ id, revoked: true }`.
- `core.me.changePassword` admite `revokeDevices` (`boolean`, opcional; omitido equivale a `true`) y devuelve además `revokedDevices` (opcional).
- `core.meta.get` devuelve `features.devicePairing` (`boolean`, opcional).
- `Authorization: Bearer fgd_a_…` autentica ya como el usuario del dispositivo. Un Bearer que no vale responde 401 `UNAUTHORIZED`; el de un dispositivo revocado, 401 `DEVICE_REVOKED`; tras 20 fallos por IP en 5 minutos, 429 `RATE_LIMITED`.
- No se publican todavía `devices.setPushToken`, `devices.clearPushToken` ni `devices.testPush`.

## Revisión 6 (sin publicar)

Adjuntos (`docs/cambios/2026-12-09-adjuntos.md`). `H` = `/api/v1/households/{householdId}`:

- `core.attachments.upload` — `POST H/attachments` (`core.attachment.upload`; 201): `multipart/form-data` con `file` y `title?`. Acepta JPEG, PNG, WebP y PDF según su CONTENIDO; las imágenes se devuelven ya como `image/webp`. Admite la cabecera `Idempotency-Key` (repetir la subida devuelve el mismo adjunto). Devuelve `{ id, mimeType, sizeBytes, width, height, hasThumb, originalName, title, uploadedByMemberId, createdAt }`. Errores propios: `PAYLOAD_TOO_LARGE` (413), `UNSUPPORTED_FILE_TYPE` (422); además `RATE_LIMITED` (429: 30 por minuto y usuario; 50 al día por hogar para los `GUEST`).
- `core.attachments.list` — `GET H/attachments?refModule&refType&refId&role` (`core.household.read` en la guarda; el servicio exige acceso al módulo de la entidad, 404 si no): `{ items, nextCursor: null }`.
- `core.attachments.content` — `GET H/attachments/{attachmentId}/content?variant=original|thumb` (`core.household.read` en la guarda; el servicio exige poder ver el adjunto, 404 si no): el binario, con `Content-Type` `image/webp` o `application/pdf`, `Content-Disposition` (`inline` las imágenes, `attachment` los PDF), `X-Content-Type-Options: nosniff` y `Cache-Control: private, max-age=31536000, immutable`. Solo con sesión: no hay direcciones públicas ni firmadas.
- `core.attachments.remove` — `DELETE H/attachments/{attachmentId}` (`core.attachment.delete`: quien lo subió, o `ADMIN` o superior): `{ id, removed: true }`. Borrado lógico; deja de servirse al momento.
- `core.me.update` admite `imageAttachmentId` (`string | null`): un adjunto de imagen subido por el propio usuario a su hogar PERSONAL pasa a ser su avatar; `null` lo quita. No se puede mandar junto con un emoji en `image`.
- `core.me.get` y `core.me.update` devuelven `imageAttachment` (`{ householdId, attachmentId } | null`, opcional).
- No se publican `attachments.link` ni `attachments.unlink`: enlazan los servicios de los módulos.

## Revisión 5 (sin publicar)

Cuenta: perfil y contraseña (`docs/cambios/2026-12-09-cuenta-y-contrasena.md`):

- `core.me.update` — `PATCH /api/v1/me` (actor autenticado): `{ name?, image?, locale?, applyNameToHouseholds? }` → el perfil, como `me.get`. `image` es un único emoji o `null`; `locale`, `es` | `gl` | `en`. Cualquier otro campo se descarta: el correo, la administración de la instancia y la desactivación no se cambian por aquí.
- `core.me.changePassword` — `POST /api/v1/me/password` (sesión web, con límite por usuario): `{ currentPassword, newPassword }` → `{ revokedSessions }`; cierra las demás sesiones del usuario. Errores propios: `PASSWORD_INCORRECT` (403).
- `core.passwordReset.complete` — `POST /api/v1/password-reset` (pública, con límite por IP): `{ token, password }` → `{ reset: true }`; cierra todas las sesiones de la cuenta y no abre ninguna. Errores propios: `RESET_LINK_INVALID` (403), el mismo para cualquier enlace que no sirva. El enlace no se pide por la API: lo genera `fogarr user reset-password <correo>`.
- `changePassword` y `passwordReset.complete` solo las usa la web y exigen el origen propio (`Origin` o `Sec-Fetch-Site: same-origin`).

## Revisión 4 (sin publicar)

Invitaciones y registro (`docs/cambios/2026-12-09-invitaciones-y-registro.md`). `H` = `/api/v1/households/{householdId}`:

- `core.invites.list` — `GET H/invites` (`core.household.read` en la guarda; el servicio exige el rol que da `core.member.invite`, también con el hogar archivado): nunca devuelve el token.
- `core.invites.create` — `POST H/invites` (`core.member.invite`): `{ role?, expiresAt, maxUses? }`; devuelve el token una sola vez. Errores propios: `POLICY_NOT_ALLOWED` (409, hogar personal).
- `core.invites.revoke` — `DELETE H/invites/{inviteId}` (como `list`).
- `core.invites.preview` — `POST /api/v1/invites/preview` (pública, con límite por IP): `{ token }` → `{ status, … }`; los datos del hogar, solo con sesión. Token desconocido: 404.
- `core.invites.claim` — `POST /api/v1/invites/claim` (actor autenticado, con límite por IP): `{ token }` → `{ householdId, alreadyMember }`. Errores propios (409): `INVITE_REVOKED`, `INVITE_EXPIRED`, `INVITE_EXHAUSTED`, `INVITE_CLOSED`, `MEMBER_REMOVED`, `HOUSEHOLD_FULL`.
- `core.registration.register` — `POST /api/v1/register` (pública, con límite por IP): `{ name, email, password, locale?, inviteToken? }` → 202 `{ accepted: true }`, exista o no el correo; no abre sesión. Con `inviteToken`, la cuenta nueva queda unida al hogar que invita en el mismo paso y se consume un uso del enlace (con un correo que ya existe no se crea ni se consume nada). Errores propios: `REGISTRATION_CLOSED`, `INVITE_REQUIRED` (403), `HOUSEHOLD_FULL` (409).
- `core.meta.get`: `features.registration` (`invite` | `open` | `closed`), opcional.
- Las tres rutas sin hogar (`preview`, `claim`, `register`) solo las usa la web y exigen el origen propio (`Origin` o `Sec-Fetch-Site: same-origin`).

## Revisión 3 (sin publicar)

Hogares, miembros, permisos y módulos por hogar (`docs/cambios/2026-12-09-hogares-y-permisos.md`). `H` = `/api/v1/households/{householdId}`:

- `core.households.list` — `GET /api/v1/households` (actor autenticado): mis hogares, con rol y número de miembros.
- `core.households.create` — `POST /api/v1/households` (actor autenticado): `HOME` o `GROUP`. Errores propios: `FEATURE_DISABLED` (403, tipo `EPHEMERAL`).
- `core.households.update` — `PATCH H` (`core.household.update`): nombre, zona horaria, idioma e icono.
- `core.households.setStatus` — `POST H/status` (`core.household.archive`): `{ status: "ACTIVE" | "ARCHIVED" }`. Errores propios: `INVALID_TRANSITION`, `POLICY_NOT_ALLOWED` (409).
- `core.members.list` — `GET H/members` (`core.household.read`): `?includeInactive=true`.
- `core.members.create` — `POST H/members` (`core.member.createManaged`): miembro sin cuenta. Errores propios: `POLICY_NOT_ALLOWED`, `HOUSEHOLD_FULL` (409).
- `core.members.update` — `PATCH H/members/{memberId}`: nombre (propio, o de cualquiera con `core.member.manage`) y rol (`core.member.manage`). Errores propios: `POLICY_NOT_ALLOWED`, `LAST_OWNER` (409).
- `core.members.remove` — `DELETE H/members/{memberId}`: salir (propio) o expulsar (`core.member.manage`); cuerpo `{ anonymize? }`. Errores propios: `POLICY_NOT_ALLOWED`, `LAST_OWNER` (409).
- `core.modules.set` — `PUT H/modules/{moduleId}` (`core.household.manageModules`): `{ enabled }`. Errores propios: `MODULE_NOT_ALLOWED` (409).
- `core.households.get` añade `icon` (opcional).
- Error común nuevo: `HOUSEHOLD_NOT_WRITABLE` (409), en cualquier escritura de un hogar archivado.
- `core.meta.get`: `features.ephemeral` es siempre `false` (hogares efímeros aplazados).

## Revisión 2 (sin publicar)

Autenticación web (`docs/cambios/2026-12-08-autenticacion-web.md`):

- `core.setup.status` — `GET /api/v1/setup` (pública): `{ required }`.
- `core.setup.run` — `POST /api/v1/setup` (pública, solo sin usuarios): crea el administrador, su hogar `PERSONAL` y su primer hogar `HOME` y abre la sesión. Errores propios: `SETUP_ALREADY_DONE` (409).
- `core.me.get` — `GET /api/v1/me` (actor autenticado): usuario y hogares.

## Revisión 1 (sin publicar)

Esqueleto inicial:

- `core.meta.get` — `GET /api/v1/meta` (pública).
- `core.households.get` — `GET /api/v1/households/{householdId}`.
- `core.modules.list` — `GET /api/v1/households/{householdId}/modules`.
- Una ruta de listado de ejemplo por módulo: `expenses.expenses.list`, `lists.lists.list`, `pets.pets.list`, `vehicles.vehicles.list`, `maintenance.properties.list`.
