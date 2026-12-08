# 01 · Demo

Prefijo de requisitos: `RF-DEM-nn` (patrón general: `RF-<MOD>-nn`).

## 3. Requisitos

| ID | Caso de uso | Requisitos |
|---|---|---|
| CU-01 | Dar de alta y editar | RF-DEM-01, 02 y 03 |

### 3.1 En tabla

| ID | Requisito | Prioridad | Criterios de aceptación |
|---|---|---|---|
| RF-DEM-01 | **Alta.** Crea un elemento | MVP | (a) Con datos válidos se crea. (b) Sin nombre, 422 |
| RF-DEM-02 | **Edición.** Admite barras escapadas: `a \| b` | v1 (fase 3) | — |
| RF-DEM-02b | **Variante con letra.** Es un requisito propio, no un criterio | MVP en el servidor; v1 en la aplicación | — |
| RF-DEM-03 | **Exportación.** | futuro | — |
| ~~RF-DEM-04~~ | Retirado: lo sustituye RF-DEM-01 | v1 | — |

Un criterio se cita con el requisito y la letra aparte: RF-DEM-01 (b).

## 10. Requisitos no funcionales

| ID | Requisito |
|---|---|
| RNF-DEM-01 **Aislamiento** | Ninguna lectura cruza de hogar |
| RNF-DEM-02 | **Rendimiento.** Responde en menos de 300 ms |

### 3.2 En negrita

**RF-DEM-10 · Registrar · MVP · NUEVO**
- CA1: se registra.

**RF-DEM-11 · Sincronizar** — v1 (fase 4, solo aplicación) — NUEVO
- CA1: se sincroniza (véase RF-DEM-10 CA1).

**RF-DEM-12 · Trazar · MVP (registro) / v1 (salud)**

**Futuro (sin detalle en esta pasada)**
- RF-DEM-20 Multimoneda.
- RF-DEM-21 Varios pagadores.

### 3.6 Futuro

| ID | Requisito | Nota |
|---|---|---|
| RF-DEM-30 | Entrada por voz | NUEVO. Depende de RF-DEM-10 a 12 |

Una fila dentro de un bloque de código no define nada:

```
| RF-DEM-01 | ejemplo | MVP |
```
