# Cinco arreglos en núcleo, Gastos y Listas

- **Estado:** aplicado (PR #77)

## Por qué

Cuatro comportamientos no cumplen lo decidido el 2026-12-20: una serie que deja de crear gastos no
avisa a nadie, un hogar nuevo empieza sin lista de la compra, la actividad sigue enseñando el nombre
de una lista que pasó a privada y los descriptores piden permisos que ya son del núcleo. Además, el
CI mide 0 MB en la imagen de arm64, así que su límite no protege nada.

## RF afectados

- `RF-GAS-51`: se implementa el CA13 (aviso de serie sin crear).
- `RF-GAS-60`: se implementa el aviso de la serie sin crear, solo dentro de fogarr.
- `RF-LIS-06`: la lista «Compra» se crea también al crear el hogar.
- `RF-NUC-57`: la preparación del módulo corre al crear el hogar y dentro de la transacción.
- `RF-LIS-02`, `RF-NUC-110`: lo anotado de una lista que pasó a privada deja de verse.
- `RF-NUC-56`, `RF-NUC-60`: Mascotas se puede activar en `PERSONAL` y `GROUP`; nace desactivado.

## Alcance

- **Contrato:** sin cambios. **Esquema:** `expenses/0013` añade `failureNotifiedAt` a la serie.
- **Gastos:** la marca y el aviso, en una transacción. `notify` admite `push: false`.
- **Hogares:** un solo camino para crear un hogar (`insertOwnedHousehold`), que prepara sus módulos.
  Activar un módulo ejecuta su `lifecycle` en la misma transacción: si falla, no queda activo.
- **Actividad:** puerto `providers.visibility`. El módulo aporta una subconsulta con lo que SÍ ve el
  miembro y el núcleo la pone en el `WHERE`, así que el cursor y el tamaño de página no cambian.
  Al pasar una lista privada al hogar solo se anota ese paso, no cómo se llamaba.
- **Descriptores:** tipos de hogar de Mascotas; nivel `queue` en Mascotas, Vehículos y Mantenimiento;
  fuera `pets.contact.*`, `pets.document.*`, `maintenance.provider.*` y la entrada «Proveedores».
- **CI:** `image:check` desempaqueta la imagen antes de medirla; un tamaño nulo es un error.

## Decisiones (confirmadas el 2026-12-20)

- [x] Si una lista se borra siendo privada, lo que se anotó cuando era del hogar no vuelve a verse
  para nadie, tampoco para quien la borró. Lo contrario descubriría su nombre al borrarla.
- [x] Una serie que ya estaba marcada al actualizar avisa UNA vez, en la siguiente pasada del trabajo;
  después, un aviso por fallo. Lo recuerda la serie, no el aviso, que se borra a los 90 días.

## Fuera de alcance

- Crear «Compra» en los hogares que ya existen sin listas.
- Contactos y documentos del núcleo, y cualquier pantalla o cola de los tres módulos.
- La aplicación: no se toca. Le falta la pantalla «Abrir en la web» de `/expenses/recurring`: al
  tocar allí el aviso de la serie, hoy se abre el detalle de un gasto que no existe.

## Tareas

- [x] Aviso «Gasto recurrente sin crear»
- [x] Preparación de los módulos al crear un hogar
- [x] Visibilidad en la actividad
- [x] Descriptores
- [x] Medición de la imagen de arm64
- [x] Texto de `docs/spec`: lo incorpora la PR 71

## Verificación

- `expenses-budgets-recurring.int.test.ts`, `lists.int.test.ts`, `households.int.test.ts`,
  `auth.int.test.ts`, `sso.int.test.ts`, `invites.int.test.ts`, `activity.int.test.ts` y `registry.test.ts`.
- `pnpm api:check` sin cambios en `openapi.json`.
- El tamaño de arm64 en el registro del CI.
