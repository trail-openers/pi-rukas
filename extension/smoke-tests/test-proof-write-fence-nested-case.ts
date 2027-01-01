#!/usr/bin/env bun
import assert from "node:assert/strict";
import { bashWriteTargets } from "../src/write-fence-bash.ts";

const command = "echo $(case x in x) case y in y) rm /tmp/pi-rukas-proof-target;; esac;; esac)";
const targets = bashWriteTargets(command, process.cwd());
assert(
  targets.some((target) => target.path === "/tmp/pi-rukas-proof-target"),
  `the write fence lost a deletion inside a nested case substitution: ${JSON.stringify(targets)}`,
);
