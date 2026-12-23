# Instalar fogarr sin conocer al autor

- **Estado:** aplicado (PR #97)

## Por qué

Hoy se instala leyendo un README pensado para quien desarrolla, con un puerto abierto a toda la red,
errores de arranque a medias en inglés y un asistente que, en un servidor expuesto, atiende al primero
que llegue. `0014` pide que alguien con un NAS o un VPS lo haga siguiendo una guía corta.

## RF afectados

- `RF-NUC-01`: errores de arranque en español, con la variable, y contraseñas que rompen la URL.
- `RF-NUC-02` (e) y (g): `tokenRequired`, y el resumen no promete una aplicación sin publicar.
- `RF-NUC-03`: se implementa.
- `RF-NUC-04`: se implementa en la web, sin el paso de las notificaciones ni los enlaces a tiendas.

## Alcance

- **Guía** `docs/instalacion.md`, enlazada desde el README.
- **Compose**: `FOGARR_BIND` (por defecto, toda la red), `docker-compose.https.yml` con Caddy, que deja el
  puerto directo solo en la propia máquina, y rechazo en la base de datos de contraseñas que no caben en una URL.
- **Contrato** (revisión 45, aditivo): `setup.status`, `setup.checkCode`, `setup.run`, `firstSteps.*`, `households.get`.
- **Servidor**: código de instalación, `FOGARR_SETUP_TOKEN` (y `_FILE`) o, si falta y `FOGARR_URL` no es
  local, uno derivado de `FOGARR_SECRET` que se escribe en el registro; se compara en tiempo constante
  después de contar el intento. Derivarlo evita guardarlo y hace que reiniciar no lo cambie.
- **Dirección equivocada**: 403 `WRONG_ADDRESS` con la correcta, en vez de «No se pudo conectar».
- **Primeros pasos**: estado en `core_member.preferences.firstSteps` (`open` o `closed`), que ya
  existía; sin migración. Lo abren el asistente (hogar `HOME`) y la unión por invitación.
- **Web**: el código en el primer paso de `/setup` y la tarjeta «Primeros pasos» del panel.

## Fuera de alcance

- Publicar la imagen, una versión o una etiqueta (véase abajo).
- `/admin`, el correo y el estado del sistema (RF-NUC-05).
- La tarjeta en la aplicación móvil: el contrato y los *hooks* existen.

## Decisiones (confirmadas por el usuario el 2026-12-23)

1. **Se puede entrar desde toda la red por defecto** (`FOGARR_BIND=0.0.0.0`): quien ya entraba por la IP no
   nota nada al actualizar. Con el HTTPS incluido, el puerto directo se cierra solo. (Se propuso lo
   contrario: solo la propia máquina.)
2. **El código de instalación lo genera el servidor** si `FOGARR_URL` no es local; en casa no se pide. (Se
   propuso opcional.)
3. **Los primeros pasos solo salen a quien instala o se une desde ahora**, y al cerrarlos no vuelven.
4. **«Invitar» se marca al crear un enlace**, sin esperar a que alguien lo use.
5. **No hay paso de notificaciones** hasta que haya una aplicación que pueda recibirlas.

Por confirmar: una dirección de Tailscale (`100.64.0.0/10`) pide código, porque suele ser un VPS con el
puerto abierto también en su dirección pública.

**Riesgo asumido**: decide `FOGARR_URL`. Un VPS configurado con una dirección local (`http://localhost:3000`
por un túnel) y el puerto abierto no pide código; la guía dice que en un VPS se monte antes el HTTPS.

## Al publicar la imagen

El flujo `server-release` ya la construye al etiquetar `vX.Y.Z`. Propuesta: `v0.1.0`; hacer público el
paquete en GHCR; comprobarla con `FOGARR_IMAGE=… pnpm image:check --no-build`. En la guía cambian tres
cosas: descargar `docker-compose.yml` y `.env.example` en vez de clonar, `FOGARR_IMAGE` en `.env`, y
`docker compose pull` en vez de `git pull` y `--build`. Con `0.x` no hay etiqueta mayor: se fija `0.1`.

## Tareas

- [x] Contrato, revisión 45 y *hooks*
- [x] Código de instalación y mensajes de arranque, con pruebas
- [x] Primeros pasos en el servidor, con pruebas de integración
- [x] Asistente y tarjeta en la web, con pruebas y e2e
- [x] Compose, `.env.example` y guía, con cada orden ejecutada
- [x] Revisión independiente siguiendo la guía desde cero
- [x] `docs/spec`, `03-tenancy-y-seguridad.md`, `AGENTS.md`, README y `CHANGELOG.md`

## Verificación

- Pruebas que citan RF-NUC-01, RF-NUC-03 y RF-NUC-04; `pnpm check`, `build`, `test:int` y e2e.
- Instalación limpia con el proyecto de Compose `fogarr-inst`: instalar, copiar, actualizar desde una
  versión anterior, volver atrás y restaurar en una máquina vacía.
