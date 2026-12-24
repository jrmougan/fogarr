# Repetir la importación de killbill respeta las listas, el hogar y las categorías cambiados en fogarr

- **Estado:** aplicado (PR #105)

## Por qué

Repetir `fogarr import-killbill` volvía a enseñar a todo el hogar una lista que alguien había hecho privada, y
deshacía los cambios de nombre, estado y marcas. El mantenedor decidió el 2026-12-23 que también en listas,
hogar y categorías manda lo hecho en fogarr. Amplía
[`2026-12-23-importador-respeta-fogarr.md`](2026-12-23-importador-respeta-fogarr.md), con la misma señal.

## RF afectados

- `RF-GAS-59`: cambia CA2. Qué manda en cada dato: tabla de `docs/spec/07-migracion-desde-killbill.md`, 8.3.
- `RF-LIS-02` y `RF-LIS-15`: no cambian; la importación los respeta.

## Alcance

Solo el importador (`apps/server/scripts/import-killbill/`). Sin migraciones ni cambios en el contrato de la API.

- **Privacidad:** en killbill no hay listas privadas, así que la visibilidad solo puede venir de fogarr. La
  importación no la escribe en una lista que ya existe, sin mirar huellas. V-5 lo comprueba además al final.
- **Lo editable:** huella por campo, como en miembros y perfil.
- **Lo borrado:** lo importado que ya no está se borró en fogarr. Los identificadores se guardaban ya.
- **Sin el estado de la importación** no se sabe qué se borró: si faltara y ya hubiera hogares importados, no se
  importa nada (`B-STATE-MISSING`).
- **V-4** cuenta solo los artículos importados. Añadir artículos en fogarr deja de detener la importación.

## Decisiones conservadoras (confirmadas el 2026-12-24)

1. **Lo borrado en killbill se queda en fogarr.** Ejemplo: en killbill vacías la lista de la compra; al repetir, esos
   artículos siguen en fogarr y salen en el informe. Es la regla que ya había (`A-STALE`), pero antes esa
   importación se detenía y ahora se confirma.
2. **Una categoría borrada en fogarr vuelve si la usa un gasto de killbill.** Ejemplo: borras «Limpieza» pasando
   sus gastos a «Casa»; al repetir, los gastos vuelven a «Limpieza», porque los gastos los manda killbill.
3. **La marca de un artículo, una vez tocada en fogarr, es de fogarr.** Ejemplo: marcas la leche en fogarr y la semana
   siguiente la desmarcan en killbill; en fogarr sigue marcada.
4. **Los artículos nuevos de killbill entran en la lista aunque ahora sea privada.** Ejemplo: Ana hizo privada
   «Compra»; Hugo añade pan en killbill. El pan entra en la lista de Ana y Hugo no la ve en fogarr.

## V-1 no se ha relajado

El mantenedor decidió el 2026-12-24 dejarla así: la importación se detiene si hay gastos nuevos en fogarr.

Hoy un gasto o un pago hecho en fogarr en un hogar compartido importado detiene la importación. Hay una
forma que parece segura, sin implementar: comparar el saldo de lo importado por separado y exigir que lo añadido
en fogarr cuadre por su cuenta. Ejemplo: killbill dice que Ana debe 20 €; en fogarr alguien apuntó una cena por la
que Ana debe 5 € más. Se comprobaría 20 € = 20 € en lo importado y que la cena suma cero, y el saldo quedaría en 25 €.
Solo vale para gastos y pagos **nuevos** de fogarr. Un pago importado que se confirme o anule allí seguiría deteniendo
la importación: no se puede saber cuál de los dos estados es el bueno.

## Fuera de alcance

- Gastos, liquidaciones, series y presupuestos: los sigue mandando killbill.
- Un hogar o una cuenta borrados y las etiquetas: resuelto después en
  [`2026-12-24-importador-borrados-y-esquema.md`](2026-12-24-importador-borrados-y-esquema.md). Con este cambio: la importación los vuelve a crear, el hogar sin las listas que ya se
  hubieran importado. Ejemplo: Dani borra su cuenta en fogarr; al repetir vuelve a existir, con su correo y su
  contraseña de killbill, y unida a sus antiguas fichas de miembro. Es anterior a este cambio.
- Las listas privadas que una importación con una versión anterior ya dejó a la vista: no se puede detectar.

## Tareas

- [x] Fusión, borrados, bajas y verificación.
- [x] Informe y avisos.
- [x] Especificación, decisión `0013`, guía del ensayo y registro de cambios.

## Verificación

- `fogarr-changes.test.ts`: la fusión y los borrados, sin bases de datos.
- `import-killbill.int.test.ts` (MySQL 8.0 y PostgreSQL reales): cada caso con doble importación, y la lista
  privada con huella, sin huella y sin estado, vista desde la sesión de otro miembro.
