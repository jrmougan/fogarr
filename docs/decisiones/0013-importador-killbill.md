# 0013: Importador de killbill: decisiones conservadoras y contradicciones resueltas

- **Estado:** aplicado. Las decisiones del apartado 2 están **confirmadas por el mantenedor el 2026-12-18**, salvo la 6 (Listas), confirmada el 2026-12-20, y la 5, superada.
- **Fecha:** 2026-12-10
- **Ámbito:** `apps/server/scripts/import-killbill/`, `docs/spec/07-migracion-desde-killbill.md`. Cambio: [`docs/cambios/2026-12-10-importador-killbill.md`](../cambios/2026-12-10-importador-killbill.md).

## 1. Contexto

`fogarr import-killbill` se implementó según `07`, contrastándolo con el código de killbill
(solo lectura, sin datos reales). Donde la especificación pedía una decisión del mantenedor,
se tomó la opción conservadora. Donde dos documentos se contradecían, se corrigió uno de
ellos en el mismo cambio.

## 2. Decisiones conservadoras

1. **Presupuestos** (pregunta 8 de `02`, 4 de `07`): cada mes migra como regla de un mes.
   El último de cada categoría queda indefinido solo si es del mes de la importación o del
   anterior (`A-BUDGET-SKIPPED`).
2. **Partes negativas** (pregunta 9 de `02`): son bloqueantes (`B-SPLIT-NEGATIVE`). Se
   corrigen en killbill y se repite la simulación.
3. **Conexión a MySQL**: la herramienta no activa `allowPublicKeyRetrieval`. La guía del
   ensayo lo usa solo contra un MySQL temporal local. Contra cualquier otro, TLS.
4. **Réplicas con dispositivos emparejados** (supuesto 5 de `07`): se incrementa
   `syncRevision` de cada hogar tocado y se vacía su `core_sync_change`, con
   `A-DEVICES-PAIRED`.
5. *Superada (`docs/cambios/2026-12-11-importador-tickets.md`: la copia ya existe).* **Copia de los tickets aplazada**: con `--uploads` y ficheros encontrados, la importación
   real termina con el código 4. El ensayo usa `--skip-uploads`.
6. *Confirmada por el mantenedor el 2026-12-20.* **Palabras clave de pasillos** copiadas tal cual de killbill, «empanada» incluida. La
   regla de palabra o prefijo (RF-LIS-14 CA3) ya evita el falso positivo por «pan». Se
   pierden las palabras que el MVP había añadido.
7. **Versión de MySQL de las pruebas**: `mysql:8.0.46`. No se ha podido comprobar la del
   MySQL de producción de killbill: su `docker-compose.yml` usa un servicio externo.

8. **Contraseñas al repetir la importación** (decisión del mantenedor, 2026-12-23): se respeta la
   cambiada en fogarr y, si no se puede saber, también. La señal es `core_account.updatedAt`, que
   el re-hash al entrar ya no mueve. No se usa `core_security_event`: no dice nada de los cambios
   anteriores a que se anoten. Detalle en `07`, apartado 7, y en
   [`docs/cambios/2026-12-20-importador-respeta-contrasena.md`](../cambios/2026-12-20-importador-respeta-contrasena.md).

9. **Miembros y perfil al repetir la importación** (decisión del mantenedor, 2026-12-23): manda lo
   cambiado en fogarr, campo a campo, y lo no tocado sigue llegando. La señal es una huella de lo
   importado, dentro del estado de la importación; no hace falta ninguna tabla. Detalle en `07`, 8.3, y en
   [`docs/cambios/2026-12-23-importador-respeta-fogarr.md`](../cambios/2026-12-23-importador-respeta-fogarr.md).

10. **Listas, hogar y categorías al repetir la importación** (decisión del mantenedor, 2026-12-23): la misma
   regla que en la 9. Quién ve una lista no lo escribe nunca una importación repetida, sepa o no si
   alguien lo cambió; y lo borrado en fogarr no vuelve. Los gastos quedan fuera: los manda killbill. Qué manda en
   cada dato está en una sola tabla, en `07`, 8.3; las decisiones, confirmadas el
   2026-12-24, en [`docs/cambios/2026-12-23-importador-respeta-listas.md`](../cambios/2026-12-23-importador-respeta-listas.md).

11. **Lo borrado en fogarr no vuelve, tampoco cuentas y hogares** (decisión del mantenedor, 2026-12-24). De quien
   borró su cuenta solo se guarda el identificador de killbill. Una etiqueta borrada tampoco vuelve y sus gastos
   llegan sin ella, a diferencia de una categoría, que sus gastos necesitan. V-1 no se relaja: si hay gastos
   nuevos en fogarr en un hogar importado, la importación se detiene. Detalle en `07`, 8.3, y en
   [`docs/cambios/2026-12-24-importador-borrados-y-esquema.md`](../cambios/2026-12-24-importador-borrados-y-esquema.md).

12. **Las series recurrentes al repetir la importación** (decisión del mantenedor, 2026-12-24): la misma regla que en la
   9. El importe va con su reparto y la regla con sus fechas, para que nunca se mezclen los dos lados. Los gastos ya creados los
   sigue mandando killbill, y el que crean los dos queda una vez. Detalle en `07`, 8.3, y en
   [`docs/cambios/2026-12-24-importador-respeta-series.md`](../cambios/2026-12-24-importador-respeta-series.md).

13. **Los gastos recurrentes los crea solo killbill hasta el cambio definitivo** (decisión del mantenedor, 2026-12-24). Cada serie importada
   espera a killbill con una marca propia, no con una pausa, y `--finalize` pasa de solo sellar a importar por última vez, activar y sellar.
   Detalle en `07`, 8.3, y en [`docs/cambios/2026-12-24-importador-solo-killbill-crea.md`](../cambios/2026-12-24-importador-solo-killbill-crea.md).

## 3. Contradicciones encontradas y cómo se resolvieron

| Dónde | Contradicción | Resolución |
|---|---|---|
| `01` §8.4 y `07` §4.3 | Hogar sin miembros activos: «como `ARCHIVED`» frente a «con su estado y `A-EMPTY-SPACE`» | Manda `07`; se corrige `01` |
| `01` §8.4 y `07` §4.2 | Avatar con imagen → adjunto, frente a solo emoji | No se migra por ahora (`A-AVATAR-IMAGE`); se corrige `01` |
| `03` §4.6 y RF-LIS-14 CA3 | «Copiar tal cual» frente a «Empanada ya no cae en panadería» | Se copia tal cual; el ejemplo de CA3 pasa a «Pantalones» |
| `07` §8.6 y `AGENTS.md` | `mysql2` como dependencia de desarrollo frente a opcional | Opcional (`optionalDependencies`); se corrige `07` |
| `07` §4.11 y el `CHECK` de destino | Serie con importe ≤ 0 migrada como `ENDED` frente a `amountCents > 0` | Sin plantilla y con importe ≤ 0, se omite con `A-SERIES-NO-TEMPLATE` |
| `07` §4.12 y `normalizeTagName` | «Difieren en tildes» se fusionan, pero la función no quita tildes; la colación de MySQL ya impide duplicados compartidos | Se aclara en `07`; no se cambia la función |
| `01` RF-NUC-110 y `07` §5 | Solo el bus escribe `core_activity`, frente a una entrada por hogar de la importación | Excepción explícita en `07` §5 |
| `07` §4.13 y el esquema | `lists_item_history` no existía; desde la API revisión 53 existe, sin sembrar | Aplazado (`07` §8.7, `03` §4.8) |
| `07` §8.5 | `A-POLICY` listado sin regla que lo produzca | Marcado como reservado |
| `07` §4.2, §4.4, §6 y §8.5 | Casos sin código: avatar con imagen, usuario sin correo, estilo fuera del registro, tipo de fichero no admitido, importe no entero, enumerado desconocido | Códigos nuevos `A-AVATAR-IMAGE`, `A-NO-EMAIL`, `A-CATEGORY-STYLE`, `A-RECEIPT-TYPE`, `B-AMOUNT-FORMAT` y `B-ENUM` |

## 4. Correcciones de fogarr contrastadas con killbill

Las tres primeras (huella, pasillos, paleta e iconos) cambian un comportamiento que ya estaba en `main`, aunque no publicado: no hay
ninguna etiqueta `v*`. Se anotan en `CHANGELOG.md` («Cambiado»).

- **Huella de CSV** (RF-GAS-53 CA4): killbill calcula la huella con el concepto solo
  recortado. fogarr colapsaba además los espacios internos. Ahora se calcula como killbill
  y el concepto se guarda colapsado. Siguen siendo incompatibles, y se acepta, los conceptos
  con caracteres de control o de más de 200 caracteres.
- **Palabras clave de pasillos**: la lista de killbill, con las claves traducidas.
- **Paleta**: los 20 colores de killbill. La del MVP difería en 12. `pets`, `vehicle` y
  `home` pasan a `#eab308`, `#0ea5e9` y `#84cc16`.
- **Iconos**: se añaden los 12 del registro de killbill que faltaban.
- **Desempate del céntimo** (RF-GAS-16 CA1): no cambia la regla. Se garantiza en la
  migración (`A-JOINEDAT-TIE`).
