# Flecos del correo: verificar y cambiar el de la cuenta, enlace para un miembro y aviso de copia fallida

- **Estado:** propuesto

## Por qué

Con el correo opcional (`2026-12-20-correo-y-preferencias.md`) quedaron cabos sueltos: quien se equivocó
al escribir su correo, o lo cambia, no puede corregirlo; nadie sabe si el suyo está bien hasta que
necesita recuperar la cuenta; y una copia que falla solo la ve quien entra a mirar.

## RF afectados

- `RF-NUC-176` (verificar el correo) y `RF-NUC-177` (cambiarlo): nuevos, se implementan.
- `RF-NUC-33` y `RF-NUC-49`: el enlace que da cuenta a un miembro también se puede enviar por correo.
- `RF-NUC-130`: el aviso de copia fallida; sale también dentro de fogarr y una vez por racha.
- `RF-NUC-12`, `13`, `18`, `92` y `156`: referencias.

## Alcance

- **Contrato** (revisión 57): `me.sendEmailVerification`, `me.changeEmail`, `me.confirmEmail` y `me.security.email`.
- **Esquema**: `core/0032`, tabla `core_account_email` (enlaces y avisos pendientes; sin tokens, solo su sha256).
- **Servidor**: `core/users/email*.ts`, trabajo `core.mail.accountEmail` (cada minuto y al pedirlo), aviso
  `core.account.backupFailed`, textos propios para el enlace de un miembro. El importador de killbill
  respeta el correo cambiado en fogarr.
- **Web**: «Correo electrónico» en `/account/security`, `/confirm-email` y el campo de correo al dar acceso a un miembro.

## Decisiones conservadoras (por confirmar)

1. **El enlace solo vale con la sesión de esa cuenta.** Si alguien teclea mal su correo nuevo, quien lo
   recibe no puede quedarse con la cuenta: sin haber entrado, abrirlo no hace nada.
2. **Al correo anterior se le avisa dos veces**: al pedirlo, cuando aún se puede parar cambiando la contraseña,
   y al completarse. No se dice cuál es el nuevo.
3. **Sin correo configurado, el correo no se cambia** y la pantalla dice por qué: no habría forma de probar que
   el nuevo es de la persona. Verificar tampoco se ofrece ni se indica.
4. **Cambiar el correo no cierra las demás sesiones** ni desvincula dispositivos. Sí anula los enlaces de contraseña pendientes.
5. **Si el correo nuevo es de otra cuenta** se responde y se envía lo mismo, y el enlace no vale al abrirlo.
6. **La copia que cuenta es la automática**, tras su último reintento. Una pedida a mano no avisa, porque quien la
   pide ve el resultado, pero si sale bien cierra la racha.
7. El enlace de verificar dura 24 horas; el de cambiar, una.
8. Quien no tiene contraseña confirma volviendo a entrar, como al borrar la cuenta.

## Fuera de alcance

- Las pantallas de la aplicación. Una orden de consola para cambiar el correo.
- Exigir el correo verificado para algo.

## Tareas

- [ ] Contrato, esquema, textos y *hooks*
- [ ] Verificar y cambiar el correo
- [ ] Aviso de copia fallida, enlace de un miembro e importador
- [ ] Web
- [ ] Prueba inestable de `e2e/core/mail.spec.ts`
- [ ] Revisión de seguridad independiente
- [ ] Especificación y `AGENTS.md`

## Verificación

- `account-email.int.test.ts` (RF-NUC-176, RF-NUC-177), `backup-failure-notice.int.test.ts` (RF-NUC-130),
  pruebas de las invitaciones (RF-NUC-33, RF-NUC-49) y `e2e/core/account-email.spec.ts`.
- `pnpm check`, `pnpm build`, `pnpm test:int` y los e2e de correo en verde.
