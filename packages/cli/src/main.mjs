import { lstat, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { asDelegationError, DelegationError } from "../../contracts/src/errors.mjs";
import { redact } from "../../core/src/redact.mjs";

const SUPPORT_MATRIX_PATH = fileURLToPath(new URL("../../../support-matrix.json", import.meta.url));
const WORKBUDDY_ROUTES = Object.freeze({ "codex-workbuddy": "mainland", "codex-workbuddy-ai": "international" });

function usage() {
  return [
    "Usage:",
    "  relaypact support",
    "  relaypact doctor [--route <codex-codex|codex-pi|codex-cursor>] [--executor <pi-or-cursor-path>]",
    "  relaypact run-codex --envelope <file> --profiles <file> --state-root <dir> --host-instance <id>",
    "  relaypact correct-codex --task-root <dir> --profiles <file> --prompt <file>",
    "  relaypact decide-codex --task-root <dir> --profiles <file> --action <accept|reject|abandon> --actor <id> --archive-root <dir>",
    "  relaypact run-workbuddy --edition <mainland|international> --model <model-id> --envelope <file> [--app <app-path>] [--read-only]  # experimental",
    "  relaypact doctor --route codex-workbuddy --edition mainland [--model <model-id>] [--app <app-path>]",
    "  relaypact doctor --route codex-workbuddy-ai --edition international [--model <model-id>] [--app <app-path>]",
    "  relaypact run-pi --envelope <file> [--executor <pi-path>]  # experimental",
    "  relaypact run-cursor --envelope <file> [--executor <cursor-path>] [--read-only] [--state-root <dir> --host-instance <id>]  # experimental",
    "  relaypact correct-cursor --task-root <dir> --prompt <file> [--executor <cursor-path>]  # experimental",
    "  relaypact decide-cursor --task-root <dir> --action <accept|reject|abandon> --actor <id> --archive-root <dir> [--retire-stale-review [--checkpoint-evidence <private-json>]]  # experimental; retirement requires abandon"
  ].join("\n");
}

function parseArgs(argv) {
  if (argv[0] === "run") {
    throw new Error(`The ambiguous 'run' command was removed before 0.1.0. Use 'run-pi' explicitly. ${usage()}`);
  }
  if (!["support", "doctor", "run-workbuddy", "run-pi", "run-cursor", "correct-cursor", "decide-cursor", "run-codex", "correct-codex", "decide-codex"].includes(argv[0])) throw new Error(usage());
  const command = argv[0];
  const options = {};
  for (let index = 1; index < argv.length; index += 1) {
    const key = argv[index];
    const value = argv[index + 1];
    if (key === "--retire-stale-review") {
      options.retireStaleReview = true;
      continue;
    }
    if (key === "--read-only") {
      options.readOnly = true;
      continue;
    }
    if (key === "--envelope" && value) options.envelope = value;
    else if (key === "--edition" && value) options.edition = value;
    else if (key === "--model" && value) options.model = value;
    else if (key === "--app" && value) options.appPath = value;
    else if (key === "--executor" && value) options.executor = value;
    else if (key === "--route" && value) options.route = value;
    else if (key === "--profiles" && value) options.profiles = value;
    else if (key === "--state-root" && value) options.stateRoot = value;
    else if (key === "--host-instance" && value) options.hostInstanceId = value;
    else if (key === "--task-root" && value) options.taskRoot = value;
    else if (key === "--prompt" && value) options.prompt = value;
    else if (key === "--action" && value) options.action = value;
    else if (key === "--actor" && value) options.actor = value;
    else if (key === "--archive-root" && value) options.archiveRoot = value;
    else if (key === "--checkpoint-evidence" && value && !options.checkpointEvidence) options.checkpointEvidence = resolve(value);
    else throw new Error(`Unknown or incomplete argument: ${key}. ${usage()}`);
    index += 1;
  }
  if (command === "support" && argv.length !== 1) throw new Error(usage());
  if (options.checkpointEvidence && (command !== "decide-cursor" || options.action !== "abandon" || !options.retireStaleReview)) throw new Error("--checkpoint-evidence requires decide-cursor --action abandon --retire-stale-review.");
  if (options.retireStaleReview && (command !== "decide-cursor" || options.action !== "abandon")) {
    throw new Error("--retire-stale-review requires decide-cursor --action abandon.");
  }
  if (command === "doctor") {
    options.route ??= "codex-codex";
    if (!["codex-codex", "codex-pi", "codex-cursor", ...Object.keys(WORKBUDDY_ROUTES)].includes(options.route)) throw new Error(usage());
    if (options.executor && !["codex-pi", "codex-cursor"].includes(options.route)) throw new Error(usage());
  }
  const workbuddy = command === "run-workbuddy" || (command === "doctor" && Object.hasOwn(WORKBUDDY_ROUTES, options.route));
  if (workbuddy) {
    if (!["mainland", "international"].includes(options.edition)) throw new Error("WorkBuddy requires --edition mainland or international.");
    if (command === "doctor" && WORKBUDDY_ROUTES[options.route] !== options.edition) throw new Error("The WorkBuddy route and edition must match.");
    const allowed = new Set(command === "doctor" ? ["route", "edition", "model", "appPath"] : ["edition", "model", "appPath", "envelope", "readOnly"]);
    if (Object.keys(options).some((key) => !allowed.has(key))) throw new Error("Unsupported option for the selected WorkBuddy route.");
    if (command === "run-workbuddy" && (!options.envelope || !options.model)) throw new Error(usage());
  } else if (options.edition || options.model || options.appPath) throw new Error(usage());
  if (command === "run-pi" && !options.envelope) throw new Error(usage());
  if (command === "run-cursor" && !options.envelope) throw new Error(usage());
  if (command === "run-cursor" && Boolean(options.stateRoot) !== Boolean(options.hostInstanceId)) throw new Error(usage());
  if (!["run-cursor", "run-workbuddy"].includes(command) && options.readOnly) throw new Error(usage());
  if (command === "correct-cursor" && (!options.taskRoot || !options.prompt)) throw new Error(usage());
  if (
    command === "decide-cursor" &&
    (!options.taskRoot || !["accept", "reject", "abandon"].includes(options.action) || !options.actor || !options.archiveRoot)
  ) throw new Error(usage());
  if (command === "run-codex" && (!options.envelope || !options.profiles || !options.stateRoot || !options.hostInstanceId)) throw new Error(usage());
  if (command === "correct-codex" && (!options.taskRoot || !options.profiles || !options.prompt)) throw new Error(usage());
  if (
    command === "decide-codex" &&
    (!options.taskRoot || !options.profiles || !["accept", "reject", "abandon"].includes(options.action) || !options.actor || !options.archiveRoot)
  ) throw new Error(usage());
  return { command, ...options };
}

async function readBoundedText(file, maximumBytes, label) {
  const absolute = resolve(file);
  const info = await lstat(absolute);
  if (!info.isFile() || info.isSymbolicLink() || info.size > maximumBytes) {
    throw new Error(`${label} must be a bounded regular file.`);
  }
  return readFile(absolute, "utf8");
}

async function readJson(file) {
  return JSON.parse(await readBoundedText(file, 4 * 1024 * 1024, "JSON input"));
}

async function supportSummary() {
  const matrix = await readJson(SUPPORT_MATRIX_PATH);
  return {
    schemaVersion: matrix.schemaVersion,
    routes: matrix.routes.map((route) => ({
      id: route.id,
      executionHarness: route.executionHarness,
      status: route.status,
      rootPluginActivation: route.rootPluginActivation,
      prerequisites: route.prerequisites,
      deterministicCheck: route.deterministicCheck,
      liveSmoke: route.liveSmoke
    }))
  };
}

async function runCodex(options) {
  const [{ prepareCodexDelegation, executeCodexDelegation }, { buildHostReviewPacket, persistPendingReview }] = await Promise.all([
    import("../../adapter-codex-codex/src/controller.mjs"),
    import("../../host-codex/src/review.mjs")
  ]);
  const envelope = await readJson(options.envelope);
  const profileRegistry = await readJson(options.profiles);
  const prepared = await prepareCodexDelegation({
    envelope,
    profileRegistry,
    stateRoot: resolve(options.stateRoot),
    hostInstanceId: options.hostInstanceId
  });
  const execution = await executeCodexDelegation(prepared);
  const review = await buildHostReviewPacket(prepared, execution);
  const evidence = await persistPendingReview(prepared, review);
  return { taskRoot: prepared.capsule.taskRoot, statePath: prepared.statePath, evidence, reviewPacket: review.packet };
}

async function correctCodex(options) {
  const [{ correctCodexDelegation, loadCodexDelegation }, { buildHostReviewPacket, persistPendingReview }] = await Promise.all([
    import("../../adapter-codex-codex/src/controller.mjs"),
    import("../../host-codex/src/review.mjs")
  ]);
  const profileRegistry = await readJson(options.profiles);
  const prepared = await loadCodexDelegation(resolve(options.taskRoot), profileRegistry);
  const state = await readJson(prepared.statePath);
  const prompt = await readBoundedText(options.prompt, 64 * 1024, "Correction prompt");
  const execution = await correctCodexDelegation(prepared, {
    taskId: state.taskId,
    profileFingerprint: state.profileFingerprint,
    capsuleBaseline: state.capsuleBaseline,
    contextManifestFingerprint: state.contextManifestFingerprint,
    priorResultIdentity: state.resultIdentity,
    prompt
  });
  const review = await buildHostReviewPacket(prepared, execution);
  const evidence = await persistPendingReview(prepared, review);
  return { taskRoot: prepared.capsule.taskRoot, statePath: prepared.statePath, evidence, reviewPacket: review.packet };
}

async function decideCodex(options) {
  const [{ loadCodexDelegation }, actions] = await Promise.all([
    import("../../adapter-codex-codex/src/controller.mjs"),
    import("../../host-codex/src/actions.mjs")
  ]);
  try {
    return await decideWithEvidence(options, loadCodexDelegation, actions);
  } catch (error) {
    throw actions.codexDecisionError(error);
  }
}

async function decideWithEvidence(options, loadCodexDelegation, { retryCodexCleanup, finishCodexDecision, recordTerminalDecision }) {
  const profileRegistry = await readJson(options.profiles);
  const taskRoot = resolve(options.taskRoot);
  const request = { action: options.action, actor: options.actor, archiveRoot: resolve(options.archiveRoot) };
  const recovered = await retryCodexCleanup(taskRoot, profileRegistry, request);
  if (recovered) return recovered;
  const prepared = await loadCodexDelegation(taskRoot, profileRegistry);
  const state = await readJson(prepared.statePath);
  if (state.terminalArchive) return finishCodexDecision(prepared, request);
  if (["accepted", "rejected", "abandoned"].includes(state.lifecycleState)) {
    throw new DelegationError("cleanup_refused", "The terminal task lacks signed recovery evidence. Keep it for manual review.");
  }
  const suffix = String(state.correctionSequence);
  const evidenceRoot = resolve(prepared.capsule.taskRoot, "evidence");
  const review = {
    packet: await readJson(resolve(evidenceRoot, `host-review-packet-${suffix}.json`)),
    candidatePatch: await readBoundedText(resolve(evidenceRoot, `candidate-${suffix}.patch`), 64 * 1024 * 1024, "Candidate patch")
  };
  await recordTerminalDecision(prepared, review, request.action, request.actor, { archiveRoot: request.archiveRoot });
  return finishCodexDecision(prepared, request);
}

async function runWorkBuddy(options) {
  const { runDelegation } = await import("../../adapter-codex-workbuddy/src/run-delegation.mjs");
  return runDelegation(await readJson(options.envelope), {
    edition: options.edition, model: options.model, appPath: options.appPath, readOnly: options.readOnly === true
  });
}

async function runPi(options) {
  const { runDelegation } = await import("../../adapter-codex-pi/src/run-delegation.mjs");
  const envelope = await readJson(options.envelope);
  return runDelegation(envelope, { executorCommand: options.executor });
}

async function runCursor(options) {
  const { runDelegation } = await import("../../adapter-codex-cursor/src/run-delegation.mjs");
  const envelope = await readJson(options.envelope);
  return runDelegation(envelope, {
    executorCommand: options.executor,
    readOnly: options.readOnly === true,
    stateRoot: options.stateRoot ? resolve(options.stateRoot) : undefined,
    hostInstanceId: options.hostInstanceId
  });
}

async function correctCursor(options) {
  const { correctDelegation } = await import("../../adapter-codex-cursor/src/run-delegation.mjs");
  const prompt = await readBoundedText(options.prompt, 64 * 1024, "Correction prompt");
  return correctDelegation(resolve(options.taskRoot), prompt, { executorCommand: options.executor });
}

async function decideCursor(options) {
  const { decideDelegation } = await import("../../adapter-codex-cursor/src/run-delegation.mjs");
  return decideDelegation(
    resolve(options.taskRoot),
    options.action,
    options.actor,
    resolve(options.archiveRoot),
    { retireStaleReview: options.retireStaleReview === true, checkpointEvidence: options.checkpointEvidence }
  );
}

// Command status describes execution or the requested operation, never acceptance.
export function exitCodeForResult(command, result) {
  if (command === "doctor") return result.state === "blocked" ? 1 : 0;
  let status;
  if (["run-codex", "correct-codex"].includes(command)) {
    if (result.reviewPacket?.lifecycleState === "failed") return 1;
    status = result.reviewPacket?.executorSelfReport?.status;
  } else if (["run-cursor", "correct-cursor"].includes(command)) {
    status = result.review?.executionResult?.status ?? result.status;
  } else if (["run-pi", "run-workbuddy"].includes(command)) {
    status = result.status;
  } else return 0;
  return status === "completed" ? 0 : status === "blocked" ? 2 : 1;
}

export async function runCli(argv, io = process, runtime = {}) {
  try {
    const options = parseArgs(argv);
    let result;
    if (options.command === "support") result = await supportSummary();
    else if (options.command === "doctor") {
      if (Object.hasOwn(WORKBUDDY_ROUTES, options.route)) {
        const { discoverWorkBuddy } = await import("../../executor-workbuddy/src/executor.mjs");
        const readiness = await discoverWorkBuddy({ ...runtime.doctor, edition: options.edition, model: options.model, appPath: options.appPath });
        result = { ...readiness, status: readiness.state === "available" ? "completed" : "blocked" };
      } else if (options.route === "codex-cursor") {
        const { runCursorDoctor } = await import("./doctor.mjs");
        result = await runCursorDoctor({ ...runtime.doctor, executorCommand: options.executor });
      } else if (options.route === "codex-pi") {
        const { runPiDoctor } = await import("./doctor.mjs");
        result = await runPiDoctor({ ...runtime.doctor, executorCommand: options.executor });
      } else {
        const { runDoctor } = await import("./doctor.mjs");
        result = await runDoctor(runtime.doctor);
      }
    }
    else if (options.command === "run-workbuddy") result = await runWorkBuddy(options);
    else if (options.command === "run-pi") result = await runPi(options);
    else if (options.command === "run-cursor") result = await runCursor(options);
    else if (options.command === "correct-cursor") result = await correctCursor(options);
    else if (options.command === "decide-cursor") result = await decideCursor(options);
    else if (options.command === "run-codex") result = await runCodex(options);
    else if (options.command === "correct-codex") result = await correctCodex(options);
    else result = await decideCodex(options);
    io.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    io.exitCode = exitCodeForResult(options.command, result);
  } catch (error) {
    const safe = asDelegationError(error);
    io.stderr.write(`${JSON.stringify({
      schemaVersion: "1.0.0",
      status: "failed",
      error: { code: safe.code, message: redact(safe.message) }
    }, null, 2)}\n`);
    io.exitCode = 1;
  }
}
