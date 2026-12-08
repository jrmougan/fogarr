# 0006 — Comparativa de flujos de trabajo con agentes: alternativas a OpenSpec y otras metodologías

- **Estado:** propuesta, pendiente de decisión del mantenedor. No decide nada: presenta la comparativa.
- **Fecha:** 2026-12-08
- **Ámbito:** cómo se organiza el paso de la especificación al código cuando casi todo el desarrollo lo hacen agentes de IA. Revisa la recomendación de `0001-flujo-de-especificaciones.md`.
- **Quién lo ha hecho:** un equipo de agentes. Tres exploradores (herramientas, metodologías, práctica real) que no ejecutaron nada; un curador que eligió los candidatos; diez evaluadores, **uno distinto por candidato**, que probaron cada opción en directorios temporales fuera del repositorio; un verificador que repitió parte de las pruebas y revisó las puntuaciones; y un redactor (este documento), que no añade argumentos propios. Las recomendaciones que aparecen son **de los agentes**, no una decisión tomada.
- **Grado de comprobación:** cada afirmación se marca como verificada (ejecutada o leída en fuente primaria), verificada por el verificador, o no verificada. Nadie midió minutos reales de revisión humana ni ejecutó un ciclo completo (proponer, implementar, cerrar) con agentes sobre el repositorio real, para ninguna opción. Todas las cifras de tiempo son estimaciones.

## 1. Resumen

1. **Lo que sale mejor parado no es una herramienta**, sino una convención propia en capas con `docs/spec` como única especificación: un `spec:check` propio en `pnpm check`, un fichero de plan o propuesta solo para cambios grandes, dos o tres skills propias en formato abierto y una plantilla de PR. Es el primer puesto en la clasificación del verificador.
2. **Por qué:** fogarr ya tiene lo que los marcos generan (requisitos numerados con criterios comprobables). Todos los marcos probados reescriben esos requisitos en su formato (el texto crece entre alrededor de un 60 % y el triple) o los ignoran, y ninguno comprueba la especificación contra el código: solo validan la forma de sus propios documentos.
3. **Lo que falta en fogarr** es un paso de cambio proporcional al tamaño y una comprobación de sincronía. Las capas propias cubren lo primero; lo segundo solo en parte (5 sobre 10 en ese criterio, igual que la mejor herramienta).
4. **Qué queda de la recomendación de `0001`** (adoptar OpenSpec tras un piloto de 3 a 5 cambios): el verificador propone sustituir ese piloto. Su argumento principal («la única opción que combina varios agentes, deltas y validador») se debilita: AGENTS.md y Agent Skills son ya formatos abiertos que leen Claude Code, Codex y opencode. Lo que OpenSpec sigue aportando en exclusiva son los deltas con fusión y un validador mantenido por terceros.
5. **Dos hallazgos nuevos sobre OpenSpec:** esa parte exclusiva es la que su mantenedor está replanteando (fusionado de `archive` en modo mantenimiento; incidencias #2033, #2339 y #2340), y se reprodujo dos veces una **pérdida silenciosa de texto** cuando dos cambios paralelos editan escenarios del mismo requisito, que es el modo de trabajo con worktrees.
6. **Lo que se mantiene de `0001`:** su sección 6 («si se decide no adoptar: convenciones que copiar») coincide con la opción que ahora queda primera; y la salida barata de OpenSpec se confirma (Markdown plano, MIT).
7. **OpenSpec en modo «solo flujo»** (`skip_specs`, sin segunda especificación) queda tercero: carpeta de cambio reconocible, a cambio de unos 104 KB de skills pensadas para deltas y de seguir sus versiones. OpenSpec completo queda quinto.
8. **La evidencia de calidad no discrimina entre marcos.** El único estudio con grupo de control (Uvik, de un proveedor, sin réplica) da diferencias dentro de su propio margen de ruido. Solo sugiere dos cosas: un plan previo compensa en cambios grandes, y con criterios de aceptación en el prompt los cambios pequeños no ganan nada con un marco.
9. **Combinación que proponen los agentes:** `docs/spec` única + `scripts/check-spec.ts` (identificadores válidos, pruebas que citan su RF, PR coherente) + un fichero por cambio grande + skills propias en `.agents/skills` con enlaces para Claude Code + plantilla de PR; política de IA y formulario de incidencias cuando haya colaboradores. Estimación del verificador: de media jornada a una jornada.
10. **Desacuerdos que no se han resuelto:** dónde vive el estado «implementado» de cada requisito (tres propuestas distintas), cuánto ocupa de verdad un plan propio (235 palabras según un evaluador, 1 045 según otro) y cuántos requisitos tiene `docs/spec` según cada prototipo (331, 431, 439; el verificador cuenta unas 440 definiciones).

## 2. Panorama

### 2.1 Familias de enfoques (según el curador)

1. **Marcos de especificación con artefactos propios:** OpenSpec (deltas sobre una especificación viva y validador determinista), Spec Kit (carpeta por funcionalidad, sin especificación viva ni validador), estilo Kiro y cc-sdd, Spec Kitty (worktrees y carriles) y BMAD (roles; el más pesado).
2. **Skills de proceso componibles:** Superpowers, Compound Engineering y similares. Son las de mayor adopción; organizan la ejecución de un cambio y no mantienen especificación.
3. **Prácticas sin herramienta:** especificación única en Markdown, plan versionado por cambio, registros de decisión, trazabilidad requisito-prueba en CI y flujo de incidencias y PR.

La taxonomía útil es la de Böckeler (martinfowler.com, 2025-10-15): *spec-first* (la especificación guía una tarea y luego se abandona), *spec-anchored* (se conserva y evoluciona) y *spec-as-source*. Casi todas las herramientas son *spec-first*. Según el explorador de metodologías, fogarr ya es *spec-anchored* por diseño; le falta un mecanismo que mantenga el ancla.

Dos hechos condicionan la comparación:

- **Convergencia en formatos abiertos.** AGENTS.md y Agent Skills los leen ya Claude Code, Codex y opencode; OpenSpec, BMAD, cc-sdd y Superpowers se distribuyen como Agent Skills. El soporte de varios agentes apenas diferencia; la diferencia está en qué artefactos persisten y si hay validación determinista.
- **fogarr ya tiene** una especificación numerada con criterios comprobables (8 273 líneas en 9 documentos; el curador había dicho unas 9 600 y el verificador lo corrigió) y la costumbre de validadores propios en `pnpm check`. Le faltan el paso de cambio y un mecanismo de sincronía.

Conclusión del explorador de práctica real: la práctica en 2026 converge en «pensar y revisar un plan antes de programar, verificar con pruebas y CI», no en una herramienta concreta. Lo más discutido y con peor evidencia es justo lo que OpenSpec añadiría a fogarr: una segunda especificación viva mantenida por la herramienta.

### 2.2 Críticas principales al desarrollo guiado por especificaciones

- **Ceremonia excesiva en cambios pequeños.** Böckeler: un bug pequeño convertido en 4 historias y 16 criterios («un mazo para cascar una nuez»). Marmelab (2025-11-12, sobre Spec Kit): una funcionalidad trivial generó 8 ficheros y unas 1 300 líneas, y el agente marcó «verificado» sin escribir pruebas.
- **Revisar Markdown generado cuesta más que revisar código** y se revisa dos veces.
- **Deriva a cascada:** la intención es iterativa, pero el comportamiento por defecto acaba siendo especificarlo todo antes. La crítica atribuida a Beck y Fowler es «no la congeles», no «no la escribas» (la cita de Beck no se verificó).
- **Especificación podrida:** varios autores sostienen que ninguna herramienta evita que la especificación se desincronice. El Radar de Thoughtworks lo advierte de OpenSpec («maintaining the persistent spec still requires discipline», texto leído por el verificador). cc-sdd responde declarando que el código es la fuente de verdad.
- **Los agentes ignoran o sobreaplican las instrucciones** pese a las plantillas.
- **Usuarios de OpenSpec en Hacker News** (hilo del 2026-09-16, 204 puntos, 100 comentarios): quienes llevan meses valoran el flujo de cambio y descartan la especificación persistente por divergencia con el código; otros la defienden; se critica el número de ficheros y la falta de mediciones.
- **Ritmo alto de versiones y rupturas** (OpenSpec, BMAD, Spec Kitty) y riesgo de abandono (Task Master, GSD).
- **Los listados comparativos son poco fiables:** casi todos los publica un proveedor con producto propio y envejecen en semanas.

### 2.3 Evidencia de calidad

Escasa. No hay ningún estudio controlado de un marco frente a «plan en Markdown más pruebas».

**Benchmark de Uvik** (octubre de 2026; 50 tickets Python sobre código existente, mismo modelo, revisores a ciegas). Cifras leídas en la página por el verificador y por varios evaluadores:

| Brazo | Fusionados | Minutos de spec | Defectos por ticket | Coste por ticket (USD) | Deriva spec-código |
|---|---|---|---|---|---|
| Control | 36 de 50 (72 %) | 0 | 0,86 | 2,43 | — |
| OpenSpec | 42 de 50 (84 %) | 12 | 0,40 | 2,71 | 2,4 % |
| Kiro | 41 de 50 (82 %) | 16 | 0,39 | 2,35 | 4,9 % |
| Spec Kit 1.0 | 40 de 50 (80 %) | 18 | 0,57 | 3,33 | 12,5 % |
| BMAD 6.x | 41 de 50 (82 %) | 28 | 0,49 | 4,23 | sin dato en el material |

Cautelas: margen de ruido declarado de ±10 puntos, así que las diferencias entre marcos no son significativas; lo publica una consultora que vende estos servicios; un equipo, un modelo, versiones antiguas, sin réplica; Kiro corrió en su propio IDE; el estudio declara que no mide el valor de una especificación viva a lo largo de muchos cambios. Precisión del verificador: **el brazo de control no es «sin especificación»**, es «texto del ticket y criterios de aceptación como prompt», que se parece más a fogarr trabajando con `docs/spec` y sin marco. Ese control empata en tickets pequeños (1-2 ficheros) y cae al 50 % en los de 6 o más ficheros.

Otras piezas:

- **Garg (InfoQ):** la especificación no mejoró la detección de defectos en revisión; mejoró la trazabilidad y casi duplicó el tiempo. Cinco revisores.
- **arXiv 2602.11988** (ETH, v3 del 2026-09-29): los ficheros de contexto tipo AGENTS.md no mejoran en general la tasa de éxito y encarecen más de un 20 %; los resúmenes del repositorio no ayudan.
- **arXiv 2611.13709** (2026-11-10): cumplimiento medio de instrucciones del 59,8 %, bimodal (54,4 % siempre seguidas, 37,3 % nunca); las de proceso son las peor cumplidas (34,0 %). Recomienda llevar las convenciones de proceso a hooks o CI.
- **arXiv 2609.23270** (un autor): un preámbulo fijo de 267 palabras con reglas de dinero, tiempo, idempotencia y acceso redujo defectos en cinco modelos. Apoya reglas cortas y precisas como las «reglas que no se negocian» de AGENTS.md, no un marco pesado.
- **TDD con agentes:** arXiv 2605.17242 (mejora de 15,5 a 23,7 puntos con modelos capaces; nula o negativa con uno débil), TDAD arXiv 2603.17973 (decir «haz TDD» sin contexto de pruebas subió las regresiones del 6,08 % al 9,94 %), ImpossibleBench arXiv 2510.20270 (los modelos alteran pruebas cuando pueden).
- **Asana (2026-08-07):** en una migración mecánica, tickets, notas vivas y prompts más detallados empeoraron el resultado frente a un prompt simple; la documentación caduca engaña a los agentes. Sin grupo de control.

Conclusión práctica en la que coinciden exploradores y verificador: lo que debe cumplirse siempre tiene que estar en una comprobación determinista de CI, no solo en un fichero de instrucciones.

## 3. Tabla comparativa

Puntuaciones de 0 a 10 (más es mejor). **Cada candidato lo puntuó un agente distinto**, con raseros que el verificador considera desiguales (sección 3.2). Criterios: C1 coste por cambio para una persona sola; C2 varios agentes y worktrees paralelos; C3 encaje con la especificación existente, numerada y en español; C4 especificación viva y sincronizada con el código; C5 validación automática en CI; C6 dependencia y coste de salida; C7 madurez, mantenimiento, rupturas y licencia; C8 utilidad para colaboradores externos; C9 evidencia de calidad del resultado.

### 3.1 Puntuaciones de los evaluadores (sin corregir)

| Candidato | C1 | C2 | C3 | C4 | C5 | C6 | C7 | C8 | C9 |
|---|---|---|---|---|---|---|---|---|---|
| OpenSpec 2.3.0 (referencia; notas casi siempre del modo completo) | 5 | 7 | 4 | 4 | 7 | 7 | 5 | 7 | 4 |
| GitHub Spec Kit 1.4.9 | 3 | 7 | 4 | 3 | 2 | 7 | 7 | 6 | 5 |
| Markdown propio (spec única, propuesta breve, ADR, AGENTS.md, skills propias) | 9 | 8 | 10 | 5 | 3 | 10 | 8 | 7 | 5 |
| Trazabilidad RF ↔ pruebas con `spec:check` propio | 9 | 9 | 9 | 5 | 8 | 10 | 6 | 7 | 5 |
| Plan de ejecución versionado por cambio | 8 | 9 | 9 | 4 | 6 | 10 | 6 | 6 | 4 |
| Superpowers y skills de proceso (puntuado como «cantera») | 6 | 7 | 7 | 2 | 1 | 8 | 5 | 5 | 5 |
| Estilo Kiro: cc-sdd 3.1.0 (Kiro aparte) | 4 | 6 | 4 | 3 | 1 | 7 | 5 | 5 | 4 |
| Spec Kitty 3.2.7 / 4.0.0rc8 | 2 | 5 | 2 | 1 | 4 | 4 | 3 | 2 | 3 |
| BMAD-METHOD 7.2.1 | 5 | 7 | 3 | 3 | 3 | 6 | 4 | 4 | 4 |
| Flujo de incidencias y PR con política de IA | 7 | 8 | 9 | 5 | 6 | 7 | 7 | 9 | 4 |

Notas de los propios evaluadores: OpenSpec en modo solo flujo sería 6-7 en C1 y 9 en C6; Kiro por sí solo sería 0 en C2 y 3 en C6; el flujo de incidencias sube a 9 en C7 si los agentes en la nube quedan como accesorio; el plan versionado subiría a 6 en C4 con agente jardinero y disciplina.

### 3.2 Correcciones del verificador a las puntuaciones

| Qué | Corrección | Motivo |
|---|---|---|
| Markdown propio, trazabilidad, plan versionado e incidencias y PR | No son alternativas sino **capas de la misma opción**; puntuadas juntas: C1 7, C2 8, C3 9, C4 5, C5 7, C6 9, C7 7, C8 7, C9 4 | Por separado cada una recibe 9 o 10 en encaje y dependencia y 3 a 6 en lo que cubre otra capa |
| C1 de las capas propias (9 / 9 / 8) | Bajan a 7 u 8 | Se midieron con ejemplos escritos a mano por el evaluador; la «propuesta breve» ocupa 235 palabras y el «plan versionado» del mismo tipo de cambio 1 045, igual que OpenSpec (996). No cuentan el coste de mantener skills y scripts |
| C1 de Spec Kit y cc-sdd | Sus cifras (1 306 y 597 líneas) son techo del flujo completo, no coste típico | Fueron los únicos medidos con un agente real generando artefactos |
| C2 | Trazabilidad y plan versionado bajan de 9 a 8; Spec Kit sube de 7 a 8 | Se premió lo no probado: Spec Kit fue el único con ciclo real en los tres agentes |
| C5 | Un solo script propio bien hecho vale 7; los otros dos prototipos bajan a 5 mientras no compartan analizador | Tres scripts distintos leen la misma especificación con tres resultados (331, 431 y 439) |
| C7 | Capas propias a 8 (el plan versionado merece un punto más que su 6); herramientas con versión semanal, 4 o 5; Spec Kit conserva el 7 | «Nadie más lo mantiene» y «cambia mucho» son riesgos de signo contrario; para la preocupación por las rupturas pesan distinto |
| C9 | Todos entre 4 y 5: OpenSpec sube a 5, Spec Kit 4 o 5, capas propias 4 | OpenSpec recibió un 4 «sin benchmarks» estando en el estudio de Uvik con las mejores cifras. El criterio no discrimina entre marcos |
| OpenSpec | Leerlo como dos candidatos. Modo completo: 4 o 5 en C1, C3 y C4. Modo solo flujo: 6 o 7 en C1, 9 en C6, pero 3 en C4 y C5 | En modo solo flujo el validador ya no valida nada del proyecto |
| Superpowers | Como producto instalado, 4 o 5 en C1; la variante «cantera» es en realidad el candidato de Markdown propio | Cuenta dos veces la misma opción |
| Dureza de los evaluadores | El de Spec Kitty es el más duro (media cercana a 3), pero el que más ejecutó, y sus notas se sostienen; el de Superpowers es generoso; el de Spec Kit, el más equilibrado | — |

### 3.3 Clasificación del verificador

1. Convención propia en capas, sin herramienta de especificación (`docs/spec` única + un único `spec:check` + fichero de plan o propuesta solo para cambios grandes + dos o tres skills propias + plantilla de PR).
2. La misma convención sin plan versionado (plan efímero del modo de planificación de cada agente): más barata; pierde el porqué de cada cambio y el punto de revisión previo.
3. OpenSpec en modo solo flujo (`skip_specs`) con el `spec:check` propio.
4. No añadir nada (AGENTS.md actual y la regla de corregir en el mismo cambio): coste cero, sin comprobación de sincronía.
5. OpenSpec completo (segunda especificación viva con deltas).
6. Spec Kit con preset `lean` y artefactos desechables.
7. Superpowers u otras skills de proceso como plugin personal del mantenedor: complemento opcional, nunca requisito del repositorio.
8. BMAD solo con el carril rápido (`bmad-build`).
9. cc-sdd.
10. Spec Kitty.
11. Kiro como herramienta.

## 4. Fichas por candidato

Todas las pruebas se hicieron en directorios temporales (`flujo-0` a `flujo-9` y `flujo-verificacion`), sin tocar el repositorio.

### 4.1 OpenSpec (referencia)

**Qué es.** CLI de Node (`@fission-ai/openspec`) más un juego de skills. Organiza el trabajo en «cambios»: una carpeta por cambio con propuesta, diseño, tareas y deltas (ADDED/MODIFIED/REMOVED/RENAMED) que al archivar se fusionan en una especificación persistente por capacidad. Trae un validador determinista de formato. No comprueba nada contra el código.

**Versión y actividad.** 2.3.0 (2026-12-02), MIT, Node >= 22.20. 76 696 estrellas, 165 incidencias y 75 PR abiertos, unos 6,5 millones de descargas npm en 30 días. Dos mantenedores humanos. 14 versiones desde el 2026-09-23 y 5 desde la 2.0.0 (2026-11-11). Rupturas recientes: 2.0 (desaparecen los comandos `/opsx:*`, solo skills) y 2.1 (`init` instala por defecto de forma global; hay que pasar `--scope project`). El fusionado determinista de `archive` está en modo mantenimiento y el mantenedor principal explora editar la especificación directamente en la rama sin deltas (#2033, #2339, #2340; hoy opcional y experimental). Radar de Thoughtworks: Trial (2026-11-04).

**Un cambio en fogarr, paso a paso.**

1. `openspec init --scope project --tools claude,codex,opencode --language "Español"`: crea `openspec/`, 7 skills en `.agents/skills/` (9 ficheros, 106 850 bytes) y 7 enlaces en `.claude/skills/`.
2. Proponer: carpeta `openspec/changes/<nombre>/` con `proposal.md`, `design.md` (opcional de hecho), `tasks.md` y `specs/<capacidad>/spec.md` con los deltas.
3. Formato obligatorio de los deltas: `### Requirement: <nombre>` + texto con MUST o SHALL (500 caracteres como máximo) + al menos un `#### Scenario:` con `**WHEN**`/`**GIVEN**` y `**THEN**`. Un MODIFIED lleva el bloque completo del requisito.
4. `openspec validate --all --strict --no-interactive` (código 1 si falla; salida JSON).
5. Aplicar: el agente implementa y marca casillas.
6. `openspec archive <nombre> -y`: fusiona los deltas y mueve la carpeta al archivo fechado.
7. Variante sin especificación (modo solo flujo): `skip_specs: true` y `archive --skip-specs`.

**Qué se probó y qué pasó** (CLI 2.3.0 en local, telemetría desactivada; ninguna skill ejecutada dentro de un agente).

- Conversión de RF-NUC-01, 02, 10 y 11 (4 filas, 489 palabras): con «DEBE / CUANDO / ENTONCES» falla en modo estricto (confirmado por el verificador: el aviso dice «RFC 2119 best practice for English specs»); con MUST/WHEN/THEN pasa. Resultado: 108 líneas, 785 palabras, 17 escenarios. Hubo que recortar descripciones a 500 caracteres y se perdieron matices. Identificadores RF, línea de prioridad, tildes y capacidades anidadas sobreviven al archivado.
- Tamaños: cambio pequeño, 4 ficheros y 50 líneas (25 son el requisito copiado entero); cambio mediano, 6 ficheros, 176 líneas y 1 095 palabras.
- `archive -y` archivó con 0 de 8 tareas marcadas (solo avisa); `validate --archived` lo detecta después.
- Dos cambios paralelos que **añaden** escenarios al mismo requisito: el segundo `archive` aborta sin tocar nada, o git da conflicto si se archiva por ramas. Sin pérdida.
- Dos cambios paralelos que **editan** escenarios distintos ya existentes del mismo requisito: ambos validan, ambos archivan sin error y la edición del primero desaparece. **Reproducido también por el verificador**, con el matiz de que ocurre cuando las dos carpetas están en la misma rama y se archiva en serie; archivando cada una en su rama lo arbitra git.
- `openspec update` sobrescribió sin preguntar una edición en una skill propia de OpenSpec y borró un fichero añadido en ella (`--dry-run` sí lo anuncia).
- Otro evaluador (el del plan versionado) observó que, tras archivar, la especificación creada queda con «Purpose: TBD» y `validate --all --strict` falla hasta escribir el propósito a mano.

**Encaje con fogarr.** Dos modos:

- *Modo completo* (segunda especificación viva): conserva los RF en el nombre del requisito, pero exige convertir cada requisito y cada criterio; el texto crece en torno a un 60 % y pasa de 1 fila a entre 12 y 30 líneas por requisito. La especificación vive en dos sitios durante todo el proyecto; el modelo «spec = lo construido» no admite los requisitos `v1` y `futuro`; y la parte que se adopta (deltas y fusión) es la que está en revisión.
- *Modo solo flujo*: `docs/spec` sigue siendo la única especificación; cada cambio es una carpeta con `proposal.md` y `tasks.md`. El validador casi no tiene nada que validar; las skills instaladas están escritas para el modo completo y no se pueden editar. En palabras del evaluador, la herramienta hace aquí poco más que una plantilla de carpeta.

**Ventajas.** Un solo juego de skills para los tres agentes; validador determinista apto para CI; acepta español e identificadores RF; cambio como carpeta autocontenida con archivo fechado; Markdown plano y MIT; modo ligero disponible; proyecto muy activo y conocido.

**Desventajas.** Pérdida silenciosa reproducida en paralelo; tras archivar un cambio, cualquier otro abierto sobre el mismo requisito falla y hay que rehacer su delta; palabras clave en inglés obligatorias; conversión cara; no verifica nada contra el código; `update` pisa las ediciones; ritmo alto de versiones con rupturas; unos 104 KB de skills (entre 11 y 23 KB por flujo en contexto); telemetría anónima activada por defecto (desactivable).

**Coste de adopción (estimación).** Modo solo flujo: 1 a 2 horas más unos 30 minutos al mes de seguimiento. Modo completo: lo anterior más la conversión; extrapolando de cuatro requisitos, los cerca de 230 requisitos MVP supondrían del orden de 6 000 líneas nuevas que revisar.

**Coste de salida.** Modo solo flujo: menos de una hora. Modo completo: mecánicamente igual, pero queda una especificación partida entre `docs/spec` y `openspec/specs`, y el coste crece con cada requisito trasladado.

### 4.2 GitHub Spec Kit

**Qué es.** CLI en Python (`specify`) que instala plantillas, scripts y comandos `speckit-*`. Unidad de trabajo: una carpeta por funcionalidad (`specs/NNN-nombre/`). Sin especificación viva por capacidad ni validador de formato.

**Versión y actividad.** 1.4.9 (2026-12-08), MIT, Python 3.11+ y uv. 154 558 estrellas, 264 incidencias abiertas; dos mantenedores concentran los commits. 36 versiones desde el 2026-09-01 (una cada 2,7 días) con una sola ruptura declarada, anunciada un mes antes. Radar de Thoughtworks: Assess en abril de 2026; ya no figura en la edición vigente.

**Un cambio en fogarr, paso a paso.** `specify init` (una vez; 30 ficheros y 5 443 líneas con una integración, más 9 comandos por cada agente adicional) → `/speckit-specify` → `/speckit-clarify` (opcional) → `/speckit-plan` → `/speckit-tasks` → `/speckit-analyze` (opcional, solo lectura) → `/speckit-implement` → `/speckit-converge`. No hay archivado ni fusión en una especificación global; la guía oficial describe cuatro modelos de persistencia sin ninguno por defecto.

**Qué se probó y qué pasó.**

- Las integraciones de Codex y opencode existen y se instalan (el explorador no había podido confirmarlo; hay 49 integraciones en el código).
- Ciclo real con Claude Code sobre RF-NUC-11, 13 y 14: `specify` (1 min 53 s), `plan` (5 min 4 s) y `tasks` (3 min 20 s) generaron **9 ficheros, 1 306 líneas, 13 734 palabras y 63 tareas** antes de escribir código. El verificador lo considera dudoso como coste típico: una sola ejecución, plantilla estándar, sin preset `lean`.
- `analyze` ejecutado con Codex y con opencode sobre esos artefactos: funciona en ambos, con recuentos de hallazgos distintos (no reproducible entre agentes).
- El agente copió literalmente la tabla de requisitos, añadió numeraciones propias (P1-P4, CE-001 a CE-009) y el paso de plan resolvió por su cuenta cuatro huecos de la especificación, que el de tareas dio por buenos.
- Dos worktrees paralelos obtienen el mismo prefijo numérico (hay numeración por marca de tiempo); en un worktree nuevo hay que fijar `SPECIFY_FEATURE_DIRECTORY`.
- Las plantillas propias en `overrides/` sustituyen a las originales y la actualización se detiene ante ficheros editados. El preset `lean` solo se aplicó a los comandos de Claude Code.
- El verificador confirmó que no hay orden de validación de especificaciones.

**Encaje con fogarr.** Parcial y con duplicación: `docs/spec` tendría que seguir siendo la norma y las carpetas `specs/NNN-*` serían material desechable. El plan genera contratos y modelo de datos en prosa junto al contrato real de `packages/**/contract`.

**Ventajas.** Soporte comprobado de los tres agentes; línea 1.x estable; actualización que respeta ediciones; salida barata; personalizable por capas; no depende del nombre de la rama; respaldo de GitHub.

**Desventajas.** Volumen de texto muy alto; sin especificación viva; sin validación determinista; duplica lo que fogarr ya tiene; numeración que choca entre worktrees; tres copias de los comandos; añade Python y uv.

**Coste de adopción (estimación).** Entre media jornada y una jornada (constitución, plantillas propias en español, numeración, convención para worktrees). **Coste de salida.** Bajo: borrar `.specify/` y las carpetas de comandos.

### 4.3 Markdown propio (spec única, propuesta breve, ADR, AGENTS.md, skills propias, modo de planificación nativo)

**Qué es.** Una convención sin herramienta. La especificación sigue siendo solo `docs/spec`; las reglas van en `AGENTS.md`; los procedimientos repetibles, en 2 o 3 Agent Skills propias en español; las decisiones, en `docs/decisiones` con plantilla MADR. Solo los cambios grandes llevan una propuesta de menos de una página; los pequeños se planifican con el modo de planificación del agente y no dejan ficheros.

**Versión y actividad.** No hay producto. AGENTS.md: estándar bajo la Agentic AI Foundation (Linux Foundation). Agent Skills: especificación abierta (Apache-2.0, actividad en noviembre de 2026; validador de referencia en alfa). MADR 4.0.0 (2024-09-17). Agentes usados en la prueba: Claude Code 2.1.339, codex-cli 0.174.0, opencode 2.4.6.

**Un cambio en fogarr, paso a paso.** Pequeño: planificar en el modo de planificación → editar la fila del requisito si cambia el comportamiento, más código y prueba nombrada con el RF → `pnpm check` y commit. Cero ficheros nuevos. Grande: copiar `docs/cambios/PLANTILLA.md` → revisión humana → implementar con la skill → editar la especificación en el mismo PR → marcar la propuesta como aplicada → ADR si hubo decisión de arquitectura. Un fichero nuevo (dos con ADR).

**Qué se probó y qué pasó.**

- Codex y opencode leen `.agents/skills` y `AGENTS.md` directamente (ejecutado). Claude Code **no** lee `.agents/skills`: necesita un enlace en `.claude/skills`, con el que funciona, también en un worktree (ejecutado y confirmado en la documentación por el verificador, que añade que OpenSpec resuelve lo mismo con enlaces, así que no es una desventaja propia de esta opción).
- El enlace simbólico sobrevive a `git clone` y `git worktree add`; con `core.symlinks=false` (Windows sin modo desarrollador, simulado) queda un fichero de texto.
- Ceremonia medida: convención completa, 136 líneas y 949 palabras; propuesta rellenada para RF-NUC-11, 36 líneas y 235 palabras. El verificador considera exagerada esta cifra: la escribió a mano el evaluador.
- No se pudo comprobar la carga de `AGENTS.md` en Claude Code (la prueba no discriminó).

**Encaje con fogarr.** Es la opción que menos cambia. Avisos del evaluador: el `AGENTS.md` actual (14,4 KB, 209 líneas) supera el objetivo de 200 líneas de la documentación de Claude Code; «Mapa del repositorio» y «Pendiente importante» son el tipo de contenido que la evidencia no respalda. Y, según la documentación, mientras exista el `CLAUDE.md` raíz los `AGENTS.md` anidados no se cargan en Claude Code salvo con un `CLAUDE.md` con importación en cada carpeta (no probado en una sesión real).

**Ventajas.** Una sola especificación; ceremonia mínima y proporcional; sin dependencia; funciona con los tres agentes; las skills permiten adelgazar AGENTS.md; es la base sobre la que se apoyan las demás opciones.

**Desventajas.** Sin deltas formales ni archivado; sin validador de terceros; el diseño y mantenimiento de las skills recae en el mantenedor; la sincronía depende de una instrucción de proceso, la categoría con peor adherencia medida; el plan de los cambios pequeños se pierde; la regla de tamaño es un juicio que un agente puede clasificar a la baja.

**Coste de adopción (estimación).** 2 a 4 horas; adelgazar AGENTS.md, 1 a 2 horas aparte. **Coste de salida.** Prácticamente nulo.

### 4.4 Trazabilidad RF ↔ pruebas con comprobación propia en CI

**Qué es.** Metodología sin herramienta externa: toda prueba que comprueba un criterio cita su `RF-<MOD>-nn` en el título o en una etiqueta; un script propio `spec:check` dentro de `pnpm check` falla si se cita un identificador inexistente o si un requisito marcado como implementado no tiene prueba que lo cite; y trabajo rojo/verde con las pruebas antes que el código. SpecScore, jamb y Eclipse S-CORE son precedentes del patrón, no dependencias.

**Versión y actividad.** No aplica. Vitest 5.1.2 y Playwright 1.65.2 (las del catálogo de fogarr) traen etiquetas y anotaciones nativas. SpecScore va por la v0.62.0, con un autor y más de 100 etiquetas en siete meses y medio.

**Un cambio en fogarr, paso a paso.** Plan corto opcional → editar la fila del requisito si cambia el comportamiento → commit 1: pruebas en rojo con el identificador en el título → commits siguientes hasta verde → marcar el requisito como hecho → `pnpm check` ejecuta `spec:check`. Ningún fichero nuevo por cambio. Tres formas de marcar el estado, las tres probadas: lista aparte `estado.txt` (la que recomienda el evaluador), columna `Estado` en la tabla, o derivado de las pruebas.

**Qué se probó y qué pasó.**

- Prototipo de 153 líneas en Node sin dependencias, 0,04 s por ejecución, sobre una copia de `docs/spec` y del código: 439 requisitos definidos (230 MVP, 153 v1, 56 futuro), 2 citas en código y 0 en los 39 ficheros de prueba (confirmado por el verificador).
- La primera versión dio 15 falsos errores y 8 avisos: `docs/spec` usa **cuatro formatos de definición** (fila de tabla, dos variantes de cabecera en negrita y viñeta) y sufijos de letra ambiguos («RF-VEH-08d» es un criterio; RF-VEH-07b es un requisito). Con 9 líneas más, 0 y 0. Hay 2 identificadores reutilizados con otro significado que el script no puede ver.
- Detecta identificador inexistente y «marcado sin prueba»; avisa de «con prueba sin marcar».
- Vitest 5.1.2: una etiqueta no declarada hace fallar el fichero, `--tags-filter` filtra y el reporter JSON incluye las etiquetas (reproducido por el verificador).
- Una prueba que cita RF-NUC-11 con `expect(true).toBe(true)` pasa: el script no comprueba contenido.

**Encaje con fogarr.** Se conserva todo. Habría que añadir `scripts/check-spec.ts`, 7 líneas en `AGENTS.md`, decidir la marca de estado y normalizar los sufijos y los formatos admitidos. Límite: es trazabilidad, no un flujo de propuestas.

**Ventajas.** Una sola especificación; coste medido muy bajo; sin dependencias; el prototipo ya destapó inconsistencias reales; da un informe de avance por prioridad que hoy no existe; compatible con cualquier flujo.

**Desventajas.** No comprueba contenido ni detecta la desincronización principal (código que cambia sin editar el requisito); granularidad de requisito, no de criterio; código propio que mantener; `estado.txt` es un segundo sitio que editar; los requisitos no comprobables con pruebas necesitan excepción. El verificador añade que el orden rojo/verde no lo comprueba nadie y que es una instrucción de proceso.

**Coste de adopción (estimación).** 2 a 3 horas; mantenimiento, menos de una hora por trimestre. **Coste de salida.** Prácticamente nulo.

### 4.5 Plan de ejecución versionado por cambio

**Qué es.** Metodología con cuatro fuentes (ExecPlans/PLANS.md de OpenAI, *harness engineering* de OpenAI, RPI de HumanLayer, plan.md anotado de Boris Tane). Cada cambio grande lleva un único Markdown versionado en la rama, que el agente mantiene vivo: propósito, alcance, hitos, validación, progreso, sorpresas, decisiones y cierre. Los cambios pequeños no llevan plan. El plan cita `docs/spec` por identificador.

**Versión y actividad.** El cookbook de ExecPlans (2025-10-07) está archivado. El evaluador dijo «sin sustituto»; el verificador lo corrige: hay un artículo vigente del 2026-08-03 («Iterating Development Workflows with Codex») que mantiene `PLANS.md` como convención opcional. La guía actual de Codex sobre trabajo largo propone `/plan`, `/goal` y worktrees. RPI: skill `rpi` 1.1.0 (MIT), cuyos autores recomiendan **no** versionar los artefactos, lo contrario de este candidato.

**Un cambio en fogarr, paso a paso.** Decidir si hace falta plan (umbral del prototipo: entrega o modifica requisitos, o más de 400 líneas de diff) → crear `docs/planes/activos/<id>.md` desde la plantilla, con cabecera que declara requisitos, superficies y `spec_modificada` → el agente redacta las secciones 1 a 5 y la persona anota («no implementes todavía») → implementar por hitos actualizando Progreso, Sorpresas y Decisiones → cerrar en el mismo PR (editar `docs/spec`, ADR si procede, mover a `completados/`) → CI con script propio.

**Qué se probó y qué pasó.**

- Plantilla de 449 palabras y plan relleno de 1 045 palabras para «iniciar y cerrar sesión en la web» (636 se revisan antes de implementar). El contenido técnico del ejemplo es ilustrativo; no se implementó nada.
- El mismo cambio en OpenSpec 2.3.0: 996 palabras en 4 ficheros. **El plan no ahorra palabras**; ahorra ficheros, la reescritura de criterios como escenarios y el paso posterior al archivado.
- Validador de unas 90 líneas con seis casos (RF inexistente, PR grande sin plan, `spec_modificada` incoherente, cierre con casillas pendientes). Reconoció 331 identificadores; el verificador advierte que eso es solo el formato de tabla: un plan que citara RF-GAS-01 fallaría.
- Git: dos ficheros de plan en ramas distintas se fusionan sin conflicto; dos ramas que editan filas contiguas o la misma fila de una tabla de `docs/spec` dan conflicto.

**Encaje con fogarr.** Se conserva todo. El estado de implementación puede derivarse de la cabecera de los planes completados. Los planes terminados deben declararse no normativos o borrarse (lección de Asana). La especificación viva depende de la regla «docs/spec en el mismo PR» y, si se quiere más, de un agente jardinero periódico, que OpenAI describe sin publicar implementación ni resultados.

**Ventajas.** Una sola especificación; ceremonia proporcional; sin dependencia; agnóstico de agente; sin conflictos entre worktrees por los planes; conserva progreso, sorpresas y decisiones entre sesiones.

**Desventajas.** No mantiene la especificación viva; sin deltas ni fusión determinista; plantilla y validador propios; exige implicación humana real (Tane: de 1 a 6 rondas de anotación); riesgo de planes largos que divergen; umbral arbitrario con falsos positivos por ficheros generados; evidencia solo autodeclarada.

**Coste de adopción (estimación).** Medio día. Revisión estimada: 4 a 6 minutos antes de implementar y 2 a 3 al cerrar (frente a 6-9 y 3-5 estimados para OpenSpec). **Coste de salida.** Prácticamente nulo.

### 4.6 Superpowers y skills de proceso componibles

**Qué es.** Familia de metodologías de **ejecución** empaquetadas como Agent Skills (Superpowers, Compound Engineering, mattpocock/skills, gstack). Cubren de «ya sé qué requisito quiero» a «rama fusionada»: aclarar, plan en tareas pequeñas, TDD, revisión por subagentes, verificación y cierre. No tienen formato de requisitos, validador ni especificación viva.

**Versión y actividad.** Superpowers 7.0.2 (2026-11-03), MIT, 334 938 estrellas, una versión mayor cada 3 o 4 meses. Compound Engineering 3.40.0, varias versiones por semana. mattpocock/skills 1.3.2, el más estable y con menos de un año. gstack, versiones casi diarias.

**Un cambio en fogarr, paso a paso (Superpowers).** Gancho de inicio que obliga a consultar las skills → `brainstorming` (dimensiona el trabajo y, si procede, escribe un documento de diseño) → `using-git-worktrees` (detecta si ya está en un worktree) → `writing-plans` (plan con tareas `### Task N`) → ejecución con subagentes o en la misma sesión → verificación y cierre de rama.

**Qué se probó y qué pasó.**

- Instalado como plugin con alcance de proyecto: en el repositorio solo queda una línea en `.claude/settings.json`; las skills viven en la caché del usuario, sin versión fijada.
- Copiar skills al repositorio con el instalador `skills` 1.10.1 sí las deja versionadas en `.agents/skills/` con enlaces.
- Plan a mano en español para RF-NUC-11: 77 líneas, 571 palabras. El guion `task-brief` funciona con `### Task 2` y **falla con `### Tarea 2`** (confirmado por el verificador).
- La detección de un worktree creado por otra herramienta funciona (simulado con `git worktree add`, no con Orca).
- No se ejecutó el ciclo completo con un agente; Compound y gstack solo se leyeron.

**Encaje con fogarr.** No toca `docs/spec`. Recomendación del evaluador: usarlas como **cantera** (copiar y adaptar al español `writing-plans` reducida, `verification-before-completion` y una de TDD), no como dependencia; el mantenedor puede tenerlas a título personal. El verificador señala que esa variante es en realidad el candidato de Markdown propio.

**Ventajas.** No obliga a duplicar requisitos; MIT y Markdown plano; skills pequeñas y útiles por separado; compatible con worktrees ajenos; gstack aporta el precedente de medir cada skill contra el modelo sin ella y borrar las que no ganan (retiró su skill de depuración: 50,0 % frente a 47,2 %, con un 43 % más de coste).

**Desventajas.** No responde a la sincronía ni a la validación en CI; como plugin no queda versionado y se actualiza solo; ritmo alto de cambios de comportamiento; ceremonia notable en el flujo completo (incidencia #2530, abierta, 50 comentarios); encabezados en inglés obligatorios; la ejecución con subagentes duplica lo que hace Orca; evidencia mayoritariamente de los autores.

**Coste de adopción (estimación).** Cantera: medio día. Plugin: minutos por agente (tres instalaciones). **Coste de salida.** Muy bajo.

### 4.7 Estilo Kiro: Kiro y cc-sdd

**Qué es.** Mismo flujo requirements → design → tasks por funcionalidad. **Kiro** (AWS) es un producto comercial con su propio agente (de 0 a 200 USD al mes), requisitos en notación EARS y funciones propias (Analyze Requirements, Correctness). **cc-sdd** (MIT) es un instalador que copia 17 skills y 16 plantillas para reproducir ese flujo en Claude Code, Codex y opencode; declara que «Code remains the source of truth».

**Versión y actividad.** cc-sdd 3.1.0 (2026-09-23), un solo mantenedor, sin commits en `main` desde esa fecha, con un fallo que impide que la validación final pase (#202) abierto desde octubre y su arreglo sin fusionar. Dos versiones mayores con rupturas (2.0 y 3.0). Kiro no se ejecutó.

**Un cambio en fogarr, paso a paso (cc-sdd).** `/kiro-discovery` (clasifica en cinco rutas; una es «no hace falta spec») → `/kiro-spec-init` → `/kiro-spec-requirements` (identificador numérico obligatorio, criterios EARS) → `/kiro-spec-design` → `/kiro-spec-tasks` → `/kiro-impl` → `/kiro-validate-impl`. `/kiro-spec-quick --auto` hace los pasos intermedios seguidos y aprueba solo. No existe archivado.

**Qué se probó y qué pasó.**

- Instalación para tres agentes: 138 ficheros. Codex y opencode escriben el mismo `AGENTS.md` y se pisan. Con `--yes`, **el instalador sustituye entero el `AGENTS.md` del proyecto** en un repositorio como fogarr (reproducido por el verificador).
- Ejecución real con Claude Code sobre RF-NUC-10 a 13 (418 palabras): 4 min 50 s, 5 ficheros, 597 líneas, 5 087 palabras. Reescribió los cuatro requisitos como 31 criterios EARS con inglés y español mezclados («While la política es `closed`, the Servidor shall crear cuentas...»); `tasks.md` no cita ningún RF.
- Efecto útil: detectó cinco huecos reales del texto y los dejó como preguntas abiertas.
- No hay ningún binario ni script: validar es una skill que ejecuta un modelo.

**Encaje con fogarr.** Flojo: el valor central es la fase que fogarr ya tiene hecha. El evaluador propone tomar tres ideas sin instalar nada: el filtro de *discovery*, el formato de tareas con `_Boundary:_`, `_Depends:_` y `(P)`, y la estructura de `bugfix.md` de Kiro (actual, esperado, lo que no debe cambiar).

**Ventajas.** Filtro explícito «no hace falta spec»; mismo flujo para los tres agentes; tareas pensadas para repartir; salida barata; el paso de requisitos funcionó como revisión.

**Desventajas.** Reescribe requisitos ya escritos y no admite `RF-<MOD>-nn`; sin validador ni archivado; mucho texto por cambio; instalador destructivo con `--yes`; mantenimiento dudoso; Kiro es propietario, de pago y no se usa desde los agentes del mantenedor.

**Coste de adopción (estimación).** Entre medio día y un día. **Coste de salida.** Bajo.

### 4.8 Spec Kitty

**Qué es.** CLI en Python derivada de la idea de Spec Kit. Convierte una petición en una «misión» con paquetes de trabajo, calcula «carriles» a partir de los ficheros que declara cada paquete, crea un worktree y una rama por carril, lleva el estado en un registro de eventos versionado y fusiona con puertas de revisión. Encima lleva una capa de gobernanza (49 órdenes, unas 340 000 líneas de Python). No es una especificación viva.

**Versión y actividad.** Estable 3.2.7 (2026-09-09); la 4.0 lleva en candidata desde el 2026-09-13 (rc8 el 2026-11-09), con rupturas en varias candidatas. 177 versiones en catorce meses, 957 incidencias abiertas (el proyecto las usa como gestor de trabajo), dos mantenedores humanos.

**Un cambio en fogarr, paso a paso.** `init` → crear misión (se niega sobre `main`) → `spec.md` (exige filas `FR-###`) → `plan.md` → `tasks.md` y un fichero por paquete → `finalize-tasks` → análisis (anunciado como opcional, obligatorio de hecho) → `implement` (crea worktree y rama por carril) → revisión por otro agente → `accept` y `merge`.

**Qué se probó y qué pasó.**

- **Efecto secundario fuera del directorio de pruebas, ya revertido.** Al ejecutar la herramienta sin aislar el directorio personal instaló 608 ficheros de órdenes y skills globales para una docena de agentes. El evaluador los borró uno a uno. El verificador precisa que lo dispara `init --help`, no `--version` ni `--help`, y no encontró restos en el directorio personal real, aunque solo buscó por nombre de fichero. Otros dos evaluadores vieron aparecer esas skills durante sus sesiones. **Conviene que el mantenedor lo sepa por si nota algo raro en sus agentes.**
- Filas `RF-NUC-10` rechazadas por la puerta del plan; con `FR-001` y el RF en el título, pasa.
- Tres fallos de su propia maquinaria de ramas en una misión de dos paquetes (drivers de fusión que exigen instalación global, conflicto en sus propios metadatos, dos puertas que se contradicen sobre `status.json`). El evaluador usó algún `git commit` manual; el verificador los deja como plausibles, no probados.
- Balance: 17 ficheros, 627 líneas y 16 commits para 3 líneas de código. Guarda rutas absolutas del equipo local en ficheros versionados.
- Con un worktree creado por otra herramienta (simulación de Orca): la 3.2.7 es inutilizable; la 4.0.0rc8 con `--owned-checkout` funciona solo hasta `approved`.

**Encaje con fogarr.** Pobre: no lee ni actualiza `docs/spec`, no admite los RF como identificadores y se pisa con Orca en la gestión de worktrees. Idea aprovechable sin la herramienta: declarar ficheros propios por paquete y exigir que revise un agente distinto del que implementó.

**Ventajas.** Único candidato que modela de forma explícita el trabajo paralelo; registro auditable de quién reclamó, implementó y revisó; superficies para los tres agentes; la fusión por carriles se detiene y se reanuda bien.

**Desventajas.** Las de arriba, más ceremonia muy alta, supuestos de proyecto Python (`src/`, `tests/`, pytest) y superficie enorme.

**Coste de adopción (estimación).** Entre uno y dos días hasta el primer cambio completado sin `--force`. **Coste de salida.** Medio: se engancha en `.gitattributes`, `.git/config`, hooks, `.gitignore`, `AGENTS.md` y el directorio personal.

### 4.9 BMAD-METHOD

**Qué es.** Metodología «ágil dirigida por IA» distribuida como Agent Skills: un agente de entrada, seis agentes con rol y flujos de construcción, apoyados en scripts de Python ejecutados con uv. La unidad de trabajo es un «árbol de tickets». La 7.x tiene un carril rápido oficial (`bmad-build`) y se anuncia también para una persona sola.

**Versión y actividad.** 7.2.1 (2026-12-07), MIT con aviso de marca, 56 370 estrellas, dos autores principales. 526 versiones en npm desde junio de 2025. La 7 es una reconstrucción desde cero; lleva cuatro versiones en ocho días (el evaluador dijo cinco en nueve; el verificador lo corrige), una de ellas corrigiendo pérdidas de datos en la migración desde la 6.

**Un cambio en fogarr, paso a paso.** Carril rápido: `/bmad-build <intención o ruta a un documento>` → responder a las decisiones de producto → los cambios de unas 100 líneas van directos a código; los mayores se detienen con un plan de 900 a 1 600 tokens → el agente implementa y revisa su diff con «lentes» → la persona verifica. Un fichero de plan por cambio. Camino completo: épica con requisitos EARS, `tickets.toml`, historias refinadas, planes y retrospectiva.

**Qué se probó y qué pasó** (solo instalador y scripts; ningún flujo conducido por agente).

- Instalación: 26 skills, 352 ficheros y 3,4 MB en `.agents/skills/`, más `_bmad/`. Un `bmad-build` de ruta completa lee unos 63 KB de instrucciones.
- `tickets.py trace` aceptó `RF-NUC-nn` y detectó un requisito sin historia, pero no reconoció `RF-NUC-11b` y devuelve código 0 aunque no esté limpio.
- `spec_lint.py` marca todo requisito con «debe» en lugar de `shall`. La 7 eliminó los ajustes de idioma.
- Ceremonia del recorrido con épica para un fragmento de 2,1 KB: 6,0 KB en cuatro ficheros, con una sola historia detallada.

**Encaje con fogarr.** `docs/spec`, `docs/arquitectura`, `docs/decisiones` y `AGENTS.md` cubren casi toda la mitad de planificación de BMAD; 12 de las 26 skills no tendrían uso. Variante A (solo carril rápido): `docs/spec` sigue siendo la única especificación. Variante B (árbol de tickets): aparece una segunda copia de los requisitos en formato EARS que los agentes leen en lugar de `docs/spec`.

**Ventajas.** Carril rápido; una instalación para los tres agentes; `tickets.py` determinista; plan con formato fijo y revisión por lentes; Markdown y TOML con MIT.

**Desventajas.** Segunda copia en la variante B; sin especificación viva; inglés estructural; peso; historial de rupturas; sin validación lista para CI; en el benchmark de Uvik (con la 6.x) es el más caro por ticket.

**Coste de adopción (estimación).** Variante A: media jornada. Variante B: además, reescribir cada bloque de requisitos (unas tres veces el texto original). **Coste de salida.** Bajo en datos, medio en hábitos.

### 4.10 Flujo de incidencias y PR de GitHub con agentes, más política de IA

**Qué es.** Una metodología: incidencia (formulario) que cita los RF → rama o worktree → PR con plantilla (requisitos tocados, `docs/spec` actualizada o no, pruebas, uso de IA) → CI bloqueante → fusión. Opcionalmente, agentes disparados desde GitHub y una política de IA para terceros. Es una capa de transporte y de control de entrada.

**Versión y actividad.** El núcleo (incidencias, PR, plantillas, protección de rama) es lo más estable de la comparativa. La capa de agentes es lo contrario: claude-code-action v1.0.296 publicó 27 versiones en 30 días con cambios de valores por defecto bajo la etiqueta flotante `v1`; **la acción de GitHub de opencode fue retirada** (PR #59032, 2026-10-25; confirmado por el verificador); los agentes de terceros en Copilot están en vista previa.

**Un cambio en fogarr, paso a paso.** Incidencia con formulario (solo por encima del umbral) → worktree de Orca por incidencia → PR con `Closes #n`, lista de RF y casilla de especificación → CI existente más un script que comprueba que los RF citados existen y que la casilla concuerda con los ficheros cambiados → fusión con squash. Umbral propuesto: incidencia obligatoria para toda contribución externa que cambie comportamiento y, para el mantenedor, solo cuando el cambio modifica requisitos o abarca más de un PR; para implementar requisitos ya escritos, una incidencia de seguimiento por fase con casillas de RF.

**Qué se probó y qué pasó.**

- Borradores redactados y validados: formulario de incidencia (92 líneas, válido contra el esquema de SchemaStore), plantilla de PR (212 palabras), política de IA (365 palabras) y script de 56 líneas con cuatro casos. Reconoce 431 RF en dos formatos.
- Un cambio de media frase en el formato de tabla produce un diff de una línea de 531 caracteres sustituida por otra de 655: incómodo de revisar en un PR.
- La exportación de incidencias y PR con `gh ... --json` funciona.
- No se ejecutó ningún agente en la nube ni se comprobó el renderizado en GitHub.

**Encaje con fogarr.** Se conserva todo. Hallazgos sobre el repositorio (confirmados por el verificador): `.github/` solo contiene `workflows/`; CONTRIBUTING.md exige DCO y ninguno de los 7 commits lleva `Signed-off-by`. Si se activan agentes en la nube en un repositorio público hay riesgo real de inyección de instrucciones; el evaluador detalla las restricciones necesarias (disparo solo por el propietario, sin PR de bifurcaciones, acción fijada por SHA, límites de turnos y tiempo).

**Ventajas.** No duplica la especificación; coste casi nulo; neutral respecto al agente; único candidato que protege al mantenedor frente a contribuciones externas generadas sin criterio (precedentes: Ghostty, curl, tldraw); núcleo estable; se combina con cualquier otro flujo.

**Desventajas.** No ayuda a pensar el cambio; la sincronía sigue siendo disciplina; la discusión queda en GitHub; capa de agentes volátil; exigir incidencia por cambio es ceremonia sin lector para una persona sola.

**Coste de adopción (estimación).** 1 a 2 horas; 1 a 2 más por cada agente en la nube. **Coste de salida.** Mínimo.

## 5. Afirmaciones corregidas y lo que nadie comprobó

### 5.1 Corregidas por el verificador

| Candidato | Afirmación | Veredicto | Detalle |
|---|---|---|---|
| OpenSpec | «No encontré mediciones ni benchmarks publicados» | Falsa | Está en el estudio de Uvik con las mejores cifras de los cuatro marcos |
| OpenSpec | `docs/spec` contiene unos 456 identificadores RF | Exagerada | 436 distintos (442 con sufijos de letra); unas 440 definiciones: 334 filas de tabla, 97 cabeceras en negrita, 9 viñetas |
| Spec Kit | 9 ficheros, 1 306 líneas y 63 tareas para tres requisitos | Dudosa | Una sola ejecución, sin preset `lean`; orden de magnitud del flujo completo, no coste típico |
| Markdown propio | Cambio grande = 235 palabras, 2 o 3 minutos (C1 = 9) | Exagerada | Escrita a mano; un cambio equivalente midió 1 045 palabras en otro evaluador |
| Trazabilidad | C1 = 9 y C2 = 9 | Dudosa | Ningún agente ejecutado ni fusiones de `estado.txt` simuladas |
| Plan versionado | ExecPlans archivado «sin sustituto» | Exagerada | Hay un artículo vigente de OpenAI (2026-08-03) que mantiene `PLANS.md` como convención opcional |
| Plan versionado | El validador reconoce los identificadores de la especificación real «sin cambios» | Exagerada | Solo el formato de tabla; quedan fuera 97 requisitos en negrita y 9 viñetas |
| Superpowers | C1 = 6 y C6 = 8 «como cantera» | Dudosa | Puntúa una variante que es otro candidato |
| Spec Kitty | `--version` o `--help` instalan 608 ficheros en el directorio personal | Exagerada | Lo dispara `init --help`; el fondo (una orden de ayuda escribe skills globales) es cierto |
| BMAD | Cinco versiones 7.x en nueve días; `docs/spec` tiene unas 730 líneas | Exagerada | Cuatro versiones en ocho días (no existe la 7.0.1); 8 273 líneas |
| Curador | Especificación de unas 9 600 líneas | Exagerada | 8 273 líneas en 9 documentos |
| Decisión `0001` | GSD «sin actividad reciente»; BMAD como «árbol de tickets con instalador»; Spec Kit sin deltas ni validador (afirmado de forma indirecta) | Actualizadas por los exploradores | GSD está archivado; BMAD 7.x se distribuye como skills y tiene carril rápido; lo de Spec Kit se confirma de primera mano en su guía oficial. Faltaban Spec Kitty, cc-sdd y las skills de proceso |

Confirmadas por el verificador con prueba propia: la pérdida silenciosa de OpenSpec, el fallo con DEBE/CUANDO/ENTONCES, versiones y estado de #2033/#2339/#2340, el anillo Trial del Radar, la ausencia de validador en Spec Kit, el comportamiento de Claude Code con `.agents/skills` y `CLAUDE.md`, las etiquetas de Vitest, el encabezado «Task» de Superpowers, la sustitución de `AGENTS.md` por cc-sdd y la retirada de la acción de opencode.

### 5.2 Lo que nadie comprobó

- Minutos reales de revisión humana por cambio, para ninguna opción.
- Un ciclo completo (proponer, implementar, cerrar) con agentes sobre el repositorio real, para ninguna opción.
- Que los tres agentes sigan de forma fiable la regla de citar el RF en las pruebas y de editar `docs/spec` en el mismo PR.
- Las skills de OpenSpec, BMAD y Superpowers conducidas por un agente; cc-sdd dentro de Codex y opencode; `/speckit-implement` y `/speckit-converge`.
- Si el fusionado hecho por la skill de archivado de OpenSpec evita la pérdida silenciosa reproducida con la CLI.
- Ningún validador (ni el de OpenSpec ni los prototipos) dentro de un workflow real de GitHub Actions.
- Una subida real de versión de ninguna herramienta sobre un proyecto ya inicializado.
- La integración con Orca: se simuló con `git worktree add`.
- El comportamiento del enlace simbólico en una máquina Windows real.
- Que Claude Code cargue `AGENTS.md` anidados en una sesión normal.
- Dónde guardan Codex y opencode el plan de su modo de planificación.
- Ningún agente en la nube (claude-code-action, codex-action, Copilot), ni el renderizado del formulario de incidencia.
- Si el repositorio es público y qué protección tiene `main`.
- Los fallos de ramas de Spec Kitty, los scripts de BMAD, el volumen generado por Spec Kit y cc-sdd y los tres prototipos de validación no fueron repetidos por el verificador: son de un solo evaluador y una sola ejecución.
- La evidencia: el benchmark de Uvik no tiene réplica; las cifras de varios estudios proceden de resúmenes, no de la lectura completa; no se hizo búsqueda sistemática de literatura.
- Una observación sin confirmar del verificador: `AGENTS.md` sigue hablando de Prisma en el mapa y en las reglas mientras el historial tiene el commit «sustituye Prisma por Kysely». Parece un caso de desincronización ya presente con siete commits; no se revisó el código.

## 6. Caminos posibles para fogarr

Todos los esfuerzos son **estimaciones** de los agentes, no mediciones. El orden es el de la clasificación del verificador.

### Camino A — Convención propia en capas, con fichero por cambio grande (primero en la clasificación)

1. Un único `scripts/check-spec.ts` en `pnpm check`, partiendo del prototipo de trazabilidad (el único que reconoce todos los formatos): identificadores RF únicos y existentes, ninguna cita rota en código, pruebas y planes, informe de avance por prioridad. De paso, normalizar los sufijos ambiguos («RF-VEH-08 (d)») y fijar por escrito los formatos de definición admitidos.
2. Regla de que las pruebas citan su RF en el título. Un único mecanismo de estado «implementado»: o una lista validada contra esas pruebas o la cabecera de los planes, no ambos.
3. Un fichero por cambio grande (`docs/cambios/<fecha>-<slug>.md`, una página: por qué, RF afectados sin copiar su texto, alcance, tareas, verificación), revisado antes de implementar. Umbral: toca contrato o esquema, afecta a más de un cliente o modifica requisitos. Al fusionar se marca como aplicado y no normativo.
4. Dos o tres skills propias en español en `.agents/skills` (implementar un requisito, añadir un módulo, cambiar el contrato), con enlaces por skill en `.claude/skills`. Aprovechar para sacar de `AGENTS.md` el mapa y los procedimientos.
5. Plantilla de PR con RF citados y la casilla «docs/spec actualizada», comprobada por el mismo script. Política de IA y formulario de incidencias, cuando haya colaboradores externos.
6. Con Orca: no lanzar en paralelo dos worktrees que editen el mismo documento de `docs/spec`.
7. Anotar en un registro de decisión que esto sustituye al piloto de OpenSpec de `0001`.

**Esfuerzo estimado:** de media jornada a una jornada (verificador). Por piezas, según cada evaluador: script 2 a 3 horas; skills y plantillas 2 a 4 horas; plan y su validación, medio día; plantilla de PR y CI, 1 a 2 horas; adelgazar `AGENTS.md`, 1 a 2 horas aparte. Recurrente: unos minutos de revisión por cambio grande y mantenimiento propio del script y las skills.

### Camino B — La misma convención sin fichero por cambio

Pasos 1, 2, 4, 5 y 6 del camino A; los cambios se planifican con el modo de planificación de cada agente, que no deja rastro. **Esfuerzo estimado:** unas horas menos que el camino A. Se pierde el porqué de cada cambio y el punto de revisión previo.

### Camino C — OpenSpec en modo solo flujo, con `spec:check` propio

1. `openspec init` con versión fijada, `--scope project` y los tres agentes.
2. Reglas en `openspec/config.yaml` y `AGENTS.md` para que los agentes citen RF y no generen deltas; `skip_specs: true` en cada cambio.
3. Paso de CI con `openspec validate` y, aparte, el `spec:check` propio (pasos 1 y 2 del camino A), porque el validador de OpenSpec no entiende `docs/spec`.
4. Seguir el registro de cambios en cada subida de versión; no editar sus skills (`update` las sobrescribe).

**Esfuerzo estimado:** 1 a 2 horas más el script (2 a 3 horas) y unos 30 minutos al mes de seguimiento. Aporta una carpeta de cambio reconocible; añade unos 104 KB de skills pensadas para deltas.

### Camino D — No adoptar nada

Seguir con el `AGENTS.md` actual y la regla «si el código y la documentación se contradicen, se corrige uno de los dos en el mismo cambio». **Esfuerzo:** cero. Sin ninguna comprobación de sincronía ni registro de qué requisitos están implementados.

### Camino E — OpenSpec completo (la recomendación de `0001`, tras su piloto)

1. Lo del camino C sin `skip_specs`.
2. Piloto de 3 a 5 cambios reales con los criterios de salida de `0001`.
3. Mover cada requisito de `docs/spec` a `openspec/specs/` cuando se archiva el cambio que lo implementa, convertido a `### Requirement:` con MUST/WHEN/THEN.
4. Con worktrees paralelos: archivar cada cambio en su rama, no en serie sobre la misma, para que los choques los arbitre git.

**Esfuerzo estimado:** lo del camino C más la conversión repartida por cambios: del orden de 6 000 líneas nuevas que revisar para los cerca de 230 requisitos MVP (extrapolación desde cuatro requisitos). Único camino con validador de terceros y especificación persistente; mantiene dos fuentes y apuesta por la parte de la herramienta que está en revisión.

### Camino F — Spec Kit con preset `lean` y artefactos desechables

1. `specify init` e integraciones para los tres agentes; preset `lean` (hoy solo se aplica a una integración).
2. Constitución a partir de `AGENTS.md` y `docs/arquitectura`; plantillas propias en español que referencien RF en vez de copiarlos.
3. Numeración por marca de tiempo y `SPECIFY_FEATURE_DIRECTORY` en cada worktree de Orca.
4. Retirar las carpetas `specs/NNN-*` tras la entrega; `docs/spec` sigue siendo la norma, mantenida fuera de la herramienta.

**Esfuerzo estimado:** entre media jornada y una jornada, más la revisión de cada cambio. El más estable de las herramientas y probado con los tres agentes; duplica requisitos y no valida nada.

### Complementos, no caminos por sí solos

- **Superpowers u otras skills de proceso como plugin personal** del mantenedor (minutos por agente), nunca como requisito del repositorio.
- **BMAD solo con `bmad-build`** (media jornada estimada): plan con formato fijo y revisión por lentes, a cambio de 3,4 MB de skills y uv.
- **Ideas que copiar sin instalar nada:** filtro de *discovery*, formato de tareas con fronteras y plantilla de bug (cc-sdd y Kiro); ficheros propios por paquete y revisión por un agente distinto (Spec Kitty); medir cada skill y borrar las que no ganan (gstack).

### Qué haría cambiar de opinión al verificador

- Que OpenSpec publique la edición directa de specs en rama sin deltas (#2340) y un validador configurable para el formato y el idioma de `docs/spec`.
- Que una auditoría al acabar la fase del núcleo (por ejemplo, 10 PR revisados) muestre que los agentes cambian comportamiento sin tocar `docs/spec` en más de 2 o 3 casos: haría falta un mecanismo más fuerte (agente revisor periódico o deltas obligatorios).
- Que lleguen colaboradores externos en número y pidan un flujo conocido: la carpeta de cambio propia se puede renombrar al formato de OpenSpec en modo solo flujo en menos de una hora.
- Que los planes propios crezcan hasta mil palabras o los agentes clasifiquen a la baja para saltárselos: un marco con plantilla fija y preset ligero pasaría a ser competitivo.

## 7. Candidatos descartados por el curador

| Descartado | Motivo |
|---|---|
| Task Master | Parado de hecho (sin versiones desde marzo de 2026), licencia con Commons Clause y giro a producto comercial |
| Agent OS | Sin versiones desde enero de 2026; no menciona Codex ni opencode; su función ya la cubren `AGENTS.md` y `docs/arquitectura` |
| Tessl | Plataforma cerrada; máxima dependencia de proveedor |
| GSD (get-shit-done) | Repositorio archivado, centrado en Claude Code |
| SpecScore como dependencia | Proyecto diminuto e inestable; queda como referencia de diseño en el candidato de trazabilidad |
| Gherkin, Cucumber o playwright-bdd como candidato propio | Tercera copia de los criterios de aceptación; variante dentro de trazabilidad |
| Modos de planificación nativos como candidato propio | Efímeros y distintos por agente; integrados en «Markdown propio» |
| AGENTS.md, Agent Skills y ADR/MADR por separado | Piezas de la misma opción sin herramienta |
| ExecPlans, *harness engineering*, RPI y plan.md de Tane por separado | Variantes muy parecidas; fusionadas en «Plan versionado» |
| Compound Engineering, mattpocock/skills y gstack por separado | Misma familia; agrupadas con Superpowers |
| Kiro como candidato independiente | No portable a los agentes del mantenedor; evaluado por documentación junto a cc-sdd |
| Patrón «propuesta, revisión, implementación y ADR sin spec viva» | No es distinto: es el modo solo flujo de OpenSpec y parte de «Markdown propio» |
| Taxonomía de Böckeler y estudios (Garg, Asana, Uvik, arXiv) | Son evidencia y marco de análisis, no opciones adoptables |
| Política de IA de Ghostty como candidato propio | Pieza del flujo de incidencias y PR |

## 8. Preguntas para el mantenedor

Las respuestas inclinan la decisión entre los caminos de la sección 6.

1. **¿Quieres que el porqué de cada cambio grande quede en el repositorio?** Si sí, camino A (o C); si basta el commit y el PR, camino B.
2. **¿Aceptas mantener tú un script y dos o tres skills que nadie más mantiene**, a cambio de no seguir las versiones de una herramienta? Si prefieres un validador de terceros aun con rupturas frecuentes, pesan más los caminos C o E.
3. **¿Cuánto valoras los deltas formales y el archivado** frente a revisar el `git diff` de `docs/spec` en el PR? Es lo único que OpenSpec aporta en exclusiva, y lo que su mantenedor está replanteando.
4. **¿Con qué frecuencia trabajan dos worktrees a la vez sobre el mismo módulo o el mismo documento de `docs/spec`?** Con cualquier opción hay conflictos en las filas de tabla; con OpenSpec completo, además, el riesgo de pérdida silenciosa si se archiva en serie.
5. **¿Dónde debe vivir el estado «implementado» de cada requisito:** lista aparte (`estado.txt`), cabecera de los planes, derivado de las pruebas o incidencias de seguimiento por fase? Los evaluadores propusieron mecanismos distintos y hay que elegir uno.
6. **¿Estás dispuesto a unificar los formatos de requisito de `docs/spec`** (tabla, negrita, viñeta) o a partir las filas de tabla en varias líneas? De eso dependen los diffs de 500 a 650 caracteres por línea y los conflictos entre worktrees.
7. **¿Cuándo esperas colaboradores externos, es público el repositorio y qué protección tiene `main`?** Adelanta o retrasa la plantilla de PR bloqueante, la política de IA y el formulario de incidencias, y da peso a un flujo reconocible (camino C).
8. **¿Quieres medir antes de decidir?** Los agentes proponen cronometrar la revisión en los dos primeros cambios de la fase del núcleo y auditar unos 10 PR al acabarla; nadie tiene hoy esa cifra para ninguna opción.
9. **¿Se mantiene el piloto de OpenSpec que proponía `0001`** (camino E) o se sustituye, como propone el verificador?
10. **¿Qué se hace con el DCO?** CONTRIBUTING lo exige y ningún commit lo cumple: o se comprueba en CI o se relaja antes de abrir el proyecto a terceros.
11. **¿Se reparte `AGENTS.md`** (209 líneas) en ficheros anidados y skills? Con Claude Code exige un `CLAUDE.md` con importación en cada carpeta mientras exista el de la raíz.

## 9. Fuentes

Consultadas por los agentes el 2026-12-08. Se indica cómo se accedió.

### Ejecutado en directorios temporales, fuera del repositorio

- OpenSpec 2.3.0 (`@fission-ai/openspec`): `init`, `validate`, `archive`, `update`; por el evaluador, por el del plan versionado y por el verificador.
- Spec Kit 1.4.9 (`specify`): instalación, tres integraciones, ciclo `specify`/`plan`/`tasks` con Claude Code, `analyze` con Codex 0.174 y opencode 2.4.6.
- cc-sdd 3.1.0: instalación para tres agentes y `/kiro-spec-quick --auto` con Claude Code.
- Spec Kitty 3.2.7 y 4.0.0rc8: misión de dos paquetes y simulación de worktree ajeno.
- BMAD-METHOD 7.2.1: instalador, `setup.py`, `render_skill.py`, `tickets.py`, `spec_lint.py`.
- Superpowers 7.0.2: instalación como plugin con configuración aislada, instalador `skills` 1.10.1, guion `task-brief`.
- Prototipos propios: `spec-check.mjs` (153 líneas), `check-planes.mjs` (unas 90), `check-pr-rf.mjs` (56); Vitest 5.1.2 en local.
- Lectura en solo lectura de `docs/spec`, `AGENTS.md`, `CONTRIBUTING.md`, `.github/` y el historial de git.

### Leído directamente en fuente primaria

- Repositorios, versiones, incidencias y registros de cambios por la API de GitHub, npm y PyPI: Fission-AI/OpenSpec (incidencias #2033, #2339, #2340), github/spec-kit, gotalab/cc-sdd (#202, #203), Spec Kitty, bmad-method, obra/superpowers (#2530), EveryInc/compound-engineering-plugin, mattpocock/skills, garrytan/gstack, humanlayer/skills, anthropics/claude-code-action, openai/codex-action, anomalyco/opencode (PR #59032), openai/openai-cookbook (`registry.yaml`), agentskills/agentskills, specscore.
- Guías de Spec Kit: github.github.io/spec-kit/how-to/evolving-specs.html y `persisting-specs`.
- Documentación oficial de Claude Code (memoria, skills, configuración, GitHub Actions: code.claude.com/docs/en/github-actions), de Codex (skills; «Long-running work») y de opencode (agentes, skills, reglas; opencode.ai/docs/github).
- agents.md y agentskills.io.
- Benchmark de Uvik: uvik.net/blog/spec-driven-development-benchmark (también uvik.net/?p=7598).
- Radar de Thoughtworks: thoughtworks.com/radar/tools/openspec (Trial, 2026-11-04) y la página de GitHub Spec Kit.
- Böckeler, martinfowler.com (2025-10-15); Marmelab (2025-11-12); guía rojo/verde de Simon Willison; artículo de Boris Tane (2026-02-11); openai.com/index/harness-engineering (2026-02-11); Asana, «migrating off enzyme» (2026-08-07).
- Kiro: kiro.dev/docs/specs, kiro.dev/pricing, kiro.dev/license, kiro.dev/faq.
- Políticas de IA: `AI_POLICY.md` y `CONTRIBUTING.md` de Ghostty, `docs/CONTRIBUTE.md` de curl, `CONTRIBUTING.md` de tldraw.
- Hilo de Hacker News sobre OpenSpec (2026-09-16), por la API de Algolia.
- playwright.dev/docs/test-annotations.
- Resúmenes de arXiv: 2602.11988, 2611.13709, 2609.23270, 2605.17242, 2603.17973.

### A través de resúmenes automáticos o de terceros

- github.com/cameronsjo/spec-compare; specscore.md/alternatives/openspec; specs.md/compare/overview.
- dev.to/pacheco/spec-driven-development-isnt-waterfall-but-it-keeps-ending-up-there-4eei; hackernoon.com/the-limits-of-spec-driven-development.
- Garg (InfoQ); artículo de O'Reilly (Markus Eisele, 2026-08-21); arXiv 2608.25202, 2611.05094 y 2510.20270.
- Retrospectivas de uso de BMAD anteriores a la 7; críticas de HumanLayer a su propio RPI.
- Páginas de Copilot, de facturación de GitHub Actions y de sintaxis de formularios de incidencia.

### No verificado

- La cita atribuida a Kent Beck sobre especificaciones escritas por adelantado.
- Los detalles de Eclipse S-CORE y de playwright-bdd.
- La licencia de MADR y la del cookbook de OpenAI.
- El giro de Tessl hacia gestor de skills.
