import { useFormatter, useTranslations } from "use-intl";
import { useActivity } from "@fogarr/core/client";
import { Card } from "@/ui";

/**
 * Actividad de un gasto o de un pago (RF-GAS-06, RF-GAS-43): quién lo creó, lo cambió o lo
 * resolvió, de lo más reciente a lo más antiguo. El resumen llega ya traducido. Si no se
 * puede leer (sin permiso, sin red) no se pinta nada: es información de apoyo.
 */
export function EntityActivity({ householdId, entityType, entityId }: { householdId: string; entityType: "expense" | "settlement"; entityId: string }) {
  const t = useTranslations();
  const format = useFormatter();
  const activity = useActivity(householdId, { ref: { moduleId: "expenses", entityType, entityId }, limit: 20 });
  const items = activity.data?.items ?? [];
  if (items.length === 0) return null;
  return (
    <Card title={t("expenses.detail.activity")}>
      <ul className="flex flex-col gap-3" data-testid="entity-activity">
        {items.map((item) => (
          <li key={item.id} className="flex flex-col gap-0.5" data-event={item.event}>
            <p className="text-sm">{item.summary}</p>
            <p className="text-xs text-muted">
              {item.actor ? `${item.actor.displayName} · ` : null}
              <time dateTime={item.createdAt}>{format.dateTime(new Date(item.createdAt), { dateStyle: "medium", timeStyle: "short" })}</time>
            </p>
          </li>
        ))}
      </ul>
    </Card>
  );
}
