# Repetir la importación de killbill respeta la contraseña cambiada en fogarr

- **Estado:** aplicado (PR #100)

## Por qué

`fogarr import-killbill` volvía a escribir la contraseña de killbill en cada pasada. Quien la hubiera
cambiado en fogarr entre un ensayo y el corte la perdía sin aviso. El mantenedor decidió el 2026-12-23
que se respete la cambiada en fogarr.

## RF afectados

- `RF-GAS-59`: cambia CA2 (relanzar tampoco pisa la contraseña). Detalle en
  `docs/spec/07-migracion-desde-killbill.md`, apartados 7, 8.3, 8.4, 8.5 y V-7.
- `RF-NUC-13`: no cambia; sus pruebas fijan ahora que cambiar o restablecer mueve `updatedAt`.

## Decisiones conservadoras (por confirmar)

1. **Si no se sabe, se conserva la de fogarr.** Ejemplo: Ana entró en fogarr en un ensayo con una versión
   anterior y no cambió nada; después cambia la contraseña en killbill. Al repetir la importación sigue
   valiendo en fogarr la antigua, y el informe lo dice.
2. **La de fogarr gana para siempre.** Ejemplo: Bea la cambia en fogarr en marzo y en killbill en abril;
   en fogarr sigue la de marzo.
3. **Quien estrenó contraseña en fogarr la conserva** aunque después se ponga una en killbill. Ejemplo:
   Hugo no tenía, usó un enlace y más tarde se la puso en killbill; en fogarr entra con la del enlace.

## Alcance

- Importador: qué filas se conservan, V-3 y V-7, aviso `A-PASSWORD-KEPT`, informe y acciones manuales.
- `core/auth/auth.ts`: el re-hash de bcrypt a scrypt al entrar deja de mover `core_account.updatedAt`.
- Sin migraciones ni cambios en el contrato de la API.

## Fuera de alcance

- Los demás datos de la cuenta que la importación vuelve a escribir (nombre, correo, idioma, imagen…):
  se le han contado al mantenedor y no cambian aquí.
- Usar `core_security_event` como señal: no cubre los cambios anteriores a que se anoten.

## Tareas

- [x] Señal: el re-hash no mueve `updatedAt`; pruebas del re-hash y de cada camino de cambio.
- [x] Importador: conservar, verificar e informar.
- [x] Especificación, decisión `0013`, guía del ensayo y registro de cambios.

## Verificación

- `import-killbill.int.test.ts` (MySQL 8.0 y PostgreSQL reales): sin cambiar, con y sin haber entrado,
  en dos pasadas; cambiada, restablecida y estrenada, en dos pasadas; caso dudoso.
- `auth.int.test.ts`, `account.int.test.ts` y `admin-users.int.test.ts`: la señal.
