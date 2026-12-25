# Hasta el cambio definitivo, los gastos repetidos de killbill solo los crea killbill

- **Estado:** aplicado (PR #115)

## Por qué

Mientras killbill y fogarr funcionan a la vez, los dos creaban el gasto de cada mes de una serie importada. En un hogar
compartido bastaba con que fogarr lo hiciera antes para que la siguiente importación se detuviera (V-1); si no eran iguales, también
(`B-OCCURRENCE`). El mantenedor decidió el 2026-12-24: «que solo los cree killbill».

## RF afectados

- `RF-GAS-59`: CA6 nuevo y CA2 precisado.
- `RF-GAS-08` CA5, `RF-GAS-51` CA12 y `RF-GAS-52` CA1 y CA2: qué cambia en una serie que aún crea killbill.

## Alcance

- **Marca `awaitsImport`** en `expenses_recurring_series` (migración `expenses/0016`). La pone el importador en toda serie de killbill, en
  hogares compartidos y personales, y el trabajo de recurrentes no toca las que la llevan.
- **Al actualizar**, la migración marca las series de quien ya importó y no ha hecho el cambio definitivo. No hay que hacer nada.
- **`fogarr import-killbill --finalize`** es el cambio definitivo: importa por última vez y, solo si termina con el código 0, quita la marca y
  sella en una transacción. Desde entonces importar se rechaza (código 3) y repetir la orden no hace nada (código 0). Ahora necesita `--source`
  y `--uploads`, como cualquier importación. `--skip-import` lo hace sin la última importación, para quien ya usa fogarr de verdad y no puede pasar V-1.
- **La próxima fecha** la fija cada importación: la primera que no tiene ya su gasto. Al activar, el trabajo crea desde ella lo que falte, con su fecha.
- **Series que killbill ya no crea** (las terminó, las borró o borró su hogar) y en fogarr siguen activas: el cambio definitivo las deja en
  pausa y el informe las nombra. Reanudarlas no crea lo atrasado.
- **`--finalize` no se hace a medias**: tampoco si hay un hogar a la espera de borrarse (`B-HOUSEHOLD-REMOVAL`) ni si quedan tickets por
  copiar (código 4), porque después ya no podrían llegar.
- **Compartir en killbill un gasto ya importado** ya no rompe la importación: el gasto, y su serie, pasan al otro hogar. Si en fogarr
  tiene una foto, un documento, un coste o un tutor, se detiene y lo dice (`B-EXPENSE-HOUSEHOLD`).
- **Un gasto de una serie pasado a compartido en fogarr** no vuelve al personal, tampoco si lo había creado fogarr: el rastro guarda su serie y su fecha.
- **API, revisión 55**: `awaitsImport` en la serie y en la `recurrence` de un gasto, y 409 `SERIES_AWAITS_IMPORT` al sustituirla.

## Decisiones conservadoras (confirmadas el 2026-12-25)

1. **La agenda anuncia el gasto, dice que lo crea killbill y no pone el importe.** Ejemplo: el 1 de enero sale «Alquiler (lo crea killbill)».
   Si Ana lo subió a 850 € solo en fogarr, killbill creará 800 €: enseñar cualquiera de los dos podría ser mentira.
2. **Pausarla o terminarla en fogarr no para a killbill.** Ejemplo: Ana pausa «Gimnasio» en fogarr; el de enero llega igual desde killbill. La pausa vale desde el cambio definitivo.
3. **«Terminar y crear otra igual» no se ofrece en ellas.** Con ella, killbill crearía el gasto viejo y fogarr el nuevo.
4. **Pasar a compartido su primer gasto ya no se lleva la serie.** Ejemplo: Ana pasa «Internet, 20 €» de su hogar personal al piso:
   pasa ese gasto, y los siguientes siguen llegando al personal.

5. **Lo que killbill ya no creaba queda en pausa, no activo.** Ejemplo: killbill terminó «Gimnasio, 30 €» en marzo y en fogarr seguía activo.
   El día del cambio queda en pausa y el informe pide decidir: reanudarlo o terminarlo.

## Límites conocidos

- Con otra periodicidad puesta en fogarr, hasta el cambio definitivo valen las fechas de killbill; después, las de fogarr posteriores al
  último gasto de killbill.
- Un gasto que creó una versión anterior de fogarr puede quedar repetido en el hogar personal si se pasó a compartido antes de actualizar, o
  si su serie se comparte después en killbill: hay que borrar uno.
- Al compartir en killbill un gasto con su serie, de lo cambiado en fogarr en esa serie solo se conserva que esté en pausa o terminada.
- No se comprueba que killbill esté parado: lo que cree después no llega.

## Fuera de alcance

- La aplicación: no tiene pantalla de series.

## Tareas

- [x] Marca, migración, `--finalize`, API, web, agenda, MCP y documentación.

## Verificación

`series.test.ts`, `import-killbill.test.ts` y `recurring.test.tsx`, sin bases de datos; `import-killbill.int.test.ts`, con MySQL 8.0 y
PostgreSQL reales: el trastero del 1 de enero, actualizar, un cambio definitivo que falla, otro con dos meses de retraso y su repetición.
