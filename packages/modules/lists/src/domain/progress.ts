/**
 * Progreso de una lista: cuántos elementos tiene y cuántos están marcados. El servidor
 * los cuenta en SQL (`lists.repo.ts`); esta regla es la misma para quien los calcule sobre
 * elementos ya cargados (la réplica local de la aplicación, v1).
 */
export function listProgress(items: ReadonlyArray<{ isChecked: boolean }>): {
  itemCount: number;
  checkedCount: number;
  isComplete: boolean;
} {
  const checkedCount = items.filter((item) => item.isChecked).length;
  return {
    itemCount: items.length,
    checkedCount,
    isComplete: items.length > 0 && checkedCount === items.length,
  };
}
