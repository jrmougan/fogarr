# Repetir la importación de killbill respeta los miembros y el perfil cambiados en fogarr

- **Estado:** aplicado (PR #102)

## Por qué

Repetir `fogarr import-killbill` devolvía el acceso a quien se había expulsado en fogarr, deshacía los
cambios de papel y volvía a poner el nombre de killbill. El mantenedor decidió el 2026-12-23 que en
miembros, papeles y perfil manda lo hecho en fogarr, y que lo no tocado siga llegando de killbill.

## RF afectados

- `RF-GAS-59`: cambia CA2. Detalle en `docs/spec/07-migracion-desde-killbill.md`, apartados 8.3, 8.4, 8.5 y V-5.
- `RF-NUC-35`: no cambia; la importación lo respeta al juntar las bajas de los dos lados.

## La señal

La importación guarda en su estado (`core_instance_setting`, `import.killbill`) una huella de lo que deja
en cada campo. En la pasada siguiente, si el campo ya no coincide con ella, alguien lo cambió en fogarr.

- Es por campo: cambiar el nombre no congela el emoji ni el papel.
- No depende de que cada camino de escritura avise, como pasaría con la actividad o con `updatedAt`.
- No necesita migración, y la huella no deja otra copia del nombre.

## Decisiones conservadoras (confirmadas por el mantenedor el 2026-12-23)

1. **Lo cambiado en fogarr es de fogarr para siempre.** Ejemplo: Bea se cambia el nombre en fogarr en
   marzo y en killbill en abril; en fogarr sigue el de marzo.
2. **Sin propietario, se retiene al que había.** Ejemplo: en fogarr dejaste a Ana de miembro; en killbill
   Ana pasa a propietaria y Carlos se va. Carlos sigue de propietario en fogarr hasta que haya otro, y el
   informe pide decidir.
3. **Si no se puede saber, se conserva lo de fogarr.** Ejemplo: Hugo se importó con una versión anterior y
   cambió su idioma en fogarr; después cambia su nombre en killbill. Su nombre no se toca y el informe
   avisa. Vale también para una baja: seguiría con acceso hasta que alguien lo revise.

## Alcance

- Importador: fusión campo a campo de `core_user` y `core_member`, informe y avisos nuevos.
- `B-TARGET-MEMBER`: antes, el mismo caso acababa en un error de base de datos sin explicación.
- Se retira el asiento de un gasto que deja de mover saldo. Era un defecto anterior: una baja en killbill
  podía dejar V-1 en rojo e impedir toda la importación.
- Sin migraciones ni cambios en el contrato de la API.

## Fuera de alcance

- Lo demás del hogar (nombre y estado, categorías y listas): lo resuelve
  [`2026-12-23-importador-respeta-listas.md`](2026-12-23-importador-respeta-listas.md).
- Unir a una misma persona que entró en el hogar por fogarr y después también por killbill: la importación
  se detiene sin escribir nada (`B-TARGET-MEMBER`).
- Un cambio hecho y deshecho en fogarr entre dos importaciones: no se ve. Ejemplo: expulsas a Dani, lo
  readmites y en killbill se había ido; llega su baja.

## Tareas

- [x] Huellas, fusión campo a campo y propietario.
- [x] Informe, avisos y acciones manuales.
- [x] Especificación, decisión `0013`, guía del ensayo y registro de cambios.

## Verificación

- `fogarr-changes.test.ts`: la fusión y el propietario, sin bases de datos.
- `import-killbill.int.test.ts` (MySQL 8.0 y PostgreSQL reales): cada caso con doble importación, un gasto
  nuevo con un expulsado, `verify-ledger` y el estado de una versión anterior.
