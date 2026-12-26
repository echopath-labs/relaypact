import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createGitRepository, makeEnvelope } from "./helpers.mjs";
import { runDoctor } from "../packages/cli/src/doctor.mjs";
import { taskStateStore } from "../packages/executor-codex/src/state.mjs";

const execFileAsync = promisify(execFile);
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const wrapper = path.join(packageRoot, "skills", "relaypact", "scripts", "relaypact.mjs");
const fakeCodex = path.join(packageRoot, "test", "fixtures", "fake-codex.mjs");

test("Skill-local wrapper exposes sanitized support metadata", async () => {
  const { stdout } = await execFileAsync(process.execPath, [wrapper, "support"], { cwd: os.tmpdir() });
  const support = JSON.parse(stdout);
  assert.equal(support.routes[0].id, "codex-codex");
  assert.equal(support.routes[0].status, "public-preview");
  assert.equal(support.routes[1].status, "experimental");
});

function doctorRunner(scenario = {}) {
  const calls = [];
  const run = async (command, args, options) => {
    calls.push({ command, args, options });
    const key = `${command} ${args.join(" ")}`;
    if (scenario.throwFor?.includes(key)) throw new Error("fixture unavailable at a private path");
    if (scenario.results?.[key]) return scenario.results[key];
    const outputs = {
      "git --version": { stdout: "git version 2.50.0\n" },
      "codex --version": { stdout: "codex-cli 0.147.0\n" },
      "codex exec --help": { stdout: "Run Codex non-interactively\nUsage: codex exec [OPTIONS]\n" },
      "codex plugin marketplace list --json": { stdout: JSON.stringify({ marketplaces: [{ name: "relaypact-local" }] }) },
      "codex plugin list --marketplace relaypact-local --json": { stdout: JSON.stringify({ installed: [{ name: "relaypact" }] }) }
    };
    return {
      exitCode: 0,
      stderr: "",
      stdoutTruncated: false,
      stderrTruncated: false,
      timedOut: false,
      ...(outputs[key] ?? { exitCode: 1, stdout: "" })
    };
  };
  return { run, calls };
}

test("doctor reports a ready local Codex-to-Codex installation without optional routes", async () => {
  const fixture = doctorRunner();
  const result = await runDoctor({
    runProcess: fixture.run,
    environment: { PATH: "/fixture/bin", HTTPS_PROXY: "http://private.invalid", SECRET_TOKEN: "opaque" },
    nodeVersion: "20.20.2"
  });
  assert.equal(result.state, "ready");
  assert.equal(result.executor.command, "codex exec");
  assert.equal(result.executor.additionalInstallationRequired, false);
  assert.equal(result.checks.every((item) => item.status === "pass"), true);
  assert.equal(fixture.calls.some((item) => /pi|opencode|provider/iu.test(`${item.command} ${item.args.join(" ")}`)), false);
  assert.equal(fixture.calls.every((item) => item.options.env.HTTPS_PROXY === undefined && item.options.env.SECRET_TOKEN === undefined), true);
});

test("doctor distinguishes compatible runtime from missing plugin setup", async () => {
  const fixture = doctorRunner({
    results: {
      "codex plugin marketplace list --json": {
        exitCode: 0,
        stdout: JSON.stringify({ marketplaces: [] }),
        stderr: "",
        stdoutTruncated: false,
        stderrTruncated: false,
        timedOut: false
      }
    }
  });
  const result = await runDoctor({ runProcess: fixture.run, nodeVersion: "22.1.0" });
  assert.equal(result.state, "needs_setup");
  assert.equal(result.checks.find((item) => item.id === "marketplace").remediation, "add-marketplace");
  assert.equal(result.checks.find((item) => item.id === "plugin").status, "warn");
});

test("doctor accepts identities only from the documented listing collections", async () => {
  for (const stdout of [
    JSON.stringify({ unrelatedDiagnostic: "relaypact-local" }),
    JSON.stringify({ metadata: { name: "relaypact-local" }, marketplaces: [] })
  ]) {
    const fixture = doctorRunner({ results: {
      "codex plugin marketplace list --json": {
        exitCode: 0,
        stdout,
        stderr: "",
        stdoutTruncated: false,
        stderrTruncated: false,
        timedOut: false
      }
    } });
    const result = await runDoctor({ runProcess: fixture.run, nodeVersion: "22.1.0" });
    assert.equal(result.state, "needs_setup");
    assert.equal(result.checks.find((item) => item.id === "marketplace").status, "warn");
  }

  const pluginFixture = doctorRunner({ results: {
    "codex plugin list --marketplace relaypact-local --json": {
      exitCode: 0,
      stdout: JSON.stringify({ diagnostic: "relaypact", available: [{ name: "relaypact" }], installed: [] }),
      stderr: "",
      stdoutTruncated: false,
      stderrTruncated: false,
      timedOut: false
    }
  } });
  const pluginResult = await runDoctor({ runProcess: pluginFixture.run, nodeVersion: "22.1.0" });
  assert.equal(pluginResult.state, "needs_setup");
  assert.equal(pluginResult.checks.find((item) => item.id === "plugin").status, "warn");
});

test("doctor blocks missing and unsupported Codex without probing plugin state", async () => {
  for (const scenario of [
    { throwFor: ["codex --version"] },
    { results: {
      "codex --version": {
        exitCode: 0,
        stdout: "codex-cli 0.146.9\n",
        stderr: "",
        stdoutTruncated: false,
        stderrTruncated: false,
        timedOut: false
      }
    } }
  ]) {
    const fixture = doctorRunner(scenario);
    const result = await runDoctor({ runProcess: fixture.run, nodeVersion: "20.20.2" });
    assert.equal(result.state, "blocked");
    assert.equal(result.checks.find((item) => item.id === "codex-cli").status, "fail");
    assert.equal(fixture.calls.some((item) => item.args[0] === "plugin"), false);
  }
});

test("doctor blocks unavailable codex exec and sanitizes malformed, timed-out, and truncated listing probes", async () => {
  const unavailable = doctorRunner({ throwFor: ["codex exec --help"] });
  const unavailableResult = await runDoctor({ runProcess: unavailable.run, nodeVersion: "20.20.2" });
  assert.equal(unavailableResult.state, "blocked");
  assert.equal(unavailableResult.checks.find((item) => item.id === "codex-exec").status, "fail");

  for (const probe of [
    { stdout: "not-json", timedOut: false, stdoutTruncated: false, stderrTruncated: false },
    { stdout: ["", "Users", "private", "secret"].join("/"), timedOut: true, stdoutTruncated: false, stderrTruncated: false },
    { stdout: "token=opaque", timedOut: false, stdoutTruncated: true, stderrTruncated: false }
  ]) {
    const fixture = doctorRunner({ results: {
      "codex plugin marketplace list --json": { exitCode: 0, stderr: "Bearer opaque", ...probe }
    } });
    const result = await runDoctor({ runProcess: fixture.run, nodeVersion: "20.20.2" });
    const serialized = JSON.stringify(result);
    assert.equal(result.state, "needs_setup");
    assert.equal(serialized.includes(["", "Users", "private"].join("/")), false);
    assert.doesNotMatch(serialized, /Bearer opaque|token=opaque/u);
  }
});

async function pendingCodex(context, execution = {}) {
  const repository = await createGitRepository();
  const privateRoot = await mkdtemp(path.join(os.tmpdir(), "relaypact-cli-codex-"));
  context.after(async () => {
    await rm(repository, { recursive: true, force: true });
    await rm(privateRoot, { recursive: true, force: true });
  });
  const stateRoot = await mkdtemp(path.join(privateRoot, "state-"));
  const archiveRoot = await realpath(await mkdtemp(path.join(privateRoot, "archive-")));
  const envelopePath = path.join(privateRoot, "envelope.json");
  const profilesPath = path.join(privateRoot, "profiles.json");
  await writeFile(envelopePath, JSON.stringify(makeEnvelope(repository, {
    executionProfile: "fake-worker",
    execution,
    scope: {
      readablePaths: ["README.md"],
      allowedPaths: ["allowed.txt"],
      forbiddenPaths: [".env", ".env.*", "private/**"]
    }
  })));
  await writeFile(profilesPath, JSON.stringify({
    schemaVersion: "1.0.0",
    profiles: {
      "fake-worker": {
        codexCommand: fakeCodex,
        model: "fake-model",
        reasoning: "low",
        external: false,
        environmentAllowlist: []
      }
    }
  }));
  // Inject filesystem failures only into the selected CLI process, never into the test runner.
  const invoke = async (args, preload) => {
    const flags = preload ? ["--import", "data:text/javascript," + encodeURIComponent(`
      import fs from "node:fs/promises";
      import path from "node:path";
      import { syncBuiltinESMExports } from "node:module";
      ${preload}
      syncBuiltinESMExports();
    `)] : [];
    const { stdout } = await execFileAsync(process.execPath, [...flags, wrapper, ...args],
      { cwd: os.tmpdir(), maxBuffer: 8 * 1024 * 1024 });
    return JSON.parse(stdout);
  };
  const result = await invoke(["run-codex", "--envelope", envelopePath, "--profiles", profilesPath,
    "--state-root", stateRoot, "--host-instance", "fake-host-instance"]);
  assert.equal(result.reviewPacket.lifecycleState, "awaiting_review");
  assert.equal(result.reviewPacket.acceptance.status, "pending");
  if (execution.exposureMode !== "trusted-worktree") assert.equal(result.reviewPacket.acceptance.eligible, true);
  assert.deepEqual(result.reviewPacket.hostObserved.changedPaths, ["allowed.txt"]);
  const patch = await readFile(result.evidence.patchPath, "utf8");
  assert.match(patch, /allowed\.txt/u);
  const decide = ({ action = "accept", actor = "fake-host-instance", root = archiveRoot, preload } = {}) =>
    invoke(["decide-codex", "--task-root", result.taskRoot, "--profiles", profilesPath,
      "--action", action, "--actor", actor, "--archive-root", root], preload);
  async function verify(decision, expected) {
    assert.equal(decision.lifecycleState, expected);
    assert.equal(decision.acceptance.status, expected);
    assert.equal(decision.acceptance.decidedBy, "fake-host-instance");
    assert.deepEqual(await readdir(archiveRoot), [path.basename(decision.archive.archivePath)]);
    assert.equal(await readFile(decision.archive.patchPath, "utf8"), patch);
    const packet = JSON.parse(await readFile(decision.archive.packetPath, "utf8"));
    assert.deepEqual(packet.acceptance, decision.acceptance);
    assert.deepEqual(packet.metrics, result.reviewPacket.metrics);
    assert.equal(packet.metrics.eventCount, 2);
    assert.equal(packet.metrics.inputTokens, 9);
    assert.equal(packet.metrics.outputTokens, 0);
    assert.ok(Number.isSafeInteger(packet.metrics.durationMs));
    await assert.rejects(access(result.taskRoot), { code: "ENOENT" });
    assert.equal((await execFileAsync("git", ["status", "--porcelain"], { cwd: repository })).stdout, "");
  }
  return { ...result, decide, verify, privateRoot, archiveRoot, profilesPath, repository };
}

for (const [action, expected] of [["accept", "accepted"], ["reject", "rejected"], ["abandon", "abandoned"]]) {
  test(`Codex CLI ${action} keeps review pending after invalid destinations and permits a corrected retry`, async t => {
    const fixture = await pendingCodex(t);
    const link = path.join(fixture.privateRoot, "link");
    await symlink(fixture.archiveRoot, link, "dir");
    const original = await readFile(fixture.statePath, "utf8");
    for (const root of [path.join(fixture.privateRoot, "missing"), link, fixture.taskRoot, fixture.repository]) {
      await assert.rejects(fixture.decide({ action, root }), error =>
        error.code === 1 && JSON.parse(error.stderr).error.code === "invalid_archive_root");
      const current = await readFile(fixture.statePath, "utf8");
      assert.equal(JSON.parse(current).lifecycleState, "awaiting_review");
      assert.equal(current, original);
    }
    await fixture.verify(await fixture.decide({ action }), expected);
  });
}

test("Codex CLI can retry after a partial archive patch write fails", async t => {
  const { decide, verify, privateRoot, archiveRoot, statePath } = await pendingCodex(t);
  const marker = path.join(privateRoot, "write-failed");
  const preload = `
    const write = fs.writeFile;
    fs.writeFile = async (file, ...args) => {
      if (path.basename(String(file)) === "candidate.patch" && String(file).startsWith(${JSON.stringify(archiveRoot)})) {
        await write(file, "partial", args[1]);
        await write(${JSON.stringify(marker)}, "injected");
        throw Object.assign(new Error("archive write failed"), { code: "ENOSPC" });
      }
      return write(file, ...args);
    };
  `;
  await assert.rejects(decide({ preload }), { code: 1 });
  await access(marker);
  assert.equal(JSON.parse(await readFile(statePath, "utf8")).lifecycleState, "accepted");
  assert.deepEqual(await readdir(archiveRoot), []);
  await assert.rejects(decide({ action: "reject" }));
  await assert.rejects(decide({ preload: `
    const rename = fs.rename;
    fs.rename = (from, to) => {
      if (to.endsWith(".cleanup.json")) throw Object.assign(new Error("receipt write failed"), { code: "ENOSPC" });
      return rename(from, to);
    };
  ` }), { code: 1 });
  assert.deepEqual(await readdir(archiveRoot), []);
  await verify(await decide(), "accepted");
});

test("Codex CLI resumes only the original decision after partial cleanup in another process", async t => {
  const { decide, verify, taskRoot, archiveRoot, privateRoot, profilesPath } = await pendingCodex(t);
  // Interrupt only the child CLI, after its task was quarantined and state was removed.
  const preload = `
    const remove = fs.rm;
    fs.rm = async (file, options) => {
      if (String(file).startsWith(${JSON.stringify(taskRoot + ".cleanup-")})) {
        await remove(path.join(file, "state.json"));
        process.exit(86);
      }
      return remove(file, options);
    };
  `;
  await assert.rejects(decide({ preload }), { code: 86 });
  const parent = path.dirname(taskRoot);
  const quarantine = path.join(parent, (await readdir(parent)).find(name => name.startsWith(path.basename(taskRoot) + ".cleanup-")));
  const [name] = await readdir(archiveRoot);
  const archive = path.join(archiveRoot, name);
  const packetPath = path.join(archive, "host-review-packet.json");
  const packet = await readFile(packetPath, "utf8");
  const refused = async options => {
    await assert.rejects(decide(options), error => error.code === 1 && JSON.parse(error.stderr).status === "failed");
    await access(quarantine);
    assert.deepEqual(await readdir(archiveRoot), [name]);
  };
  await refused({ actor: "other-host" });
  await refused({ action: "reject" });
  await refused({ root: await mkdtemp(path.join(privateRoot, "other-")) });
  await mkdir(taskRoot);
  await refused();
  await rm(taskRoot, { recursive: true });
  for (const [file, change] of [
    [taskStateStore(path.join(taskRoot, "state.json")).recoveryPath, text => text.replace("hmac-sha256:", "changed:")],
    [profilesPath, text => text.replace("fake-model", "other-model")],
    [path.join(archive, "candidate.patch"), text => text + "changed"],
    [packetPath, text => text.replace("fake-host-instance", "other-host")]
  ]) {
    const original = await readFile(file, "utf8");
    const changed = change(original);
    assert.notEqual(changed, original);
    await writeFile(file, changed);
    await refused();
    await writeFile(file, original);
  }
  await verify(await decide(), "accepted");
  assert.equal(await readFile(packetPath, "utf8"), packet);
  await assert.rejects(access(quarantine), { code: "ENOENT" });
});

test("all execution commands map blocked to 2 and unknown outcomes fail closed", async () => {
  const { exitCodeForResult } = await import("../packages/cli/src/main.mjs");
  for (const command of ["run-pi", "run-workbuddy", "run-cursor", "correct-cursor", "run-codex", "correct-codex"]) {
    for (const [status, expected] of [["completed", 0], ["blocked", 2], ["failed", 1], ["rejected", 1], ["unknown", 1], [undefined, 1]]) {
      const result = command.endsWith("codex")
        ? { reviewPacket: { lifecycleState: "awaiting_review", executorSelfReport: { status }, acceptance: { status: "pending" } } }
        : command.endsWith("cursor")
          ? { review: { executionResult: { status } } }
          : { status };
      assert.equal(exitCodeForResult(command, result), expected, `${command} ${status}`);
      if (command === "run-cursor") assert.equal(exitCodeForResult(command, { status }), expected);
    }
  }
  assert.equal(exitCodeForResult("run-codex", { reviewPacket: { lifecycleState: "failed", executorSelfReport: { status: "completed" } } }), 1);
  for (const command of ["support", "decide-codex", "decide-cursor"]) assert.equal(exitCodeForResult(command, { acceptance: { status: "rejected" } }), 0);
  assert.equal(exitCodeForResult("doctor", { state: "blocked" }), 1);
});

test("CLI subprocess emits blocked JSON with exit 2 for unavailable optional executors", async (context) => {
  const repository = await createGitRepository();
  const inputs = await mkdtemp(path.join(os.tmpdir(), "relaypact-cli-blocked-"));
  context.after(async () => { await rm(repository, { recursive: true, force: true }); await rm(inputs, { recursive: true, force: true }); });
  const envelope = path.join(inputs, "envelope.json");
  await writeFile(envelope, JSON.stringify(makeEnvelope(repository)));
  const piPackage = path.join(inputs, "pi-package");
  await mkdir(piPackage);
  const pi = path.join(piPackage, "blocked-pi.mjs");
  await writeFile(path.join(piPackage, "package.json"), JSON.stringify({
    name: "blocked-pi-fixture",
    private: true,
    bin: { pi: "blocked-pi.mjs" }
  }));
  await writeFile(pi, '#!/usr/bin/env node\nconsole.log(JSON.stringify({status: "blocked", summary: "Host clarification required", residualRisks: []}));\n', { mode: 0o755 });
  for (const command of [
    ["run-pi", "--executor", pi],
    ["run-cursor", "--executor", path.join(inputs, "missing-cursor")],
    ["run-workbuddy", "--edition", "mainland", "--model", "deepseek-v4.1-flash", "--app", path.join(inputs, "missing-mainland.app")],
    ["run-workbuddy", "--edition", "international", "--model", "deepseek-v4.1-flash", "--app", path.join(inputs, "missing-international.app")]
  ]) {
    await writeFile(envelope, JSON.stringify(makeEnvelope(repository, command[0] === "run-pi" ? { executionProfile: { provider: "fixture", model: "fixture" } } : {})));
    await assert.rejects(execFileAsync(process.execPath, [wrapper, ...command, "--envelope", envelope]), error => {
      assert.equal(error.code, 2, `${command[0]} ${error.stderr} ${error.stdout}`);
      assert.equal(JSON.parse(error.stdout).status, "blocked");
      return true;
    });
  }
});

test("Codex CLI distinguishes blocked worker report from a reviewable lifecycle", async (context) => {
  const repository = await createGitRepository();
  const inputs = await mkdtemp(path.join(os.tmpdir(), "relaypact-cli-codex-blocked-"));
  context.after(async () => { await rm(repository, { recursive: true, force: true }); await rm(inputs, { recursive: true, force: true }); });
  const worker = path.join(inputs, "blocked-codex.mjs");
  await writeFile(worker, (await readFile(fakeCodex, "utf8")).replace('status: "completed"', 'status: "blocked"').replace('blocking: null', 'blocking: { code: "needs_input", message: "Host clarification" }'), { mode: 0o755 });
  const envelope = path.join(inputs, "envelope.json"), profiles = path.join(inputs, "profiles.json");
  await writeFile(envelope, JSON.stringify(makeEnvelope(repository, { executionProfile: "fixture", scope: { readablePaths: ["README.md"], allowedPaths: ["allowed.txt"], forbiddenPaths: ["private/**"] } })));
  await writeFile(profiles, JSON.stringify({ schemaVersion: "1.0.0", profiles: { fixture: { codexCommand: worker, external: false, environmentAllowlist: [] } } }));
  await mkdir(path.join(inputs, "state"));
  let taskRoot;
  await assert.rejects(execFileAsync(process.execPath, [wrapper, "run-codex", "--envelope", envelope, "--profiles", profiles, "--state-root", path.join(inputs, "state"), "--host-instance", "fixture-host"]), error => {
    assert.equal(error.code, 2, error.stderr || error.stdout);
    const result = JSON.parse(error.stdout);
    taskRoot = result.taskRoot;
    const packet = result.reviewPacket;
    assert.equal(packet.executorSelfReport.status, "blocked");
    assert.equal(packet.acceptance.status, "pending");
    assert.equal(packet.acceptance.eligible, false);
    return true;
  });
  const prompt = path.join(inputs, "correction.txt");
  await writeFile(prompt, "Report the remaining blocker within the original scope.");
  await assert.rejects(execFileAsync(process.execPath, [wrapper, "correct-codex", "--task-root", taskRoot, "--profiles", profiles, "--prompt", prompt]), error => {
    assert.equal(error.code, 2, error.stderr || error.stdout);
    assert.equal(JSON.parse(error.stdout).reviewPacket.executorSelfReport.status, "blocked");
    return true;
  });
});
