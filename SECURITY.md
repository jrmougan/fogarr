# Política de seguridad

## Cómo comunicar una vulnerabilidad

**No abras una incidencia pública.** Usa el aviso privado de GitHub: pestaña *Security* del
repositorio → *Report a vulnerability*. Así solo lo ven quienes mantienen el proyecto.

Incluye, si puedes: versión del servidor o de la aplicación, cómo reproducirlo, qué
permite hacer y si ya es público.

Qué puedes esperar:

- Acuse de recibo en un plazo de 7 días.
- Una valoración y un plan en un plazo de 30 días.
- Publicación coordinada: la corrección sale en una versión nueva y el aviso se hace
  público después, con el reconocimiento a quien lo comunicó si lo desea.

## Versiones con soporte

Mientras el proyecto esté en `0.x`, solo recibe correcciones de seguridad la última
versión publicada. fogarr está hoy en fase de esqueleto y **no debe exponerse a Internet**.

## Alcance

fogarr es software auto-alojado: la seguridad de tu instalación (proxy inverso, TLS,
copias de seguridad, actualizaciones del sistema) es responsabilidad de quien la
administra. El modelo de amenazas y las medidas del propio software están en
[`docs/arquitectura/03-tenancy-y-seguridad.md`](docs/arquitectura/03-tenancy-y-seguridad.md).
