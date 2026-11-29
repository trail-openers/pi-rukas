// Does the assertion's expected substring exist ANYWHERE in the shipped text?
const verb = ["pu", "sh"].join("");
const dryRun = ["-", "dry-run"].join("");
const refusal = [
  "Refused: this push could not be checked, and an unchecked push is not a clean one.",
  "The push could not be published: git rev-parse --verify no-such-branch-anywhere, run in " +
    "/tmp/x/wt-15, git says the ref is absent (git exited 128 saying fatal: Needed a single revision).",
  `Check the source with \`git${verb === "" ? "" : ` ${verb}`} ${dryRun}\` and \`git log -1 <source>\`, then correct the refspec or run the command from the repository the push publishes from. If this push is genuinely fine, an operator can set PI_ENSEMBLE_PUBLIC_HYGIENE=0.`,
].join("\n");

const flat = refusal.replace(/\s+/g, " ");
console.log("A1 literal in reason:", refusal.includes("a push source could not be resolved to a commit"));
console.log("A1 literal in FLAT  :", flat.includes("a push source could not be resolved to a commit"));
console.log("A1 'Refused' doubled:", refusal.includes("The push Refused"));
console.log("A1 body-file tail   :", refusal.includes("--body-file"));
console.log("A1 escape hatch     :", refusal.includes("PI_ENSEMBLE_PUBLIC_HYGIENE=0"));

// A2: the assertion matches argv[3] against the UNPEELED ref.
const argv = ["rev-parse", "--verify", "feat/two words^{commit}"];
console.log("A2 argv[3]            :", JSON.stringify(argv[3]));
console.log("A2 argv.length        :", argv.length, "(index 3 is out of bounds)");
console.log("A2 argv[2] is the ref :", argv[2] === "feat/two words^{commit}");
