import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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

/** «He olvidado la contraseña» (`contract.core.passwordReset.request`): la respuesta no dice si la cuenta existe. */
export function useRequestPasswordReset() {
  const api = useCoreApi();
  return useMutation(api.passwordReset.request.mutationOptions({ gcTime: 0 }));
}

/** Pide un enlace que verifica mi correo (`contract.core.me.sendEmailVerification`). */
export function useSendEmailVerification() {
  const api = useCoreApi();
  return useMutation(api.me.sendEmailVerification.mutationOptions());
}

/** Pide cambiar mi correo (`contract.core.me.changeEmail`). La entrada lleva la contraseña: no se queda en la caché. */
export function useChangeEmail() {
  const api = useCoreApi();
  return useMutation(api.me.changeEmail.mutationOptions({ gcTime: 0, onSuccess: useRefreshSecurity() }));
}

/** Usa el enlace que verifica o cambia mi correo (`contract.core.me.confirmEmail`). */
export function useConfirmEmail() {
  const api = useCoreApi();
  const queryClient = useQueryClient();
  return useMutation(api.me.confirmEmail.mutationOptions({ gcTime: 0, onSuccess: () => queryClient.invalidateQueries({ queryKey: api.me.key() }) }));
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

/** Mis sesiones web abiertas (`contract.core.sessions.list`). Solo con sesión web. */
export function useSessions() {
  const api = useCoreApi();
  return useQuery(api.sessions.list.queryOptions({ input: {}, staleTime: 0 }));
}

/** Tras cerrar sesiones cambian la lista y el historial de seguridad. */
function useRefreshSessions() {
  const api = useCoreApi();
  const queryClient = useQueryClient();
  return () => Promise.all([queryClient.invalidateQueries({ queryKey: api.sessions.key() }), queryClient.invalidateQueries({ queryKey: api.me.securityEvents.key() })]);
}

/** Cierra otra de mis sesiones (`sessions.remove`). La que se está usando se cierra al salir. */
export function useRemoveSession() {
  const api = useCoreApi();
  return useMutation(api.sessions.remove.mutationOptions({ onSuccess: useRefreshSessions() }));
}

/** Cierra todas mis sesiones menos esta (`sessions.removeOthers`). */
export function useRemoveOtherSessions() {
  const api = useCoreApi();
  return useMutation(api.sessions.removeOthers.mutationOptions({ onSuccess: useRefreshSessions() }));
}

/** Historial de seguridad de mi cuenta, lo más reciente primero (`me.securityEvents`). */
export function useSecurityEvents() {
  const api = useCoreApi();
  return useInfiniteQuery(
    api.me.securityEvents.infiniteOptions({
      input: (cursor: string | undefined) => (cursor ? { cursor } : {}),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      staleTime: 0,
    }),
  );
}

/** Qué pasaría al borrar mi cuenta y qué lo impide (`me.removalCheck`). */
export function useAccountRemovalCheck() {
  const api = useCoreApi();
  return useQuery(api.me.removalCheck.queryOptions({ input: {}, staleTime: 0, gcTime: 0 }));
}

/** Borra mi cuenta (`me.remove`). La entrada lleva la contraseña: no se queda en la caché de mutaciones. */
export function useRemoveAccount() {
  const api = useCoreApi();
  return useMutation(api.me.remove.mutationOptions({ gcTime: 0 }));
}
