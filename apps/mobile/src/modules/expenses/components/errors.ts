// Texto de un error de la API para Gastos: el del módulo (`expenses.errors.<CODE>`), el común
// (`errors.<CODE>`), «sin conexión» o uno genérico.
type Translate = ((key: string) => string) & { has: (key: string) => boolean };

/** Código y estado de un error de la API (oRPC), o lo que haya. */
export function errorInfo(error: unknown): { code: string | null; status: number } {
  const record = typeof error === "object" && error !== null ? (error as Record<string, unknown>) : {};
  return { code: typeof record["code"] === "string" ? record["code"] : null, status: typeof record["status"] === "number" ? record["status"] : 0 };
}

export function errorMessage(t: Translate, error: unknown): string {
  const { code, status } = errorInfo(error);
  if (code && t.has(`expenses.errors.${code}`)) return t(`expenses.errors.${code}`);
  if (code && t.has(`errors.${code}`)) return t(`errors.${code}`);
  if (status === 0) return t("core.server.unreachable");
  return t("expenses.app.saveError");
}
