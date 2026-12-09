// API pública de `@/core/rate-limit`: límite de peticiones persistente (`core_rate_limit`).
export {
  ATTACHMENT_GUEST_UPLOAD_RULE,
  ATTACHMENT_UPLOAD_RULE,
  clientKey,
  consumeRateLimit,
  INVITE_CLAIM_RULE,
  INVITE_PREVIEW_RULE,
  PASSWORD_CHANGE_RULE,
  PASSWORD_RESET_RULE,
  REGISTER_RULE,
  SETUP_RULE,
  SIGN_IN_RULE,
  slidingVerdict,
  type RateLimitRule,
  type RateLimitVerdict,
} from "./rate-limit";
