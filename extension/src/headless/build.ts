/** Compatibility exports for the shared build-identity module. */
export {
  GIT_ENV_SCRUB,
  INSTALL_ROOT,
  readBakedCommit,
  readBuildCommit,
  readBuildInfo,
  readBuildVersion,
  readCheckoutCommit,
} from "../build-info.ts";
export type { BuildInfo } from "../build-info.ts";
