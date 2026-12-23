# Cuenta, sesiones y ciclo de vida del hogar

- **Estado:** propuesto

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

## Decisiones por confirmar

- (se completan al cerrar)

## Tareas

- [ ] Contrato, migración y primitivas compartidas.
- [ ] Cuenta: sesiones, historial, borrado, claves de solo lectura y aviso.
- [ ] Hogar: borrado con sus ficheros, tipo, propiedad y vincular miembro.
- [ ] Web y e2e.
- [ ] Revisión de seguridad independiente.

## Verificación

- Integración por requisito; prueba que recorre todas las tablas de hogar; `verify-ledger` antes y
  después de borrar una cuenta; e2e de los borrados.
