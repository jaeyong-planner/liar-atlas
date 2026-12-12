import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, linkSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, TestContext } from "node:test";
import { scanGoSymbols } from "../src/go-symbols";

const cli = join(__dirname, "../src/cli.js");
const plan = "### - [x] [T-001] Deliver sum\n- **@artifacts**: `sum.js`\n";

function workspace(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), "atlas-cli-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const file = (name: string) => join(cwd, name);
  writeFileSync(file("TASK.md"), plan);
  function run(...args: string[]) {
    return spawnSync(process.execPath, [cli, ...args], { cwd, encoding: "utf8" });
  }
  return { file, run };
}

test("help and lint with a Korean file name work outside a Git checkout", t => {
  const { file, run } = workspace(t);
  for (const args of [["--help"], ["lint", "-h"], ["check", "--help"]]) {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /--test-results/);
  }
  writeFileSync(file("단계 계획.md"), plan);
  assert.equal(run("lint", "--plan=단계 계획.md").status, 0);
  assert.equal(existsSync(file("gap-report.json")), false);
});

test("invalid CLI arguments cannot silently run a different audit", t => {
  const { run } = workspace(t);
  for (const args of [
    ["lint", "--plna", "other.md"],
    ["lint", "--plan", "TASK.md", "--plan", "other.md"],
    ["lint", "--plan", " "],
    ["lint", "other.md"],
    ["check", "--test-result", "out.json"],
    ["check", "--slm-provider", "invalid"],
  ]) {
    const result = run(...args);
    assert.equal(result.status, 2, args.join(" "));
    assert.match(result.stderr, /option|argument|value|provider/i);
    assert.doesNotMatch(result.stdout, /passed|PASS/);
  }
});

test("report destinations never overwrite each other or the input files", t => {
  const { file, run } = workspace(t);
  linkSync(file("TASK.md"), file("alias.md"));
  writeFileSync(file("results.json"), "{}");
  for (const args of [
    ["--out-md", "./TASK.md"],
    ["--out-json", "alias.md"],
    ["--test-results", "results.json", "--out-json", "results.json"],
    ["--out-json", "same.out", "--out-md", "./same.out"],
  ]) {
    const result = run("check", ...args);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /distinct input and report paths/);
  }
  assert.equal(readFileSync(file("TASK.md"), "utf8"), plan);
  assert.equal(readFileSync(file("results.json"), "utf8"), "{}");
  assert.equal(existsSync(file("same.out")), false);
});

test("the CLI package and GitHub Action credit the original developer", () => {
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  assert.equal(pkg.author, "jaeyong-planner");
  assert.equal(pkg.repository, "github:jaeyong-planner/liar-atlas");
  const action = readFileSync("action.yml", "utf8");
  assert.deepEqual(action.match(/^author:.*$/gm), ['author: "jaeyong-planner"']);
});

test("Go method checks isolate a stub even with braces in literals and nested types", () => {
  const source = [
    "package calc",
    "func Add(a, b int) int { return a + b }",
    "func (c Calc) Sum(xs []int) interface{} {",
    '    _ = "}" // }',
    '    panic("not implemented")',
    "}",
  ].join("\n");
  assert.deepEqual(scanGoSymbols("sum.go", source, new Set(["Add"]), {}), []);
  const [issue] = scanGoSymbols("sum.go", source, new Set(["Sum"]), {});
  assert.equal(issue?.rule_id, "STUB-NOT-IMPLEMENTED");
  assert.equal(issue?.line, 5);
});
