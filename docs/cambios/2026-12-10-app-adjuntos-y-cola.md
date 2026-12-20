# Cola de escrituras y subida de adjuntos en la aplicación

- **Estado:** aplicado (PR #37)

## Por qué

La aplicación empareja y avisa, pero no escribe nada sin conexión. La base SQLite local
existía y nadie la abría, y el cliente tipado no podía enviar `Idempotency-Key`. La fase 3
cierra la carcasa con una cola única y la subida de fotos. Así la fase 4 (Gastos y Listas)
solo tiene que encolar.

## RF afectados

- `RF-NUC-162`: se implementa la cola y «Pendientes», sin cambio optimista ni «editar». Hoy
  ninguna escritura encolable tiene interfaz optimista. Precisiones en `docs/spec/01-nucleo.md`.
- `RF-NUC-160`: el cliente envía la clave (contexto por llamada en `createApiClient`).
- `RF-NUC-157`: se completa con el vaciado de la cola y de las fotos pendientes.
- `RF-NUC-70`, `RF-NUC-73`: subida desde la aplicación con `<AttachmentUploader>`. Sin
  `<AttachmentGallery>`, sin PDF y con la cámara del sistema (nota en la especificación).
- `RF-NUC-12`: la imagen de perfil se puede poner desde la aplicación.

## Alcance

- **Contrato y esquema del servidor**: sin cambios (no sube `API_REVISION`).
- **`@fogarr/api`**: `ApiCallContext { idempotencyKey }`, `IDEMPOTENCY_KEY_HEADER`,
  `IDEMPOTENT_REPLAYED_HEADER` e `isOfflineProcedure`. Es aditivo: sin contexto, nada
  cambia para la web.
- **Base local**: migración `002`, con las columnas de reintento, destino, tipo y nombre
  del fichero. Orden por `rowid` y carpeta `pending-uploads/<serverId>/`.
- **Cola** (`core/outbox`):
  - Estados `PENDING` → `SENDING` → (borrada | `PENDING` con espera | `FAILED`).
  - Clave de 256 bits por operación.
  - Clasificación de fallos, espera creciente, orden por hogar.
  - Vaciado al abrir, al recuperar la red, al volver a primer plano y al vencer la espera.
  - Recuperación de lo que quedó en `SENDING`.
  - Destinos (`purpose`) para aplicar el adjunto confirmado.
- **Subida** (`core/attachments`):
  - Cámara o galería con `expo-image-picker`.
  - Preparación con `expo-image-manipulator` (2560 px, JPEG 0,85).
  - Copia a documentos.
  - Tarea multipart de `expo-file-system` con progreso, y `DeviceAuth.authorized` para la
    credencial.
- **Interfaz**:
  - Contador «N cambios pendientes» en la cuenta, en el selector y en la cabecera del hogar.
  - Pantalla `/pending` (estado, progreso, motivo, «Reintentar», «Descartar», «Enviar ahora»).
  - Tarjeta «Imagen de perfil» en la cuenta.
- **Permisos nativos**: solo la cámara pide permiso (texto en español, sin micrófono); la galería es el selector del sistema, que no necesita el permiso de fotos.
  `READ/WRITE_EXTERNAL_STORAGE` bloqueados en Android.

## Fuera de alcance

- Lectura sin conexión, réplicas y sincronización (RF-NUC-161).
- Pantallas de Gastos y Listas.
- `id` generado en el cliente.
- `reminders.complete`.
- Vaciado con la aplicación cerrada.
- PDF.
- `<AttachmentGallery>`.
- Que la web envíe la clave.

## Decisiones confirmadas (2026-12-20)

Se tomó la opción conservadora en cada caso.

1. Una operación `FAILED` no bloquea las siguientes de su hogar (si bloqueara, un fichero
   rechazado pararía todo).
2. La espera empieza en 5 s y se duplica hasta 15 min, sin límite de intentos;
   `retryAfterSeconds` manda.
3. «Enviar ahora», recuperar la red y volver a primer plano no esperan a que venza la espera.
4. 401 tras renovar y 426 son transitorios: la operación no se pierde.
5. La clave solo cambia al reintentar tras `idempotency-key-reused`.
6. Si falla el paso del destino (`me.update`), se reintenta todo; la misma clave hace que el
   servidor repita la subida sin crear otro adjunto.
7. *Abierta.* Se usa la cámara del sistema y no una pantalla propia con `expo-camera`.
8. Los permisos de almacenamiento externo de Android quedan bloqueados.
9. La subida usa la sesión de primer plano (no continúa con la aplicación cerrada).
10. Tras confirmar algo se invalida toda la caché de consultas.

## Tareas

- [x] Contexto por llamada e `isOfflineProcedure` en `@fogarr/api`, con pruebas.
- [x] Migración local `002` y tabla `outbox` con sus transiciones.
- [x] `DeviceAuth.authorized` y almacenamiento local abierto por la conexión; borrado al
      revocar.
- [x] Cola, clasificación, claves y envío, con pruebas unitarias.
- [x] Selección, preparación y subida de fotos, con pruebas unitarias.
- [x] Proveedor, contador, «Pendientes», cargador e imagen de perfil.
- [x] Pruebas de integración contra el servidor compilado.
- [x] `docs/spec/01-nucleo.md`, `05-clientes-y-api.md`, `AGENTS.md`, `CHANGELOG.md`,
      `packages/api/CHANGES.md`.

## Verificación

- Unitarias (`RF-NUC-162`, `RF-NUC-160`, `RF-NUC-157`, `RF-NUC-70`, `RF-NUC-73`), en
  `queue.test.ts`, `classify.test.ts`, `dispatch.test.ts`, `upload.test.ts` y
  `client.test.ts`.
- Integración (`pnpm --filter @fogarr/mobile test:int`):
  - La misma clave dos veces deja una fila y responde `Idempotent-Replayed: true`.
  - Una respuesta perdida se reintenta.
  - La clave reutilizada da `FAILED` y luego otra clave.
  - Un 422 queda como `FAILED`.
  - El cliente tipado envía la clave.
  - La revocación vacía la cola.
- `pnpm check`, `pnpm build`, `pnpm test:int`, `pnpm test:e2e`, y `expo export` para iOS y
  Android.
- Simulador de iOS: galería, subida, «Pendientes» con el servidor parado, envío al volver y
  «Descartar». Corregidos al probar: zona horaria, permiso de fotos, cabecera y «Volver».
- Sin probar: la cámara, Android, un móvil real y `expo-network`.
