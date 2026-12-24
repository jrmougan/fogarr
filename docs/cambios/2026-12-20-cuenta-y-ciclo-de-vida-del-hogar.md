# Cuenta, sesiones y ciclo de vida del hogar

- **Estado:** aplicado (PR #101)

## Por qué

Hoy nadie puede borrar su cuenta ni un hogar, ver dónde tiene la sesión abierta o leer su historial
de seguridad, y quien administra un hogar no puede dar cuenta a un miembro que no la tenía. Son las
acciones más destructivas de fogarr: han de ser difíciles de hacer sin querer y no dejar restos.

## RF afectados

- `RF-NUC-14`, `RF-NUC-17`, `RF-NUC-26`, `RF-NUC-28`, `RF-NUC-33`, `RF-NUC-141`: se implementan.
- `RF-NUC-172`: se implementa salvo el correo (RF-NUC-92 no existe).
- `RF-NUC-35`: se implementa transferir la propiedad.
- `RF-NUC-156`: se implementa la pantalla del historial de seguridad.
- `RF-NUC-17`, `RF-NUC-28`, `RF-NUC-33`: se precisan en `docs/spec/01-nucleo.md`.

## Alcance

- **Confirmar quién eres** (`@/core/identity`): borrar la cuenta o un hogar pide la contraseña EN la
  propia petición, con límite por usuario, y se vuelve a comprobar dentro de la transacción. Sin
  contraseña (solo SSO): haber entrado hace menos de 10 minutos. No toca ni abre la confirmación de
  `/admin` (`adminConfirmedAt`).
- **Borrar mi cuenta** (`@/core/account`): se borra la fila de `core_user`, su hogar personal y todas
  sus credenciales. En los demás hogares queda el miembro, `LEFT` y sin cuenta; ningún gasto, asiento
  ni saldo cambia.
- **Borrar un hogar** (`@/core/household-removal`): inmediato, en una transacción. Los ficheros los
  borra el trabajo `core.household.purgeFiles` a partir de `core_household_removal`.
- **Vincular una cuenta**: la invitación lleva `claimMemberId`; un uso, el rol que ya tiene el miembro.
- **Sesiones**, **historial**, **claves de solo lectura**, **GROUP → HOME** y **transferir**.
- **Esquema** (`core/0025`): `core_session.lastSeenAt`, `core_api_key.readOnly`, un CHECK en
  `core_household_invite` y la tabla global `core_household_removal`.

## Fuera de alcance

- La aplicación, el correo, separar una cuenta de un miembro ya vinculado y borrar cuentas ajenas
  desde `/admin`.
- Las copias de seguridad anteriores: siguen llevando lo borrado hasta que rotan.

## Decisiones confirmadas (2026-12-23)

- No se borra la cuenta de la única persona propietaria de un hogar (tampoco si está sola en él o
  archivado, ni si la otra propietaria tiene la cuenta desactivada) ni la de quien administra en solitario.
- Quien borra su cuenta elige: conservar su nombre (por defecto) o «Antiguo miembro». Si se registra
  otra vez, no recupera su ficha.
- Sus listas privadas de hogares compartidos quedan archivadas y ocultas; no se borran.
- Borrar un hogar avisa a los demás en su hogar personal.
- Borrar un hogar o la cuenta, o ceder la propiedad, pide la contraseña cada vez; con solo SSO, haber entrado hace menos de 10 minutos.
- Quien cede la propiedad queda como administrador.
- Una clave de API no puede dar la propiedad de un hogar.
- La invitación de vínculo la crean `OWNER` y `ADMIN`, solo para fichas activas sin cuenta, y vale una vez.
  Sin sesión no se ve el nombre; un vínculo equivocado solo se arregla expulsando.
- Las claves nuevas nacen con lectura y escritura. Una de solo lectura no marca avisos como leídos.
- El historial dice que algo lo hizo «un administrador», sin quién ni desde dónde.
- Convertir un grupo en hogar no activa módulos ni se deshace.

## Cambia después

- Borrar un hogar es aquí inmediato. `2026-12-23-borrar-hogar-con-plazo.md` le pone 7 días para arrepentirse.

## Límites conocidos

- Una petición en vuelo puede dejar una fila de idempotencia (30 días), y los trabajos ya encolados
  conservan identificadores hasta que se purgan.
- `admin.householdQuotaSet` conserva el identificador del hogar borrado, como auditoría.
- Un dispositivo de una cuenta borrada recibe 401 `UNAUTHORIZED`, no `DEVICE_REVOKED`.

## Tareas

- [x] Contrato, migración y primitivas compartidas.
- [x] Cuenta: sesiones, historial, borrado, claves de solo lectura y aviso.
- [x] Hogar: borrado con sus ficheros, tipo, propiedad y vincular miembro.
- [x] Web y e2e.
- [x] Revisión de seguridad independiente.

## Verificación

- Integración por requisito; prueba que recorre todas las tablas de hogar; `verify-ledger` antes y
  después de borrar una cuenta; e2e de los borrados.
