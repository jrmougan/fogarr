# 0007 — Convención de trabajo: especificación única, `spec:check`, propuesta por cambio grande y skills propias

- **Estado:** decidido por el mantenedor.
- **Fecha:** 2026-12-08
- **Ámbito:** cómo se pasa de la especificación al código cuando casi todo el desarrollo lo hacen agentes de IA (Claude Code, Codex y opencode) en worktrees paralelos. No cambia el producto, la arquitectura ni el contenido de los requisitos.
- **Origen:** la comparativa [`0006-comparativa-de-flujos-de-trabajo.md`](./0006-comparativa-de-flujos-de-trabajo.md); esta decisión aplica su **Camino A**.
- **Sustituye a:** el piloto de OpenSpec que recomendaba [`0001-flujo-de-especificaciones.md`](./0001-flujo-de-especificaciones.md). No se instala OpenSpec ni ningún otro marco.

## 1. Contexto

- fogarr tiene una especificación extensa en `docs/spec` (requisitos numerados `RF-<MOD>-nn`, con prioridad y criterios de aceptación) y un esqueleto que casi no implementa ninguno. Lo mantiene una persona con agentes.
- `0001` recomendó pilotar OpenSpec al empezar el primer módulo. `0006` volvió sobre la cuestión con diez candidatos probados en directorios temporales y un verificador: la opción mejor clasificada fue una convención propia en capas, sin herramienta de especificación, por delante de OpenSpec en modo solo flujo y de OpenSpec completo.
- Lo que inclinó la comparativa: una segunda especificación viva duplica `docs/spec` y exige mantener las dos; el validador de OpenSpec no entiende el formato ni el idioma de `docs/spec`; la herramienta cambia deprisa; y el prototipo de trazabilidad destapó en minutos inconsistencias reales de la especificación que ninguna herramienta externa habría visto.
- Faltaba, además, algo que hoy no existe en ninguna forma: saber cuántos requisitos están implementados.

## 2. Decisión

1. **`docs/spec` es la única especificación** y lo único normativo sobre el comportamiento. No hay segunda copia, ni deltas, ni archivado.
2. **Un único `scripts/check-spec.ts`**, dentro de `pnpm check` como `pnpm spec:check` (y por tanto en el CI): identificadores únicos y bien formados, ninguna cita a un requisito inexistente en código, pruebas, propuestas y documentación, forma de las propuestas, e informe de avance por módulo y prioridad. Los formatos de definición admitidos (tabla, negrita, viñeta) quedan escritos en [`04-convenciones.md`](../arquitectura/04-convenciones.md), apartado 10.
3. **Las pruebas citan en su título el requisito que cubren** (`it("RF-GAS-16: …")`). El estado «implementado» de un requisito **se deriva únicamente de esas pruebas**: no hay lista aparte, ni columna de estado, ni se anota en las propuestas.
4. **Un fichero por cambio grande**, `docs/cambios/<AAAA-MM-DD>-<slug>.md`, de una página y revisado antes de implementar: por qué, requisitos afectados (citados, sin copiar su texto), alcance, lo que queda fuera, tareas y verificación. Umbral: el cambio toca el contrato de la API o el esquema de la base de datos, afecta a más de un cliente o modifica requisitos. Al fusionar se marca `aplicado` y deja de ser normativo. Los cambios pequeños se planifican con el modo de planificación del agente y no dejan fichero. Reglas en [`docs/cambios/README.md`](../cambios/README.md).
5. **Tres skills propias en español** en `.agents/skills/` (formato abierto Agent Skills), enlazadas una a una desde `.claude/skills/`: `implement-requirement`, `add-module` y `change-api-contract`. Los procedimientos salen de `AGENTS.md`, que conserva las reglas y el mapa.
6. **Plantilla de pull request** con los requisitos afectados, el enlace a la propuesta, la casilla «`docs/spec` actualizada» y cómo se verificó.
7. **Trabajo en paralelo**: no se lanzan a la vez dos worktrees que editen el mismo documento de `docs/spec`.

## 3. Alternativas consideradas

Todas están descritas, probadas y puntuadas en [`0006`](./0006-comparativa-de-flujos-de-trabajo.md) (fichas del apartado 4 y caminos del apartado 6). En resumen:

| Alternativa | Por qué no |
|---|---|
| La misma convención sin fichero por cambio (camino B) | Más barata, pero pierde el porqué de cada cambio grande y el punto de revisión antes de implementar |
| OpenSpec en modo solo flujo, con `spec:check` propio (camino C) | Añade una herramienta que cambia deprisa para aportar solo la carpeta del cambio; la propia se renombra a su formato en menos de una hora si un día conviene |
| No adoptar nada (camino D) | Sin comprobación de sincronía ni informe de avance |
| OpenSpec completo (camino E, la recomendación de `0001`) | Segunda especificación viva; validador que no entiende `docs/spec`; pérdida silenciosa reproducida al archivar en serie |
| Spec Kit con preset `lean` (camino F) | Sin validador; artefactos por funcionalidad que duplican los criterios |
| Superpowers, BMAD, cc-sdd, Spec Kitty, Kiro | Complementos personales o marcos con más ceremonia de la que cabe en un proyecto de una persona |

## 4. Consecuencias

A favor:

- Existe por primera vez un recuento comprobado de la especificación: 439 requisitos funcionales (230 MVP, 153 v1, 56 futuro) y 69 no funcionales, y un informe de cuántos tienen prueba. Hoy, ninguno.
- Una cita a un requisito inexistente, un identificador duplicado o una propuesta mal formada rompen `pnpm check`.
- Ninguna dependencia nueva ni herramienta que seguir; salir de la convención cuesta borrar una carpeta y un script.
- `AGENTS.md` deja de contener procedimientos; los leen los tres agentes desde las skills.

En contra, asumido:

- El script y las skills son código y texto propios que mantiene una sola persona.
- La sincronía entre código y especificación sigue dependiendo de una regla de proceso («`docs/spec` en el mismo cambio»), la clase de regla con peor adherencia medida. El script comprueba que las citas existen, no que el comportamiento coincida.
- La trazabilidad tiene granularidad de requisito, no de criterio: «con prueba» significa «al menos una», y una prueba vacía que cite un identificador cuenta.
- El umbral de «cambio grande» es un juicio que un agente puede clasificar a la baja.
- Las filas de las tablas de `docs/spec` ocupan una línea de cientos de caracteres: los diffs son incómodos de revisar y dos ramas sobre filas contiguas chocan. De ahí la regla de los worktrees.

Cambios hechos en `docs/spec` al adoptar la convención (sin tocar el contenido de ningún requisito): tres citas de criterios escritas con la letra pegada al número pasan a la forma `RF-VEH-08 (d)`, y una viñeta que citaba un requisito ya definido deja de empezar por su identificador.

## 5. Desviaciones respecto al Camino A de `0006`

- **El estado «implementado» se deriva solo de las pruebas.** El Camino A dejaba elegir entre una lista validada contra las pruebas y la cabecera de los planes; el mantenedor ha elegido una tercera variante que `0006` también probó: sin lista y sin cabecera.
- **La casilla «`docs/spec` actualizada» de la plantilla de PR no la comprueba el script.** La descripción de un PR no está en el repositorio; comprobarla exige un paso de CI que lea el evento de GitHub, y ningún validador se ha ejecutado todavía en un flujo real. Queda como casilla para quien revisa.
- **El mapa del repositorio se queda en `AGENTS.md`.** El Camino A proponía sacarlo junto con los procedimientos; solo salen los procedimientos.
- **Política de IA y formulario de incidencias: no se añaden todavía.** Se dejan para cuando haya colaboradores externos, como preveía el propio Camino A.
- **El script valida también los requisitos no funcionales (`RNF-<MOD>-nn`)**, que `0006` no contó: se citan igual en las pruebas y aparecen aparte en el informe.

## 6. Lo que queda sin medir

Nada de esto se ha comprobado; son las mismas lagunas que `0006` señala en su apartado 5.2, y pasan a [`99-preguntas-abiertas.md`](../spec/99-preguntas-abiertas.md), grupo 11.

- Los minutos reales de revisión por cambio grande. La propuesta de ejemplo (`docs/cambios/2026-12-08-autenticacion-web.md`) ocupa 660 palabras, más cerca de las 1 045 de un evaluador que de las 235 de otro; el tope queda en 800.
- Un ciclo completo (proponer, implementar, cerrar) con agentes sobre el repositorio real.
- Que los tres agentes citen el requisito en las pruebas y editen `docs/spec` en el mismo PR de forma fiable. Se audita al acabar la fase del núcleo.
- Que Codex y opencode carguen estas skills en una sesión real: se ha comprobado en su documentación, no ejecutándolos sobre este repositorio.
- El enlace simbólico de `.claude/skills` en Windows sin modo de desarrollador.
- `spec:check` dentro de GitHub Actions: los flujos del repositorio no se han ejecutado nunca.

Qué haría revisar esta decisión (de `0006`, apartado 6): que la auditoría muestre más de dos o tres cambios de comportamiento sin tocar `docs/spec`; que las propuestas crezcan hacia las mil palabras o se esquiven clasificando a la baja; que lleguen colaboradores externos que pidan un flujo conocido; o que OpenSpec admita editar la especificación en la rama, sin deltas, con un validador configurable.
