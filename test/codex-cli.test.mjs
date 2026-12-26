import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createGitRepository, makeEnvelope } from "./helpers.mjs";
import { runDoctor } from "../packages/cli/src/doctor.mjs";
import { keyedFingerprint } from "../packages/core/src/signed-state.mjs";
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

function decisionFailure(code, ...messages) {
  return error => {
    assert.equal(error.code, 1);
    assert.equal(error.stdout, "");
    const result = JSON.parse(error.stderr);
    assert.equal(result.status, "failed");
    assert.equal(result.error.code, code);
    for (const expected of messages) assert.match(result.error.message, expected);
    assert.doesNotMatch(error.stderr, /PRIVATE-DIAGNOSTIC|relaypact-cli-codex-|\.relaypact-integrity/u);
    return true;
  };
}

function injectPatchWrite(root, body) {
  return `
    const open = fs.open;
    fs.open = async (file, ...args) => {
      const handle = await open(file, ...args);
      if (path.basename(String(file)) === "candidate.patch" && String(file).startsWith(${JSON.stringify(root + path.sep)})) {
        const write = handle.writeFile.bind(handle);
        handle.writeFile = async content => { ${body} };
      }
      return handle;
    };
  `;
}

test("Codex CLI rechecks archive directory identity before signing a decision", async t => {
  const { decide, verify, taskRoot, statePath, archiveRoot } = await pendingCodex(t);
  const original = await readFile(statePath);
  const preload = injectPatchWrite(taskRoot, `
    await write(content);
    const root = ${JSON.stringify(archiveRoot)};
    await fs.rename(root, root + "-old");
    await fs.mkdir(root, { mode: 0o700 });
  `);
  await assert.rejects(decide({ preload }), decisionFailure("invalid_archive_root", /No decision was recorded/u));
  assert.deepEqual(await readFile(statePath), original);
  assert.deepEqual(await readdir(archiveRoot), []);
  await verify(await decide(), "accepted");
});

test("Codex CLI preserves capsule edits made during final archive rename", async t => {
  const { decide, verify, taskRoot } = await pendingCodex(t);
  const file = path.join(taskRoot, "capsule", "allowed.txt");
  const before = await readFile(file);
  const preload = `
    const rename = fs.rename;
    fs.rename = async (from, to) => {
      await rename(from, to);
      if (path.basename(String(to)).startsWith("review-")) await fs.writeFile(${JSON.stringify(file)}, "late work");
    };
  `;
  await assert.rejects(decide({ preload }), decisionFailure("cleanup_refused"));
  assert.equal(await readFile(file, "utf8"), "late work");
  await writeFile(file, before);
  await verify(await decide(), "accepted");
});

test("Codex CLI checks the signed revision when a state write fails before or after rename", async t => {
  const { decide, verify, statePath, archiveRoot } = await pendingCodex(t);
  const original = await readFile(statePath);
  const fault = mode => `
    const rename = fs.rename;
    fs.rename = async (from, to) => {
      if (to !== ${JSON.stringify(statePath)}) return rename(from, to);
      if ("${mode}" === "after") await rename(from, to);
      if ("${mode}" === "unknown") {
        const read = fs.readFile;
        fs.readFile = async (file, ...args) => {
          if (file === to) throw new Error("PRIVATE-DIAGNOSTIC");
          return read(file, ...args);
        };
        syncBuiltinESMExports();
      }
      throw Object.assign(new Error("PRIVATE-DIAGNOSTIC " + to), { code: "EACCES" });
    };
  `;
  await assert.rejects(decide({ preload: fault("before") }),
    decisionFailure("decision_not_recorded", /review remains pending/u, /write access/u));
  await assert.rejects(decide({ preload: fault("unknown") }),
    decisionFailure("decision_status_unknown", /Preserve/u));
  assert.deepEqual(await readFile(statePath), original);
  await assert.rejects(decide({ preload: fault("after") }),
    decisionFailure("archive_pending", /decision is recorded/u, /identical decide-codex/u));
  assert.equal(JSON.parse(await readFile(statePath, "utf8")).lifecycleState, "accepted");
  assert.deepEqual(await readdir(archiveRoot), []);
  await verify(await decide(), "accepted");
});

test("Codex CLI reports verified archival separately from interrupted cleanup", async t => {
  const { decide, verify, taskRoot, archiveRoot, statePath, profilesPath } = await pendingCodex(t);
  const preload = `
    const rename = fs.rename;
    fs.rename = (from, to) => {
      if (from === ${JSON.stringify(taskRoot)}) throw Object.assign(new Error("PRIVATE-DIAGNOSTIC " + from), { code: "EBUSY" });
      return rename(from, to);
    };
  `;
  await assert.rejects(decide({ action: "reject", preload }),
    decisionFailure("cleanup_pending", /archive was verified/u, /identical decide-codex/u));
  const [name] = await readdir(archiveRoot);
  assert.match(name, /^review-/u);
  const receipt = taskStateStore(statePath).recoveryPath;
  const bytes = await readFile(receipt);
  await rename(archiveRoot, archiveRoot + "-offline");
  await assert.rejects(decide({ action: "reject" }),
    decisionFailure("invalid_archive_root", /original directory/u, /identical decide-codex/u, /Do not rerun/u));
  await rename(archiveRoot + "-offline", archiveRoot);
  await writeFile(receipt, "PRIVATE-DIAGNOSTIC");
  await assert.rejects(decide({ action: "reject" }), decisionFailure("cleanup_refused", /manual review/u));
  await access(taskRoot);
  await writeFile(receipt, bytes);
  const original = await readFile(profilesPath, "utf8");
  await writeFile(profilesPath, JSON.stringify({ ...JSON.parse(original), ["PRIVATE-DIAGNOSTIC" + "x".repeat(5000)]: true }));
  await assert.rejects(decide({ action: "reject" }), decisionFailure("invalid_worker_profiles", /configuration/u));
  await writeFile(profilesPath, original);
  await assert.rejects(decide({ action: "reject", preload }), decisionFailure("cleanup_pending"));
  await verify(await decide({ action: "reject" }), "rejected");
  assert.deepEqual(await readdir(archiveRoot), [name]);
});

test("Codex CLI preserves a changed private packet without committing a decision", async t => {
  const { decide, taskRoot, archiveRoot, statePath } = await pendingCodex(t);
  const before = await readFile(statePath);
  const preload = injectPatchWrite(taskRoot, `
    await write(content);
    await fs.writeFile(path.join(path.dirname(file), "host-review-packet.json"), "private conflict");
  `);
  await assert.rejects(decide({ preload }), decisionFailure("cleanup_refused"));
  assert.deepEqual(await readFile(statePath), before);
  assert.deepEqual(await readdir(archiveRoot), []);
  const [dir] = (await readdir(taskRoot)).filter(name => name.startsWith(".review-"));
  assert.equal(await readFile(path.join(taskRoot, dir, "host-review-packet.json"), "utf8"), "private conflict");
  await access(path.join(taskRoot, dir, "candidate.patch"));
});

for (const fault of ["verification", "receipt", "replacement"]) {
  test(`Codex CLI preserves conflicting staging evidence during ${fault}`, async t => {
    const { decide, archiveRoot, taskRoot, statePath } = await pendingCodex(t);
    const preload = `
      const root = ${JSON.stringify(archiveRoot)};
      const fault = ${JSON.stringify(fault)};
      const read = fs.readFile;
      const rename = fs.rename;
      fs.readFile = async (file, ...args) => {
        if (fault === "verification" && String(file).startsWith(root + path.sep) &&
            path.basename(String(file)) === "host-review-packet.json") {
          await fs.writeFile(file, "conflicting packet");
        }
        return read(file, ...args);
      };
      fs.rename = async (from, to) => {
        if (fault !== "verification" && String(to).endsWith(".cleanup.json")) {
          const [name] = await fs.readdir(root);
          const patch = path.join(root, name, "candidate.patch");
          if (fault === "replacement") {
            await rename(patch, patch + ".old");
            await fs.copyFile(patch + ".old", patch);
          } else {
            await fs.writeFile(patch, "conflicting patch");
          }
          throw Object.assign(new Error("PRIVATE-DIAGNOSTIC"), { code: "ENOSPC" });
        }
        return rename(from, to);
      };
    `;
    await assert.rejects(decide({ preload }), decisionFailure("cleanup_refused"));
    assert.equal(JSON.parse(await readFile(statePath, "utf8")).lifecycleState, "accepted");
    await access(path.join(taskRoot, "capsule", "allowed.txt"));
    const names = await readdir(archiveRoot);
    assert.equal(names.length, 1);
    assert.match(names[0], /^\.review-/u);
    const dir = path.join(archiveRoot, names[0]);
    const packet = await readFile(path.join(dir, "host-review-packet.json"), "utf8");
    const patch = await readFile(path.join(dir, "candidate.patch"), "utf8");
    if (fault === "verification") assert.equal(packet, "conflicting packet");
    else assert.equal(JSON.parse(packet).lifecycleState, "accepted");
    if (fault === "receipt") assert.equal(patch, "conflicting patch");
    else assert.match(patch, /allowed\.txt/u);
    if (fault === "replacement") assert.equal(await readFile(path.join(dir, "candidate.patch.old"), "utf8"), patch);
  });
}

test("Codex CLI retains both files if an interrupted write contains unrelated bytes", async t => {
  const { decide, archiveRoot } = await pendingCodex(t);
  const preload = injectPatchWrite(archiveRoot, `
    await write("unrelated");
    throw Object.assign(new Error("PRIVATE-DIAGNOSTIC"), { code: "ENOSPC" });
  `);
  await assert.rejects(decide({ preload }), decisionFailure("cleanup_refused"));
  const [name] = await readdir(archiveRoot);
  assert.match(name, /^\.review-/u);
  await access(path.join(archiveRoot, name, "host-review-packet.json"));
  assert.equal(await readFile(path.join(archiveRoot, name, "candidate.patch"), "utf8"), "unrelated");
});

test("Codex CLI can retry after a partial archive patch write fails", async t => {
  const { decide, verify, privateRoot, archiveRoot, statePath } = await pendingCodex(t);
  const marker = path.join(privateRoot, "write-failed");
  const preload = injectPatchWrite(archiveRoot, `
    await write(Buffer.from(content).subarray(0, 8));
    await fs.writeFile(${JSON.stringify(marker)}, "injected");
    throw Object.assign(new Error("PRIVATE-DIAGNOSTIC " + file), { code: "ENOSPC" });
  `);
  await assert.rejects(decide({ preload }),
    decisionFailure("archive_pending", /decision is recorded/u, /Free disk space/u, /Do not rerun the worker/u));
  await access(marker);
  assert.equal(JSON.parse(await readFile(statePath, "utf8")).lifecycleState, "accepted");
  assert.deepEqual(await readdir(archiveRoot), []);
  await assert.rejects(decide({ action: "reject" }), decisionFailure("cleanup_refused", /conflicts/u));
  await assert.rejects(decide({ preload: `
    const rename = fs.rename;
    fs.rename = (from, to) => {
      if (to.endsWith(".cleanup.json")) throw Object.assign(new Error("receipt write failed"), { code: "ENOSPC" });
      return rename(from, to);
    };
  ` }), decisionFailure("archive_pending", /Free disk space/u));
  assert.deepEqual(await readdir(archiveRoot), []);
  await verify(await decide(), "accepted");
});

test("Codex CLI preserves edits between rebuilding a patch and committing the decision", async t => {
  const { decide, taskRoot, statePath, archiveRoot } = await pendingCodex(t);
  const file = path.join(taskRoot, "capsule", "allowed.txt");
  const preload = `
    const open = fs.open;
    let locks = 0;
    fs.open = async (file, ...args) => {
      const handle = await open(file, ...args);
      // The first lock checks validation grants. The second guards the terminal revision.
      if (String(file).endsWith(".lock") && args[0] === "wx" && ++locks === 2) {
        await fs.writeFile(${JSON.stringify(file)}, "concurrent edit");
      }
      return handle;
    };
  `;
  await assert.rejects(decide({ preload }), error => JSON.parse(error.stderr).error.code === "stale_review");
  assert.equal(await readFile(file, "utf8"), "concurrent edit");
  assert.equal(JSON.parse(await readFile(statePath, "utf8")).lifecycleState, "awaiting_review");
  assert.deepEqual(await readdir(archiveRoot), []);
});

test("Codex CLI leaves no public decision if interrupted before the signed transition", async t => {
  const { decide, verify, archiveRoot, statePath } = await pendingCodex(t);
  const preload = `
    const rename = fs.rename;
    fs.rename = (from, to) => {
      if (to === ${JSON.stringify(statePath)}) process.exit(89);
      return rename(from, to);
    };
  `;
  await assert.rejects(decide({ preload }), { code: 89 });
  assert.equal(JSON.parse(await readFile(statePath, "utf8")).lifecycleState, "awaiting_review");
  assert.deepEqual(await readdir(archiveRoot), []);
  await verify(await decide({ action: "reject" }), "rejected");
});

test("Codex CLI publishes the original staged evidence after a crash at the decision boundary", async t => {
  const { decide, verify, archiveRoot, statePath } = await pendingCodex(t);
  const preload = `
    const rename = fs.rename;
    fs.rename = (from, to) => {
      if (path.basename(String(to)).startsWith("review-")) process.exit(87);
      return rename(from, to);
    };
  `;
  await assert.rejects(decide({ action: "reject", preload }), { code: 87 });
  const original = await readFile(statePath, "utf8");
  assert.equal(JSON.parse(original).lifecycleState, "rejected");
  const candidate = path.join(path.dirname(statePath), "capsule", "allowed.txt");
  const originalCandidate = await readFile(candidate);
  await writeFile(candidate, "new work");
  await assert.rejects(decide({ action: "reject" }));
  assert.equal(await readFile(candidate, "utf8"), "new work");
  await writeFile(candidate, originalCandidate);
  const [name] = await readdir(archiveRoot);
  const patch = path.join(archiveRoot, name, "candidate.patch");
  const bytes = await readFile(patch);
  await assert.rejects(decide());
  await assert.rejects(decide({ action: "reject", actor: "another" }));
  await writeFile(patch, "modified");
  await assert.rejects(decide({ action: "reject" }));
  assert.equal(await readFile(statePath, "utf8"), original);
  await writeFile(patch, bytes);
  const decision = await decide({ action: "reject" });
  await verify(decision, "rejected");
  assert.deepEqual(await decide({ action: "reject" }), decision);
});

test("Codex CLI rechecks private evidence before publishing an archive from a receipt", async t => {
  const { decide, verify, taskRoot, archiveRoot, statePath } = await pendingCodex(t);
  const preload = `
    const rename = fs.rename;
    fs.rename = async (from, to) => {
      await rename(from, to);
      if (to.endsWith(".cleanup.json")) process.exit(87);
    };
  `;
  await assert.rejects(decide({ action: "reject", preload }), { code: 87 });
  const state = await readFile(statePath, "utf8");
  const dir = path.join(taskRoot, ".review-" + JSON.parse(state).terminalArchive.staged.id);
  const [name] = await readdir(archiveRoot);
  assert.match(name, /^\.review-/u);
  for (const file of ["candidate.patch", "host-review-packet.json"]) {
    const local = path.join(dir, file);
    const original = await readFile(local);
    const changed = Buffer.from(original);
    changed[0] ^= 1;
    await writeFile(local, changed);
    await assert.rejects(decide({ action: "reject" }), decisionFailure("cleanup_refused"));
    assert.deepEqual(await readFile(local), changed);
    assert.deepEqual(await readdir(archiveRoot), [name]);
    assert.deepEqual(await readFile(path.join(archiveRoot, name, file)), original);
    assert.equal(await readFile(statePath, "utf8"), state);
    await writeFile(local, original);
  }
  await verify(await decide({ action: "reject" }), "rejected");
});

test("Codex CLI keeps private evidence changed during archive rename and on cleanup retry", async t => {
  const { decide, verify, taskRoot, archiveRoot, statePath } = await pendingCodex(t, {
    exposureMode: "trusted-worktree", trustedWorktreeAcknowledged: true
  });
  const preload = `
    const rename = fs.rename;
    fs.rename = async (from, to) => {
      await rename(from, to);
      if (path.basename(to).startsWith("review-")) {
        const state = JSON.parse(await fs.readFile(${JSON.stringify(statePath)}, "utf8"));
        const dir = path.join(${JSON.stringify(taskRoot)}, ".review-" + state.terminalArchive.staged.id);
        await fs.writeFile(path.join(dir, "candidate.patch"), "private conflict");
      }
    };
  `;
  await assert.rejects(decide({ action: "abandon", preload }), decisionFailure("cleanup_refused"));
  const state = JSON.parse(await readFile(statePath, "utf8"));
  const local = path.join(taskRoot, ".review-" + state.terminalArchive.staged.id, "candidate.patch");
  const [name] = await readdir(archiveRoot);
  assert.match(name, /^review-/u);
  await assert.rejects(decide({ action: "abandon" }), decisionFailure("cleanup_refused"));
  assert.equal(await readFile(local, "utf8"), "private conflict");
  await access(path.join(taskRoot, "worktree", "allowed.txt"));
  await writeFile(local, await readFile(path.join(archiveRoot, name, "candidate.patch")));
  await verify(await decide({ action: "abandon" }), "abandoned");
  assert.deepEqual(await readdir(archiveRoot), [name]);
});

test("Codex CLI refuses a missing trusted worktree while the archive is still staged", async t => {
  const { decide, verify, taskRoot, archiveRoot } = await pendingCodex(t, {
    exposureMode: "trusted-worktree", trustedWorktreeAcknowledged: true
  });
  const preload = `
    const rename = fs.rename;
    fs.rename = (from, to) => {
      if (path.basename(String(to)).startsWith("review-")) process.exit(87);
      return rename(from, to);
    };
  `;
  await assert.rejects(decide({ action: "abandon", preload }), { code: 87 });
  const marker = JSON.parse(await readFile(path.join(taskRoot, "capsule.json"), "utf8"));
  for (const dirs of [[marker.gitDir], [marker.capsuleRoot], [marker.capsuleRoot, marker.gitDir]]) {
    for (const dir of dirs) await rename(dir, dir + ".held");
    await assert.rejects(decide({ action: "abandon" }), decisionFailure("cleanup_refused"));
    assert.match((await readdir(archiveRoot))[0], /^\.review-/u);
    for (const dir of dirs) await rename(dir + ".held", dir);
  }
  await verify(await decide({ action: "abandon" }), "abandoned");
});

test("Codex CLI resumes after Git removed a trusted worktree before quarantine", async t => {
  const { decide, verify, taskRoot } = await pendingCodex(t, { exposureMode: "trusted-worktree", trustedWorktreeAcknowledged: true });
  const preload = `
    const rename = fs.rename;
    fs.rename = (from, to) => {
      if (from === ${JSON.stringify(taskRoot)}) process.exit(88);
      return rename(from, to);
    };
  `;
  await assert.rejects(decide({ action: "abandon", preload }), { code: 88 });
  await assert.rejects(access(path.join(taskRoot, "worktree")), { code: "ENOENT" });
  await verify(await decide({ action: "abandon" }), "abandoned");
});

test("Codex CLI preserves legacy terminal tasks without recovery evidence", async t => {
  const { decide, statePath, archiveRoot } = await pendingCodex(t);
  const store = taskStateStore(statePath);
  const state = await store.read();
  await store.persist({ ...state, stateRevision: state.stateRevision + 1, lifecycleState: "accepted" });
  const original = await readFile(statePath, "utf8");
  await assert.rejects(decide());
  assert.equal(await readFile(statePath, "utf8"), original);
  assert.deepEqual(await readdir(archiveRoot), []);
});

async function interruptedQuarantine(t, action = "accept") {
  const fixture = await pendingCodex(t);
  const { taskRoot, archiveRoot, statePath, decide } = fixture;
  const preload = `
    const remove = fs.rm;
    fs.rm = async (file, options) => {
      if (String(file).startsWith(${JSON.stringify(taskRoot + ".cleanup-")})) {
        throw Object.assign(new Error("interrupted cleanup"), { code: "EIO" });
      }
      return remove(file, options);
    };
  `;
  await assert.rejects(decide({ action, preload }), decisionFailure("cleanup_pending"));
  const receiptPath = taskStateStore(statePath).recoveryPath;
  const { receipt } = JSON.parse(await readFile(receiptPath, "utf8"));
  const quarantine = taskRoot + ".cleanup-" + receipt.binding.id;
  const local = path.join(quarantine, ".review-" + receipt.binding.finalId);
  const archive = path.join(archiveRoot, "review-" + receipt.binding.finalId);
  await assert.rejects(access(taskRoot), { code: "ENOENT" });
  return { ...fixture, receipt, receiptPath, quarantine, local, archive, retry: () => decide({ action }) };
}

for (const file of ["candidate.patch", "host-review-packet.json"]) {
  for (const partial of [false, true]) {
    test(`Codex CLI preserves a changed ${file} in ${partial ? "partly removed" : "intact"} quarantine`, async t => {
      const { receiptPath, quarantine, local, archive, retry, verify } =
        await interruptedQuarantine(t, partial ? "reject" : "accept");
      const other = file === "candidate.patch" ? "host-review-packet.json" : "candidate.patch";
      if (partial) {
        await rm(path.join(quarantine, "state.json"));
        await rm(path.join(local, other));
      }
      const receipt = await readFile(receiptPath);
      const target = path.join(local, file);
      const original = await readFile(target);
      const changed = Buffer.from(original);
      changed[0] ^= 1;
      await writeFile(target, changed);
      await assert.rejects(retry(), decisionFailure("cleanup_refused", /Preserve/u));
      assert.deepEqual(await readFile(target), changed);
      assert.deepEqual(await readFile(path.join(archive, file)), original);
      assert.deepEqual(await readFile(receiptPath), receipt);
      if (!partial) assert.deepEqual(await readFile(path.join(local, other)), await readFile(path.join(archive, other)));
      await writeFile(target, original);
      await verify(await retry(), partial ? "rejected" : "accepted");
      await assert.rejects(access(quarantine), { code: "ENOENT" });
    });
  }
}

test("Codex CLI rechecks private evidence after the initial quarantine rename", async t => {
  const { decide, taskRoot, archiveRoot, verify } = await pendingCodex(t);
  const preload = `
    const rename = fs.rename;
    fs.rename = async (from, to) => {
      await rename(from, to);
      if (from === ${JSON.stringify(taskRoot)}) {
        const state = JSON.parse(await fs.readFile(path.join(to, "state.json"), "utf8"));
        await fs.writeFile(path.join(to, ".review-" + state.terminalArchive.staged.id, "candidate.patch"), "conflict");
      }
    };
  `;
  await assert.rejects(decide({ action: "abandon", preload }), decisionFailure("cleanup_refused"));
  const [name] = await readdir(archiveRoot);
  const parent = path.dirname(taskRoot);
  const quarantine = (await readdir(parent)).find(item => item.startsWith(path.basename(taskRoot) + ".cleanup-"));
  const target = path.join(parent, quarantine, "." + name, "candidate.patch");
  assert.equal(await readFile(target, "utf8"), "conflict");
  await writeFile(target, await readFile(path.join(archiveRoot, name, "candidate.patch")));
  await verify(await decide({ action: "abandon" }), "abandoned");
});

test("Codex CLI checks surviving identities after state removal and tolerates a removed archive", async t => {
  const { quarantine, local, privateRoot, retry, verify } = await interruptedQuarantine(t);
  await rm(path.join(quarantine, "state.json"));
  const target = path.join(local, "candidate.patch");
  const saved = path.join(privateRoot, "original");
  const bytes = await readFile(target);
  await rename(target, saved);
  await writeFile(target, bytes, { mode: 0o600 });
  await assert.rejects(retry(), decisionFailure("cleanup_refused"));
  assert.deepEqual(await readFile(target), bytes);
  await rename(saved, target);
  await rename(local, saved);
  await mkdir(local, { mode: 0o700 });
  await assert.rejects(retry(), decisionFailure("cleanup_refused"));
  await rm(local, { recursive: true });
  await symlink(saved, local, "dir");
  await assert.rejects(retry(), decisionFailure("cleanup_refused"));
  await rm(local);
  assert.deepEqual(await readFile(path.join(saved, "candidate.patch")), bytes);
  await verify(await retry(), "accepted");
  await assert.rejects(access(quarantine), { code: "ENOENT" });
});

test("Codex CLI rechecks a missing packet if it appears while verifying the surviving patch", async t => {
  const { local, decide, verify } = await interruptedQuarantine(t);
  const packet = path.join(local, "host-review-packet.json");
  await rm(packet);
  const preload = `
    const read = fs.readFile;
    fs.readFile = async (file, ...args) => {
      const bytes = await read(file, ...args);
      if (file === ${JSON.stringify(path.join(local, "candidate.patch"))}) {
        await fs.writeFile(${JSON.stringify(packet)}, "conflict");
      }
      return bytes;
    };
  `;
  await assert.rejects(decide({ preload }), decisionFailure("cleanup_refused"));
  assert.equal(await readFile(packet, "utf8"), "conflict");
  await rm(packet);
  await verify(await decide(), "accepted");
});

test("Codex CLI checks an older receipt with and without the original task state", async t => {
  const { quarantine, local, statePath, receipt, receiptPath, retry, verify } = await interruptedQuarantine(t);
  // Earlier receipts bind the local archive name and content, but only the external file identities.
  delete receipt.pending.privateStage;
  const signature = await keyedFingerprint(statePath, "codex-terminal-cleanup-v1", receipt);
  await writeFile(receiptPath, JSON.stringify({ receipt, signature }));
  const stateFile = path.join(quarantine, "state.json");
  const state = JSON.parse(await readFile(stateFile, "utf8"));
  state.terminalArchive.staged.patchId = "different";
  await writeFile(stateFile, JSON.stringify(state));
  await assert.rejects(retry(), decisionFailure("cleanup_refused"));
  assert.deepEqual(JSON.parse(await readFile(stateFile, "utf8")), state);
  await rm(stateFile);
  const target = path.join(local, "host-review-packet.json");
  const original = await readFile(target);
  await writeFile(target, "conflict");
  await assert.rejects(retry(), decisionFailure("cleanup_refused"));
  assert.equal(await readFile(target, "utf8"), "conflict");
  await writeFile(target, original);
  await verify(await retry(), "accepted");
});

test("Codex CLI resumes when only the empty private review directory remains", async t => {
  const { local, quarantine, retry, verify } = await interruptedQuarantine(t);
  await rm(path.join(quarantine, "state.json"));
  await rm(path.join(local, "candidate.patch"));
  await rm(path.join(local, "host-review-packet.json"));
  await verify(await retry(), "accepted");
  await assert.rejects(access(quarantine), { code: "ENOENT" });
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
