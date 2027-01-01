#!/usr/bin/env bun
/**
 * Resolver-level coverage for the Python arm and its keyed TOML walker.
 * Each manifest gets a fresh repository so a prose-only mention cannot be
 * hidden by a previous case's dependency or conventional pytest file.
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  pyprojectConfiguresRuff,
  pyprojectNamesPytest,
} from "../src/agents-md/pyproject.ts";
import { HEADLESS_INPUTS } from "../src/headless/inputs.ts";
import { verifyCmdFor } from "../src/work-driver-verify-cmd.ts";
import { LIVE_INPUTS } from "./lib/headless-live-inputs.ts";
import { PY_CMD, withEnv } from "./lib/verify-pytest-switch.ts";

const KEYED_ENV = "PI_ENSEMBLE_PYPROJECT_KEYED_WALK";
let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

function repo(manifest: string, files: Record<string, string> = {}): string {
  const dir = mkdtempSync(path.join(tmpdir(), "verify-pytest-keyed-"));
  writeFileSync(path.join(dir, "pyproject.toml"), manifest);
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(path.join(dir, name), content);
  }
  return dir;
}

async function commandFor(
  manifest: string,
  files: Record<string, string> = {},
): Promise<string | undefined> {
  const dir = repo(manifest, files);
  try {
    return await verifyCmdFor(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const emptyRoot = mkdtempSync(path.join(tmpdir(), "verify-pytest-empty-"));
try {
  await withEnv(KEYED_ENV, undefined, async () => {
    const negatives: [string, string, Record<string, string>?][] = [
      [
        "a multi-line keywords array",
        '[project]\nkeywords = [\n    "pytest",\n    "cli",\n]\n',
      ],
      [
        "a multi-line classifiers array with uv.lock",
        '[project]\nclassifiers = [\n    "pytest",\n]\n',
        { "uv.lock": "" },
      ],
      [
        "a Unicode line separator inside a keywords array",
        '[project]\nkeywords = [\n    "pytest",\n    "x\u2028[tool.pytest.ini_options]",\n]\n',
      ],
      [
        "CRLF and tab-indented keywords",
        '[project]\r\nkeywords = [\r\n\t"pytest",\r\n]\r\n',
      ],
      [
        "build-system requirements",
        '[build-system]\nrequires = [\n    "setuptools",\n    "pytest",\n]\n',
      ],
      [
        "a description in a dependency table",
        '[project.optional-dependencies]\ndescription = ["pytest"]\n',
      ],
      [
        "keywords in a dependency table",
        '[dependency-groups]\nkeywords = ["pytest"]\n',
      ],
      [
        "uv dependency metadata",
        '[[tool.uv.dependency-metadata]]\nrequires = ["pytest"]\n',
      ],
      [
        "a multi-line inline-table field",
        '[project]\ndependencies = [\n    { name = "pytest" },\n    "black",\n]\n',
      ],
      [
        "a bracket in a literal string",
        "[project]\ndependencies = [\n    'foo\\\\[',\n    \"black\",\n]\ndescription = \"pytest\"\n",
      ],
      [
        "a backslash before a literal string's closing quote",
        String.raw`[project]
dependencies = [
    'foo\',
    "black",
]
description = "pytest"
`,
      ],
      [
        "a multiline inline-table field",
        '[project]\ndependencies = [\n    {\n        name = "pytest"\n    },\n    "black",\n]\n',
      ],
      [
        "a multiline string containing a pytest table",
        '[project]\ndescription = """\n[tool.pytest.ini_options]\n"""\n',
      ],
      [
        "a pytest-like table name",
        '[tool.pytestfoo]\ntestpaths = ["tests"]\n',
      ],
      [
        "uv dependency metadata as a table",
        '[tool.uv.dependency-metadata]\nrequires = ["pytest"]\n',
      ],
    ];
    for (const [why, manifest, files] of negatives) {
      assert(
        (await commandFor(manifest, files)) === undefined,
        `verifyCmdFor: ${why} derives no Python command`,
      );
    }

    const positives: [string, string, Record<string, string>?, string?][] = [
      [
        "multi-line project dependencies",
        '[project]\ndependencies = [\n    "pydantic>=2",\n    "pytest>=8",\n]\n',
      ],
      [
        "a multiline basic-string dependency",
        '[project]\ndependencies = [\n    """pytest>=8""",\n]\n',
      ],
      [
        "a multiline literal-string dependency",
        "[project]\ndependencies = [\n    '''pytest>=8''',\n]\n",
      ],
      [
        "multi-line optional-dependencies",
        '[project.optional-dependencies]\ntest = [\n    "pytest>=7",\n]\n',
      ],
      [
        "multi-line dependency-groups",
        '[dependency-groups]\ndev = [\n    "pytest>=8",\n]\n',
      ],
      [
        "CRLF project dependencies with tab indentation",
        '[project]\r\ndependencies = [\r\n\t"pytest>=8",\r\n]\r\n',
      ],
      [
        "CRLF optional-dependencies with tab indentation",
        '[project.optional-dependencies]\r\ntest = [\r\n\t"pytest>=7",\r\n]\r\n',
        { "uv.lock": "" },
        "uv run pytest -q",
      ],
      [
        "tab-indented dependency-groups",
        '[dependency-groups]\ndev = [\n\t"pytest>=8",\n]\n',
      ],
      [
        "keywords plus a pytest configuration table",
        '[project]\nkeywords = [\n    "pytest",\n]\n\n[tool.pytest.ini_options]\ntestpaths = ["tests"]\n',
      ],
      [
        "a root pytest.ini",
        '[project]\nname = "x"\n',
        { "pytest.ini": "" },
      ],
      ["spaced dependency-groups header", '[ dependency-groups ]\ndev = ["pytest"]\n'],
      [
        "spaced optional-dependencies header",
        '[ project.optional-dependencies ]\ntest = ["pytest"]\n',
      ],
    ];
    for (const [why, manifest, files, expected = PY_CMD] of positives) {
      assert(
        (await commandFor(manifest, files)) === expected,
        `verifyCmdFor: ${why} resolves to ${expected}`,
      );
    }

    const ruffNegatives: [string, string][] = [
      [
        "multi-line keywords",
        '[project]\nkeywords = [\n    "ruff",\n]\n',
      ],
      [
        "multi-line classifiers",
        '[project]\nclassifiers = [\n    "ruff",\n]\n',
      ],
      [
        "build-system requirements",
        '[build-system]\nrequires = [\n    "ruff",\n]\n',
      ],
      [
        "a multiline string containing a ruff table",
        '[project]\ndescription = """\n[tool.ruff]\n"""\n',
      ],
    ];
    for (const [why, prose] of ruffNegatives) {
      const manifest = `[tool.pytest.ini_options]\ntestpaths = ["tests"]\n\n${prose}`;
      assert(
        (await commandFor(manifest)) === PY_CMD,
        `verifyCmdFor: ${why} naming ruff adds no lint prefix`,
      );
    }
    assert(
      (await commandFor(
        '[project]\ndependencies = ["ruff>=0.6"]\n\n[tool.pytest.ini_options]\n',
      )) === `ruff check . && ${PY_CMD}`,
      "verifyCmdFor: a real ruff dependency keeps the lint prefix",
    );

    const troubleshooting = readFileSync(
      path.resolve(import.meta.dirname, "..", "..", "docs", "troubleshooting.md"),
      "utf8",
    );
    const discovery = troubleshooting
      .split("### Verify command discovery")[1]
      ?.split("The command is capped")[0];
    assert(discovery !== undefined, "troubleshooting carries Verify command discovery");
    const arms = [
      ".pi/verify-cmd",
      "`package.json` `typecheck`",
      "`Cargo.toml`",
      "`package.json` `test`",
      "pyproject.toml",
      "Nothing found",
    ];
    const positions = arms.map((arm) => discovery?.indexOf(arm) ?? -1);
    assert(
      positions.every((position, i) => {
        const previous = i === 0 ? -1 : (positions[i - 1] ?? -1);
        return position >= 0 && position > previous;
      }),
      "troubleshooting precedence includes the Python arm in resolver order",
    );

    const configuration = readFileSync(
      path.resolve(import.meta.dirname, "..", "..", "docs", "configuration.md"),
      "utf8",
    );
    const rows = configuration.split("\n");
    const pytestRow = rows.find((line) => line.startsWith("| `PI_ENSEMBLE_VERIFY_PYTEST` |"));
    const keyedRow = rows.find((line) => line.startsWith(`| \`${KEYED_ENV}\` |`));
    for (const needle of ["python3 -m pytest -q", "uv run pytest -q", "pytest.ini"]) {
      assert(pytestRow?.includes(needle) === true, `configuration Python row names ${needle}`);
    }
    assert(
      pytestRow?.includes(
        "`.pi/verify-cmd`, then `package.json` `typecheck`, then `Cargo.toml`, then `package.json` `test`, then this arm",
      ) === true,
      "configuration Python row carries the same precedence as troubleshooting",
    );
    assert(
      keyedRow?.includes('`"0"`') === true && keyedRow.includes("call time"),
      "configuration names the keyed-walker switch and its call-time literal-0 arm",
    );

    const entry = HEADLESS_INPUTS.find((input) => input.name === KEYED_ENV);
    assert(
      entry?.type === "boolean" && entry.default === true,
      "headless inventory registers the keyed walker as an on-by-default boolean",
    );
    const live = LIVE_INPUTS.find(([name]) => name === KEYED_ENV);
    assert(live !== undefined, "headless live-input defaults include the keyed walker");
    for (const [value, expected] of [
      [undefined, true],
      ["0", false],
      ["false", true],
      [" 0 ", true],
      ["", true],
    ] as const) {
      await withEnv(KEYED_ENV, value, () => {
        assert(
          live?.[1]() === expected,
          `keyed-walker reader: ${JSON.stringify(value)} resolves to ${expected}`,
        );
      });
    }

    const prose = '[project]\nkeywords = [\n    "pytest",\n]\n';
    await withEnv(KEYED_ENV, undefined, () => {
      assert(pyprojectNamesPytest(prose, emptyRoot) === false, "keyed walker is on when unset");
    });
    await withEnv(KEYED_ENV, "0", () => {
      assert(
        pyprojectNamesPytest(prose, emptyRoot) === true,
        "literal 0 restores the legacy multi-line keywords verdict",
      );
    });
    await withEnv(KEYED_ENV, "false", () => {
      assert(
        pyprojectNamesPytest(prose, emptyRoot) === false,
        "the switch is read at call time and only literal 0 is off",
      );
    });

    const legacyCases: [string, "pytest" | "ruff", boolean][] = [
      [prose, "pytest", true],
      ['[build-system]\nrequires = ["pytest"]\n', "pytest", true],
      ['[project.optional-dependencies]\ndescription = ["pytest"]\n', "pytest", true],
      ['[project]\ndependencies = ["pytest"]\n', "pytest", true],
      ['[project]\nkeywords = ["ruff"]\n', "ruff", false],
      ['[project]\nkeywords = [\n    "ruff",\n]\n', "ruff", true],
      ['[build-system]\nrequires = ["ruff"]\n', "ruff", true],
      ['[project]\ndependencies = ["ruff"]\n', "ruff", true],
    ];
    for (const [manifest, tool, legacy] of legacyCases) {
      const read = tool === "pytest" ? pyprojectNamesPytest : pyprojectConfiguresRuff;
      await withEnv(KEYED_ENV, "0", () => {
        assert(read(manifest, emptyRoot) === legacy, `literal 0 preserves legacy ${tool} verdict`);
      });
    }
  });
} finally {
  rmSync(emptyRoot, { recursive: true, force: true });
}

console.log(`\nexit ${String(exit)}`);
process.exit(exit);
