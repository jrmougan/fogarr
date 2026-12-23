// API pública de `@/core/text-search`: comparar textos sin tildes ni mayúsculas. Va aparte de
// `@/core/search`, que consulta a contactos y documentos, para que sus listas comparen igual.
export { matchesSearch, startsWithRank, textMatches, toSearchQuery, type SearchColumns } from "./match";
