import assert from "node:assert/strict";
import {
  gitCalls,
  gitConfigWriteCall,
} from "../src/git-config-write-classify.ts";
import { lex } from "../src/write-fence-bash-lex.ts";

const command = "bash <<'EOF'\ngit config user.name j\nEOF";
const writes = gitCalls(command).filter(
  (call) => !call.unlexable && gitConfigWriteCall(call.args).verdict === "write",
);
assert.equal(
  writes.length,
  1,
  "a quoted heredoc consumed by bash still executes its git config write",
);

const writeCount = (text: string): number =>
  gitCalls(text).filter(
    (call) => !call.unlexable && gitConfigWriteCall(call.args).verdict === "write",
  ).length;

assert.equal(writeCount("cat > f <<'EOF'\ngit config user.name j\nEOF"), 0);
assert.equal(writeCount("cat > f <<EOF\ngit config user.name j\nEOF"), 1);
assert.equal(writeCount("(bash) <<'EOF'\ngit config user.name j\nEOF"), 1);
assert.equal(
  writeCount("xargs -I{} bash -c '{}' <<'EOF'\ngit config user.name j\nEOF"),
  1,
);
assert.equal(writeCount("bash -s <<'EOF'\ngit config user.name j\nEOF"), 1);
assert.equal(writeCount("sudo bash <<'EOF'\ngit config user.name j\nEOF"), 1);
assert.equal(writeCount("$SHELL <<'EOF'\ngit config user.name j\nEOF"), 1);
assert.equal(writeCount("bash $SCRIPT <<'EOF'\ngit config user.name j\nEOF"), 1);
assert.equal(writeCount("bash -O extglob <<'EOF'\ngit config user.name j\nEOF"), 1);
assert.equal(writeCount("bash script.sh <<'EOF'\ngit config user.name j\nEOF"), 0);
assert.equal(writeCount("bash -c 'true' <<'EOF'\ngit config user.name j\nEOF"), 0);
assert.equal(
  writeCount(
    "cat <<'A'\ngit config user.name a\nA\nbash <<'B'\ngit config user.name b\nB",
  ),
  1,
);

const data = lex("cat > f <<'EOF'\nodd ` tick\nEOF");
assert.equal(data?.bodies.length, 1);
assert.equal(data?.commandBodies.length, 0);
const script = lex("bash <<'EOF'\ngit config user.name j\nEOF");
assert.equal(script?.bodies.length, 1);
assert.equal(script?.commandBodies.length, 1);
