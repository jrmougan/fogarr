# Correo opcional y preferencias de avisos

- **Estado:** propuesto

## Por qué

El canal principal de fogarr es el push de la aplicación, pero quien pierde la contraseña depende
hoy de quien administra, y nadie puede callar un hogar o un módulo. El correo es un complemento:
sin `FOGARR_SMTP_URL`, todo funciona como antes y la web no lo menciona donde no aporta.

## RF afectados

- `RF-NUC-92`: se implementa; se precisa cuándo sale un correo y qué lleva.
- `RF-NUC-94`: se implementa en el servidor y la web, también para el push existente.
- `RF-NUC-49`: se implementa.
- `RF-NUC-13`: «he olvidado la contraseña» por correo.
- `RF-NUC-172`: se implementa.
- `RF-NUC-05`: `/admin/status` dice cómo va el correo y deja enviar una prueba.
- `RF-NUC-39`: la baja borra las preferencias de ese hogar.

## Alcance

- **Contrato** (revisión 49): `notificationPreferences.get` y `.set`, `passwordReset.request`,
  `adminMail.test`, `invites.create` con `email`, `meta.features.mail`.
- **Esquema**: `core/0030`, reintentos del correo en `core_notification`.
- **Servidor**: `@/core/mail` (único sitio que usa `nodemailer`), trabajo
  `core.notifications.email`, preferencias aplicadas al crear y al enviar.
- **Web**: `/account/notifications`, «He olvidado la contraseña», enviar la invitación y la
  prueba de `/admin/status`.

## Decisiones conservadoras (por confirmar)

1. **Espera de 15 minutos**: un aviso sale por correo si sigue sin leer y sin resolver pasado ese
   tiempo. Los de seguridad de la cuenta salen enseguida.
2. **Un correo por hogar y tanda**: si se juntan varios avisos, van en una lista.
3. **De los recordatorios solo van los vencidos**: ni el aviso previo, ni el del día, ni las
   rutinas o tomas sin marcar, que ya avisan por push.
4. **Los módulos, apagados por correo** hasta que cada persona los encienda.
5. **Lo privado no viaja**: salud de mascotas, contratos, seguros y documentos llegan como «Tienes
   un aviso nuevo». Lo demás lleva su título.
6. **Silenciar un hogar** calla push y correo, no la bandeja ni la seguridad de la cuenta.
7. **La invitación se envía al momento**, en la misma petición, porque su token no se guarda; si
   falla, la web lo dice y el enlace sigue ahí para copiarlo.
8. **«He olvidado la contraseña» no sirve a una cuenta que solo entra con SSO**: no se le crea una
   contraseña por correo.
9. **TLS obligatorio**; `FOGARR_SMTP_TLS=off` lo quita a propósito.
10. Un aviso de más de 24 horas ya no se envía.

## Fuera de alcance

- La aplicación: las preferencias (los *hooks* existen).
- Resumen semanal y horas de silencio (futuro), verificar o cambiar el correo.
- Avisar por correo de cada emparejamiento de un dispositivo.

## Tareas

- [ ] Contrato, migración, entorno y `@/core/mail`
- [ ] Preferencias, aplicadas al push y al correo
- [ ] Entrega por correo con espera, agrupación y reintentos
- [ ] Restablecer la contraseña, invitación y aviso de credencial reutilizada
- [ ] Estado del correo y envío de prueba en `/admin/status`
- [ ] Web
- [ ] Revisión de seguridad independiente
- [ ] `docs/spec`, arquitectura, `docs/instalacion.md`, `.env.example` y `AGENTS.md`

## Verificación

- `mail.int.test.ts`, `mail-account.int.test.ts` y `notification-preferences.int.test.ts` contra un
  servidor SMTP falso local; pruebas unitarias de composición, TLS y entorno; e2e de la web.
- Ningún proveedor de correo real se ha probado.
