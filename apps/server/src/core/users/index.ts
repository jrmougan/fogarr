// API pública de `@/core/users`: cuenta del usuario (docs/spec/01-nucleo.md, apartado 5.1).
// TODO(core/users): `me.update`, `me.remove`, administración de usuarios.
export { insertOwnedHousehold, insertUserAccount, type NewOwnedHousehold, type NewUserAccount } from "./accounts";
export { getMe } from "./me.service";
export { register, type RegisterOptions } from "./registration.service";
