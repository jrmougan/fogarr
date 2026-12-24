# Repetir la importación de killbill no devuelve lo borrado en fogarr, y admite el killbill actual

- **Estado:** aplicado (PR #111)

## Por qué

Repetir `fogarr import-killbill` volvía a crear las cuentas y los hogares borrados en fogarr, y habría devuelto al hogar
personal un gasto ya pasado a uno compartido. Además, la herramienta se negaba a leer un killbill con migraciones
posteriores a julio de 2026. El mantenedor decidió el 2026-12-24 que lo borrado en fogarr no vuelve. Amplía
[`2026-12-23-importador-respeta-listas.md`](2026-12-23-importador-respeta-listas.md).

## RF afectados

- `RF-GAS-59`: cambia CA2. Qué manda en cada dato: tabla de `docs/spec/07-migracion-desde-killbill.md`, 8.3.
- `RF-NUC-17`, `RF-NUC-28` y `RF-GAS-08`: no cambian; la importación los respeta.
- `RF-LIS-33`: las cantidades decimales de killbill llegan con tres decimales.

## Alcance

Solo el importador (`apps/server/scripts/import-killbill/`). Sin migraciones ni cambios en el contrato de la API.

- **Señal:** se importó y ya no está. Los identificadores importados se guardaban ya en todas las versiones.
- **Datos de quien borró su cuenta:** se guarda solo su identificador de killbill. Las huellas de sus fichas y los
  identificadores de su hogar personal se quitan del estado; el informe la nombra por ese id.
- **Hogar a la espera de borrarse:** sustituye al bloqueante `B-HOUSEHOLD-REMOVAL` de
  [`2026-12-23-borrar-hogar-con-plazo.md`](2026-12-23-borrar-hogar-con-plazo.md): se omite y lo demás se importa.
- **Etiquetas:** la huella por campo de categorías y listas.
- **Versiones de killbill:** siete, una a una (`07`, 8.2). Lo desconocido se sigue rechazando.

## Decisiones conservadoras (confirmadas por el mantenedor el 2026-12-24)

1. **Un hogar a la espera de borrarse no detiene la importación: se deja como está.** Ejemplo: cierras «Piso» el lunes
   y repites la importación el martes. «Casa» se pone al día y «Piso» no se toca. Si lo recuperas el jueves, la
   importación siguiente le trae lo que faltaba.
2. **En un hogar nuevo de killbill, quien borró su cuenta sale como «Antiguo miembro», aunque eligiera conservar su
   nombre.** Ejemplo: Dani borró su cuenta en fogarr y después lo añaden en killbill a «Viaje». En fogarr, «Viaje»
   tiene un «Antiguo miembro» de baja, con sus gastos. En los hogares donde ya estaba, sigue el nombre que eligió.
3. **Si en ese hogar nuevo solo mandaba esa persona, pasa a mandar quien lleve más tiempo.** Ejemplo: Dani creó
   «Viaje» en killbill con Ana. En fogarr, Ana es la propietaria, y el informe lo dice (`A-OWNER-KEPT`).
4. **Quien borró su cuenta y se registra otra vez con el mismo correo empieza de cero.** Ejemplo: Dani vuelve a fogarr con su
   correo. La importación ya no se detiene por ese correo, y no une la cuenta nueva a sus fichas antiguas.
5. **Una etiqueta de killbill que se llama como una creada en fogarr usa la de fogarr.** Ejemplo: creas «Viaje» en
   fogarr y luego alguien la crea en killbill. Hay una sola «Viaje», con los gastos de killbill dentro.
6. **La serie de un gasto trasladado no se importa de nuevo, pero los gastos que killbill siga creando sí llegan al hogar
   personal.** Ejemplo: pasas a «Casa» tu gasto mensual de internet. Si no terminas la serie en killbill, el
   mes siguiente aparece otro en tu hogar personal. El informe pide terminarla allí.

7. **Un hogar nuevo de killbill en el que solo queda gente que borró su cuenta no se importa.** Ejemplo: Dani borró su cuenta y
   crea en killbill «Viaje de Dani», solo para sí. En fogarr nadie podría abrirlo ni borrarlo, así que no llega. Si más
   tarde entra Ana, llega entero.

## Límites conocidos

- Un gasto pasado a un hogar compartido **que también se importa** es un gasto nuevo de fogarr: V-1 detiene la
  importación, como decidió el mantenedor.
- Borrar una cuenta en fogarr no la borra de killbill: mientras exista allí, su copia sigue teniendo los datos.
- La herramienta lee una sola carpeta de fotos, y el killbill reciente puede tenerlas en dos (guía del ensayo).

## Fuera de alcance

- Los gastos importados que se borren o editen en fogarr: los sigue mandando killbill.

## Tareas

- [x] Exclusiones del plan, etiquetas, estado y verificación.
- [x] Versiones de killbill y cantidades decimales.
- [x] Informe, especificación, decisión `0013`, guía del ensayo y registro de cambios.

## Verificación

- `import-killbill.test.ts` y `fogarr-changes.test.ts`: las reglas, sin bases de datos.
- `import-killbill.int.test.ts` (MySQL 8.0 y PostgreSQL reales): cada caso con doble importación, y una importación con
  cada versión admitida de killbill.
