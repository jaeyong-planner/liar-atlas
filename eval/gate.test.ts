import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, TestContext } from "node:test";
import { evaluateSemanticRuleLocally, scanTsAstFindings, verifyTsAstSymbol } from "../src/ast-verifier";
import { checkSymbolPresence, scanFileFindings, scanPythonSymbols } from "../src/detector";
import { lintPlanManifest, parsePlanText } from "../src/parser";
import { parseTypedJudgmentJson } from "../src/local-slm-judge";
import { GapReport } from "../src/types";

const cli = join(__dirname, "../src/cli.js");
const title = "### - [x] [T-001] Deliver sum\n";
const plan = title + "- **@artifacts**: `sum.js`\n";
const testPlan = plan + "- **@tests**: `sum.test.js`\n";

function fixture(t: TestContext, markdown: string, files: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "atlas-gate-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  const write = (name: string, body: string) => writeFileSync(join(dir, name), body);
  const commit = () => {
    git("add", "-A");
    git("commit", "-qm", "fixture");
    return git("rev-parse", "HEAD");
  };
  git("init", "-qb", "main");
  git("config", "core.autocrlf", "false");
  git("config", "user.email", "qa@example.invalid");
  git("config", "user.name", "LiarAtlas QA");
  write("TASK.md", markdown);
  write("sum.js", "exports.sum = (a, b) => a + b;\n");
  for (const [file, body] of Object.entries(files)) write(file, body);
  const sha = commit();
  const check = (status: number, ...args: string[]) => {
    const run = spawnSync(process.execPath, [cli, "check", ...args], { cwd: dir, encoding: "utf8" });
    assert.equal(run.status, status, run.stderr + run.stdout);
  };
  const report = (): GapReport => JSON.parse(readFileSync(join(dir, "gap-report.json"), "utf8"));
  const markdownReport = () => readFileSync(join(dir, "gap-report.md"), "utf8");
  return { dir, write, commit, sha, check, report, markdownReport };
}

test("one missing required artifact blocks JSON, Markdown, exit code and targets the task", t => {
  const files = Array.from({length: 11}, (_, i) => `part-${i}.txt`);
  const f = fixture(t, title + "- **@artifacts**:\n" + files.map(n => "  - `" + n + "`").join("\n"),
    Object.fromEntries(files.slice(1).map(n => [n, "present"])));
  f.check(1);
  const r = f.report();
  assert.equal(r.summary.gate_status, "FAIL");
  assert.equal(r.task_verdicts[0].judgment?.route, "AUTO_BLOCK");
  assert.equal(r.task_verdicts[0].criteria_results.filter(c => c.status === "FAIL").length, 1);
  assert.deepEqual(r.delta_reprompt.target_task_ids, ["T-001"]);
  assert.match(f.markdownReport(), /Verification Gate: FAIL/);
  assert.match(f.markdownReport(), /part-0\.txt/);
});

test("zero tasks is an input error", t => fixture(t, "# Plan\n").check(2));
test("missing base is a collection error", t => fixture(t, plan).check(2, "--base", "absent-base"));
test("a declared test is required even without an explicit test criterion", t => {
  const f = fixture(t, testPlan);
  f.check(1);
  assert.match(f.report().task_verdicts[0].missing_summary, /sum\.test\.js/);
});
test("untracked artifacts and dirty plans are excluded from the head snapshot", t => {
  const f = fixture(t, title + "- **@artifacts**: `draft.txt`");
  f.write("draft.txt", "uncommitted");
  f.write("TASK.md", plan);
  f.check(1);
  assert.equal(f.report().git_context.head_sha, f.sha);
  assert.match(f.report().task_verdicts[0].missing_summary, /draft\.txt/);
});
for (const expected of [4, 5]) {
  test(`real node:test evidence: 2 + 2 expected to be ${expected}`, t => {
    const body = `const { test } = require('node:test');
const assert = require('node:assert/strict');
const { sum } = require('./sum');
test('addition', () => assert.equal(sum(2, 2), ${expected}));\n`;
    const f = fixture(t, testPlan, { "sum.test.js": body });
    // An inherited runner context makes Node skip nested test discovery.
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const execution = spawnSync(process.execPath, ["--test", "--test-reporter=tap", "sum.test.js"], {
      cwd: f.dir, env, encoding: "utf8",
    });
    assert.match(execution.stdout, /# tests 1\b/);
    assert.equal(execution.status, expected === 4 ? 0 : 1);
    f.check(1);
    assert.match(f.report().task_verdicts[0].missing_summary, /NOT_RUN/);
    const tests = [{ file: "sum.test.js", status: execution.status === 0 ? "PASS" : "FAIL" }];
    f.write("result.json", JSON.stringify({ head_sha: f.sha, tests }));
    f.check(expected === 4 ? 0 : 1, "--test-results", "result.json");
    assert.equal(f.report().summary.gate_status, expected === 4 ? "PASS" : "FAIL");
    f.write("result.json", JSON.stringify({ head_sha: "old", tests }));
    f.check(2, "--test-results", "result.json");
  });
}
test("removing an approved task blocks the gate even when retained tasks pass", t => {
  const f = fixture(t, plan + "\n### - [x] [T-002] Deliver notes\n- **@artifacts**: `notes.md`\n", {"notes.md": "ready"});
  f.write("TASK.md", plan);
  f.commit();
  f.check(1, "--base", f.sha);
  assert.match(f.markdownReport(), /Removed task: T-002/);
  assert.equal(f.report().task_verdicts[0].actual_status, "VERIFIED");
});

test("an unrecognized explicit criterion is an input error", t => {
  fixture(t, plan + "- **Acceptance Criteria**:\n  - [AC-001-1] **unknown**: verify sum\n").check(2);
});

test("symbol criteria require both a file and a non-empty symbol", t => {
  for (const target of ["sum.js#", "sum.py#()", "#sum", "sum.js", "sum.js##sum"]) {
    const source = title + "- **@symbols**: `" + target + "`\n";
    assert.ok(lintPlanManifest(parsePlanText("TASK.md", source)).some(w => w.includes("expected file#symbol")));
  }
  assert.equal(verifyTsAstSymbol("sum.js", "const x = 1;", "sum.js#"), false);
  assert.equal(checkSymbolPresence("x = 1", "sum.py#"), false);
  fixture(t, plan + "- **Acceptance Criteria**:\n  - [AC-001-1] **ast_symbol**: `sum.js#`\n").check(2);
});

test("scan stubs declared by symbols or explicit criteria without blaming neighbouring code", t => {
  const markdown = [
    title + "- **@symbols**: `sum.js#sum`",
    "### - [x] [T-002] Check implementation",
    "- **Acceptance Criteria**:",
    "  - [AC-002-1] **file_exists**: `sum.js`",
    "### - [x] [T-003] Check a different function",
    "- **Acceptance Criteria**:",
    "  - [AC-003-1] **ast_symbol**: `sum.js#add()`",
    "### - [x] [T-004] Publish examples",
    "- **Acceptance Criteria**:",
    "  - [AC-004-1] **file_exists**: `guide.md`",
    "### - [x] [T-005] Check the second Python function",
    "- **@symbols**: `sum.py#sum`",
    "### - [x] [T-006] Check the first Python function",
    "- **@symbols**: `sum.py#add`",
  ].join("\n");
  const f = fixture(t, markdown, {
    "sum.js": "function add(a, b) { return a + b; } function sum(a, b) { return 0; }\n",
    "guide.md": "# Example\n\n```js\nfunction example() {}\n```\n",
    "sum.py": "def add(a, b):\n    return a + b\n\ndef sum(a, b):\n    pass\n",
  });
  f.check(1);
  const report = f.report();
  assert.deepEqual(report.delta_reprompt.target_task_ids, ["T-001", "T-002", "T-005"]);
  assert.deepEqual(report.task_verdicts.map(v => v.actual_status),
    ["STUBBED", "STUBBED", "VERIFIED", "VERIFIED", "STUBBED", "VERIFIED"]);
  assert.equal(report.task_verdicts[4].findings[0].line, 4);
});

test("only the declared symbol's own leading comments are inspected", () => {
  const scope = { names: new Set(["sum"]), options: {} };
  const unrelated = "function other(x) {return x;} // TODO fix other\nfunction sum(a,b) {return a+b;}";
  assert.deepEqual(scanTsAstFindings("sum.js", unrelated, scope), []);
  const own = "const z = 4;\n// TODO fix sum\nconst sum = (a,b) => a+b;";
  const findings = scanTsAstFindings("sum.js", own, scope);
  assert.deepEqual(findings.map(f => [f.rule_id, f.line]), [["STUB-TODO-TAG", 2]]);
});

test("Python inline and multiline declarations retain original line numbers", () => {
  for (const body of ["def f(x): pass", "async def f(x): ...", "def f(\n    x,\n):\n    pass",
      "def f(\n    x: str,\n) -> str:\n    raise NotImplementedError()"]) {
    const code = "def other(x): return x\n\n" + body + "\ndef valid(x): return x\n";
    const full = scanFileFindings("m.py", code);
    assert.equal(full.length, 1);
    assert.equal(full[0].line, body.includes("raise") ? 6 : 3);
    assert.deepEqual(scanPythonSymbols("m.py", code, new Set(["f"]), {}), full);
    assert.deepEqual(scanPythonSymbols("m.py", code, new Set(["valid"]), {}), []);
  }
  assert.deepEqual(scanFileFindings("m.py", "def f(\n    x,\n):\n    return x\n"), []);
});

test("an explicit documentation artifact still detects unresolved markers", t => {
  const f = fixture(t, title + "- **@artifacts**: `guide.md`\n", { "guide.md": "# TODO finish" });
  f.check(1);
  assert.equal(f.report().task_verdicts[0].findings[0].rule_id, "STUB-TODO-TAG");
});

test("a guard in a different function cannot verify the target", () => {
  const criterion = { criterion_id: "AC-001-1", type: "semantic_rule" as const, required: true,
    target: "submit", description: "If values differ return status 400 before calling external API" };
  const source = `function validate(a, b) { if (a !== b) return {status: 400}; }
function submit() { return fetch('/orders'); }`;
  assert.equal(evaluateSemanticRuleLocally(criterion, {"order.js": source}, ["order.js#submit"]).verdict, "UNCERTAIN");
});

test("a model PASS requires explicit probabilities, reason and a source citation", () => {
  assert.equal(parseTypedJudgmentJson('{"status":"PASS"}'), null);
  const incomplete = {status: "PASS", confidence: 0.99, noul_violation_probability: 0.1, reason: "matched"};
  assert.equal(parseTypedJudgmentJson(JSON.stringify(incomplete)), null);
  assert.equal(parseTypedJudgmentJson(JSON.stringify({...incomplete, evidence_file: "f.ts",
    evidence_line: 1, evidence_quote: "const n = 1;"}))?.status, "PASS");
});
