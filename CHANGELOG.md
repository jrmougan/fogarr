# Registro de cambios

Todos los cambios relevantes del **servidor** se anotan aquí. El formato sigue
[Keep a Changelog](https://keepachangelog.com/es-ES/1.1.0/) y el proyecto usa
[versionado semántico](https://semver.org/lang/es/). Las etiquetas del servidor son
`vX.Y.Z`; la aplicación móvil se versiona aparte (`mobile-vX.Y.Z`).

Cuando una versión requiera atención de quien administra la instalación, llevará una
sección **Migración**.

## [Sin publicar]

### Añadido

- Esqueleto del proyecto: monorepo, esquema inicial de la base de datos, contrato de la
  API, registro de módulos, imagen Docker y pantallas provisionales de la web y de la
  aplicación. Todavía sin autenticación ni funcionalidad de usuario.

### Cambiado

- El servidor deja Next.js: ahora es una API con Hono (un proceso de Node, sin interfaz) y
  la web es una aplicación de React + Vite que el propio servidor sirve como ficheros
  estáticos (`docs/decisiones/0003-servidor-hono-y-web-vite.md`). Para quien instala no
  cambia nada: sigue siendo un contenedor y un puerto.
- La imagen Docker lleva un único árbol de dependencias de producción, sin pnpm ni código
  fuente: pasa de 1,16 GB a unos 420 MB sin comprimir.
- Variables nuevas, las dos opcionales: `FOGARR_WEB_DIR` (carpeta de la web compilada; la
  imagen ya la define) y `FOGARR_MEM_LIMIT` (memoria del contenedor en
  `docker-compose.yml`, 512 MB por defecto).
- Las etiquetas de versión del servidor pasan a ser `vX.Y.Z`.
