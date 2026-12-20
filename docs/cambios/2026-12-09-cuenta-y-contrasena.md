# Cuenta del usuario: perfil, idioma y contraseña

- **Estado:** aplicado (PR #16)

## Por qué

Cuarto cambio de la fase 1. Una cuenta no puede cambiar su nombre, su idioma ni su
contraseña, y quien la olvida se queda fuera: en una instalación doméstica eso incluye al
único administrador. La web tampoco tiene selector de idioma.

## RF afectados

- RF-NUC-12: se implementa en la web salvo el avatar de imagen (no hay adjuntos) y el idioma de las notificaciones.
- RF-NUC-13: parcial; cambio de contraseña y restablecimiento con `fogarr user reset-password`. Sin correo ni `/admin/users`.
- RF-NUC-67: parcial; `/account` con las secciones «Perfil» y «Seguridad».
- RF-NUC-69: parcial; selector de idioma (`gl` y `en` siguen recurriendo a `es`).
- RNF-NUC-02: parcial; enlace de restablecimiento guardado solo como sha256 y límites de intentos.
- RF-NUC-14: no entra (v1); necesita rutas, pantalla y pruebas propias.

En `docs/spec/01-nucleo.md` cambian RF-NUC-12 (los hogares archivados no se renombran),
RF-NUC-13 (forma del enlace y qué cierra) y el apartado 5.1 (rutas nuevas).

## Decisiones conservadoras, confirmadas el 2026-12-20

El mantenedor pidió continuar sin revisión previa; donde la especificación no decide se ha
tomado la opción más prudente:

- [x] **Dispositivos al cambiar la contraseña**: la casilla «Desvincular también todos los
  dispositivos» no se ofrece: no existen dispositivos. Queda para el cambio de emparejamiento.
- [x] **Qué entrega la CLI**: un enlace de un solo uso (1 h), nunca una contraseña. El token
  viaja en el fragmento (`/reset-password#token=…`): no llega al servidor al abrir la página.
- [x] **Restablecer no abre sesión** y cierra TODAS las del usuario; después se entra con la
  contraseña nueva.
- [x] **«Aplicar a mis hogares»** renombra solo los miembros activos de hogares no archivados
  (un hogar archivado no admite escrituras).
- [x] **Límites**: 5 cambios de contraseña por usuario en 15 minutos y 10 canjes del enlace
  por IP en 10 minutos (la especificación exige límite, no cifra).
- [x] **Avatar**: un único emoji o nada.

## Alcance

- **Contrato** (aditivo, `API_REVISION` 5): `me.update` (`PATCH /me`), `me.changePassword`
  (`POST /me/password`) y `passwordReset.complete` (`POST /password-reset`, pública y solo
  web). Errores nuevos: `PASSWORD_INCORRECT` y `RESET_LINK_INVALID`.
- **Esquema**: sin migraciones. El enlace usa `core_verification`, que ya existe.
- **Servidor**: `@/core/users` gana perfil, cambio de contraseña y restablecimiento. El
  perfil solo admite nombre, emoji e idioma; nunca correo, `isInstanceAdmin` ni
  `disabledAt`. Cambiar exige sesión web y la contraseña actual (también con hash bcrypt
  heredado), y borra el resto de sesiones en la misma transacción. No se abre ninguna ruta
  nueva de Better Auth.
- **CLI**: `fogarr user reset-password <correo>`. El resto de `fogarr user` sigue pendiente.
- **Web**: `/account` (perfil e idioma, sin recargar), `/account/security` (contraseña),
  `/reset-password`, selector de idioma en `/login` y `User.locale` al frente de la
  resolución del idioma.
- **Documentación**: `AGENTS.md`, `README.md`, `CHANGELOG.md`, `packages/api/CHANGES.md` y `docs/spec`.

## Fuera de alcance

- Envío del enlace por correo y «he olvidado la contraseña» (RF-NUC-13 con SMTP): `TODO`.
- Generar el enlace desde `/admin/users` (RF-NUC-18, v1) y `fogarr user create` / `set-admin`.
- Sesiones activas (RF-NUC-14), 2FA, SSO, borrar la cuenta, claves de API y dispositivos.
- Avatar con imagen (adjuntos), idioma de las notificaciones y la aplicación móvil.
- Idioma por defecto de la instancia en la resolución del idioma: `meta` aún no lo expone.

## Tareas

- [x] Validación del emoji en `@fogarr/core/lib`, con pruebas.
- [x] Contrato, `API_REVISION` 5, `pnpm api:generate` y `CHANGES.md`.
- [x] Servicios de perfil y de cambio de contraseña, con integración de seguridad.
- [x] Enlace de restablecimiento: creación, canje atómico y `fogarr user reset-password`.
- [x] *Hooks* compartidos y web: `/account`, `/account/security`, `/reset-password`, idioma.
- [x] e2e: nombre e idioma → contraseña → salir → entrar con la nueva; la antigua no sirve.
- [x] `AGENTS.md`, `README.md`, `CHANGELOG.md`, `docs/spec` y esta propuesta como aplicada.

## Verificación

- Integración: contraseña actual obligatoria y con límite de intentos; las demás sesiones
  reciben 401 y la actual sigue viva; reglas de contraseña del asistente; nadie toca la
  cuenta de otro; el perfil rechaza idiomas y avatares no admitidos e ignora los campos
  reservados; enlace de un uso, con caducidad, solo como hash y fuera de los registros;
  restablecer cierra todas las sesiones; CSRF en las rutas nuevas; hash bcrypt heredado.
- La orden de la CLI, probada con `tsx` y con `dist/cli.js` contra PostgreSQL real.
- `pnpm check`, `pnpm build`, `pnpm db:types:check`, `pnpm test:int`, `pnpm test:e2e` y
  `pnpm image:check` en verde.
