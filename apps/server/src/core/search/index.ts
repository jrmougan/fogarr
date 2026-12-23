// API pública de `@/core/search`: búsqueda en el hogar (docs/spec/01-nucleo.md, RF-NUC-120 a
// RF-NUC-122). Un módulo compara textos SOLO con `matchesSearch`.
export { configureSearch, searchConfig, type SearchConfig, type SearchProviderEntry } from "./config";
export { matchesSearch, startsWithRank, textMatches, toSearchQuery, type SearchColumns } from "@/core/text-search";
export { searchHousehold, type SearchOptions } from "./search.service";
