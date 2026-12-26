/**
 * work-driver-gate-hang — the process row a killed gate's evidence carries
 * (#1427).
 */

/**
 * A `ps`-shaped process row. `etime` is `ps`' own elapsed-time column
 * (`[[HH:]MM:]SS`), which is what tells an operator a child has been sitting
 * there for 75 minutes rather than being a fresh spawn.
 */
export interface HangProcess {
  pid: number;
  ppid: number;
  /** The `ps` elapsed field verbatim, e.g. `01:14:47`. */
  etime: string;
  /** The command line. */
  args: string;
}
