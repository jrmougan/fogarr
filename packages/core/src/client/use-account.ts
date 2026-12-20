import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCoreApi } from "./use-api-slice";

/**
 * Cambia el nombre, el avatar o el idioma de mi cuenta (`contract.core.me.update`). Lo que
 * el servidor compone con mi nombre o en mi idioma cambia con ello: se da por caducado todo
 * lo leído del núcleo.
 */
export function useUpdateMe() {
  const api = useCoreApi();
  const queryClient = useQueryClient();
  return useMutation(api.me.update.mutationOptions({ onSuccess: () => queryClient.invalidateQueries({ queryKey: api.key() }) }));
}

/** Cambia mi contraseña (`contract.core.me.changePassword`): cierra el resto de mis sesiones. */
export function useChangePassword() {
  const api = useCoreApi();
  return useMutation(api.me.changePassword.mutationOptions());
}

/** Fija una contraseña nueva con un enlace de un solo uso (`contract.core.passwordReset.complete`). No abre sesión. */
export function useCompletePasswordReset() {
  const api = useCoreApi();
  return useMutation(api.passwordReset.complete.mutationOptions());
}

/** Qué protege mi cuenta (`contract.core.me.security`). Solo con sesión web. */
export function useAccountSecurity() {
  const api = useCoreApi();
  return useQuery(api.me.security.queryOptions({ input: {}, staleTime: 0 }));
}

/** Tras cambiar algo de la seguridad de la cuenta, se vuelve a leer su estado. */
function useRefreshSecurity() {
  const api = useCoreApi();
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: api.me.security.key() });
}

/** Genera el secreto del segundo factor (`twoFactor.start`). Quien lo usa lo enseña y no lo guarda. */
export function useStartTwoFactor() {
  const api = useCoreApi();
  return useMutation(api.twoFactor.start.mutationOptions());
}

/** Activa el segundo factor con un código (`twoFactor.confirm`). Los códigos de recuperación solo vienen aquí. */
export function useConfirmTwoFactor() {
  const api = useCoreApi();
  return useMutation(api.twoFactor.confirm.mutationOptions({ onSuccess: useRefreshSecurity() }));
}

/** Desactiva el segundo factor (`twoFactor.disable`). */
export function useDisableTwoFactor() {
  const api = useCoreApi();
  return useMutation(api.twoFactor.disable.mutationOptions({ onSuccess: useRefreshSecurity() }));
}

/** Sustituye los códigos de recuperación (`twoFactor.regenerateRecoveryCodes`). */
export function useRegenerateRecoveryCodes() {
  const api = useCoreApi();
  return useMutation(api.twoFactor.regenerateRecoveryCodes.mutationOptions({ onSuccess: useRefreshSecurity() }));
}

/** Desvincula mi cuenta del proveedor de SSO (`sso.unlink`). */
export function useUnlinkSso() {
  const api = useCoreApi();
  return useMutation(api.sso.unlink.mutationOptions({ onSuccess: useRefreshSecurity() }));
}
