#!/usr/bin/env bun
/** Regression rows for thread read-back identity and exact-match precedence. */

import { readBackStoredText } from "../src/forge-body-transport.ts";
import { createForge } from "../src/forge.ts";
import { ghDetection } from "./forge-fixtures.ts";
import { POINTER, refusalOf, rig } from "./lib/forge-body-transport-rig.ts";

let exit = 0;
function assert(cond: unknown, msg: string): void {
	if (cond) console.log(`✓ ${msg}`);
	else {
		console.error(`✗ ${msg}`);
		exit = 1;
	}
}

{
	const back = await readBackStoredText("issue comment", "posted body", () => [
		"posted body",
		"@acme/team",
	]);
	assert(
		back.ok === true,
		`an exact earlier row confirms despite a newer mention (${JSON.stringify(back)})`,
	);
}

{
	const body = "posted body";
	const ownUrl = "https://github.com/acme/widget/issues/7#issuecomment-1";
	const foreignUrl = "https://github.com/acme/widget/issues/7#issuecomment-2";
	const run = async (ownBody: string, foreignBody: string) => {
		const { fn } = rig({
			write: () => ownUrl,
			read: () =>
				JSON.stringify({
					comments: [
						{ id: "IC_own", body: ownBody, url: ownUrl },
						{ id: "IC_foreign", body: foreignBody, url: foreignUrl },
					],
				}),
		});
		const forge = createForge(ghDetection("acme", "widget"), { execFn: fn });
		return refusalOf(() => forge.issueComment(7, body));
	};
	const good = await run(body, "a stranger posted after us");
	const bad = await run(POINTER, body);
	assert(
		good === undefined,
		`a GitHub own-row exact match confirms (${String(good)})`,
	);
	assert(
		bad !== undefined && /path reference/.test(bad),
		`a foreign exact match cannot hide the GitHub own row's path (${String(bad)})`,
	);
}

{
	const exact = await readBackStoredText(
		"issue comment",
		"posted body",
		() => [{ id: "IC_own", body: "posted body" }],
		"github",
		"missing",
	);
	const path = await readBackStoredText(
		"issue comment",
		"the body that was sent",
		() => [{ id: "IC_own", body: POINTER }],
		"github",
		"missing",
	);
	assert(
		exact.ok === true,
		`an exact row confirms when the supplied identity is absent (${JSON.stringify(exact)})`,
	);
	assert(
		path.ok === false && /path reference/.test(path.reason ?? ""),
		`a single stored path still fails when the supplied identity is absent (${JSON.stringify(path)})`,
	);
}

{
	const body = "posted body";
	const ownUrl = "https://github.com/acme/widget/pull/17#issuecomment-1";
	const { fn } = rig({
		write: () => ownUrl,
		read: () =>
			JSON.stringify({
				comments: [
					{ id: "IC_own", body, url: ownUrl },
					{
						id: "IC_foreign",
						body: "@acme/team",
						url: "https://github.com/acme/widget/pull/17#issuecomment-2",
					},
				],
			}),
	});
	const forge = createForge(ghDetection("acme", "widget"), { execFn: fn });
	const err = await refusalOf(() => forge.prComment(17, body));
	assert(
		err === undefined,
		`PR comments use the same GitHub row identity (${String(err)})`,
	);
}

process.exit(exit);
