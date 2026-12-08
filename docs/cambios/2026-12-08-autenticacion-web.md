# Autenticación web: asistente de instalación, inicio y cierre de sesión

- **Estado:** propuesto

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

- [ ] **AR-5: ¿seguridad a nivel de fila (RLS) de PostgreSQL antes de la primera versión?**
  (`docs/spec/99-preguntas-abiertas.md`, grupo 9; `docs/decisiones/0005-capa-de-datos-kysely.md`,
  apartado 6). Condiciona este cambio porque aquí se fija cómo abre el servidor su `Pool`
  y con qué rol escribe Better Auth: con RLS hacen falta dos roles (propietario para
  migrar, aplicación para servir), políticas para las tablas de hogar que inserta el
  asistente y una vía sin hogar para las tablas globales (`core_user`, `core_session`).
  Decidirlo después obliga a rehacer la conexión, el asistente y sus pruebas.

## Alcance

- **Servidor**: Better Auth sobre el `Pool` existente con su adaptador de Kysely
  (`core/auth/auth.ts`), montado en `/api/auth/*` desde `app.ts`; verificación de hashes
  bcrypt heredados; `resolveActor` resuelve la cookie de sesión; límite de intentos de
  inicio de sesión con `core_rate_limit`.
- **Contrato** (aditivo, sube `API_REVISION`): `core.setup.status`, `core.setup.run` y
  `core.me.get` con lo mínimo (usuario y sus hogares).
- **Esquema**: migración nueva de `core` solo si las tablas de `0001_init.sql` no coinciden
  con lo que espera Better Auth 1.7.30 (`core_rate_limit` ya existe).
- **Web**: páginas `/setup` y `/login`, guarda `beforeLoad` con la sesión real
  (`loadSession`), cierre de sesión, vuelta a `/login` ante un 401 y textos en `es`.
- **Documentación**: `AGENTS.md` («Pendiente importante») y `CHANGELOG.md`.

## Fuera de alcance

- Registro e invitaciones (RF-NUC-10), cambio y restablecimiento de contraseña (RF-NUC-13),
  sesiones activas (RF-NUC-14), 2FA (RF-NUC-15) y SSO (RF-NUC-16): cambios posteriores.
- Dispositivos, emparejamiento y claves de API: `resolveActor` sigue rechazando
  `Authorization: Bearer`. La aplicación móvil no se toca.
- Crear, editar o archivar hogares fuera del asistente; permisos por rol.
- `/h/preview` se mantiene hasta que existan las rutas de hogar.

## Tareas

- [ ] Comprobar las tablas `core_user`, `core_session`, `core_account` y `core_verification`
      contra Better Auth; migración si difieren, `pnpm db:types`.
- [ ] `core/auth/auth.ts`, montaje en `app.ts`, bcrypt heredado y límite de intentos.
- [ ] `resolveActor` con cookie; pruebas unitarias y de integración (sesión válida,
      caducada y borrada).
- [ ] Contrato de `setup` y `me.get`; `pnpm api:generate`, `packages/api/CHANGES.md`.
- [ ] Servicio del asistente: una transacción, bloqueo consultivo, 404 tras el primer usuario.
- [ ] Web: `/setup`, `/login`, guarda, cierre de sesión, textos.
- [ ] Prueba e2e: instalación vacía → asistente → dentro del hogar → salir → entrar.
- [ ] Actualizar `AGENTS.md` y `CHANGELOG.md`; marcar esta propuesta como aplicada.

## Verificación

- Pruebas de integración tituladas con `RF-NUC-02` y `RF-NUC-11`, una por criterio
  comprobable: dos envíos simultáneos del asistente crean un solo administrador; mismo
  error genérico para credenciales incorrectas y usuario inexistente; la cookie de una
  sesión cerrada recibe 401; 429 al superar el límite de intentos.
- Origen ajeno en una mutación con cookie → 403 (ya cubierto; no debe romperse).
- `pnpm check`, `pnpm build`, `pnpm test:int` y `pnpm test:e2e` en verde; `pnpm spec:check`
  muestra RF-NUC-02 y RF-NUC-11 con prueba.
- Manual: `pnpm start` con una base vacía, completar `/setup` y repetir el inicio de sesión
  en una ventana privada.
