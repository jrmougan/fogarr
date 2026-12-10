import type { PairFailure } from "@/core/auth";

/** Texto de cada fallo del emparejamiento: los mismos códigos de error que traduce la web. */
export function pairFailureKey(failure: PairFailure): string {
  switch (failure) {
    case "code-invalid":
      return "errors.PAIRING_CODE_INVALID";
    case "disabled":
      return "core.devices.disabled";
    case "rate-limited":
      return "errors.RATE_LIMITED";
    case "unreachable":
      return "core.server.unreachable";
    case "client-too-old":
      return "errors.CLIENT_TOO_OLD";
    default:
      return "errors.unknown";
  }
}
