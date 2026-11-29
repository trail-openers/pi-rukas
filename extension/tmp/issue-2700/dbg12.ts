import { HYGIENE_ESCAPE_HATCH } from "../../src/public-hygiene-refusals.ts";

const verb = ["pu", "sh"].join("");
const pushVerb = "push";
const pushVerbEmpty = "";
const dryRun = ["-", "dry-run"].join("");

function pushRemedy(v: string): string {
  const vv = v === "" ? "" : ` ${v}`;
  return `Check the source with \`git${vv} ${dryRun}\` and \`git log -1 <source>\`, then correct the refspec or run the command from the repository the push publishes from. If this push is genuinely fine, an operator can set ${HYGIENE_ESCAPE_HATCH}=0.`;
}

const withVerb = pushRemedy(pushVerb);
const withoutVerb = pushRemedy(pushVerbEmpty);

console.log("with verb:");
console.log(JSON.stringify(withVerb));
console.log("has hygh  :", withVerb.includes(HYGIENE_ESCAPE_HATCH));
console.log("has dryrun:", withVerb.includes(dryRun), "verb:", withVerb.includes(`git ${verb} ${dryRun}`));
console.log("no-verb sentence:");
console.log(JSON.stringify(withoutVerb));
console.log("has hygh  :", withoutVerb.includes(HYGIENE_ESCAPE_HATCH));
