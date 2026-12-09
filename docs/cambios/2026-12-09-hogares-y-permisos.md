# Hogares reales: contexto de hogar, miembros, permisos y módulos por hogar

- **Estado:** aplicado (PR #12)

## Por qué

Segundo cambio de la fase 1. Hay sesión, pero la web enseña `/h/preview`, un hogar
construido en el navegador, y el servidor solo tiene dos rutas de hogar de lectura. Sin
hogares, miembros y permisos reales no se puede construir ningún módulo, y el aislamiento
entre hogares no está demostrado.

## RF afectados

- RF-NUC-21: se implementa salvo el evento `core.household.created`; `EPHEMERAL` responde 403.
- RF-NUC-23: se implementa en la web salvo «Tengo una invitación».
- RF-NUC-24: nombre, zona horaria, idioma e icono. El cambio de moneda no entra.
- RF-NUC-25: solo `ACTIVE ↔ ARCHIVED` y el bloqueo de escrituras; `SETTLING` no se puede pedir.
- RF-NUC-30: lista y orden; el correo de los miembros no se devuelve a nadie todavía.
- RF-NUC-31 y RF-NUC-32: se implementan (alta de miembros sin cuenta, sin avatar ni color).
- RF-NUC-34 y RF-NUC-35: se implementan salvo los eventos y la transferencia de propiedad.
- RF-NUC-37 y RF-NUC-38: se implementan salvo los avisos de los módulos y los eventos.
- RF-NUC-20, RF-NUC-39 y RF-NUC-41: parcial (lo que no depende de invitaciones ni recordatorios).
- RF-NUC-55: solo el criterio de `FOGARR_DISABLED_MODULES`.
- RF-NUC-56, RF-NUC-58 y RF-NUC-60: se implementan en servidor y web.
- RF-NUC-57: se implementa salvo el evento, MCP y los recordatorios.
- RF-NUC-62, RF-NUC-63 y RF-NUC-67: parcial (navegación real, franja de archivado, ajustes del hogar).
- RNF-NUC-01: prueba que recorre todas las rutas de hogar del contrato con un usuario ajeno.

En `docs/spec` solo cambian notas de RF-NUC-25 y de la tabla de rutas (5.2).

## Preguntas bloqueantes

El mantenedor pidió continuar sin revisión previa: se aplicó la opción conservadora. Las
casillas indican «aplicado así», NO «confirmado»: las tres siguen pendientes de confirmar.

- [x] **`SETTLING`** (pendiente de confirmar). RF-NUC-25 es MVP con `SETTLING` y `0008`
  (3.3) deja que el núcleo pase a ese estado, pero el encargo lo excluye. Aplicado: la
  entrada solo admite `ACTIVE` y `ARCHIVED`; ampliarla es aditivo.
- [x] **Denegación en un hogar archivado** (pendiente de confirmar). Aplicado: sin rol
  suficiente, 403; con rol y escritura bloqueada, 409 `HOUSEHOLD_NOT_WRITABLE`.
- [x] **Un `ADMIN` no se quita a sí mismo el rol** (pendiente de confirmar): solo un
  `OWNER` retira `ADMIN`.

## Alcance

- **Kernel** (`@fogarr/core/kernel`): transiciones de estado, reglas de cambio de rol y de
  expulsión, y motivo de la denegación de un permiso; archivar, borrar y exportar pasan en
  `ARCHIVED`.
- **Contrato** (aditivo, `API_REVISION` 3): `households.list`, `.create`, `.update`,
  `.setStatus`; `members.list`, `.create`, `.update`, `.remove`; `modules.set`;
  `households.get` añade `icon`.
- **Esquema**: sin migraciones.
- **Servidor**: servicios de hogares, miembros y módulos con `ctx.db`; `core_household`
  (solo lectura para `ctx.db`) se escribe en un único ayudante del núcleo, con la fila
  bloqueada; la cadena de guardas responde 409 en hogares archivados;
  `meta.features.ephemeral` pasa a ser siempre `false`.
- **Web**: `/households` y `/households/new`, `/` recuerda el último hogar, carcasa con el
  hogar real, `/h/{id}/settings` (general, miembros, módulos, zona de peligro), `useCan`, y
  retirada de `/h/preview`.

## Fuera de alcance

- Invitaciones y registro (RF-NUC-10, RF-NUC-45 a RF-NUC-48), reingreso y vinculación de
  cuentas: cambio siguiente. Hasta entonces un hogar solo gana miembros sin cuenta.
- Transferir la propiedad, cambio de tipo, borrado de hogar, acceso por módulo, ajustes
  de módulo y avatar y color de miembro.
- Cambio de moneda (`CURRENCY_LOCKED`) y avisos al salir: dependen de exportadores de
  módulo que no existen.
- Eventos, notificaciones, actividad, recordatorios, adjuntos, dispositivos y aplicación
  móvil. Efímeros e invitados, aplazados por `0008`.
- El selector es una página, no una hoja; campana y búsqueda no entran.

## Tareas

- [x] Kernel: transiciones, reglas de rol y motivo de denegación, con pruebas unitarias.
- [x] Contrato, `API_REVISION` 3, `pnpm api:generate` y `CHANGES.md`.
- [x] Guardas: 409 en archivados; `requirePermission` con el mismo criterio.
- [x] Servicios de hogares (listar, crear, editar, estado) e integración.
- [x] Servicios de miembros (listar, crear sin cuenta, editar, salir y expulsar) e integración.
- [x] Activación de módulos con `lifecycle` e integración.
- [x] Pruebas de aislamiento con dos usuarios y dos hogares y recorrido de todas las rutas.
- [x] *Hooks* compartidos y web: selector, crear hogar, carcasa, ajustes; sin `/h/preview`.
- [x] e2e: entrar → cambiar de hogar → crear hogar → activar y desactivar módulo → ajustes.
- [x] `AGENTS.md`, `CHANGELOG.md`, `docs/spec` y esta propuesta como aplicada.

## Verificación

- Integración con dos usuarios y dos hogares: 404 idéntico para hogar ajeno e inexistente
  en todas las rutas de hogar; 403 por permiso en cada escritura; escalada de rol y último
  `OWNER`; hogar archivado; módulo desactivado; identificadores ajenos en el cuerpo.
- `pnpm check`, `pnpm build`, `pnpm db:types:check`, `pnpm test:int`, `pnpm test:e2e` y
  `pnpm image:check` en verde.
