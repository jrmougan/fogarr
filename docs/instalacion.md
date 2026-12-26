# Instalar y mantener fogarr

Para instalar fogarr en un NAS, un mini-PC, una Raspberry Pi o un VPS. No hace falta saber
programar: basta con abrir una terminal en la máquina (por SSH, por ejemplo) y copiar las órdenes,
siempre **desde la carpeta de fogarr**.

1. [Qué necesitas](#1-qué-necesitas)
2. [Instalar](#2-instalar)
3. [Desde dónde vas a entrar](#3-desde-dónde-vas-a-entrar)
4. [Arrancar y crear tu cuenta](#4-arrancar-y-crear-tu-cuenta)
5. [Emparejar el móvil](#5-emparejar-el-móvil)
6. [Copias de seguridad](#6-copias-de-seguridad)
7. [Actualizar](#7-actualizar) · [Volver atrás](#8-volver-atrás) · [Restaurar](#9-restaurar-una-copia)
8. [Problemas frecuentes](#10-problemas-frecuentes)

## 1. Qué necesitas

- Una máquina encendida siempre, con Linux de 64 bits (`amd64` o `arm64`).
- [Docker](https://docs.docker.com/engine/install/) con Compose 2.24.4 o posterior. Compruébalo con
  `docker compose version`.
- `git` y `openssl`.
- 10 GB de disco libres (casi todo es para compilar), más lo que ocupen tus fotos y documentos.
- 2 GB de memoria. fogarr usa menos de 512 MB; el resto es para la base de datos y, sobre todo,
  para compilar la imagen, porque **todavía no hay una publicada**.

## 2. Instalar

```bash
git clone https://github.com/jrmougan/fogarr.git fogarr
cd fogarr
cp .env.example .env
chmod 600 .env
```

`.env` guarda toda la configuración. Estas dos órdenes generan los secretos y los escriben en él:

```bash
sed -i "s|^FOGARR_SECRET=.*|FOGARR_SECRET=$(openssl rand -base64 48)|" .env
sed -i "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$(openssl rand -hex 24)|" .env
```

Hazlo **una sola vez, antes del primer arranque**, y guarda una copia de `.env` en un sitio seguro.
La contraseña de la base de datos no cambia después aunque la cambies aquí, y cambiar
`FOGARR_SECRET` cierra las sesiones e invalida la verificación en dos pasos.

## 3. Desde dónde vas a entrar

Falta la dirección. Abre `.env` con un editor (`nano .env`) y sigue **uno** de estos tres casos.

### A. Con un dominio, desde cualquier sitio (recomendado)

El dominio tiene que apuntar ya a esta máquina, y los puertos 80 y 443 llegar a ella: en casa,
abiertos en el router; en un VPS, en el cortafuegos del proveedor. El proyecto trae Caddy, que consigue y renueva solo el certificado HTTPS.
Cambia `FOGARR_URL` y añade las demás líneas (el mismo dominio en las dos primeras; en la segunda, sin
`https://`). Si antes usabas el caso C, borra `FOGARR_INSECURE_COOKIES`:

```bash
FOGARR_URL=https://casa.midominio.org
FOGARR_DOMAIN=casa.midominio.org
COMPOSE_FILE=docker-compose.yml:docker-compose.https.yml
```

Con esto solo se entra por HTTPS: el puerto 3000, que va sin cifrar, queda cerrado para los demás equipos.

### B. Con un proxy inverso que ya tienes

Para Traefik, Nginx Proxy Manager, el de Synology o el tuyo. En `.env`:

```bash
FOGARR_URL=https://casa.midominio.org
FOGARR_TRUST_PROXY=true
FOGARR_BIND=127.0.0.1
```

El proxy tiene que enviar el tráfico a `http://127.0.0.1:3000`. **No te dejes la última línea**: sin ella
se puede entrar también por el puerto 3000 saltándose el proxy, sin cifrar.

Si el proxy está en otra máquina o en un contenedor, desde ahí no llegará a `127.0.0.1`: quita esa línea,
apúntalo a la dirección IP de esta máquina y no abras el puerto 3000 en el router. En un VPS, cierra ese
puerto en el cortafuegos del proveedor; `ufw` no lo cierra, porque Docker abre los suyos por delante.

Además, el proxy debe:

- **sustituir** la cabecera `X-Forwarded-For` por la dirección real de quien llama, no añadirse a la
  que llegue: de ella dependen los límites de intentos de contraseña;
- admitir subidas de 20 MB;
- **no guardar el registro de accesos** de este dominio. Los enlaces de invitación
  (`/i/<código>`) llevan su código en la dirección, y quien lea ese registro podría usar uno que
  siga activo. Aparece también en la columna *referer* de otras peticiones: no basta con excluir `/i/`.

En Nginx:

```nginx
server {
  listen 443 ssl;
  server_name casa.midominio.org;
  ssl_certificate     /ruta/a/fullchain.pem;
  ssl_certificate_key /ruta/a/privkey.pem;
  access_log off;
  client_max_body_size 20m;
  location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_buffering off;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $remote_addr;
  }
}
```

### C. Solo dentro de casa, sin HTTPS

Para probarlo o no salir de tu red. Usa la dirección IP de la máquina (`hostname -I` la muestra):

```bash
FOGARR_URL=http://192.168.1.50:3000
FOGARR_INSECURE_COOKIES=true
```

Entra siempre por esa dirección: por otra, fogarr no deja iniciar sesión y dice cuál es la buena.

La contraseña y los datos viajan **sin cifrar** por tu red. **No abras este puerto en el router.** Para
entrar desde fuera sin dominio, una VPN como Tailscale o WireGuard es la alternativa.

**En un VPS no uses este caso**: monta el HTTPS del caso A o B antes de arrancar. El puerto quedaría
abierto a todo Internet, también con `ufw` activado, porque Docker abre los suyos por delante.

## 4. Arrancar y crear tu cuenta

```bash
docker compose up -d --build --wait
```

La primera vez compila la imagen y puede tardar varios minutos; en una Raspberry Pi, bastante más.
Termina cuando fogarr ya responde. Si acaba en `container … is unhealthy` u otro error, el motivo está
en los registros: mira [Problemas frecuentes](#10-problemas-frecuentes). En el caso A, el certificado
puede tardar un minuto más.

Abre la dirección de `FOGARR_URL` en el navegador. Verás el asistente: tu cuenta (que será la
administradora), tu hogar y los módulos que quieras.

En los casos A y B, y también si entras por una dirección de Tailscale, pide además un **código de
instalación**, para que nadie que encuentre la dirección cree la cuenta antes que tú. Lo crea el servidor; esta orden lo enseña:

```bash
docker compose logs app | grep "Código de instalación"
```

Copia lo que va entre `Código de instalación:` y el paréntesis, con sus guiones. Si sale varias veces es el
mismo: se repite en cada arranque hasta que crees la cuenta, y después ya no sirve. (Si algún día borras todos los
datos y vuelves a empezar con el mismo `.env`, volverá a ser ese.)

El asistente solo funciona una vez. Después, invita a los demás desde «Ajustes → Invitaciones» del
hogar: se crea un enlace que les envías tú, o fogarr por ti si le configuras un correo (apartado 11).
También puedes crearles tú la cuenta en «Administración → Usuarios». A «Administración», que solo ves tú, se
entra desde el icono de la cabecera o desde «Mi cuenta».

## 5. Emparejar el móvil

**La aplicación todavía no está en las tiendas**; hoy solo la puede usar quien la compile
([`apps/mobile`](../apps/mobile)). Mientras tanto, la web funciona en el navegador del móvil.

Con la aplicación instalada: en la web, «Cuenta → Dispositivos → Añadir dispositivo», y escanea el
código QR con ella. El móvil tiene que poder abrir la misma `FOGARR_URL`; fuera de tu red local, la
aplicación solo acepta `https://`.

## 6. Copias de seguridad

Hay tres maneras de tener una copia, y **solo la última incluye las fotos y los documentos**:

| Copia | Qué lleva | Cuántas se guardan |
|---|---|---|
| La de cada noche, a las 03:00 (hora UTC, salvo que pongas `TZ=Europe/Madrid` en `.env`) | Base de datos | Las 7 últimas |
| La que pides en la web: «Administración → Copias → Hacer una copia ahora» | Base de datos | Las 5 últimas |
| La completa, con la orden de abajo | Base de datos, fotos y documentos | Todas, hasta que las borres |

**Para copiar también las fotos y los documentos**, haz una completa de vez en cuando:

```bash
docker compose exec app fogarr backup --with-attachments
```

Todas se quedan **en la misma máquina**: si se estropea el disco, se pierden con lo demás. Sácalas a
la carpeta `copias`:

```bash
mkdir -p copias
docker compose cp app:/data/backups/. copias/
```

y llévate esa carpeta **y el fichero `.env`** a otro equipo o a un disco externo (con `rsync` o
`restic`, por ejemplo). Llevan los datos de todos los hogares sin cifrar: guárdalos en un sitio
privado. Para borrar una copia completa que ya no quieras,
`docker compose exec app rm /data/backups/<fichero>`.

Se distinguen por el nombre: las completas empiezan por `fogarr-manual-` y acaban en `.tar`; las pedidas en
la web, por `fogarr-web-`.

**Comprueba de vez en cuando que se hacen.** «Administración → Estado», que solo ve quien administra la
instalación, dice si la última copia ha fallado, si es demasiado antigua o si queda poco disco, y qué
hacer en cada caso. Si la copia automática falla, fogarr avisa una vez a quien administra, en su hogar
personal y por correo si está configurado (apartado 11). Míralo igualmente: con el servidor apagado o
bloqueado no hay copia ni tampoco aviso.

## 7. Actualizar

Apunta antes la versión que tienes, por si quieres volver, y haz una copia:

```bash
git rev-parse --short HEAD
docker compose exec app fogarr backup --with-attachments
```

Descarga la versión nueva y, **antes de seguir**, lee los avisos de «Migración», que dicen si hay que
cambiar algo en `.env`:

```bash
git pull
grep -n -A3 'Migración' CHANGELOG.md
```

Haz lo que digan los que no hubieras aplicado ya, y actualiza:

```bash
docker compose up -d --build --wait
docker image prune -f --filter label=org.opencontainers.image.title=fogarr
```

Los datos se adaptan solos al arrancar. Si hay cambios en la base de datos, antes se guarda un
volcado `pre-migrate-…`. La última orden borra las imágenes viejas de fogarr, que ocupan sitio;
no toca datos ni otros programas. Lo que Docker guarda para compilar más rápido también crece; si te
falta disco, `docker builder prune` lo borra (el de todos tus programas, no solo el de fogarr).

## 8. Volver atrás

Abre antes esta guía en GitHub: en tu carpeta, la versión anterior puede no tenerla. Usa la versión que
apuntaste (aquí, `1a2b3c4`) y no sigas hasta que la compilación acabe sin errores:

```bash
docker compose stop app
git checkout 1a2b3c4
docker compose build app
```

Si la actualización cambió la base de datos, la versión anterior no sabe leerla: hay que devolverla a
como estaba. **Se pierde lo que se haya apuntado desde que actualizaste.** Busca el volcado
`pre-migrate-…` más reciente:

```bash
docker compose run --rm --no-deps --entrypoint ls app -l /data/backups
docker compose run --rm --no-deps --entrypoint fogarr app restore /data/backups/<fichero>
```

Si no hay ninguno de la fecha en que actualizaste, no hubo cambios y puedes saltarte ese paso.
Arranca:

```bash
docker compose up -d --wait
```

Para volver a la última versión más adelante, `git checkout main` y sigue el apartado 7.

<!-- «Administración → Copias» enlaza a este título: si cambia, cambia también el enlace de la web. -->
## 9. Restaurar una copia

Se hace aquí, en la terminal; en la web no se puede. Sustituye **todo** lo que haya por lo que tenía la
copia. La orden comprueba el fichero, explica qué
va a borrar y pide confirmación: escribe exactamente lo que pida, `fogarr` si ya hay datos o `s` si la
instalación está vacía. **Tiene que acabar en `Restauración terminada`**; si dice `No se ha restaurado
nada`, repítela. Con fogarr en marcha en la misma máquina:

```bash
docker compose stop app
docker compose run --rm --no-deps --entrypoint ls app -l /data/backups
docker compose run --rm --no-deps --entrypoint fogarr app restore /data/backups/<fichero>
docker compose up -d --wait
```

Si acaba en `.tar`, incluye fotos y documentos; las que había antes no se borran: quedan apartadas en
`/data/attachments.antes-de-restaurar-…`. Si acaba en `.sql.gz`, como las de cada noche y las pedidas en
la web, solo recupera la base de datos: las fotos de esta máquina se quedan como están y, en una
máquina nueva, **faltarán**.

**En una máquina nueva**: sigue los apartados 1 y 2, pero en lugar de generar los secretos copia tu
`.env` de siempre. Si la dirección cambia, corrige `FOGARR_URL`. Arranca (apartado 4) **sin completar el
asistente**, pon tu copia en la carpeta `copias` y métela, con su nombre en lugar de `<fichero>`:

```bash
ls copias
docker compose stop app
docker compose run --rm -T --no-deps --entrypoint sh app -c 'umask 077; mkdir -p /data/backups; cat > /data/backups/copia.tar' < copias/<fichero>
docker compose run --rm --no-deps --entrypoint fogarr app restore /data/backups/copia.tar
docker compose up -d --wait
```

Con una copia `.sql.gz`, cambia también la extensión de `copia.tar`. Practícalo una vez antes de
necesitarlo.

## 10. Problemas frecuentes

Si puedes entrar en la web, mira antes «Administración → Estado»: dice qué falla y qué hacer. Si no,
empieza por ver qué está en marcha y qué dice.

```bash
docker compose ps -a
docker compose logs --tail 50 app
docker compose logs --tail 20 db
```

El motivo de que no arranque suele estar en la última (la base de datos) o en la anterior (fogarr).

| Qué ves | Qué hacer |
|---|---|
| `Configuración no válida:` y una lista | Cada línea nombra la variable de `.env` que hay que corregir. Corrígela y repite `docker compose up -d --wait` |
| `POSTGRES_PASSWORD sigue con el valor de ejemplo` | Te falta el apartado 2 |
| `POSTGRES_PASSWORD tiene caracteres que no valen` | Usa solo letras y cifras: la orden del apartado 2 da una válida |
| `password authentication failed` | Has cambiado `POSTGRES_PASSWORD` después del primer arranque. Vuelve a poner la anterior. No uses `down -v`, que borra todos los datos |
| `port is already allocated` | Otro programa usa ese puerto. Pon otro en `FOGARR_PORT` (y en `FOGARR_URL`, en el caso C). Con Caddy, los puertos 80 y 443 tienen que estar libres |
| `ports are not available` justo después de cambiar `.env` o actualizar | Docker aún no ha soltado el puerto: `docker compose stop` y repite `docker compose up -d --wait` |
| La página no carga desde otro equipo | En el caso C, `.env` no debe tener `FOGARR_BIND=127.0.0.1` ni `COMPOSE_FILE`. En el A, el dominio o los puertos no llegan a esta máquina |
| Con Caddy, `ERR_SSL_PROTOCOL_ERROR` u otro error de certificado | El motivo está en `docker compose logs caddy`, en las líneas con `"error"`: casi siempre, que el dominio aún no apunta aquí o que el puerto 80 está cerrado |
| Entras y vuelve a pedir la contraseña | Estás en `http://` sin `FOGARR_INSECURE_COOKIES=true` (caso C) |
| `Found orphan containers`, o Caddy sigue en marcha tras dejar el caso A | `docker compose up -d --wait --remove-orphans` |
| `Has abierto fogarr en una dirección distinta de la suya` | Abre la que dice el mensaje. Si la buena es la que usabas tú, corrige `FOGARR_URL`, puerto incluido |
| El asistente pide un código | Apartado 4. Si no sale nada, espera a que fogarr termine de arrancar o repite con `docker compose restart app` |
| `El servidor ha fallado al hacer esto` y un código | Busca la causa con ese código: `docker compose logs app \| grep "el-código"`. Si pides ayuda, copia esa línea, pero léela antes: fogarr quita de ella los datos que reconoce, y alguno podría quedar |
| `Demasiados intentos` | Espera cinco minutos |
| `no conoce` una migración | La versión instalada es anterior a los datos: apartado 8 |
| La compilación se corta sin explicación o con `Killed` | Falta memoria: cierra otros programas o añade memoria de intercambio |

Para las dos cosas siguientes, la web te pide **tu** contraseña antes de seguir, salvo que la hayas
confirmado hace menos de 10 minutos.

**Alguien ha olvidado su contraseña.** Con el correo configurado (apartado 11), puede pedir el enlace en
la pantalla de entrada. Si no, en «Administración → Usuarios», abre su
cuenta y pulsa «Generar enlace de contraseña»: es de un solo uso, vale una hora (24 si la cuenta aún
no tenía contraseña) y se lo das tú. Al usarlo
se desvinculan sus móviles y sus claves de API.

**Alguien ha perdido el móvil y los códigos de la verificación en dos pasos.** En la misma página,
«Quitar la verificación en dos pasos». Asegúrate antes de que quien te lo pide es esa persona.

**Quien no puede entrar eres tú**, y nadie más administra la instalación. Lo mismo, desde la terminal: la
primera orden imprime el enlace para la contraseña y la segunda quita la verificación en dos pasos.

```bash
docker compose exec app fogarr user reset-password ana@ejemplo.org
docker compose exec app fogarr user disable-2fa ana@ejemplo.org
```

**A alguien le han cambiado el correo sin permiso**, o hay que corregirlo y tu instalación no envía
correo. Se cambia desde la terminal (primero el que tiene ahora, después el bueno); cierra todos los
accesos de esa cuenta. Asegúrate antes de que quien te lo pide es esa persona. Después genera un enlace para
que fije otra contraseña, como arriba, y mira si alguien ha activado la verificación en dos pasos.

```bash
docker compose exec app fogarr user set-email otro@ejemplo.org ana@ejemplo.org
```

**Quitar fogarr.** Con esto se para, sin perder nada: `docker compose down`. Si añades `-v`, se
**borran también todos los datos y las copias** que no hayas sacado.

El resto de opciones (idioma, lectura de tickets, entrar con un proveedor externo, avisos al móvil)
están explicadas en [`.env.example`](../.env.example). Tras cambiar `.env`, repite
`docker compose up -d --wait`.

## 11. Enviar correo (opcional)

fogarr funciona entero sin correo: los avisos llegan a la bandeja y al móvil. Si le das uno, además
permite pedir una contraseña nueva desde la pantalla de entrada, verificar o cambiar el correo de tu
cuenta, enviar las invitaciones y recibir por correo los recordatorios vencidos. Quien administra recibe
también un correo si la copia automática falla. Cada persona elige qué recibe en «Mi cuenta → Notificaciones».

1. Busca en la ayuda de tu proveedor de correo el servidor SMTP, el puerto, el usuario y la contraseña.
   Muchos no aceptan tu contraseña de siempre y te hacen crear una «contraseña de aplicación».
2. Añade estas dos líneas a `.env`, con tus datos:

   ```bash
   FOGARR_SMTP_URL=smtp://usuario:clave@smtp.ejemplo.org:587
   FOGARR_MAIL_FROM=fogarr <fogarr@ejemplo.org>
   ```

   Si el puerto es el 465, escribe `smtps://` en vez de `smtp://`. Si el usuario o la clave llevan `@`,
   `/`, `#`, `?` o `%`, escríbelos como `%40`, `%2F`, `%23`, `%3F` o `%25`: un usuario que sea un correo
   lleva siempre `%40`.
3. Aplica el cambio con `docker compose up -d`.
4. En «Administración → Estado», pulsa «Enviar correo de prueba». Si falla, ahí mismo dice por qué.

La conexión va siempre cifrada. Si tu servidor de correo está en tu propia red y no sabe cifrar, añade
`FOGARR_SMTP_TLS=off`; con uno de internet no lo hagas, porque cualquiera por el camino podría leer la clave.
