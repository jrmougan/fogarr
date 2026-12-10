import { useTranslations } from "use-intl";
import { Button, Sheet, Text } from "@/ui";

export interface SheetAction {
  key: string;
  label: string;
  danger?: boolean;
  /** Motivo por el que no se puede (p. ej. «Necesita conexión», RF-LIS-18 CA5): se ve desactivada. */
  disabledReason?: string | null;
  run: () => void;
}

/** Menú de acciones de una lista en una hoja inferior. */
export function ActionsSheet({ visible, title, actions, onClose }: { visible: boolean; title: string; actions: readonly SheetAction[]; onClose: () => void }) {
  const t = useTranslations();
  return (
    <Sheet visible={visible} title={title} closeLabel={t("lists.app.close")} onClose={onClose} testID="list-actions">
      {actions.map((action) => (
        <Button
          key={action.key}
          label={action.disabledReason ? `${action.label} · ${action.disabledReason}` : action.label}
          variant={action.danger ? "danger" : "secondary"}
          disabled={Boolean(action.disabledReason)}
          onPress={() => {
            onClose();
            action.run();
          }}
          testID={`list-action-${action.key}`}
        />
      ))}
      {actions.length === 0 ? <Text variant="muted">—</Text> : null}
    </Sheet>
  );
}
