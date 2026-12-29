import { isUnresolvedIssue } from "@fogarr/module-maintenance/domain/issues";
import type { MaintenanceIssueStatus, UpdateIssueInput } from "@fogarr/module-maintenance/domain/types";
import { assertContact } from "@/core/contacts";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { invalid } from "./errors";
import { changeIssueStatus, getIssue, updateIssue } from "./issues.service";

// Seguir una incidencia de una vez (RF-MAN-34 y RF-MAN-52): lo que la web hace con dos rutas,
// `issues.update` e `issues.setStatus`, en UNA transacción. Las reglas son las de sus servicios.

export interface FollowIssueInput extends Pick<UpdateIssueInput, "description" | "severity" | "assignedToMemberId" | "contactId" | "appointmentAt"> {
  issueId: string;
  status?: Exclude<MaintenanceIssueStatus, "RESOLVED"> | undefined;
  waitingFor?: string | undefined;
}

export async function followIssue(ctx: HouseholdContext, { status, waitingFor, ...fields }: FollowIssueInput, t: Translate) {
  requirePermission(ctx, "maintenance.issue.updateOwn");
  if (waitingFor !== undefined && status !== "WAITING") throw invalid("waitingFor", "Solo se dice a qué se espera al pasarla a WAITING");
  const at = { householdId: ctx.householdId, issueId: fields.issueId };
  const hasFields = Object.entries(fields).some(([key, value]) => key !== "issueId" && value !== undefined);
  return ctx.db.transaction(async (tx) => {
    const inTx = { ...ctx, db: tx };
    const seen = await getIssue(inTx, at, t);
    // Pedir el estado que ya tiene (un reintento) no es un cambio, salvo que se espere a otra cosa.
    const moves = status !== undefined && (status !== seen.status || (waitingFor !== undefined && waitingFor !== seen.waitingFor));
    const move = () => changeIssueStatus(inTx, { ...at, status: status as Exclude<MaintenanceIssueStatus, "RESOLVED">, waitingFor }, t);
    const edit = () => updateIssue(inTx, { ...fields, ...at }, t);

    // Al reabrirla, primero el estado: de una cerrada no se avisa a quien pasa a encargarse. El
    // contacto se sujeta antes que la incidencia (orden de bloqueo, `issue-records.ts`).
    if (moves && !isUnresolvedIssue(seen.status)) {
      requirePermission(ctx, "maintenance.issue.update");
      if (hasFields && fields.contactId) await assertContact(inTx, fields.contactId);
      const reopened = await move();
      return hasFields ? edit() : reopened;
    }
    // En lo demás, el estado al final: quien descarta la suya ya no podría editarla.
    const edited = hasFields || !moves ? await edit() : null;
    return moves ? move() : edited;
  });
}
