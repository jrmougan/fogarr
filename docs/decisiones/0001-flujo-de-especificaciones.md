# 0001 — Flujo de especificaciones: ¿OpenSpec, otra herramienta o Markdown propio?

- **Estado:** propuesta, pendiente de decisión del mantenedor
- **Fecha:** 2026-12-07
- **Ámbito:** cómo se escriben, cambian y validan las especificaciones de fogarr cuando casi todo el desarrollo lo hacen agentes de IA

## 1. Resumen y recomendación

**Recomendación: adoptar OpenSpec, pero no hoy y no convirtiendo en bloque la especificación inicial.**

1. **Ahora (mientras se redactan `docs/spec`, `docs/arquitectura` y el esqueleto):** no tocar nada. `docs/spec` sigue en su formato propio (RF-`<MOD>`-nn, prioridad, criterios de aceptación). Cambiar el formato a mitad de redacción solo añade ruido.
2. **Al empezar a implementar el primer módulo:** instalar OpenSpec 2.x con alcance de proyecto y usarlo como **flujo de cambios** (proponer → aplicar → archivar) durante un piloto de 3 a 5 cambios reales, con criterios de salida explícitos (sección 5.6).
3. **Reparto de papeles sin duplicar texto:** `docs/spec` es el **catálogo de producto** (lo que se quiere construir, con prioridades); `openspec/specs/` es el **contrato de lo ya construido**. Cada requisito se **mueve** de un sitio al otro cuando el cambio que lo implementa se archiva, conservando su identificador `RF-<MOD>-nn`.
4. **Si el piloto no convence:** se desinstala la herramienta y se conserva la estructura de carpetas como convención en Markdown (sección 6). Todo lo que OpenSpec escribe es Markdown plano, así que la salida es barata.

Los tres argumentos que deciden:

- **Es la única opción que combina varios agentes, cambios como deltas sobre una especificación viva y validación determinista por CLI.** Spec Kit y BMAD organizan el trabajo por funcionalidad o por ticket y no tienen especificación viva con deltas ni validador de formato; Kiro ata a su propio producto.
- **La propia documentación de OpenSpec desaconseja la conversión en bloque** de requisitos ya escritos, y su modelo («las specs describen cómo se comporta el sistema hoy») no encaja con un catálogo que incluye requisitos `v1` y `futuro` sin construir. De ahí la adopción incremental.
- **El riesgo principal es la velocidad de cambio de la herramienta**, no su calidad: 14 versiones en diez semanas, una 2.0 con ruptura hace menos de un mes y el fusionado determinista de `archive` declarado en modo mantenimiento. Por eso se propone fijar versión, pilotar y tener plan de retirada.

## 2. Situación de partida

Lo que se sabe del proyecto y condiciona la decisión:

- Una sola persona mantiene fogarr y desarrolla con agentes: Claude Code sobre todo, también Codex y opencode, orquestados en worktrees con Orca.
- Proyecto nuevo en código, pero con una especificación inicial grande ya en redacción: una spec en Markdown por módulo, requisitos numerados `RF-<MOD>-nn`, prioridad MVP/v1/futuro y criterios de aceptación.
- Arquitectura modular: Gastos, Listas, Mascotas, Vehículos, Mantenimiento del hogar y un núcleo (hogar, miembros, permisos, sistema de módulos).
- Open source: colaboradores externos podrían llegar con sus propios agentes.
- Documentación en español.

**Advertencia sobre lo no verificado:** en el momento de escribir este documento el repositorio solo contenía el commit inicial; `docs/spec`, `docs/arquitectura` y `docs/killbill` aún no existían. El formato de `docs/spec` descrito arriba procede del encargo, no de haber leído los archivos. El mapeo de la sección 5.3 debe revisarse contra los documentos reales antes de aplicarlo.

## 3. Cómo funciona OpenSpec hoy (versión 2.3.0)

Verificado leyendo el repositorio oficial y ejecutando la CLI en un directorio temporal, fuera de este repositorio.

**Estructura.** `openspec init` crea:

```
openspec/
├── config.yaml        contexto y reglas del proyecto para los agentes
├── specs/             fuente de verdad: una carpeta por capacidad, con spec.md
└── changes/           cambios en curso, una carpeta por cambio
    └── archive/       cambios terminados, con prefijo de fecha
.agents/skills/        7 skills de flujo (unos 103 KB de instrucciones)
.claude/skills/        enlaces simbólicos a las anteriores
```

**Specs frente a cambios.** `openspec/specs/<capacidad>/spec.md` describe el comportamiento actual. Un cambio es una carpeta `openspec/changes/<nombre>/` con `proposal.md` (por qué y alcance), `design.md` (enfoque técnico), `tasks.md` (lista de tareas con casillas) y `specs/<capacidad>/spec.md` con **deltas**: secciones `## ADDED Requirements`, `## MODIFIED Requirements`, `## REMOVED Requirements` y `## RENAMED Requirements`. Admite capacidades anidadas (probado con `nucleo/permisos`).

**Formato de requisitos y escenarios.**

```markdown
### Requirement: <nombre>
El sistema MUST ...

#### Scenario: <nombre>
- **GIVEN** ...
- **WHEN** ...
- **THEN** ...
```

El nombre que sigue a `Requirement:` es la **clave** con la que `archive` casa los deltas con la spec principal.

**Ciclo.** Las skills son `openspec-explore`, `openspec-propose`, `openspec-apply-change`, `openspec-update-change`, `openspec-sync-specs`, `openspec-archive-change` y el enrutador `openspec`. Hay un perfil ampliado con `new`, `continue`, `ff`, `verify`, `bulk-archive` y `onboard`. Al archivar, los deltas se fusionan en la spec principal y la carpeta del cambio pasa a `changes/archive/AAAA-MM-DD-<nombre>/`.

**Validación.** `openspec validate --all --strict` comprueba la estructura. Resultados de la prueba con specs en español:

| Caso probado | Resultado |
|---|---|
| Requisito sin ningún `#### Scenario:` | **Error** |
| Requisito con «debe» en vez de `MUST`/`SHALL` | Aviso; falla con `--strict` |
| Escenario con «CUANDO/ENTONCES» en vez de `WHEN`/`THEN` | Aviso; falla con `--strict` |
| Texto del requisito de más de 500 caracteres | Aviso; falla con `--strict` |
| Nombre `RF-GAS-01 Registrar gasto` y línea `**Prioridad:** MVP` | Válido; ambos sobreviven al archivado |
| Delta `MODIFIED` que omite un escenario existente | **Error** en `validate` y `archive` aborta sin tocar archivos |
| Sección no estándar al final de la spec (`## Notas de migración`) | No se señala |

**Idioma.** `openspec init --language "Español"` escribe la instrucción en `config.yaml`. La prosa puede ir en español, pero los encabezados estructurales y las palabras `MUST`/`SHALL`/`WHEN`/`THEN` deben quedarse en inglés porque el validador depende de ellos.

**Integración con agentes.** Más de 40 herramientas en la matriz de soporte, entre ellas Claude Code, Codex y OpenCode. Desde la 2.0 todo son skills en `.agents/skills/` (formato abierto Agent Skills), con enlaces para las herramientas que leen su propia carpeta. Codex las invoca con `$openspec-propose`; el resto, con `/openspec-propose`.

**Estado del proyecto** (API de GitHub y registro de npm, 2026-12-07):

- Versión 2.3.0, publicada el 2026-12-02. Licencia MIT. Requiere Node.js 22.20 o superior, o el instalador autónomo, o Homebrew.
- 76 622 estrellas, 5 255 forks, 233 incidencias abiertas, último push el 2026-12-07. Unos 6,3 millones de descargas en npm en los últimos 30 días.
- Dos mantenedores principales (Tabish Bidiwale y Clay Good), más una cuenta de automatización.
- Thoughtworks Technology Radar lo sitúa en el anillo *Trial* (noviembre de 2026) y advierte de que mantener la spec persistente al día sigue exigiendo disciplina.

**Señales de inestabilidad** que hay que conocer:

- 14 versiones entre el 2026-09-23 y el 2026-12-02. La 2.0.0 (2026-11-11) eliminó los comandos `/opsx:*` en favor de skills; la 2.1 cambió el destino por defecto de `init` a instalación global.
- Parte de la documentación del repositorio (`docs/`) todavía describe los comandos 1.x; la vigente está en `docs-lab/` y en openspec.dev.
- El registro de cambios de la 2.3.0 declara el fusionado determinista de `openspec archive` **en modo mantenimiento**. La incidencia #2033, abierta, estudia sustituirlo por un fusionado hecho por el agente, y documenta fallos pasados: cabeceras que derivan, y escenarios perdidos cuando dos cambios modifican el mismo requisito.
- `openspec update` reemplaza enteras las carpetas de las skills propias: cualquier edición manual dentro se pierde.
- Telemetría anónima activada por defecto (nombres de comando y versión); se desactiva con `openspec config set telemetry.enabled false` o `DO_NOT_TRACK=1`.

## 4. Comparativa

| Criterio | OpenSpec 2.3 | GitHub Spec Kit 1.4 | Kiro (specs) | BMAD-METHOD 7.2 | Markdown propio + convenciones |
|---|---|---|---|---|---|
| Unidad de trabajo | Cambio con deltas sobre spec viva por capacidad | Carpeta por funcionalidad (`spec`, `plan`, `tasks`) | Spec por funcionalidad o por bug (`requirements`, `design`, `tasks`) | Árbol de tickets (iniciativa, épica, historia) | La que se defina |
| Curva de adopción | Baja: un `init`, 3 o 4 skills de uso diario | Media: constitución más 6 pasos por funcionalidad | Baja dentro de Kiro; alta si implica cambiar de herramienta | Alta: varios agentes con rol, módulos, instalador | Nula al principio; el coste es diseñar y pulir las convenciones |
| Dependencia de la herramienta | Baja: Markdown plano; la CLI es prescindible | Media: plantillas y scripts en `.specify/` | Alta: producto de AWS con créditos | Media-alta: estructura y vocabulario propios | Ninguna |
| Varios agentes | Sí: más de 40, skills compartidas en `.agents/skills/` | Sí: integraciones por agente | No: el flujo vive en Kiro (IDE, CLI, web) | Sí: cualquier herramienta con skills | Sí, pero hay que mantener las instrucciones para cada uno |
| Cambios sobre spec existente | Nativo: ADDED/MODIFIED/REMOVED/RENAMED y archivado | Se revisa la spec de la funcionalidad; sin deltas ni archivo en el núcleo | No documentado en las páginas consultadas | Actividad «aprender y ajustar»; sin deltas | Solo si se define y se respeta |
| Validación automática | Sí, determinista (`validate --strict`), apta para CI | No hay validador de formato; `analyze` y `converge` los ejecuta el agente | Análisis de requisitos por el agente | No descrita; revisiones humanas | Ninguna salvo que se escriba un script |
| Coste de mantenimiento | Seguir versiones frecuentes; `update` tras cada subida | Similar, más Python 3.11 y uv | Suscripción; 50 créditos al mes gratis | El mayor: más artefactos y ceremonia por cambio | Mantener a mano skills e instrucciones propias |
| Madurez y actividad | 76 mil estrellas; v2.3.0 (2026-12-02); Radar *Trial* | 154 mil estrellas; v1.4.8 (2026-12-04); respaldo de GitHub | Producto comercial activo | 56 mil estrellas; v7.2.1 (2026-12-07) | No aplica |
| Licencia | MIT | MIT | Propietaria (supuesto; el repositorio público no declara licencia) | MIT | No aplica |
| Requisitos | Node 22.20+ o binario autónomo | Python 3.11+ y uv | Cuenta de Kiro | uv, Node 22+ y Git | Ninguno |

Otras herramientas vistas solo por sus metadatos, sin análisis a fondo:

- **Superpowers** (obra/superpowers, MIT, 334 mil estrellas): metodología basada en skills con planes de implementación. No mantiene una especificación viva; es complementaria, no sustituta.
- **Agent OS** (buildermethods/agent-os, MIT, 5,7 mil estrellas, último push en octubre de 2026): inyección de estándares del código y specs. Menor actividad.
- **GSD** (gsd-build/get-shit-done, MIT, 64 mil estrellas, último push en mayo de 2026): centrada en Claude Code y sin actividad reciente en ese repositorio.

Por qué se descartan las alternativas para fogarr:

- **Spec Kit:** bueno para arrancar funcionalidades desde cero, pero una carpeta por funcionalidad dispersa el contrato de cada módulo en muchas specs, y fogarr ya tiene una spec por módulo. Añade Python y uv a un proyecto que no los necesita.
- **Kiro:** el flujo no es portable a Claude Code, Codex ni opencode, que son las herramientas del mantenedor.
- **BMAD:** pensada para simular un equipo con roles. Para una persona con la especificación ya escrita, la fase de análisis y producto que aporta está hecha.

## 5. Ventajas y riesgos para fogarr

### 5.1 Ventajas reales

- **Mismo procedimiento para los tres agentes.** Las skills viven en `.agents/skills/` y se versionan con el repositorio, así que Claude Code, Codex y opencode siguen los mismos pasos sin mantener tres juegos de instrucciones.
- **Un cambio es una carpeta autocontenida**, lo que casa con un worktree de Orca por cambio: propuesta, diseño, tareas y deltas viajan en la rama.
- **Una capacidad por módulo** encaja de forma directa: `gastos`, `listas`, `mascotas`, `vehiculos`, `mantenimiento` y el núcleo dividido en `nucleo/hogar`, `nucleo/permisos` y `nucleo/modulos`.
- **Los identificadores existentes sirven de clave estable.** Poner `RF-GAS-01` en el nombre del requisito reduce el fallo conocido de cabeceras que derivan al fusionar.
- **El validador frena a los agentes.** En la prueba impidió archivar un delta que habría borrado un escenario en silencio.
- **Colaboradores externos.** Es la herramienta de su clase más extendida con licencia MIT; quien llegue con su agente puede leer `openspec/` y proponer un cambio revisable en un PR.
- **El archivo conserva el porqué** de cada cambio, útil para una persona sola que vuelve a un módulo meses después.

### 5.2 Riesgos y motivos para no adoptarlo

- **Desajuste de modelo.** `openspec/specs/` debe describir lo construido. Volcar ahí requisitos `v1` y `futuro` lo convierte en una lista de deseos y rompe la premisa. La propia guía para proyectos existentes dice que los documentos de requisitos previos son material de partida, no specs que convertir.
- **Mezcla de idiomas.** Encabezados y palabras clave en inglés dentro de documentos en español. Es funcional pero poco elegante, y un colaborador que escriba «DEBE» verá fallar la validación estricta.
- **Formato más rígido que el actual.** Todo requisito necesita al menos un escenario con disparador y resultado, y menos de 500 caracteres de texto. Los criterios de aceptación en lista libre hay que reescribirlos.
- **Dos sitios con requisitos** durante toda la vida del proyecto (`docs/spec` y `openspec/specs`). Sin la regla de «mover, no copiar» de la sección 5.4, divergen.
- **Herramienta en movimiento.** Rupturas recientes, documentación a caballo entre 1.x y 2.x, y el futuro de `archive` sin decidir. Hay que fijar versión y leer el registro de cambios antes de cada subida.
- **Cambios paralelos sobre el mismo requisito.** Con varios agentes en worktrees es el escenario exacto en el que se han documentado pérdidas de escenarios. Se mitiga archivando solo en la rama principal, de uno en uno.
- **Peso en contexto.** Unos 103 KB de skills; cada invocación carga entre 11 y 23 KB de instrucciones.
- **Ceremonia para lo pequeño.** Un arreglo de una línea no merece propuesta, diseño y tareas. Hace falta una regla que diga cuándo se salta el flujo.
- **Alternativa barata disponible.** Una persona con buenas convenciones y un `AGENTS.md` claro consigue buena parte del beneficio sin dependencia alguna (sección 6).

### 5.3 Plan de adopción: mapeo de formatos

A revisar contra los documentos reales de `docs/spec` cuando existan.

| En `docs/spec` | En OpenSpec |
|---|---|
| Un archivo por módulo | `openspec/specs/<modulo>/spec.md`; el núcleo, en `nucleo/<capacidad>/spec.md` |
| Introducción del módulo | `## Purpose` (al menos 50 caracteres) |
| `RF-GAS-01` y su título | `### Requirement: RF-GAS-01 <título>`; identificador y título no se cambian, y si hay que cambiar el título se usa `## RENAMED Requirements` |
| Prioridad MVP/v1/futuro | Línea `**Prioridad:** MVP` bajo la cabecera (comprobado que se conserva) |
| Descripción del requisito | Una frase con `MUST` o `SHALL`, un solo comportamiento observable |
| Cada criterio de aceptación | Un `#### Scenario:` con nombre descriptivo y pasos `**WHEN**`/`**THEN**`, con `**GIVEN**` opcional |
| Notas de implementación o de datos | No van en la spec: al `design.md` del cambio o a `docs/arquitectura` |
| Requisitos `futuro` | No se migran; permanecen en `docs/spec` |

Ejemplo de requisito convertido:

```markdown
### Requirement: RF-GAS-01 Registrar gasto
**Prioridad:** MVP

El sistema MUST permitir a un miembro del hogar registrar un gasto con importe, fecha, pagador y reparto.

#### Scenario: Alta de gasto con reparto a partes iguales
- **GIVEN** un hogar con dos miembros
- **WHEN** un miembro registra un gasto de 30,00 € a partes iguales
- **THEN** cada miembro queda con una parte de 15,00 €
```

### 5.4 Qué pasa con cada carpeta de documentación

- **`docs/spec`:** sigue siendo el catálogo y la hoja de ruta. Cuando se archiva un cambio que implementa un requisito, en `docs/spec` se sustituye su texto por una línea de referencia: `RF-GAS-01 — implementado; contrato vigente en openspec/specs/gastos/spec.md`. Así cada requisito tiene un único texto normativo en cada momento.
- **`docs/arquitectura`:** no se convierte. Un resumen de pocas líneas (stack, tenancy, convenciones) va en el campo `context` de `openspec/config.yaml`, con la ruta a los documentos completos. Las decisiones propias de un cambio van en su `design.md`; las transversales, como nuevos registros en `docs/decisiones`.
- **`docs/killbill`:** no se convierte. Es material de consulta para `openspec-explore` cuando un cambio replica o sustituye comportamiento de killbill.

### 5.5 Comandos y orden

Cuando `docs/spec` y el esqueleto estén terminados, en una rama dedicada:

```bash
# 1. Instalar la CLI con versión fijada (o: brew install openspec)
npm install -g @fission-ai/openspec@2.3.0
openspec config set telemetry.enabled false

# 2. Inicializar en el repositorio, con las skills versionadas en el proyecto
cd /Users/jeromo/orca/projects/fogarr
openspec init --scope project --tools claude,codex,opencode --language "Español"

# 3. Comprobar y versionar
openspec validate --all --strict --no-interactive
git add openspec .agents .claude && git commit
```

Notas sobre estos pasos:

- `--scope project` es imprescindible: desde la 2.1 el valor por defecto instala las skills en la carpeta personal y los colaboradores no las recibirían.
- En la prueba, este `init` creó `openspec/`, `.agents/skills/` y enlaces en `.claude/skills/`. Si ya existe una carpeta `.claude/skills/` con skills propias, conviene revisar el resultado antes de confirmar.
- Antes de subir de versión: leer el registro de cambios, ejecutar `openspec update --dry-run` y después `openspec update`.

Después, a mano:

4. Editar `openspec/config.yaml`: en `context`, el idioma, el resumen de arquitectura y las rutas a `docs/arquitectura` y `docs/spec`; en `rules`, que todo requisito conserve su identificador `RF-<MOD>-nn`, que los nuevos tomen el siguiente número libre del módulo y que la propuesta cite los RF afectados.
5. Añadir a `AGENTS.md` y `CLAUDE.md` tres reglas: cuándo se usa el flujo, que no se editan las skills `openspec-*` y que el archivado se hace solo en la rama principal.
6. Añadir `openspec validate --all --strict --no-interactive` a la integración continua.
7. Primer cambio piloto con `/openspec-propose`, sobre un grupo pequeño de requisitos MVP del primer módulo. Sus deltas son todos `ADDED` y crean la spec del módulo al archivar.

### 5.6 Flujo diario y criterios del piloto

Flujo por cambio:

1. `/openspec-explore` (opcional), indicando al agente los RF de `docs/spec` y la parte relevante de `docs/arquitectura`.
2. `/openspec-propose <nombre-del-cambio>` en un worktree nuevo de Orca. Se revisan la propuesta y los deltas antes de escribir código.
3. `/openspec-apply-change` en el mismo worktree. Puede hacerlo un agente distinto del que propuso.
4. PR con código y carpeta del cambio; la CI ejecuta `openspec validate`.
5. Tras fusionar, `/openspec-archive-change` en la rama principal, un cambio cada vez, y actualización de la línea de referencia en `docs/spec`.

Cuándo se salta el flujo: erratas, arreglos que no alteran comportamiento observable, dependencias y refactorizaciones internas.

El piloto se da por bueno si, tras 3 a 5 cambios:

- Los tres agentes completan el ciclo sin instrucciones adicionales.
- El archivado no ha perdido ni duplicado requisitos.
- Preparar un cambio no lleva más de unos 15 minutos de revisión humana.
- Las specs en español con palabras clave en inglés resultan legibles para el mantenedor.

Si falla alguno, se pasa a la sección 6.

### 5.7 Estimación de esfuerzo

Son estimaciones, no mediciones.

| Tarea | Esfuerzo |
|---|---|
| Instalación, `config.yaml`, reglas en `AGENTS.md`, CI | 1 a 2 horas |
| Primer cambio piloto completo, incluido el aprendizaje | Media jornada |
| Coste adicional por cambio una vez asentado | 10 a 20 minutos de revisión humana |
| Conversión de requisitos | Repartida: ocurre dentro de cada propuesta, sin tarea aparte |
| Seguimiento de versiones de la herramienta | Unos 30 minutos al mes |
| Alternativa descartada: conversión en bloque de todo `docs/spec` | 1 a 2 jornadas de agente más la revisión de cada módulo, con riesgo alto de spec desactualizada |

## 6. Si se decide no adoptar: convenciones que copiar

Flujo equivalente con Markdown propio, válido también como plan de retirada tras el piloto:

- **Propuestas de cambio en carpeta:** `docs/cambios/<nombre>/` con `propuesta.md` (por qué, alcance, fuera de alcance, RF afectados), `diseno.md` opcional y `tareas.md` con casillas.
- **Deltas en vez de reescrituras:** `docs/cambios/<nombre>/spec/<modulo>.md` con secciones «Requisitos añadidos», «Requisitos modificados» (bloque completo, no un parche) y «Requisitos eliminados» (con motivo).
- **Archivo:** al terminar, un paso explícito aplica los deltas a `docs/spec/<modulo>.md` y mueve la carpeta a `docs/cambios/archivo/AAAA-MM-DD-<nombre>/`.
- **Identificadores estables:** un `RF-<MOD>-nn` no se reutiliza ni se renumera; los eliminados quedan como retirados.
- **Escenarios comprobables:** cada criterio de aceptación con disparador y resultado, de modo que pueda convertirse en una prueba.
- **Rigor proporcional:** la misma regla de la sección 5.6 sobre cuándo se salta el flujo.
- **Una skill propia y corta** en `.agents/skills/` (por ejemplo `cambio-proponer` y `cambio-archivar`) referenciada desde `AGENTS.md` y `CLAUDE.md`, para que los tres agentes sigan el mismo procedimiento.
- **Un validador mínimo en CI:** un script que compruebe que cada RF tiene identificador único, prioridad y al menos un criterio de aceptación.

El coste de esta vía es escribir y mantener esas skills y ese script, y que los colaboradores externos tengan que aprender una convención que solo existe aquí.

## 7. Decisiones pendientes del mantenedor

1. **Aceptar o no el piloto** de OpenSpec al empezar el primer módulo.
2. **Palabras clave en inglés** (`MUST`, `WHEN`, `THEN`, `### Requirement:`) dentro de specs en español: aceptarlas, o renunciar a la validación estricta.
3. **«Mover, no copiar»:** confirmar que `docs/spec` pasa a ser un catálogo que se vacía a medida que se implementa, en lugar de un documento completo y permanente.
4. **Granularidad del núcleo:** una capacidad `nucleo` o varias (`nucleo/hogar`, `nucleo/permisos`, `nucleo/modulos`).
5. **Versionar las skills en el repositorio** (`--scope project`, recomendado para colaboradores) o instalarlas solo en la máquina del mantenedor.

## 8. Fuentes

Todas consultadas el 2026-12-07.

### Verificado directamente

Lectura del repositorio o de la API, o ejecución local de la CLI:

- Repositorio de OpenSpec, clonado en el commit `7413e41`: `README.md`, `CHANGELOG.md`, `MAINTAINERS.md`, `docs/concepts.md`, `docs/existing-projects.md`, `docs/writing-specs.md`, `docs/multi-language.md`, `docs-lab/help/upgrade-to-2.md`, `docs-lab/start/setup.md`, `docs-lab/reference/supported-tools.md`, `docs-lab/customize/project-config.md` y `docs-lab/reference/cli.md` — <https://github.com/Fission-AI/OpenSpec>
- Incidencia #2033 de OpenSpec sobre el futuro del fusionado determinista — <https://github.com/Fission-AI/OpenSpec/issues/2033>
- Registro de npm de `@fission-ai/openspec` (versiones, fechas, licencia, requisito de Node, descargas) — <https://www.npmjs.com/package/@fission-ai/openspec>
- Prueba local de OpenSpec 2.3.0 en un directorio temporal con carpeta personal aislada: `init --scope project --tools claude,codex,opencode --language "Español"`, `validate --all --strict`, `list`, `show --json` y `archive`, con specs en español e identificadores RF. De ahí sale la tabla de la sección 3.
- API de GitHub para estrellas, último push, licencia y versiones de <https://github.com/github/spec-kit>, <https://github.com/bmad-code-org/BMAD-METHOD>, <https://github.com/obra/superpowers>, <https://github.com/buildermethods/agent-os>, <https://github.com/gsd-build/get-shit-done> y <https://github.com/kirodotdev/Kiro>
- README de Spec Kit y README y archivo `LICENSE` de BMAD-METHOD, leídos completos.

### Verificado a través de un resumen automático de la página

Menos fiable en los detalles:

- Spec Kit, evolución de specs — <https://github.github.io/spec-kit/how-to/evolving-specs.html>
- Spec Kit, proyectos existentes — <https://github.github.io/spec-kit/how-to/existing-projects.html>
- Kiro, specs — <https://kiro.dev/docs/specs/> y <https://kiro.dev/docs/specs/feature-specs/>
- Kiro, precios — <https://kiro.dev/pricing/>
- BMAD, cómo funciona — <https://docs.bmad-method.org/start/how-bmad-works/>
- Thoughtworks Technology Radar, OpenSpec — <https://www.thoughtworks.com/radar/tools/openspec>

### Supuesto o no verificado

- El formato de `docs/spec`, `docs/arquitectura` y `docs/killbill`: no existían al redactar este documento.
- Que Kiro sea de licencia propietaria: su repositorio público no declara licencia y no se leyó la página de licencia.
- Que Spec Kit no tenga validador determinista de formato y que BMAD no tenga deltas: las páginas consultadas no los describen, pero no se revisó toda su documentación ni se ejecutaron las herramientas.
- El comportamiento de las skills de OpenSpec dentro de Claude Code, Codex y opencode: se instalaron y se leyó su estructura, pero no se ejecutó un ciclo completo conducido por un agente; solo la CLI.
- Que Orca y OpenSpec convivan sin fricción con un worktree por cambio: es una inferencia a partir de la estructura de carpetas.
- Las estimaciones de esfuerzo de la sección 5.7.
- El README de OpenSpec afirma que Kiro está limitado a modelos de Claude; la página de precios de Kiro lista modelos de varios proveedores, así que esa comparación propia de OpenSpec parece desactualizada.
