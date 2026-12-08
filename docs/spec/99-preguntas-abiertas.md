# 99 · Preguntas abiertas para el usuario

Este documento reúne en un solo sitio las preguntas que **solo puede responder el usuario**
(decisiones de producto, de uso real o de despliegue). Recoge los apartados «Preguntas
abiertas» de cada especificación (`00` a `07`) y las dudas surgidas en las revisiones.

Cómo leerlo:

- Están agrupadas por módulo y, dentro de cada grupo, ordenadas por urgencia:
  **A** = condiciona la fase 2 (MVP: web + Gastos + Listas + migración) y hay que
  responderla antes de implementar; **B** = condiciona las fases 3 a 5 (aplicación móvil y
  tiendas); **C** = puede esperar a la fase del módulo (fase 6) o a una versión posterior.
- Cada pregunta indica entre paréntesis su origen (documento y número) y, en cursiva, **lo
  que se hará si nadie contesta**. Ninguna bloquea el trabajo, porque todas tienen un valor
  por defecto ya especificado.
- La fuente sigue siendo la especificación de cada módulo. Al responder una pregunta se
  actualiza allí, se borra de la lista de abiertas y se anota en el grupo 12, «Resueltas».
- **killbill ya no se apaga al final de la fase 2**, sino al final de la fase 4
  ([`0008`](../decisiones/0008-decisiones-de-alcance.md), punto 6). La urgencia **A** sigue
  significando «hay que responderla antes de implementar la fase 2», no «antes del corte».
- No están aquí las cuestiones técnicas que resuelve arquitectura (siguen en el apartado 11
  de cada especificación) ni las ya resueltas. La excepción es el grupo 9, «Arquitectura y
  pila»: decisiones técnicas que arquitectura ha tomado con un valor por defecto pero que
  corresponde confirmar al usuario (`05-clientes-y-api.md`, apartado 9). El grupo 11,
  «Flujo de trabajo», reúne las de la forma de trabajar el repositorio.

## 0. Las diez que más urgen

Rehecha el 2026-12-08, tras las decisiones de [`0008`](../decisiones/0008-decisiones-de-alcance.md), que cerraron seis de las diez anteriores (G-1, V-2, M-1, G-2, V-3 y V-4; grupo 12). Se mantienen las cuatro que seguían abiertas y entran seis de urgencia A o que el nuevo momento del corte adelanta.

| N.º | Pregunta | Por defecto |
|---|---|---|
| 1 | **Corte del MVP del núcleo**: recordatorios, calendario, costes y avisos push quedan en v1 (no existen en killbill). ¿De acuerdo? (N-1) | Quedan en v1 |
| 2 | **¿La lista de la compra entra en el MVP?** (V-1) | Sí, con paridad estricta |
| 3 | **Qué se migra**: ¿todos los espacios, incluidos los archivados? Los efímeros ya están decididos: se migran como hogares `GROUP` archivados. (M-2) | Todo |
| 4 | **Presupuestos migrados**: el último mes de cada categoría pasa a regla indefinida solo si es el mes de la migración o el anterior. ¿Vale? (G-3) | Sí |
| 5 | **Cuentas de desarrollador de Apple y Google**: ¿personales o de una organización? Desde `0008` la aplicación está en el camino para apagar killbill, y Google exige a las cuentas personales nuevas 14 días de prueba cerrada. (V-8) | Personal; se abren como muy tarde en la fase 3 |
| 6 | **Quién crea hogares y cuentas**: ¿registro por invitación, o das tú de alta todas las cuentas? Condiciona el primer bloque de la fase 1. (N-4) | Registro por invitación |
| 7 | **Partes negativas en datos antiguos**: fogarr no las admite; habría que corregirlas en killbill antes de migrar. (G-4) | Aceptado |
| 8 | **Quién toca gastos ajenos**: ¿cualquier `MEMBER`, como hoy, o solo el autor y los administradores? (G-5) | Como hoy |
| 9 | **Tipos de lista en el MVP**: ¿los cinco, o solo la lista de la compra, idéntica a killbill? (L-1) | Los cinco |
| 10 | **Dominio**: ¿fogarr hereda el de killbill o estrena uno? Cada aplicación emparejada guarda la dirección del servidor. (M-4) | Por decidir; no bloquea la implementación |

## 1. Visión, alcance y hoja de ruta (`00-vision-y-alcance.md` §10)

**A · Fase 2**

- **V-1** (00 n.º 1) ¿La lista de la compra entra en la fase 2? *Sí, con paridad estricta; la generalización queda para la fase 6a.*
- **V-5** (00 n.º 6) Umbrales de los criterios de éxito, en especial CE-04 (8 toques y 60 s) y CE-07 (30 días). *Se mantienen los propuestos.*
- **V-6** (00 n.º 9) Orden entre la aplicación y el resto de módulos: MVP web, luego aplicación (fases 3 a 5, con el corte de killbill al final de la 4), luego Listas, Mantenimiento, Vehículos y Mascotas (fase 6). *Ese orden.*

**B · Fases 3 a 5**

- **V-7** (00 n.º 10) Nombre e identificador en las tiendas: «fogarr» y `app.fogarr.mobile`; hay que comprobar que el nombre está libre. *Se asumen esos.*
- **V-8** (00 n.º 11) Cuentas de desarrollador: a nombre personal (tu nombre legal aparece como vendedor) o de una organización (exige D-U-N-S). *Personal.* **Sigue abierta** y gana urgencia: desde `0008` no se apaga killbill hasta tener la aplicación con Listas y Gastos, y sin cuentas no hay TestFlight ni prueba interna de Google Play.
- **V-10** (00 n.º 13) Instancia pública de demostración para la revisión de Apple: implica mantener un VPS pequeño. *Se monta al llegar a la fase 5.*
- **V-11** (00 n.º 4) Uso sin conexión solo en la aplicación (la web necesita conexión): ¿suficiente? *Sí.*
- **V-12** (00 n.º 14) Qué queda solo en la web: administración de la instancia, importaciones, exportación e informes de escritorio. *Así queda.*

**C · Puede esperar**

- **V-13** (00 n.º 2) Orden dentro de la fase 6: Mantenimiento → Vehículos → Mascotas. *Ese orden.*
- **V-14** (00 n.º 15; 04 n.º 15; 05 n.º 17) Widgets de pantalla de inicio y atajos del icono en el móvil. *Fuera de alcance.*

## 2. Núcleo (`01-nucleo.md` §11)

**A · Fase 2**

- **N-1** (01 §3, nota de corte) Recordatorios, calendario, costes y push quedan en v1 porque no existen en killbill. *Quedan en v1.*
- **N-2** (01 n.º 2) Privacidad dentro de «Casa»: lo personal vive en el hogar «Personal». ¿Necesitas gastos o listas privados dentro del hogar familiar? *No.*
- **N-3** (01 n.º 3) Cerrar y archivar un hogar `HOME`: ¿tiene sentido, o el ciclo de liquidación debería ser un «periodo» dentro de Gastos? *Se permite cerrar el hogar entero.*
- **N-4** (01 n.º 6) Quién crea hogares y cuentas: cualquier usuario crea hogares y cualquier `ADMIN` invita gente nueva a la instancia. ¿Prefieres dar tú de alta todas las cuentas? *Registro por invitación.*
- **N-6** (01 n.º 12) Borrado de hogar: inmediato tras escribir el nombre. ¿Prefieres un periodo de gracia (7 días)? *Inmediato.*
- **N-7** (01 n.º 13) Un expulsado solo vuelve con invitación nueva, y el nombre de quien sale se conserva en el historial salvo anonimización expresa. *Así queda.*
- **N-8** (01 n.º 11) Copias fuera de la máquina: fogarr deja el volcado en `/data/backups`. ¿Quieres que el servidor las suba a un destino remoto (S3, WebDAV)? *No en v1; se documenta restic o rsync.*
- **N-9** (01 n.º 10; ya no condiciona la fase 2: el servidor MCP ha bajado a v1) Agentes: ¿qué cliente MCP usas hoy y necesitas conectarlo desde asistentes en la nube (OAuth para MCP) o bastan las claves de API? *Claves de API.*

**B · Fases 3 a 5**

- **N-10** (01 n.º 16) Pantallas del núcleo en la aplicación: panel, agenda, notificaciones, actividad, búsqueda, documentos y cuenta reducida; ajustes del hogar, invitaciones y administración solo en la web. ¿Echas en falta invitar o gestionar miembros desde el móvil? *Solo web.*
- **N-11** (01 n.º 17) Sin conexión, el núcleo solo permite «completar recordatorio» y «subir adjunto». *Suficiente.*
- **N-12** (01 n.º 8) Canales de aviso: bandeja, push nativo y correo opcional. ¿Necesitas Telegram, ntfy o Home Assistant? *No en v1.*

**C · Puede esperar**

- **N-13** (01 n.º 1) Hogar «Personal» para cuentas `LIMITED` (un menor): ¿visible u ocultable? *Visible.*
- **N-14** (01 n.º 5) Acceso por defecto de un `LIMITED`: Listas y Mantenimiento con escritura, Mascotas y Vehículos en lectura, Gastos sin acceso. *Ese reparto.* Relacionado: ¿escritura por defecto en Mascotas para que un menor marque «le he dado de comer»? (04 n.º 6) *No.*
- **N-15** (01 n.º 7) ¿Permitir Mantenimiento en hogares `GROUP` (piso compartido)? *No.*
- **N-16** (01 n.º 9) ¿Archivador de documentos generales del hogar en el núcleo, o siempre dentro de Mantenimiento? *Dentro de Mantenimiento.*
- **N-17** (04 n.º 4; 06 P-06) ¿Agenda única de contactos del hogar en el núcleo (veterinario, taller, fontanero) o una por módulo? *Una por módulo.*

## 3. Gastos (`02-gastos.md` §11)

**A · Fase 2**

- **G-3** (02 n.º 8; 07 n.º 4) Presupuestos migrados: cada mes pasa a histórico y el último de cada categoría es regla indefinida solo si es del mes de la migración o del anterior. *Así.*
- **G-4** (02 n.º 9) Partes negativas en datos antiguos: fogarr no las admite; habría que corregir el gasto en killbill antes de migrar. *Aceptado.*
- **G-5** (02 n.º 5) Quién toca gastos ajenos: cualquier `MEMBER` edita y borra cualquier gasto del hogar (como hoy). ¿Se restringe al autor y a los administradores? *Como hoy.*
- **G-6** (02 n.º 6) Categorías solo `ADMIN`; presupuestos, cualquier `MEMBER`. *Así.*
- **G-7** (02 n.º 2) Menores y miembros sin cuenta quedan fuera del reparto por defecto. ¿Prefieres tutores (RF-GAS-19) en el MVP? *Fuera por defecto.*
- **G-8** (02 n.º 3) La diferencia entre las líneas del ticket y el importe se prorratea en proporción. ¿O a partes iguales? *En proporción.*
- **G-9** (02 n.º 7) Un miembro puede salir con saldo pendiente y queda como «ex miembro». ¿Impedir la salida hasta saldar? *Se permite.*
- **G-10** (02 n.º 10) OCR síncrono dentro de la petición (hasta 60 s). ¿Te basta? *Sí.*
- **G-11** (02 n.º 11) Las categorías de sistema nuevas `pets`, `vehicle` y `home` aparecen en todos los hogares. ¿O solo al activar cada módulo? *En todos.*
- **G-12** (02 n.º 12) Límites de OCR: 100 al día por hogar y 10 cada 5 minutos por usuario. *Esos valores.*
- **G-13** (02 n.º 13) Métodos de pago `CASH`, `BIZUM`, `TRANSFER`, `OTHER`. ¿Falta alguno? *Esos cuatro.*

**B · Fases 3 a 5**

- **G-14** (02 n.º 15) Pantallas en el móvil: inicio, alta con ticket, detalle, edición, saldos, liquidaciones y presupuestos; analítica, series, categorías, etiquetas, importación, exportación y ajustes solo en la web. *Así.*
- **G-15** (02 n.º 16) Sin cobertura solo se apunta un gasto rápido y se fotografía un ticket. *Suficiente.*
- **G-16** (02 n.º 18) Un ticket en cola que nadie revisa en 24 h pierde su adjunto por la purga. ¿Compensa una purga propia más larga? *No.*

## 4. Listas (`03-listas.md` §11)

**A · Fase 2**

- **L-1** (03 n.º 1) El MVP abre los cinco tipos de lista (comparten modelo). ¿Prefieres solo la lista de la compra, idéntica a killbill? *Los cinco.*
- **L-2** (03 n.º 3) Las listas personales de killbill se migran al hogar «Personal». ¿O como `PRIVATE` dentro de la casa? *Al hogar personal.*
- **L-4** (03 n.º 5 y 6) Listas privadas: nadie más las ve, ni el `OWNER`. ¿La exportación completa del hogar las incluye? *No las ve nadie y la exportación las excluye.*

**C · Puede esperar**

- **L-5** (03 n.º 4) Un `LIMITED` añade y marca, pero no edita ni borra. ¿Al menos lo suyo? *No.*
- **L-6** (03 n.º 7) Frontera: Listas = tareas puntuales; Mantenimiento = tareas periódicas con historial; recordatorios = avisos sueltos. ¿O un único gestor de tareas? *Esa frontera.*
- **L-7** (03 n.º 8) Sugerir marcados a partir del ticket (RF-LIS-35). *Futuro.*
- **L-8** (03 n.º 9; 04 n.º 3; 06 P-07) Que otros módulos añadan a la compra («se acaba el pienso», «comprar filtro»): exige un puerto nuevo en el núcleo. *Futuro.*
- **L-10** (03 n.º 11 y 12) Los 9 pasillos con orden configurable y las listas recurrentes a las 06:00. *Así.*

## 5. Migración desde killbill (`07-migracion-desde-killbill.md` §11)

**A · Fase 2**

- **M-2** (07 n.º 2) ¿Se migran todos los espacios, incluidos los archivados? *Todos.* Los efímeros ya están decididos (grupo 12): se migran como hogares `GROUP` archivados.
- **M-3** (07 n.º 1) Volumen real: espacios, usuarios, gastos y megabytes de `uploads`. *Lo dirá el primer `--dry-run`.*
- **M-4** (07 n.º 5) ¿fogarr hereda el dominio de killbill o estrena uno? *Por decidir; no bloquea la implementación.*
- **M-5** (07 n.º 6) ¿Todos habéis usado killbill desde la zona horaria de Madrid? *Se supone que sí.*
- **M-6** (07 n.º 7) Imágenes originales: ¿basta con conservarlas en la copia de killbill? *Sí; fogarr guarda WebP.*
- **M-7** (07 n.º 8) Observación de 30 días con killbill parado e intacto y 48 h de ventana de marcha atrás. *Esos plazos.*

## 6. Mantenimiento (`06-mantenimiento.md` §11.1) · fase 6b

- **MA-1** (P-01) ¿Entran aquí las tareas domésticas cotidianas (limpieza, basura)? Conviene decidirlo antes de implementar. *No.*
- **MA-2** (P-03) Recibos de suministros: ¿aquí con consumo, o basta el gasto recurrente en Gastos? *Aquí, en v1.*
- **MA-3** (P-09) ¿Completar tareas o abrir incidencias sin cobertura (trastero, sótano)? *No en v1 (nivel `cache`).*
- **MA-4** (P-04 y P-05) Garantía legal de 36 meses por defecto y plantillas con periodicidad legal mostradas como orientativas. *Sí, editables.*
- **MA-5** (P-02) Privacidad: `LIMITED` no ve contratos ni importes; no hay registros privados entre adultos. *Así.*
- **MA-6** (P-11) ¿Qué datos reales quieres cargar primero? ¿Hace falta importación CSV? *Sin importación en v1.*
- **MA-7** (P-12) Viviendas, estancias, plantillas, biblioteca de documentos e informes solo en la web. *Así.*
- **MA-8** (P-08 y P-10) Crear un elemento desde un gasto ya registrado; gestión de una vivienda alquilada a terceros. *Futuro.*

## 7. Vehículos (`05-vehiculos.md` §11) · fase 6c

- **VE-1** (n.º 1) Alcance del MVP del módulo: ficha, cuentakilómetros, repostajes, planes e intervenciones, ITV, seguro, documentos, conductores y gasto asociado. *Ese.*
- **VE-2** (n.º 2 y 3) Repostaje fotografiando el ticket (exige subir el OCR al núcleo) o «adoptar» un gasto ya creado en Gastos. *No en v1: el repostaje se apunta en Vehículos y genera el gasto.* La misma pregunta vale para Mascotas (04 n.º 2).
- **VE-3** (n.º 15) ¿Apuntar repostajes, kilómetros y averías sin cobertura? *No en v1.*
- **VE-4** (n.º 6) Reglas de ITV orientativas y editables, a validar con la normativa antes de publicar. *Sugerencia editable.*
- **VE-5** (n.º 7) ¿Vehículos en el hogar personal, o un vehículo visible solo para sus conductores? *No.*
- **VE-6** (n.º 8) Un `MEMBER` edita cualquier registro pero solo borra los suyos. *Así.*
- **VE-7** (n.º 4, 5 y 9) El precio de compra no crea gasto; las multas no van a Gastos; el seguro fraccionado se registra como una prima única. *Así.*
- **VE-8** (n.º 18) ¿Es prioritario ver y subir PDF dentro de la aplicación? (Arquitectura ya ha añadido el selector y el visor de documentos.) *Entra con la fase del módulo.*
- **VE-9** (n.º 10 a 14) Bicicletas y patinetes como vehículos sin matrícula; sin trayectos; perfiles `ES` y `GENERIC`; sin importación; solo kilómetros. *Así.*

## 8. Mascotas (`04-mascotas.md` §11) · fase 6d

- **MS-1** (n.º 11) ¿Qué animales hay hoy en tu hogar? Prioriza plantillas, iconos y tipos de rutina.
- **MS-2** (n.º 1) Alcance del MVP del módulo: ficha, cartilla, pautas, medicación, visitas, contactos, documentos, rutinas y coste de visitas; seguros, dieta, suministros y servicios en v1. *Ese.*
- **MS-3** (n.º 8) Plantillas de pautas: ¿conjunto inicial `es` revisado por ti o por un veterinario, o empezar sin plantillas? Al ser un proyecto público hay que decidir quién responde de su contenido. *Sin plantillas hasta que alguien las revise.*
- **MS-4** (n.º 13) ¿Marcar tomas y rutinas sin conexión? *No en v1.*
- **MS-5** (n.º 7) Las rutinas diarias no crean recordatorios del núcleo (serían decenas al día). *Así.*
- **MS-6** (n.º 5 y 9) Costes compartidos entre mascotas sin prorrateo; costes y seguros ocultos para `LIMITED`. *Así.*
- **MS-7** (n.º 10 y 14) Ficha para cuidadores con enlace público sin cuenta; qué queda solo en la web. *Futuro; solo web lo propuesto.*

## 9. Arquitectura y pila (`05-clientes-y-api.md` §9; `01-stack.md` §6 y §7)

Decisiones técnicas con valor por defecto ya aplicado en el esqueleto, que solo el usuario puede confirmar o cambiar.

**A · Antes de construir sobre el esqueleto**

- **AR-4** (01-stack §6; 05-clientes §9.10) Presupuesto de tamaño de la imagen. **Resuelta** ([`0005`](../decisiones/0005-capa-de-datos-kysely.md)): al sustituir Prisma por Kysely, las migraciones las aplica una orden propia (`fogarr migrate`) y la CLI de Prisma ya no está en la imagen. Medida nueva: **229 MB (amd64) y 248 MB (arm64)**, antes 410 y 429 MB; por debajo del objetivo de 350 MB, todavía sin Better Auth, pg-boss ni `sharp`. El presupuesto no cambia (objetivo 350 MB, límite 450 MB).

**B · Fases 3 a 5**

- **AR-3** (05-clientes §9.7; `0002` §6.1) Propuestas del debate que no se han adoptado: recordatorios **locales** ya en v1 (sin depender del push); vaciado de la cola de escrituras **en segundo plano**; actualizaciones **OTA**; pruebas automatizadas en dispositivo o simulador (por ejemplo, con **Maestro**); **adelantar** la apertura de las cuentas de desarrollador y la aplicación en el calendario. *No se adopta ninguna en v1; las cuentas se abren como muy tarde en la fase 3.*

**C · Puede esperar**

- **AR-2** (05-clientes §9.9; `0003`, alternativas descartadas) Interfaz única con Expo universal: descartada por ahora. ¿Cuándo se reabre? *Solo si, terminadas las fases 2 a 4, el coste de escribir cada pantalla dos veces resulta excesivo; entonces se prototipa sin tocar servidor ni paquetes.*

## 10. Pendientes que no son preguntas de producto

Para que no se pierdan, cosas que necesitan una acción del usuario y no una decisión:

- **Revisión legal** del permiso adicional de [`LICENSE-APP-STORE.md`](../../LICENSE-APP-STORE.md) antes de aceptar contribuciones externas. La licencia ya está confirmada (AGPL-3.0-or-later con ese permiso; grupo 12): queda solo esta tarea.
- **DCO**: `CONTRIBUTING.md` ya no exige `Signed-off-by` (grupo 12). Antes de aceptar la primera contribución externa hay que decidir cómo se acredita el origen de las contribuciones (volver al DCO con comprobación en el CI u otra fórmula), junto con la revisión legal anterior y con FT-3.
- **Cuenta de EAS y `eas.projectId`**, cuentas de desarrollador de Apple y de Google, y el secreto `EXPO_TOKEN` del repositorio: sin ellos no funciona el flujo `mobile-release` (V-8).
- **Primer `--dry-run`** de la migración sobre una copia real de killbill: responde M-3 y descubre los casos G-4.
- **Primera ejecución del CI**: los tres flujos de `.github/workflows/` no se han ejecutado nunca. Tras el primer `push` a `main`, comprobar una ejecución de `ci`, `server-release` y `mobile-release`.
- **Retirar las excepciones a la antigüedad mínima de publicación** de `pnpm-workspace.yaml` antes del 2027-01-08: pasada esa fecha `pnpm check` falla (`01-stack.md`, apartado 7.1).
- **Medir la memoria** del servidor en una Raspberry Pi 4 o un NAS antes de la primera versión pública (`01-stack.md`, apartado 6): las lecturas que hay (134 MiB en arm64 nativo en un portátil; 186 MiB en amd64 emulado) no son del equipo de referencia.

## 11. Flujo de trabajo (`docs/decisiones/0007-convencion-de-trabajo.md`)

Preguntas del apartado 8 de [`0006`](../decisiones/0006-comparativa-de-flujos-de-trabajo.md) que siguen abiertas tras adoptar la convención de [`0007`](../decisiones/0007-convencion-de-trabajo.md).

**A · Antes o durante la fase 1**

- **FT-1** (0006 §8.8; 0007 §6) Medir el coste real de la convención. Nadie tiene la cifra: ¿se cronometra la revisión de la propuesta y del cierre en los **dos primeros cambios** de la fase del núcleo (el primero, la autenticación web), y se auditan unos 10 PR al acabarla para contar cuántos cambian comportamiento sin tocar `docs/spec`? *Sí: se anota el tiempo en la descripción de esos dos PR y la auditoría se hace al cerrar la fase 1. Con más de dos o tres casos, o con propuestas que crezcan hacia las mil palabras, se revisa `0007`.*

**B · Antes de aceptar contribuciones externas**

- **FT-3** (0006 §8.7) ¿Cuándo se esperan colaboradores externos, es público el repositorio y qué protección tiene `main`? De ello dependen la política de uso de IA en contribuciones, los formularios de incidencias, que la plantilla de PR sea bloqueante y, desde `0008`, la vuelta del DCO y la revisión legal del permiso para tiendas. *No se añade nada de eso todavía; la plantilla de PR existe y no bloquea.*

**C · Puede esperar**

- **FT-4** (0006 §8.6) Formato de los requisitos. `docs/spec` usa tres formatos de definición (tabla, negrita y viñeta), los tres admitidos y documentados (`04-convenciones.md`, apartado 10.2). Las filas de tabla ocupan una sola línea de cientos de caracteres: un cambio de media frase sustituye la línea entera y dos ramas sobre filas contiguas entran en conflicto. ¿Se unifica el formato o se parten las filas? *No: se mantienen los tres formatos y se evita el conflicto con la regla de no editar el mismo documento desde dos worktrees.*
- **FT-5** (0006 §8.11) ¿Se reparte `AGENTS.md` en ficheros anidados por carpeta? Los procedimientos ya han salido a skills, pero el fichero sigue por encima de las 200 líneas. Con Claude Code, los `AGENTS.md` anidados exigen un `CLAUDE.md` con importación en cada carpeta mientras exista el de la raíz, y eso no se ha probado en una sesión real. *No se reparte por ahora.*

Resueltas por `0007` (no hace falta responderlas): si el porqué de cada cambio grande queda en el repositorio (sí, en `docs/cambios`); si se mantiene un script y unas skills propias en lugar de una herramienta de terceros (sí); deltas formales y archivado (no: se revisa el `git diff` de `docs/spec`); dos worktrees sobre el mismo documento de `docs/spec` (no se lanzan a la vez); dónde vive el estado «implementado» (se deriva de las pruebas que citan el requisito); y el piloto de OpenSpec de `0001` (sustituido).

## 12. Resueltas

Respuestas del usuario, con su fecha. El detalle y las consecuencias de cada una están en el registro de decisiones que se cita; las especificaciones ya las recogen.

### 2026-12-08 · [`0008-decisiones-de-alcance.md`](../decisiones/0008-decisiones-de-alcance.md)

| Código | Pregunta | Respuesta |
|---|---|---|
| **AR-5** | ¿RLS de PostgreSQL como segunda barrera antes de la primera versión? | **Políticas escritas, sin exigirlas.** Las políticas se escriben en las migraciones desde ya; el servidor sigue con un único rol de base de datos y no las activa como barrera. Activarlas más adelante debe ser un cambio pequeño (`03-tenancy-y-seguridad.md`, apartado 4) |
| **AR-1** | ¿Rama 5 de Hono (5.0.0, recién publicada) o empezar en la 4.13.24? | **Se queda la 5.0.0** |
| **G-1** | Corte del MVP de Gastos: ¿alguna función de paridad puede bajar a v1? | Bajan a v1 **«pasar a compartido»** (RF-GAS-08) y **«cerrar para liquidar»** (RF-GAS-42). Se quedan en el MVP la importación CSV, la exportación y la analítica |
| **V-2** | ¿El servidor MCP es imprescindible en el MVP? | **No: baja a v1** (RF-NUC-143, RF-NUC-144, RF-NUC-145, RF-NUC-147, RF-GAS-58 y RF-LIS-31). N-9 (qué cliente MCP y si hace falta OAuth) sigue abierta, ya sin urgencia |
| **V-3** | Hogares efímeros e invitados: ¿se usan o se aplazan? | **Aplazados**, fuera del MVP y sin fecha (RF-NUC-27 y RF-NUC-50 a RF-NUC-53 pasan a «futuro»). Los espacios efímeros de killbill se migran como hogares normales (`GROUP`) archivados |
| **M-2** (parte) | ¿Se migran los espacios efímeros? | Sí, como hogares `GROUP` archivados. El resto de la pregunta (los archivados no efímeros) sigue abierta |
| **G-2** | Liquidaciones de 0 € y «Archivar historial»: ¿las usas? | **Se descartan**: no se migran ni existen en fogarr; el importador las lista en su informe (`A-SETTLEMENT-ZERO`) |
| **M-1** | ¿Se apaga killbill en la fase 2, antes de que exista la aplicación? | **No.** killbill se apaga **cuando exista la aplicación móvil con Listas y Gastos** (final de la fase 4). La migración definitiva se hace entonces; antes puede haber migraciones de ensayo |
| **V-9** | Avisos push: ¿genéricos, con texto completo o desactivados por defecto? | **Activos con contenido genérico** por defecto |
| **V-4** | Licencia: ¿AGPL con permiso adicional para tiendas, o permisiva para la aplicación y los paquetes? | **AGPL-3.0-or-later con el permiso adicional para tiendas**, confirmada. La revisión legal del permiso queda como tarea antes de aceptar contribuciones externas (grupo 10) |
| **FT-2** | DCO: ¿se comprueba en el CI o se relaja la exigencia? | **Se retira la exigencia** de `Signed-off-by` de `CONTRIBUTING.md` hasta que haya colaboradores externos |

Sin objeto tras esas decisiones (no se han respondido; vuelven si cambia lo decidido):

- **L-3** (03 n.º 2) Hacer la compra con la web, con cobertura, entre la fase 2 y la 4: ya no hay ese periodo, porque killbill sigue en uso hasta que la aplicación tiene Listas.
- **N-5** (01 n.º 14), **G-17** (02 n.º 19) y **L-9** (03 n.º 10) Qué pueden hacer los invitados (`GUEST`) de un hogar efímero: quedan aplazadas con los hogares efímeros.

