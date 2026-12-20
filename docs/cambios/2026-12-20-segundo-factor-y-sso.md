# Segundo factor (TOTP) e inicio de sesión con un proveedor externo (OIDC)

- **Estado:** aplicado (PR #74)

## Por qué

Una cuenta de fogarr se protege hoy solo con una contraseña. El usuario ha adelantado los dos
requisitos a la fase 6. Ambos son opcionales: sin activarlos ni configurar variables nada
cambia, y no hay servicios nuevos obligatorios.

## RF afectados

- `RF-NUC-15`: se implementa, salvo quitarlo desde `/admin/users` (RF-NUC-18): hoy, por CLI.
- `RF-NUC-16`: se implementa.
- `RF-NUC-10`: el alta automática por SSO respeta `FOGARR_REGISTRATION`.
- `RF-NUC-13`: cambiar o restablecer la contraseña anula los segundos pasos a medias.
- `RF-NUC-14` y `RF-NUC-18`: no se tocan.

## Alcance

- **Contrato** (revisión 28): `me.security`, `twoFactor.start`, `.confirm`, `.disable`,
  `.regenerateRecoveryCodes` y `sso.unlink`. Todos exigen sesión web.
- **Esquema**: `core/0010`, tabla `core_two_factor` y `core_user.twoFactorEnabled`.
- **Servidor, segundo factor**: el plugin `twoFactor` de Better Auth lleva el segundo paso
  (reto de 10 minutos, 5 fallos por reto, bloqueo de 15 minutos a los 10 fallos). Lo que no
  cubre es nuestro: un cupo por cuenta que resiste peticiones en paralelo, un código sirve una
  vez (`lastUsedStep`), los códigos de recuperación se
  guardan solo como HMAC y el secreto va cifrado.
- **Servidor, SSO**: `genericOAuth` en otra instancia que se crea al primer uso, con `state`
  ligado al navegador, `nonce`, PKCE S256 y emisor idéntico al configurado. No se guardan
  tokens del proveedor.
- **Lista blanca** de `/api/auth/*`: dos rutas del segundo paso y, solo con SSO, tres más. La
  puerta reconstruye los cuerpos: no pasa `trustDevice`, `idToken` ni ámbitos.
- **Web**: segundo paso y botón en `/login`; tarjetas en `/account/security`.
- **CLI**: `fogarr user disable-2fa <correo>`.

## Decisiones conservadoras

Aceptadas por el usuario el 2026-12-20. Las 3 y 7, de forma expresa: el código se pide
**siempre**, en cada inicio de sesión, entre por donde entre.

1. **Una cuenta existente nunca se vincula sola al SSO**, aunque el correo verificado
   coincida: se entra con la contraseña y se vincula en Seguridad. Así ni el proveedor se
   apropia de una cuenta, ni quien registró antes un correo ajeno se queda con la de su dueño.
2. El alta automática exige `FOGARR_OIDC_AUTO_REGISTER=true` **y** `FOGARR_REGISTRATION=open`;
   con otro registro no tiene efecto y el arranque avisa.
3. Con el segundo factor activo se pide también al entrar por SSO.
4. Quitarlo o cambiar los códigos exige la contraseña **y** un código.
5. Activarlo cierra las demás sesiones web; dispositivos y claves de API siguen.
6. Una cuenta sin contraseña (creada por SSO) no puede activarlo: manda su proveedor.
7. No hay «confiar en este navegador».
8. Cambiar `FOGARR_SECRET` deja sin valor los segundos factores: se quitan con la CLI.

## Fuera de alcance

- Passkeys, códigos por correo o SMS y obligar al segundo factor en toda la instancia.
- Aceptar una invitación creando la cuenta por SSO, y varios proveedores a la vez.
- Cerrar la sesión del proveedor al salir de fogarr.
- La aplicación: no necesita cambios; empareja por el navegador, que ya pasa por los dos.
- Enseñar el historial de seguridad (`core_security_event`), donde quedan estos sucesos.

## Tareas

- [x] Contrato, esquema, entorno y puerta de `/api/auth/*`
- [x] Segundo factor en el servidor y CLI
- [x] SSO en el servidor, con proveedor falso local
- [x] Web
- [x] Revisión de seguridad independiente
- [x] Texto para `docs/spec/01-nucleo.md`, en el cuerpo del PR (lo incorpora el PR #71)

## Verificación

- Integración con PostgreSQL (`two-factor.int.test.ts`, `sso.int.test.ts`) y e2e, siempre
  contra el proveedor falso de `apps/web/e2e/support/fake-oidc-server.mjs`.
- Ningún proveedor real (Authelia, Authentik, Keycloak) se ha probado.
