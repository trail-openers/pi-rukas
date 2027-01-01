/** Mutable lexical shell state carried by the git invocation scanner. */

import {
  type ShellEnvState,
  cloneShellEnv,
  emptyShellEnv,
  invalidateShellEnv,
} from "./git-shell-env.ts";
import type { Word } from "./write-fence-bash-lex.ts";

export interface ScanState {
  cwd: Word[];
  base: Word[];
  pipelineBase: Word[];
  pipeline: boolean;
  cdSinceSeparator: boolean;
  env: ShellEnvState;
  baseEnv: ShellEnvState;
  pipelineBaseEnv: ShellEnvState;
  envChanged: boolean;
}

export const UNKNOWN_CWD: Word = { text: "", dyn: true };
export const copy = (words: Word[]): Word[] => [...words];

export function state(cwd: Word[], env: ShellEnvState = emptyShellEnv()): ScanState {
  const copied = cloneShellEnv(env);
  return {
    cwd: copy(cwd),
    base: copy(cwd),
    pipelineBase: copy(cwd),
    pipeline: false,
    cdSinceSeparator: false,
    env: copied,
    baseEnv: cloneShellEnv(copied),
    pipelineBaseEnv: cloneShellEnv(copied),
    envChanged: false,
  };
}

/** Apply one shell separator to the lexical cwd/environment state. */
export function advanceScanState(
  current: ScanState,
  separator: string,
  scopes: ScanState[],
): ScanState {
  if (separator === "(") {
    scopes.push(current);
    return state(current.cwd, current.env);
  }
  if (separator === ")") return scopes.pop() ?? state([UNKNOWN_CWD], current.env);
  if (separator === "|" || separator === "|&" || separator === "&") {
    if (!current.pipeline) {
      current.pipelineBase = copy(current.base);
      current.pipelineBaseEnv = cloneShellEnv(current.env);
    }
    current.pipeline = true;
    current.cwd = copy(current.pipelineBase);
    current.env = cloneShellEnv(current.pipelineBaseEnv);
    current.cdSinceSeparator = false;
    current.envChanged = false;
    return current;
  }
  if (separator === "||") {
    if (current.cdSinceSeparator) {
      current.cwd = [UNKNOWN_CWD];
      current.base = [UNKNOWN_CWD];
    } else {
      current.cwd = copy(current.base);
      current.base = copy(current.base);
    }
    if (current.envChanged) invalidateShellEnv(current.env);
    else current.env = cloneShellEnv(current.baseEnv);
    current.pipelineBase = copy(current.base);
    current.pipelineBaseEnv = cloneShellEnv(current.env);
    current.pipeline = false;
    current.cdSinceSeparator = false;
    current.envChanged = false;
    return current;
  }
  if (current.pipeline) {
    current.cwd = copy(current.pipelineBase);
    current.env = cloneShellEnv(current.pipelineBaseEnv);
  }
  current.base = copy(current.cwd);
  current.baseEnv = cloneShellEnv(current.env);
  current.pipelineBase = copy(current.cwd);
  current.pipelineBaseEnv = cloneShellEnv(current.env);
  current.pipeline = false;
  current.cdSinceSeparator = false;
  current.envChanged = false;
  return current;
}
