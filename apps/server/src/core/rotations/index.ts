// API pública de `@/core/rotations` (docs/spec/01-nucleo.md, RF-NUC-168;
// 02-arquitectura-modular.md, apartado 6.14; docs/cambios/2026-12-20-turnos-y-rutinas.md).
export {
  getRotationFor,
  getRotationsFor,
  getRotationsFrom,
  listRotationsByCurrentMember,
  removeRotation,
  removeRotationFrom,
  upsertRotation,
  upsertRotationFrom,
  type Rotation,
  type RotationInput,
  type RotationOptions,
} from "./rotations.service";
