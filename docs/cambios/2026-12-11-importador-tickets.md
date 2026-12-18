# Importador de killbill: copia de los tickets a adjuntos y V-6

- **Estado:** aplicado

## Por qué

`fogarr import-killbill` solo analizaba las fotos de los tickets. Con `--uploads`, la
importación real terminaba con el código 4, así que la única importación completa posible
era con `--skip-uploads`, y todos los gastos quedaban sin ticket. Es el bloqueante B1 del
informe de Gastos: RF-GAS-59 es MVP, CE-02 exige migrar las imágenes y el plan de corte
(`07` §9) exige V-1 a V-6 en verde.

## RF afectados

- `RF-GAS-59`: gana el CA5 (copia de los tickets, serie con un solo adjunto, reanudable y
  V-6). Se edita en `docs/spec/02-gastos.md`.
- `07-migracion-desde-killbill.md`: se precisan §6 (pasos 4 a 6) y §8.6 (V-6 y la lectura
  por la API). §8.5 gana `B-DISK-SPACE`. §8.7 deja de tener la fase 6 como aplazada.

## Alcance

- **Núcleo** (`apps/server/src/core/attachments/import.ts`):
  - `storeImportedImage`: tipo por el contenido, `normalizeImage` (WebP 82, 2560 px, sin
    metadatos, miniatura de 400 px) y colocación atómica. Es la canalización de `upload`,
    pero sin `HouseholdContext`, con el identificador que da quien importa.
  - `recordImportedAttachment`: escribe la fila y los enlaces en la transacción de quien
    llama.
  - `importedImageIntact`.
  - La clave de almacenamiento admite el guion bajo de `p_<userId>` y `kb_<hash>`
    (`03-tenancy-y-seguridad.md` §7, punto 5). Sin eso, un adjunto en un hogar personal
    migrado no se podía guardar.
- **Herramienta** (`apps/server/scripts/import-killbill/receipts.ts`, `run.ts`):
  - La fase 6 corre tras el `COMMIT`, con una transacción por fichero. En ella se escriben
    el adjunto, un enlace `receipt` por gasto y el puntero `receiptAttachmentId`. La carga
    ya no escribe ese puntero.
  - Se salta lo que ya está (fila, fichero con su tamaño y miniatura) y se rehace lo que
    falta.
  - Lo que `sharp` rechaza va a `A-RECEIPT-TYPE`. Un error de E/S termina con el código 4.
  - Se comprueban `B-DISK-SPACE` antes de escribir y V-6 al final. El informe gana la
    sección de la fase 6.
  - `getDataDir()` en `@/core/config` lee `FOGARR_DATA_DIR` sin validar el resto del
    entorno.
- **Pruebas**:
  - El dataset gana una serie que comparte foto, un PNG y un fichero que no se puede
    descodificar.
  - `c_piso` pasa a `c_pisokb`: la clave exige 8 caracteres.
  - Pruebas unitarias de la orquestación.
  - Prueba de integración con WebP, miniatura, enlaces, punteros, idempotencia, reanudación
    tras borrar una miniatura y descarga por la API del original y de la miniatura.
- **Documentación**: `07`, `02` (RF-GAS-59 CA5), `03` §7, la guía del ensayo, la propuesta
  del importador, `AGENTS.md` y `CHANGELOG.md`.

## Fuera de alcance

- Avatares con imagen (`A-AVATAR-IMAGE`), `lists_item_history` y `/sync` en la lectura por
  la API.
- El ensayo con la copia real de killbill. Mide el volumen y el tiempo, y cierra RF-GAS-53
  CA4 (punto 13 del plan del informe, después de este cambio).

## Decisiones conservadoras (confirmadas el 2026-12-18)

Ninguna impide fusionar. Cada una es la opción conservadora:

1. **V-6 en rojo termina con el código 4, no con el 2.** La base de datos ya está
   confirmada y no se puede revertir. Relanzar rehace lo que falte.
2. **Una imagen que `sharp` no puede leer es un aviso, no un bloqueante.** Se anota como
   `A-RECEIPT-TYPE`, el gasto se migra sin ticket y la orden termina en 0. Son imágenes
   dañadas también en killbill. El original sigue en la copia de su volumen.
3. **`B-DISK-SPACE` es bloqueante y también se comprueba en la simulación**, para que el
   ensayo lo descubra antes que el corte.
4. **Si un origen más reciente quita la foto de un gasto ya importado, el enlace y el
   puntero se quedan.** Es la misma regla que `A-STALE`: la herramienta no borra lo
   importado antes.
5. **Reimportar recupera un adjunto migrado que alguien borró en fogarr antes del
   sellado.** Hasta el corte, el origen es killbill.
6. **Varios gastos con el mismo adjunto toman `createdAt` y autor del gasto creado
   primero.**

## Tareas

- [x] Servicios del núcleo para importar una imagen, con la prueba de la clave con guion
  bajo.
- [x] Fase 6, `B-DISK-SPACE`, V-6 e informe, con pruebas unitarias que citan RF-GAS-59 CA5.
- [x] Prueba de integración contra MySQL 8.0 y PostgreSQL 18: copia, idempotencia,
  reanudación y descarga por la API.
- [x] Especificación, guía, `AGENTS.md` y `CHANGELOG.md`.

## Verificación

- `pnpm check` y `pnpm build` en verde.
- `scripts/import-killbill/import-killbill.int.test.ts` en verde con
  `FOGARR_TEST_KILLBILL_MYSQL_URL` (MySQL 8.0.46 en Docker) y PostgreSQL 18.
- Pruebas de integración de adjuntos y de Gastos en verde: la clave de almacenamiento
  cambia.
