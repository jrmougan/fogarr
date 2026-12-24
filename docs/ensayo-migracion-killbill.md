# Ensayo de la migración desde killbill

Guía para quien mantiene la instalación. Explica cómo lanzar `fogarr import-killbill` contra
una **copia** de killbill sin tocar producción. Lo normativo está en
`docs/spec/07-migracion-desde-killbill.md` (apartados 8 y 9.1). Aquí solo van los pasos.

Reglas del ensayo:

- Nunca contra la base de datos de producción de killbill: siempre contra un volcado
  restaurado en un MySQL temporal.
- **Hasta el cambio definitivo, los gastos y los pagos se apuntan solo en killbill.** Uno apuntado en fogarr en un hogar
  compartido importado detiene la importación siguiente, a propósito (V-1), y habría que borrarlo para seguir.
- El fogarr de ensayo es una base de datos **nueva**, que se descarta al terminar.
- El volcado, la copia de las subidas, el fichero con la URL y el informe contienen datos
  personales. Van en una carpeta con permisos `0700` y se borran al terminar.

## 1. Copia de killbill

En la máquina de killbill, con killbill funcionando (el volcado es coherente sin pararlo):

```bash
mysqldump --single-transaction --routines --no-tablespaces -u <usuario> -p killbill > killbill.sql
docker run --rm -v killbill_uploads:/u -v "$PWD":/out alpine tar czf /out/uploads.tgz -C /u .
```

Lleva los dos ficheros a la máquina del ensayo (`scp`) a una carpeta privada, por ejemplo
`~/ensayo-kb` con `chmod 700`, y descomprime `uploads.tgz` en `~/ensayo-kb/uploads`.

En las versiones recientes de killbill las fotos nuevas van a otra carpeta (`/app/uploads`, o la de `UPLOAD_DIR`) y las
antiguas pueden seguir en `/app/public/uploads`. Mira qué carpetas tienes montadas y, si son dos, copia los ficheros de las
dos en `~/ensayo-kb/uploads`: la herramienta solo lee una. Las que falten salen como `A-RECEIPT-MISSING`.

## 2. MySQL temporal con el volcado

Usa la misma versión mayor que killbill en producción (las pruebas usan `mysql:8.0.46`), un
nombre propio y un puerto alto ligado solo a `127.0.0.1`:

```bash
docker run -d --name kb-ensayo-mysql -p 127.0.0.1:33099:3306 \
  -e MYSQL_ROOT_PASSWORD=<clave-temporal> mysql:8.0.46
docker exec -i kb-ensayo-mysql mysql -uroot -p<clave-temporal> \
  -e "CREATE DATABASE killbill CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci"
docker exec -i kb-ensayo-mysql mysql -uroot -p<clave-temporal> killbill < ~/ensayo-kb/killbill.sql
docker exec -i kb-ensayo-mysql mysql -uroot -p<clave-temporal> -e \
  "CREATE USER 'lector'@'%' IDENTIFIED BY '<otra-clave>'; GRANT SELECT ON killbill.* TO 'lector'@'%';"
```

La herramienta solo necesita `SELECT`. Escribe la URL en un fichero, nunca en la línea de
órdenes:

```bash
printf 'mysql://lector:<otra-clave>@127.0.0.1:33099/killbill?allowPublicKeyRetrieval=true' > ~/ensayo-kb/origen.url
chmod 600 ~/ensayo-kb/origen.url
```

`allowPublicKeyRetrieval=true` hace falta con MySQL 8 sin TLS. Úsalo solo con este MySQL
local. Contra cualquier otro servidor, usa TLS (`?ssl=…`).

## 3. fogarr de ensayo

Un PostgreSQL 18 temporal, también con nombre propio y puerto alto. Aplica las migraciones
y las semillas (las categorías de sistema son obligatorias):

```bash
docker run -d --name kb-ensayo-pg -p 127.0.0.1:55499:5432 \
  -e POSTGRES_PASSWORD=<clave-temporal> -e POSTGRES_DB=fogarr postgres:18
export DATABASE_URL=postgresql://postgres:<clave-temporal>@127.0.0.1:55499/fogarr
pnpm db:migrate && pnpm db:seed
```

No pases por `/setup`: la importación trae los usuarios y el asistente queda desactivado.

## 4. Simulación

Desde el repositorio (o con la imagen `importer` de la misma versión:
`docker build -f docker/Dockerfile --target importer …`):

```bash
pnpm --filter @fogarr/server cli import-killbill \
  --source-file ~/ensayo-kb/origen.url \
  --uploads ~/ensayo-kb/uploads \
  --report-dir ~/ensayo-kb/informes \
  --dry-run
```

`mysql2` es una dependencia opcional del servidor. Si falta, la orden termina con el código
`3` sin conectarse a nada.

Si termina con el código `3` y dice «versión de killbill desconocida», tu killbill tiene una migración que la herramienta no
conoce (`07`, 8.2). No la fuerces: hay que actualizar la herramienta.

Lee `~/ensayo-kb/informes/<fecha>/report.md`:

- **Código 1** (bloqueantes `B-…`): se corrige el dato **en killbill** y se repite desde el
  paso 1. La copia no se toca a mano, porque el corte usará un volcado nuevo.
- **Código 2**: un saldo o una suma de control no cuadra. El informe dice cuál. Abre una
  incidencia con los identificadores, nunca con importes y nombres.
- **Avisos `A-…`**: se revisan uno a uno. Los esperables son `A-SETTLEMENT-ZERO`,
  `A-EPHEMERAL-ARCHIVED`, `A-BUDGET-SKIPPED`, `A-JOINEDAT-TIE` y `A-RECEIPT-MISSING` (de los
  ficheros que ya faltaban en killbill).
- Anota el volumen (filas, ficheros y bytes) y la duración.

Repite la simulación hasta que salga limpia.

## 5. Importación de ensayo y revisión

Repite la orden sin `--dry-run`, con `FOGARR_DATA_DIR` apuntando a una carpeta de ensayo
(por ejemplo `~/ensayo-kb/data`). Tras el `COMMIT`, la fase 6 copia cada ticket a un adjunto
WebP con miniatura en `${FOGARR_DATA_DIR}/attachments` y comprueba V-6. Los tickets que no se
pueden descodificar salen como `A-RECEIPT-TYPE`. Si una copia falla por un error de disco, la
orden termina con el código `4`: relánzala tal cual y continúa donde se quedó. Relanzarla no
duplica nada: el informe dirá «0 creadas» y «copiados ahora: 0». Con `--skip-uploads` solo
se importa la base de datos.

Arranca un servidor contra esa base de datos (`pnpm build && pnpm start`, con
`FOGARR_URL=http://localhost:3000`, `FOGARR_SECRET` y el mismo `FOGARR_DATA_DIR`). Revisa en
la web, desde el ordenador y desde el navegador del móvil:

- que cada persona entra con **su contraseña de killbill**, salvo las de `A-PASSWORD-KEPT`;
- los saldos de cada hogar contra la pantalla de killbill;
- el historial de gastos, las liquidaciones, las listas y los pasillos;
- que los gastos con ticket enseñan su foto (y las instancias de una serie, la misma);
- que los espacios efímeros aparecen como grupos archivados.

Si repites la importación sobre la misma base de datos, quien haya cambiado o restablecido su
contraseña en fogarr la conserva, y el informe lo dice (`A-PASSWORD-KEPT`, con los identificadores).
A los demás les llega la de killbill. Quien entrara en fogarr con una versión **anterior** al
2026-12-23 cuenta como «cambiada» aunque no la tocara, porque ya no se puede saber: conserva la de
fogarr y sale en el informe. Si esa persona no puede entrar, genera un enlace con
`fogarr user reset-password <correo>`.

Lo mismo con lo demás que se cambie en fogarr: miembros y papeles, perfil, nombre y estado del hogar,
categorías, listas y gastos recurrentes. La tabla completa de qué manda en cada dato está en `07`, apartado 8.3. En resumen:

| Si en fogarr… | Al repetir la importación |
|---|---|
| hiciste privada una lista | sigue privada |
| borraste una lista o un artículo | no vuelve |
| borraste una etiqueta | no vuelve, y sus gastos llegan sin ella (`A-TAG-DROPPED`) |
| alguien borró su cuenta, o borraste un hogar | no vuelve; los gastos compartidos de esa persona siguen llegando a nombre de su ficha |
| un hogar está a la espera de borrarse | se queda como está; si lo recuperas, repite la importación |
| pasaste un gasto personal a un hogar que no viene de killbill | no vuelve al personal; si era de una serie, los siguientes siguen llegando al personal |
| cambiaste un nombre, un papel, una marca | se queda lo de fogarr; el resto sigue llegando |
| editaste, pausaste o terminaste un gasto recurrente | se queda lo de fogarr; los gastos que killbill siga creando llegan con lo de allí |
| editaste un **gasto importado** | **vuelve a como está en killbill** |
| apuntaste un gasto o un pago en un hogar compartido importado | la importación no se confirma (V-1) |

El informe lo enumera en «Se conserva lo de fogarr». Revisa a mano lo que salga como `A-KEPT-UNSURE` (no se
puede saber si se cambió en fogarr) y decide quién es propietario si sale `A-OWNER-KEPT`.

Si repetiste la importación con una versión **anterior** al 2026-12-23, las listas que fueran privadas quedaron a la
vista de todo el hogar, y eso no se puede detectar después: revísalas y vuelve a hacerlas privadas.

**Gastos recurrentes mientras killbill siga en marcha.** Los crea solo killbill y llegan con cada importación; no hay que pausar nada.
En fogarr, la serie dice «La crea killbill hasta el cambio definitivo». Si la cambias aquí, killbill sigue con lo que dice allí: haz el
mismo cambio en los dos sitios.

Una versión de fogarr anterior al 2026-12-24 sí los creaba. Si quedó alguno:

- `A-OCCURRENCE-REPLACED`: era igual que el de killbill y queda uno. No hay que hacer nada.
- `B-OCCURRENCE`: no coinciden. Borra el de fogarr y relanza: llegará el de killbill.
- V-1 en rojo con `A-OCCURRENCE-EXTRA`: killbill aún no ha creado el suyo. Espera a que lo cree, o borra el de fogarr.

Si pausaste series en fogarr para evitarlo, reanúdalas: una pausa se respeta también después del cambio definitivo.

Lo que se borre en killbill entre dos importaciones se queda en fogarr (`A-STALE`): por ejemplo, los
artículos quitados al vaciar una lista.

Mientras dura la importación, también en simulación, cambiar la contraseña, el perfil, los miembros o
una lista y algunos inicios de sesión esperan a que termine.

No uses `--finalize` en un ensayo, salvo para probar el cambio definitivo y descartar después la base de datos: importa por última vez,
fogarr empieza a crear los gastos recurrentes y ya no se puede importar más. Si fogarr ya se usa de verdad y V-1 no puede pasar, haz antes
las importaciones que quieras y usa `--finalize --skip-import`: activa y sella sin leer killbill.

## 6. Limpieza

```bash
docker rm -f kb-ensayo-mysql kb-ensayo-pg
rm -rf ~/ensayo-kb
```

Comprueba que no queda ningún volumen anónimo de esos contenedores (`docker volume ls`).
killbill sigue en producción, intacto, y es la única fuente de verdad hasta el corte
(apartado 9.3 de `07`).
