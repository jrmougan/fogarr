# Administrar la instalación desde la web (`/admin`)

- **Estado:** aplicado (PR #96)

## Por qué

Hoy crear una cuenta, ayudar a quien ha perdido la contraseña, saber si las copias funcionan o
hacer una exige una consola. Quien instala fogarr sin conocer a su autor no debería necesitarla
en el día a día (`docs/decisiones/0014`).

## RF afectados

- `RF-NUC-05`, `RF-NUC-18`, `RF-NUC-68` y `RF-NUC-133`: se implementan.
- `RF-NUC-67`: la parte de `/admin`. `RF-NUC-22` (`householdCreation`) y `RF-NUC-77` (cuota): se implementan.
- `RF-NUC-10`, `RF-NUC-13` y `RF-NUC-15`: dejan de depender solo de la CLI.

## Alcance

- **Guarda.** `meta({ admin: true })`: sesión web de un administrador activo, leído de la base de
  datos en cada petición. A lo demás (sin sesión, dispositivo, clave de API, no administrador), el
  404 de una ruta desconocida, ANTES de leer el cuerpo. Cada servicio lo repite.
- **Contrato** (revisión 43): `adminUsers`, `adminDevices`, `adminHouseholds`, `adminSettings`,
  `adminBackups` y `adminStatus` (`packages/core/src/contract/admin.ts`).
- **Esquema** (`core/0021`): `core_household.attachmentQuotaMb`.
- **Desactivar** cierra sesiones, dispositivos, claves de API, enlaces pendientes e invitaciones en la misma
  transacción; una cuenta desactivada no puede abrir sesión, y falla como una contraseña incorrecta.
- **Al menos un administrador**: los cambios van en fila (bloqueo consultivo) y vuelven a comprobar
  dentro que quien los pide sigue administrando. Solo cuenta quien ya tiene con qué entrar. Reimportar desde
  killbill deja de cambiar quién administra.
- **Historial de seguridad**: cada acción deja una fila `admin.…` en la cuenta afectada con quién la
  hizo. Un enlace de contraseña, quitar el segundo factor, desvincular un dispositivo y reactivar
  avisan además a la persona, en su hogar personal.
- **Copias**: la petición solo encola `core.backup.manual`. Sin descarga, borrado ni restauración.
- **Estado**: cada comprobación da un motivo de una lista cerrada; el texto y qué hacer los pone la web.
  El trabajador se vigila con un latido (`core.worker.heartbeat`, cada minuto).

## Fuera de alcance

- Correo (RF-NUC-92), pantalla del historial de seguridad, sesiones activas (RF-NUC-14), borrar
  cuentas, CLI `user create`/`set-admin`/`household` y la aplicación (`/admin` es solo web).
- Comprobar que una clave de lectura de tickets funciona o que hay una versión nueva: serían
  llamadas externas.

## Riesgo asumido

Quien administra puede generar un enlace de contraseña y quitar el segundo factor, así que PODRÍA
entrar en una cuenta ajena; quien tiene el servidor ya puede con la base de datos. No se impide: se
deja constancia y se avisa a la persona. El aviso no es una garantía: dentro de la cuenta se puede
marcar como leído. `GET /api/v1/openapi.json` es público y enumera las rutas de `/admin`: describe el
programa, igual en todas las instalaciones, no quién administra esta.

## Decisiones por confirmar

- [ ] El enlace de una cuenta nueva vale 24 horas; el de restablecer, 1 hora.
- [ ] Nadie puede desactivar su propia cuenta; sí dejar de administrar si queda otra persona.
- [ ] La persona afectada recibe un aviso por las cuatro acciones anteriores.
- [ ] Desactivar una cuenta no la saca de sus hogares ni cambia sus gastos; quien administra ve en
      cuántos es la única propietaria, no en cuáles.
- [ ] La lista de hogares enseña su nombre (también el de los personales, con su dueño).
- [ ] Sin cuota por defecto. Al fijarla no se borra nada: solo se rechazan las subidas nuevas.
- [ ] Pedir una copia desde la web no incluye los ficheros adjuntos.
- [ ] Al desactivar una cuenta se anulan las invitaciones que había creado; reactivarla no las recupera.
- [ ] Las copias pedidas a mano no se borran solas ni desde la web (como mucho, 6 por hora); el estado avisa
      si falta disco.
- [ ] No se vuelve a pedir la contraseña para las acciones sensibles.

## Tareas

- [x] Contrato, guarda y migración.
- [x] Usuarios y dispositivos, con la revocación y el rechazo del inicio de sesión.
- [x] Estado, copias, hogares, ajustes y cuota.
- [x] Web `/admin/{status,users,households,backups,settings}`.
- [x] Revisión de seguridad independiente.

## Verificación

- Integración por requisito, con dos administradores que se retiran a la vez y las tres credenciales
  que no valen; e2e de crear una cuenta, usar su enlace y desactivarla.
- `pnpm check`, `pnpm build`, `pnpm test:int` y `pnpm test:e2e`.
