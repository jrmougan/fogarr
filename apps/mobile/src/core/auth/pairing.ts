// Emparejamiento desde la aplicación (RF-NUC-153 flujo A y RF-NUC-154 flujo B). Puro: la
// red, la aleatoriedad, el reloj y el guardado de credenciales entran por parámetro.
//
// Reglas de seguridad que se cumplen aquí:
// - `state` y verificador salen de un generador criptográfico; el verificador vive solo en
//   memoria y solo se envía al canjear, al servidor que el usuario escribió.
// - El `state` se compara en tiempo constante y caduca (`PAIR_FLOW_TTL_MS`).
// - Una vuelta `fogarr://pair` sin un emparejamiento en curso, con otro `state` o caducada se
//   IGNORA (no se canjea nada ni se enseña ningún error que el enlace pueda provocar).
// - Cada flujo se consume una sola vez: si la vuelta llega por dos caminos (la sesión del
//   navegador y el enlace del sistema), los dos reciben el MISMO resultado.
import type { DeviceCredentials, DeviceInfo } from "@fogarr/core/contract";
import { buildPairPageUrl, parsePairLink } from "./pair-link";
import { constantTimeEqual, createPairState, createPkcePair, type RandomBytes, type Sha256 } from "./pkce";

/**
 * Vida de un emparejamiento en curso: el usuario tiene que iniciar sesión en la web y
 * aprobar. El código que emite la web caduca a los 5 minutos de aprobar; esto acota además
 * cuánto tiempo puede volver un enlace con este `state`.
 */
export const PAIR_FLOW_TTL_MS = 10 * 60_000;

/** Lo que devuelve `devices.token` más el servidor en el que se ha canjeado. */
export interface PairedResult {
  serverUrl: string;
  credentials: DeviceCredentials;
}

export type PairFailure =
  /** Código desconocido, usado, caducado o con el verificador equivocado (403 `PAIRING_CODE_INVALID`). */
  | "code-invalid"
  /** `FOGARR_DEVICE_PAIRING=off` (403 `FEATURE_DISABLED`). */
  | "disabled"
  /** Demasiados intentos (429). */
  | "rate-limited"
  /** Sin respuesta del servidor. */
  | "unreachable"
  /** La aplicación es demasiado antigua para el servidor (426). */
  | "client-too-old"
  | "unknown";

export type PairOutcome = { ok: true; result: PairedResult } | { ok: false; reason: PairFailure };

/** Canjea un código y GUARDA las credenciales; lo aporta la capa de conexión. */
export type RedeemCode = (input: {
  serverUrl: string;
  code: string;
  codeVerifier?: string;
  device: DeviceInfo;
}) => Promise<PairedResult>;

export interface PairingDeps {
  random: RandomBytes;
  sha256: Sha256;
  redeem: RedeemCode;
  now?: () => number;
}

/** Clasifica el error de un canje sin mirar (ni registrar) nada secreto. */
export function pairFailureOf(error: unknown): PairFailure {
  if (typeof error !== "object" || error === null) return "unknown";
  const status = "status" in error ? Number(error.status) : 0;
  const code = "code" in error ? String(error.code) : "";
  if (code === "PAIRING_CODE_INVALID") return "code-invalid";
  if (code === "FEATURE_DISABLED") return "disabled";
  if (status === 429 || code === "RATE_LIMITED") return "rate-limited";
  if (status === 426 || code === "CLIENT_TOO_OLD") return "client-too-old";
  if (status === 0 || status >= 500) return "unreachable";
  return "unknown";
}

interface PendingFlow {
  serverUrl: string;
  state: string;
  verifier: string;
  device: DeviceInfo;
  startedAt: number;
}

export interface PairingFlow {
  /**
   * Empieza el flujo A: genera verificador y `state` y devuelve la dirección de `/pair`
   * que se abre en el navegador del sistema. Un flujo anterior sin terminar se descarta.
   */
  start(serverUrl: string, device: DeviceInfo & { name: string; platform: NonNullable<DeviceInfo["platform"]> }): Promise<{ pairUrl: string }>;
  /**
   * Vuelta del flujo A. `null` = se ignora (no hay flujo en curso, otro `state`, caducado o
   * no es una vuelta válida). Si el flujo ya se consumió, devuelve el mismo resultado.
   */
  handleReturn(link: string): Promise<PairOutcome> | null;
  /** ¿Hay un flujo A esperando la vuelta? */
  isPending(): boolean;
  /** El usuario abandona: la vuelta que llegue después se ignora. */
  cancel(): void;
  /** Flujo B: canjea el código del QR (o tecleado) en el servidor ya confirmado por el usuario. */
  redeemCode(serverUrl: string, code: string, device: DeviceInfo & { name: string; platform: NonNullable<DeviceInfo["platform"]> }): Promise<PairOutcome>;
}

export function createPairingFlow(deps: PairingDeps): PairingFlow {
  const now = deps.now ?? (() => Date.now());
  let pending: PendingFlow | null = null;
  /** Último flujo consumido: su `state` y la promesa del canje, para la vuelta duplicada. */
  let consumed: { state: string; outcome: Promise<PairOutcome> } | null = null;

  async function redeem(input: Parameters<RedeemCode>[0]): Promise<PairOutcome> {
    try {
      return { ok: true, result: await deps.redeem(input) };
    } catch (error) {
      return { ok: false, reason: pairFailureOf(error) };
    }
  }

  return {
    async start(serverUrl, device) {
      const { verifier, challenge } = await createPkcePair(deps.random, deps.sha256);
      const state = createPairState(deps.random);
      pending = { serverUrl, state, verifier, device, startedAt: now() };
      consumed = null;
      return { pairUrl: buildPairPageUrl(serverUrl, { challenge, state, deviceName: device.name, platform: device.platform }) };
    },

    handleReturn(link) {
      const parsed = parsePairLink(link);
      if (!parsed || parsed.kind !== "return") return null;
      if (consumed && constantTimeEqual(consumed.state, parsed.state)) return consumed.outcome;
      const flow = pending;
      if (!flow) return null;
      if (now() - flow.startedAt > PAIR_FLOW_TTL_MS) {
        pending = null;
        return null;
      }
      if (!constantTimeEqual(flow.state, parsed.state)) return null;
      // Consumido ANTES de canjear: ninguna otra vuelta puede reutilizar este flujo.
      pending = null;
      const outcome = redeem({ serverUrl: flow.serverUrl, code: parsed.code, codeVerifier: flow.verifier, device: flow.device });
      consumed = { state: flow.state, outcome };
      return outcome;
    },

    isPending() {
      return pending !== null && now() - pending.startedAt <= PAIR_FLOW_TTL_MS;
    },

    cancel() {
      pending = null;
    },

    redeemCode(serverUrl, code, device) {
      return redeem({ serverUrl, code, device });
    },
  };
}
