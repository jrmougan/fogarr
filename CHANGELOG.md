# Registro de cambios

Todos los cambios relevantes del **servidor** se anotan aquí. El formato sigue
[Keep a Changelog](https://keepachangelog.com/es-ES/1.1.0/) y el proyecto usa
[versionado semántico](https://semver.org/lang/es/). Las etiquetas del servidor son
`vX.Y.Z`; la aplicación móvil se versiona aparte (`mobile-vX.Y.Z`).

Cuando una versión requiera atención de quien administra la instalación, llevará una
sección **Migración**.

## [Sin publicar]

### Añadido

- Listas: listas de la compra, de tareas, de equipaje, de deseos y genéricas, compartidas
  con el hogar o privadas (una lista privada no la ve nadie más, tampoco quien administra el
  hogar, y no deja rastro en la actividad). Se añade escribiendo y pulsando Intro, con la
  cantidad delante o detrás («2 leche», «1,5 kg tomates»); en la compra, cada cosa cae sola
  en su pasillo. Marcar es instantáneo y se ve quién lo marcó; se puede editar, asignar a
  alguien del hogar, filtrar «Lo mío», reordenar, borrar con «Deshacer», vaciar los marcados,
  desmarcar todo, archivar y restaurar. La lista abierta se refresca sola cada 10 segundos y
  al volver a la pestaña. Al activar el módulo en un hogar sin listas se crea «Compra». El
  panel estrena el widget «Listas».

