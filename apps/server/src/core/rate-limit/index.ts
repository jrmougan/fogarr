// API pública de `@/core/rate-limit`: límite de peticiones persistente (`core_rate_limit`).
export {
  clientKey,
  consumeRateLimit,
  SETUP_RULE,
  SIGN_IN_RULE,
  slidingVerdict,
  type RateLimitRule,
  type RateLimitVerdict,
} from "./rate-limit";
