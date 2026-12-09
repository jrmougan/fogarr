# Autenticación web: asistente de instalación, inicio y cierre de sesión

- **Estado:** aplicado (PR #7)

## Por qué

Es el primer cambio de la fase 1 (`docs/arquitectura/05-clientes-y-api.md`, apartado 8.1) y
todo lo demás depende de él: hoy `resolveActor` rechaza cualquier credencial, `/api/auth/*`
responde 404 y la web enseña una sesión de muestra. Sin un usuario real y una sesión no se
puede construir ni probar ninguna ruta de hogar.

## RF afectados

- RF-NUC-02: se implementa (asistente `/setup` y `setup.status` / `setup.run`).
- RF-NUC-11: se implementa (inicio y cierre de sesión con correo y contraseña).
- RNF-NUC-02: solo la parte de sesiones web en base de datos y el único `resolveActor`.
- RF-NUC-20 y RF-NUC-21: parcial. El asistente inserta el hogar `PERSONAL` y el primer
  `HOME`; el resto de sus criterios no entra y ninguna prueba los cita todavía.
- RF-NUC-01: sin cambios; las variables nuevas pasan por la validación que ya existe.

Ningún requisito cambia de texto: si al implementar aparece una contradicción, se corrige
`docs/spec/01-nucleo.md` en este mismo cambio.

## Preguntas bloqueantes

- [x] **AR-5: ¿seguridad a nivel de fila (RLS) de PostgreSQL antes de la primera versión?**
  Respondida el 2026-12-08 (`docs/decisiones/0008-decisiones-de-alcance.md`, punto 1):
  **políticas escritas, sin exigirlas**. Las políticas van en las migraciones desde este
  cambio; el servidor sigue con un único rol y un único `Pool`, y Better Auth escribe con
  él. No hay segundo rol ni variable nueva. Criterio en
  `docs/arquitectura/03-tenancy-y-seguridad.md`, apartado 4.

## Alcance

- **Servidor**: Better Auth sobre el `Pool` existente con su adaptador de Kysely
  (`core/auth/auth.ts`), montado en `/api/auth/*` desde `app.ts`; verificación de hashes
  bcrypt heredados; `resolveActor` resuelve la cookie de sesión; límite de intentos de
  inicio de sesión con `core_rate_limit`.
- **Contrato** (aditivo, sube `API_REVISION`): `core.setup.status`, `core.setup.run` y
  `core.me.get` con lo mínimo (usuario y sus hogares).
- **Esquema**: migración nueva de `core` si las tablas de `0001_init.sql` no coinciden con
  lo que espera Better Auth 1.7.30 (`core_rate_limit` ya existe).
- **RLS**: una migración nueva por propietario (núcleo y los cinco módulos) con la política
  de cada tabla de hogar existente, inactiva con el rol único; una prueba falla si una
  tabla `tenant` o `catalog` no tiene la suya.
- **Web**: páginas `/setup` y `/login`, guarda `beforeLoad` con la sesión real
  (`loadSession`), cierre de sesión, vuelta a `/login` ante un 401 y textos en `es`.
- **Documentación**: `AGENTS.md` («Pendiente importante»), `CHANGELOG.md` y la forma exacta
  de las políticas en `03-tenancy-y-seguridad.md` (apartado 4) y `04-convenciones.md` (5).

## Fuera de alcance

- Registro e invitaciones (RF-NUC-10), cambio y restablecimiento de contraseña (RF-NUC-13),
  sesiones activas (RF-NUC-14), 2FA (RF-NUC-15) y SSO (RF-NUC-16): cambios posteriores.
- Dispositivos, emparejamiento y claves de API: `resolveActor` sigue rechazando
  `Authorization: Bearer`. La aplicación móvil no se toca.
- Crear, editar o archivar hogares fuera del asistente; permisos por rol.
- Hogares efímeros e invitados (sesión de invitado, enlaces `GUEST`): aplazados sin fecha
  por `0008`, punto 4. `resolveActor` solo resuelve usuarios con cuenta.
- Activar RLS como barrera: segundo rol, variable de sesión del hogar y exigir las políticas.
- `/h/preview` se mantiene hasta que existan las rutas de hogar.

## Tareas

- [x] Comprobar las tablas `core_user`, `core_session`, `core_account` y `core_verification`
      contra Better Auth; migración si difieren, `pnpm db:types`.
- [x] Migraciones con las políticas RLS de las tablas de hogar y prueba que las exige;
      documentar su forma.
- [x] `core/auth/auth.ts`, montaje en `app.ts`, bcrypt heredado y límite de intentos.
- [x] `resolveActor` con cookie; pruebas unitarias y de integración (sesión válida,
      caducada y borrada).
- [x] Contrato de `setup` y `me.get`; `pnpm api:generate`, `packages/api/CHANGES.md`.
- [x] Servicio del asistente: una transacción, bloqueo consultivo, 404 tras el primer usuario.
- [x] Web: `/setup`, `/login`, guarda, cierre de sesión, textos.
- [x] Prueba e2e: instalación vacía → asistente → dentro del hogar → salir → entrar.
- [x] Actualizar `AGENTS.md` y `CHANGELOG.md`; marcar esta propuesta como aplicada.

## Verificación

- Pruebas de integración tituladas con `RF-NUC-02` y `RF-NUC-11`, una por criterio
  comprobable: dos envíos simultáneos del asistente crean un solo administrador; mismo
  error genérico para credenciales incorrectas y usuario inexistente; la cookie de una
  sesión cerrada recibe 401; 429 al superar el límite de intentos.
- Origen ajeno en una mutación con cookie → 403 (ya cubierto; no debe romperse).
- Con el rol único, las políticas no cambian ningún resultado: `pnpm test:int` sigue en
  verde sin tocar las pruebas de aislamiento.
- `pnpm check`, `pnpm build`, `pnpm test:int` y `pnpm test:e2e` en verde; `pnpm spec:check`
  muestra RF-NUC-02 y RF-NUC-11 con prueba.
- Manual: `pnpm start` con una base vacía, completar `/setup` y repetir el inicio de sesión
  en una ventana privada.
