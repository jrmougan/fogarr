# Los avisos de vacunas y citas no se omiten

- **Estado:** aplicado (PR #123)

## Por qué

Omitir el aviso de una vacuna, una desparasitación o una cita del veterinario lo quita, pero la
pauta o la cita siguen pendientes en su ficha y nadie vuelve a avisar. Desde un chat basta un «esta
vez no» mal entendido para perderlo. El mantenedor pidió corregirlo el 2026-12-29.

## RF afectados

- `RF-NUC-175`: cambia el criterio (e); se edita en `docs/spec/01-nucleo.md` en este mismo cambio.

## Alcance

- Descriptor: `EntityDef.unskippableReminders`. Mascotas declara `pets.carePlan` y `pets.vetVisit`.
- Contrato (revisión 59, aditivo): `Reminder.canSkip` y 409 `REMINDER_NOT_SKIPPABLE` en `reminders.skip`.
- MCP: `core_skip_reminder` dice con qué seguir (`data.instead`).
- Web: no se ofrece «Omitir» cuando `canSkip` es `false`.

## Fuera de alcance

- Completar el aviso de una cita sigue sin dar la visita por hecha (RF-NUC-145).
- La revisión tras una visita (`pets.vetVisit.followUp`), los seguros y la ITV se siguen pudiendo omitir.
- La aplicación, que no tiene pantalla de recordatorios.

## Tareas

- [x] Descriptor y su validación.
- [x] Contrato, revisión y `openapi.json`.
- [x] Servicio, MCP y web.
- [x] `docs/spec`, `AGENTS.md` y registro de cambios.

## Verificación

- Pruebas de RF-NUC-175 (e) en la API, MCP y la web: se rechaza sin cambiar nada y se puede posponer.
- `pnpm check`, `pnpm build` e integración de recordatorios, MCP y Mascotas en verde.
