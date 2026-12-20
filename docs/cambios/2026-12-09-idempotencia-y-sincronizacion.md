# Idempotencia general de las escrituras `offline` (la sincronización queda fuera)

- **Estado:** aplicado (PR #24)

## Por qué

Décimo cambio de la fase 1. La aplicación reintentará sus escrituras cuando recupere la
conexión, y un reintento no puede duplicar nada. Hasta ahora `Idempotency-Key` solo la
atendía, a mano, el servicio de subida de adjuntos: cada procedimiento `offline: true`
nuevo habría tenido que copiar ese código, y la cadena de guardas de `@/core/http`
llevaba el paso de idempotencia como `TODO`.

## RF afectados

- RF-NUC-160: se implementa en la cadena de guardas; sus criterios se concretan en `docs/spec/01-nucleo.md`.
- RF-NUC-70: su criterio de `Idempotency-Key` cambia (otro fichero con la misma clave, 409).
- RF-NUC-149: ya estaba implementado; se le añaden pruebas y la cabecera en el documento.
- RF-NUC-55: el registro ya exigía `providers.sync` a un módulo `replica`; su prueba lo cita.
- RF-NUC-142: sin cambios (las claves de API no existen).
- RF-NUC-161: NO entra. Es v1 («uso sin conexión», fuera del MVP en `00-vision-y-alcance.md`).
- RF-NUC-148: NO entra (v1). Ningún requisito del MVP define un límite general de peticiones.

## Decisiones conservadoras, confirmadas el 2026-12-20

Se continuó sin revisión previa:

- [x] **Solo los procedimientos `offline: true`**, como dicen RF-NUC-160 y
  `05-clientes-y-api.md` §6.4, y no todas las escrituras: en las demás la cabecera se
  ignora. Extenderlo guardaría 30 días la respuesta de cada escritura (varias llevan
  tokens) y pediría otra tabla para las rutas sin hogar.
- [x] **Misma clave con otra petición u otro usuario: 409 `CONFLICT`**
  (`reason: "idempotency-key-reused"`). La arquitectura no lo definía y la subida devolvía
  el primer adjunto aunque el fichero fuese otro; ninguna revisión está publicada.
- [x] **La respuesta se guarda después de la transacción del servicio**, no dentro (antes,
  en la subida, iba dentro). Si el proceso muere entre ambas, la reserva caduca a los 60 s
  y el reintento ejecuta otra vez. Los errores no se guardan. Un reenvío espera 10 s a la
  petición en curso y después recibe 409 (`idempotency-in-progress`).

## Alcance

- **Contrato** (aditivo, `API_REVISION` 10): ninguna ruta nueva. `openapi.json` declara
  `Idempotency-Key` y `x-fogarr-offline` en los procedimientos `offline: true`; cabecera
  de respuesta `Idempotent-Replayed`.
- **Esquema**: `core/0006_idempotency_in_progress` añade `requestHash` y `lockedUntil` a
  `core_idempotency_key`, deja `responseStatus` anulable y añade un CHECK de estado. No
  crea tablas (la política RLS ya existía).
- **Servidor**: `core/http/idempotency.ts` y un segundo eslabón en `api`; el servicio de
  adjuntos pierde su código propio. Reserva antes de ejecutar; respuesta correcta guardada
  30 días; clave por hogar, procedimiento, usuario y huella de la entrada.
- **Secretos**: una prueba del contrato impide marcar `offline` un procedimiento que emita
  tokens, códigos o contraseñas, o cuya salida tenga campos con esos nombres.
- **Documentación**: `docs/spec/01-nucleo.md`, arquitectura (`02`, `04`, `05`),
  `AGENTS.md`, `CHANGELOG.md`, `packages/api/CHANGES.md`.

## Fuera de alcance

- **Sincronización** (`@/core/sync`, `GET …/sync`, `recordChange`, `core.sync.prune`): v1;
  irá con Listas en la aplicación. Las tablas ya existen.
- Límite de peticiones general por metadatos.
- El `id` generado en el cliente: no hay ninguna creación `offline` con cuerpo JSON.
- `reminders.complete` (los recordatorios no existen).
- Cabeceras por llamada en `createApiClient` y la cola de la aplicación (fase 3).
- Tiempo real, claves de API, MCP, push, web y `apps/mobile`.

## Tareas

- [x] Migración `core/0006` y tipos regenerados.
- [x] `runIdempotent` y huella de la petición, con pruebas de integración.
- [x] Eslabón de idempotencia en `api`; `Idempotent-Replayed` en la respuesta.
- [x] Retirar la idempotencia propia del servicio de adjuntos sin cambiar su resultado.
- [x] `openapi.json` con la cabecera; `API_REVISION` 10; `CHANGES.md`.
- [x] Pruebas del contrato: qué puede ser `offline` y que no devuelve secretos.
- [x] Especificación, arquitectura, `AGENTS.md` y `CHANGELOG.md` al día.

## Verificación

- `apps/server/src/idempotency.int.test.ts` (PostgreSQL 18 real), citando RF-NUC-160,
  RNF-NUC-01, RNF-NUC-02, RNF-NUC-09 y RNF-NUC-12: reenvío sin efecto repetido; 8
  peticiones simultáneas, un efecto; la respuesta de un usuario nunca llega a otro; hogar
  ajeno, 404 sin leer la clave; otra petición, 409; errores sin guardar; reserva caducada;
  caducidad a 30 días; crear hogar, invitación y emparejamiento ignoran la cabecera y no
  dejan nada guardado.
- `packages/api/src/contract.test.ts` y `core/http/api.test.ts`: RF-NUC-149 y los
  procedimientos `offline`.
- `pnpm check`, `pnpm build`, `pnpm db:migrate`, `pnpm db:types:check`, `pnpm test:int` y
  `pnpm test:e2e`.
