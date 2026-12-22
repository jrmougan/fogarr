import { Link, useRouter } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import { useCloseFirstSteps, useFirstSteps } from "@fogarr/core/client";
import { FIRST_STEPS, type FirstStepId } from "@fogarr/core/contract";
import type { WidgetProps } from "@/core/household";
import { Button, Card, Icon } from "@/ui";
import { WidgetError, WidgetLoading } from "./widget-frame";

const linkClass = "inline-flex min-h-11 items-center self-start text-sm font-medium text-primary hover:underline";

function StepLink({ id, householdId, children }: { id: FirstStepId; householdId: string; children: ReactNode }) {
  return id === "invite" ? (
    <Link to="/h/$householdId/settings/invites" params={{ householdId }} className={linkClass}>
      {children}
    </Link>
  ) : (
    <Link to="/account/devices" className={linkClass}>
      {children}
    </Link>
  );
}

const isKnownStep = (step: { id: string; done: boolean }): step is { id: FirstStepId; done: boolean } => (FIRST_STEPS as readonly string[]).includes(step.id);

/**
 * Widget del núcleo «Primeros pasos» (RF-NUC-04, sin el paso de las notificaciones). El panel
 * solo lo monta mientras el miembro tiene la tarjeta abierta (`household.firstSteps`). Se cierra
 * para siempre con «No volver a mostrar» o sola, en silencio, cuando no queda nada por hacer.
 */
export function FirstStepsWidget({ householdId, title }: WidgetProps) {
  const t = useTranslations();
  const router = useRouter();
  const query = useFirstSteps(householdId);
  const { mutateAsync, isPending, isError } = useCloseFirstSteps();
  const autoClosed = useRef(false);

  // La vista del hogar sale del `beforeLoad` del enrutador: al invalidarlo desaparece el hueco.
  const close = useCallback(async () => {
    try {
      await mutateAsync({ householdId });
    } catch {
      return; // Si lo pidió la persona, el error se ve en la tarjeta (`isError`).
    }
    await router.invalidate();
  }, [mutateAsync, householdId, router]);

  const steps = query.data?.steps.filter(isKnownStep) ?? [];
  const open = query.data?.open === true;
  const finished = open && steps.every((step) => step.done);

  useEffect(() => {
    if (!finished || autoClosed.current) return;
    autoClosed.current = true;
    void close();
  }, [finished, close]);

  if (query.isPending) return <WidgetLoading title={title} />;
  if (!query.data) return <WidgetError title={title} onRetry={() => void query.refetch()} />;
  if (!open || finished) return null;

  return (
    <Card title={title}>
      <ul className="flex flex-col gap-3">
        {steps.map(({ id, done }) => (
          <li key={id} className="flex flex-col" data-step={id} data-done={done}>
            {done ? (
              <span className="flex min-h-11 items-center gap-2 text-sm text-muted">
                <Icon name="Check" />
                <span>{t(`core.firstSteps.${id}`)}</span>
                <span className="font-medium">· {t("core.firstSteps.done")}</span>
              </span>
            ) : (
              <>
                <StepLink id={id} householdId={householdId}>
                  {t(`core.firstSteps.${id}`)}
                </StepLink>
                <span className="text-sm text-muted">{t(`core.firstSteps.${id}Hint`)}</span>
              </>
            )}
          </li>
        ))}
      </ul>
      {isError ? (
        <p role="alert" className="text-sm text-danger">
          {t("core.firstSteps.dismissError")}
        </p>
      ) : null}
      <Button variant="secondary" className="self-start" disabled={isPending} onClick={() => void close()}>
        {t("core.firstSteps.dismiss")}
      </Button>
    </Card>
  );
}
