// Texto de un error de la API para Listas: el del módulo (`lists.errors.<CODE>`), el común
// (`errors.<CODE>`), «sin conexión» o uno genérico.
type Translate = ((key: string) => string) & { has: (key: string) => boolean };

export function errorMessage(t: Translate, error: unknown): string {
  const record = typeof error === "object" && error !== null ? (error as Record<string, unknown>) : {};
  const code = typeof record["code"] === "string" ? record["code"] : null;
  const status = typeof record["status"] === "number" ? record["status"] : 0;
  if (code && t.has(`lists.errors.${code}`)) return t(`lists.errors.${code}`);
  if (code && t.has(`errors.${code}`)) return t(`errors.${code}`);
  if (status === 0) return t("core.server.unreachable");
  return t("lists.app.saveError");
}
