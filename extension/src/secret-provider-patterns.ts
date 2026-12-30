/**
 * Additional secret shapes, ported by hand from secretlint's MIT-licensed rule
 * sources. This module is dependency-free like secret-patterns.ts: the rules are
 * source references, not a runtime secretlint dependency or a data file.
 *
 * Keep these expressions non-global. SECRET_PATTERNS is also used by
 * looksLikeSecret with RegExp.test, where a global expression would retain
 * lastIndex between calls. redactSecrets adds the global flag to its own copy.
 */

/** Provider rules from secretlint's preset-recommend, plus Telegram and JWT. */
export const PROVIDER_SECRET_PATTERNS: readonly RegExp[] = [
  // secretlint aws: the secret access key is recognized by its key/context name.
  /["']?(?:AWS|aws|Aws)?_?(?:SECRET|secret|Secret)_?(?:ACCESS|access|Access)_?(?:KEY|key|Key)["']?\s*(?::|=>|=)\s*["']?[A-Za-z0-9/+=]{40}(?=$|[^A-Za-z0-9/+=])/i,
  // secretlint stripe: live/test secret and restricted keys. The left word
  // boundary rejects a prefix glued to a word, while still matching at the
  // start of a clipped scan window. Lengths and right guards are part of each
  // provider's format, not merely minimum leak detectors.
  /\b(?:sk_live|sk_test|rk_live|rk_test)_[A-Za-z0-9]{24,99}(?![A-Za-z0-9])/,
  // Telegram bot ID, colon-A, and the documented body alphabet. The alternate
  // boundary retains the `/bot` form used by bot-oriented logs.
  /(?:\b|(?<=\/bot))[0-9]{5,16}:A[A-Za-z0-9_-]{34}(?![A-Za-z0-9_-])/,
  // secretlint sendgrid.
  /\bSG\.\w{1,128}\.\w{1,128}[-_]?\w{1,128}(?!\w)/,
  // secretlint shopify.
  /\b(?:shppa|shpca|shpat|shpss)_[A-Za-z0-9]{32,64}(?![A-Za-z0-9])/,
  // secretlint grafana: cloud API and service-account tokens.
  /\bglc_[A-Za-z0-9+/]{32,400}={0,2}(?![A-Za-z0-9+/=])/,
  /\bglsa_[A-Za-z0-9]{32}_[A-Fa-f0-9]{8}(?![A-Fa-f0-9])/,
  // secretlint groq.
  /\bgsk_[A-Za-z0-9]{52}(?![A-Za-z0-9])/,
  // secretlint huggingface.
  /\bhf_[A-Za-z]{34}(?![A-Za-z])/,
  // secretlint linear: API and OAuth access tokens.
  /\blin_(?:api|oauth)_[A-Za-z0-9_]{32,128}(?![A-Za-z0-9_])/,
  // secretlint notion: the current prefixed integration-token format.
  /\bntn_[0-9]{11}[A-Za-z0-9]{35}(?![A-Za-z0-9])/,
  // secretlint 1password: service-account tokens.
  /\bops_ey[A-Za-z0-9+/=]{100,1280}fQ={0,2}(?![A-Za-z0-9+/=])/,
  // secretlint hashicorp-vault: service, batch, and recovery tokens.
  /\b(?:hvs\.[A-Za-z0-9_-]{90,120}|hvb\.[A-Za-z0-9_-]{138,300}|hvr\.[A-Za-z0-9_-]{90,120})(?![A-Za-z0-9_-])/,
  // secretlint vercel: personal, integration, app, refresh, and gateway keys.
  /\b(?:vcp|vci|vca|vcr|vck)_[A-Za-z0-9]{20,60}(?![A-Za-z0-9])/,
  // secretlint databricks: personal and OAuth tokens.
  /\b(?:dapi[A-Fa-f0-9]{32}(?:-[0-9])?|dose[a-f0-9]{32})(?![A-Fa-f0-9])/i,
  // secretlint docker: personal, organization, and registry keys.
  /\b(?:dckr_pat_[A-Za-z0-9_-]{27}|dckr_oat_[A-Za-z0-9_-]{27,32}|SWMKEY-1-[A-Za-z0-9+/]{43})(?![A-Za-z0-9_+/=-])/,
  // secretlint figma.
  /\bfigd_[A-Za-z0-9_-]{40,200}(?![A-Za-z0-9_-])/,
  // secretlint cloudflare: prefixed API tokens and origin CA keys.
  /\b(?:(?:cfk|cfut|cfat)_[A-Za-z0-9]{40}[0-9a-f]{8}|v1\.0-[a-f0-9]{24}-[a-f0-9]{146})(?![A-Za-z0-9_-])/i,
  // secretlint tailscale: all documented key subtypes share this shape.
  /\btskey-[a-z]{2,20}-[0-9A-Za-z_]{8,40}-[0-9A-Za-z_]{16,60}(?![0-9A-Za-z_])/i,
  // JWT (requested in addition to secretlint's preset): base64url segments
  // may be short. The signature may be empty for an alg=none token.
  /eyJ[A-Za-z0-9_-]+={0,2}\.[A-Za-z0-9_-]+={0,2}\.[A-Za-z0-9_-]*={0,2}(?=$|[^A-Za-z0-9_=-])/,
];

/**
 * The short/error-token shapes formerly kept in probe-cause.ts. They live here
 * as well as in SECRET_PATTERNS so every caller has one source of patterns.
 * These are intentionally case-insensitive: executor errors quote arbitrary
 * casing, and the shared redactor must not publish that casing's credential.
 */
export const PROBE_SECRET_PATTERNS: readonly RegExp[] = [
  /(?:gh[pousr]_|gho_|ghu_|ghs_|ghr_|github_pat_|glpat-)[A-Za-z0-9_./+=-]{4,}/i,
  /\b(?!pat_)token\b\s*[:=]\s*["']?[A-Za-z0-9._\-/+:]{4,}/i,
  /\bx-access-token:\s*\S+/i,
  /\bBearer\s+\S+/i,
];
