# Propuestas de cambio (`docs/cambios`)

Un fichero por **cambio grande**, de una página, escrito y revisado **antes** de
implementar. Deja en el repositorio el porqué y el alcance de lo que se va a hacer, para
que la persona que revisa y el agente que implementa partan de lo mismo. La decisión de
trabajar así está en [`docs/decisiones/0007-convencion-de-trabajo.md`](../decisiones/0007-convencion-de-trabajo.md).

**Lo normativo es siempre `docs/spec`.** Una propuesta no define requisitos: los cita. Si
un requisito cambia, se edita en `docs/spec` dentro del mismo cambio. Una propuesta
aplicada es historia: explica por qué se hizo algo, no cómo se comporta el sistema hoy.

## Cuándo hace falta

El cambio lleva propuesta si cumple **al menos una** de estas condiciones:

1. Toca el contrato de la API (`packages/**/contract`) o el esquema de la base de datos
   (una migración nueva).
2. Afecta a más de un cliente (web y aplicación móvil).
3. Modifica requisitos: añade, cambia o retira algo en `docs/spec`.

En caso de duda, lleva propuesta. Lo demás (una corrección, una pantalla que usa un
contrato existente, una refactorización interna, documentación) se planifica con el modo
de planificación del agente y no deja fichero: basta el commit y la descripción del PR.

## Forma

- Nombre: `docs/cambios/<AAAA-MM-DD>-<slug>.md`, con la fecha en que se propone y el slug en
  kebab-case, en minúsculas y sin tildes (`2026-12-08-autenticacion-web.md`). Ficheros
  sueltos, sin subcarpetas.
- Se parte de [`PLANTILLA.md`](PLANTILLA.md). Primera línea, el título (`# …`); después la
  línea `- **Estado:** propuesto`.
- Secciones obligatorias, en este orden y con contenido: `## Por qué`, `## RF afectados`,
  `## Alcance`, `## Fuera de alcance`, `## Tareas`, `## Verificación`. Se admiten secciones
  adicionales; la habitual es `## Preguntas bloqueantes`.
- **RF afectados** cita cada requisito por su identificador y dice qué le pasa. No copia su
  texto (una línea de más de 200 caracteres se rechaza). Si no toca ninguno, dice
  «Ninguno» y el motivo.
- **Tareas** es una lista de casillas (`- [ ] …`). Las preguntas bloqueantes también son
  casillas: no se empieza a implementar con alguna sin marcar.
- Una página: máximo 800 palabras. El detalle de comportamiento va a `docs/spec`; una
  decisión de arquitectura, a `docs/decisiones`.

`pnpm spec:check` (dentro de `pnpm check`) valida todo lo anterior y que los requisitos
citados existen.

## Estados

| Estado | Significado |
|---|---|
| `propuesto` | Escrita; en revisión o en curso. Es el único estado mientras la rama está abierta |
| `aplicado` | El cambio se ha fusionado. Deja de ser normativa y no se vuelve a editar |

Al terminar, **en el mismo PR** que el código: se marcan todas las casillas, la línea de
estado pasa a `- **Estado:** aplicado (PR #n)` y `docs/spec` queda al día. Una propuesta
`aplicado` con casillas sin marcar no pasa `spec:check`. Una propuesta que se abandona se
borra (queda en el historial de git).

El estado de la propuesta **no** es el estado de los requisitos. Que un requisito está
implementado se deduce solo de las pruebas que lo citan en su título
([`04-convenciones.md`](../arquitectura/04-convenciones.md), apartado 10): no hay lista
aparte ni se anota aquí.

## Flujo

1. Copiar la plantilla y rellenarla (lo puede redactar el agente; la skill
   `implement-requirement` lo explica).
2. Revisión del mantenedor **antes de implementar**: alcance, lo que queda fuera y las
   preguntas bloqueantes. La propuesta va en el primer commit de la rama.
3. Implementar siguiendo las tareas, marcándolas según se completan.
4. Cerrar en el mismo PR: `docs/spec` al día, pruebas que citan los RF, propuesta
   `aplicado`, y un registro en `docs/decisiones` si hubo una decisión de arquitectura.

## Trabajo en paralelo

No se lanzan a la vez dos worktrees que editen **el mismo documento de `docs/spec`**: las
filas de las tablas de requisitos ocupan una línea cada una y dos ramas que tocan filas
contiguas entran en conflicto. Antes de abrir un worktree, mira las propuestas en estado
`propuesto` y sus «RF afectados»: si otra en curso modifica requisitos del mismo
documento, espera a que se fusione o reparte el trabajo para que solo una edite ese
documento. Dos propuestas distintas nunca chocan entre sí (son ficheros diferentes), y
implementar requisitos sin cambiar su texto tampoco.
