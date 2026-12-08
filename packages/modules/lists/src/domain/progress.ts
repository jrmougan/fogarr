/**
 * Progreso de una lista: cuántos elementos tiene y cuántos están marcados. Lo usan el
 * servidor (resumen) y los clientes (réplica local sin conexión) con el mismo código.
 *
 * TODO(lists): portar de killbill la lógica pura de listas y pasillos (`list-*.ts`,
 * `aisles.ts`) con sus tests.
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
