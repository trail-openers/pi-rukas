import assert from "node:assert/strict";
import { formatSingleReport } from "../src/async-jobs-report.ts";
import { clearJobsForTesting, startJob } from "../src/async-jobs.ts";

clearJobsForTesting();
const handle = startJob({ sendUserMessage: () => undefined } as never, {
	label: "developer",
	role: "developer",
	ownerKind: "driver",
	requiredOutputs: ["Gate table"],
	work: async () => ({
		role: "developer",
		ok: false,
		text: "Task complete\n## Gate table\npassed",
		toolUses: [],
		ms: 1,
		exitCode: 1,
	}),
});
const result = await handle.completion;
const report = formatSingleReport("job", "developer", result);
assert.match(
	report,
	/FAILED \(exit 1\)/,
	"a non-zero child exit must remain a process failure",
);
clearJobsForTesting();
