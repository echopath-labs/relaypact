import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, realpath, rename, rmdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { DelegationError } from "../../contracts/src/errors.mjs";
import { keyedFingerprint } from "../../core/src/signed-state.mjs";
import { snapshotFilesystem } from "../../core/src/filesystem-evidence.mjs";
import { IMMUTABLE_PRIVATE_CONTROL_PATHS, cleanupCapsule, removeQuarantinedCapsule } from "../../executor-codex/src/capsule.mjs";
import { resolveWorkerProfile } from "../../executor-codex/src/profile.mjs";
import { bindReviewIdentity, buildHostReviewPacket, verifyReviewIdentity } from "./review.mjs";
import { taskStateStore, transitionTaskStateMatching } from "../../executor-codex/src/state.mjs";

const TERMINAL_ACTIONS = {
  accept: { state: "accepted", status: "accepted" },
  reject: { state: "rejected", status: "rejected" },
  abandon: { state: "abandoned", status: "abandoned" }
};

function ensureActor(actor) {
  if (typeof actor !== "string" || actor.trim().length === 0) {
    throw new DelegationError("host_actor_required", "A host or human decision-maker identity is required.");
  }
}

function stateExpectations(prepared, identity) {
  return {
    taskId: prepared.envelope.taskId,
    lifecycleState: "awaiting_review",
    stateRevision: identity.stateRevision,
    correctionSequence: identity.correctionSequence,
    resultIdentity: identity.resultIdentity,
    privateControlFingerprint: identity.privateControlFingerprint
  };
}

// Never echo filesystem errors. They can contain local paths, task content or actor input.
function storageError(code, error) {
  const remedy = ["ENOSPC", "EDQUOT"].includes(error.code) ? "Free disk space or check your quota."
    : ["EACCES", "EPERM", "EROFS"].includes(error.code) ? "Check write access to private storage."
    : "Check private storage and permissions.";
  const retry = "Retry the identical decide-codex command on this host with the original task, profile, action, actor and archive directory. Do not rerun the worker.";
  const guidance = {
    decision_not_recorded: "No decision was recorded. The review remains pending.",
    archive_pending: "The decision is recorded. Archive completion is unconfirmed.",
    cleanup_pending: "The decision is recorded and the archive was verified. Cleanup is unconfirmed."
  };
  return new DelegationError(code, `${guidance[code]} ${remedy} ${retry}`);
}

function unknownDecisionError() {
  return new DelegationError("decision_status_unknown",
    "Could not verify the decision. Preserve task and archive evidence for review. Do not change the decision or rerun the worker.");
}

// Only fixed decision diagnostics may cross the CLI boundary. Profile validation,
// Git and filesystem helpers can include untrusted field names or paths.
export function codexDecisionError(error) {
  if (!(error instanceof DelegationError)) return unknownDecisionError();
  if (["decision_not_recorded", "archive_pending", "cleanup_pending", "decision_status_unknown",
    "invalid_archive_root", "cleanup_refused", "stale_review", "acceptance_ineligible", "review_identity_mismatch",
    "host_actor_required", "invalid_host_action", "task_state_busy"].includes(error.code)) return error;
  return new DelegationError(error.code,
    "Could not verify the original task or profile. Preserve the evidence and check the original configuration before retrying.");
}

function archiveFailure(error) {
  if (error instanceof DelegationError) throw error;
  throw storageError("archive_pending", error);
}

function sameReviewBasis(supplied, rebuilt) {
  return ["stateRevision", "correctionSequence", "resultIdentity", "privateControlFingerprint"]
    .every(key => supplied.packet.reviewIdentity[key] === rebuilt.packet.reviewIdentity[key]) &&
    supplied.candidatePatch === rebuilt.candidatePatch &&
    JSON.stringify(supplied.packet.executorSelfReport) === JSON.stringify(rebuilt.packet.executorSelfReport) &&
    JSON.stringify(supplied.packet.hostObserved) === JSON.stringify(rebuilt.packet.hostObserved) &&
    supplied.packet.acceptance.eligible === rebuilt.packet.acceptance.eligible;
}

export async function recordTerminalDecision(prepared, review, action, actor, options = {}) {
  ensureActor(actor);
  const decision = TERMINAL_ACTIONS[action];
  if (!Object.hasOwn(TERMINAL_ACTIONS, action)) throw new DelegationError("invalid_host_action", "Host action must be accept, reject, or abandon.");
  const destination = options.archiveRoot === undefined ? null : await archiveDestination(options.archiveRoot, prepared, true);
  verifyReviewIdentity(review);
  if (review.packet.taskId !== prepared.envelope.taskId) {
    throw new DelegationError("review_identity_mismatch", "Review task identity does not match the prepared delegation.");
  }
  const beforeReview = await capsuleFingerprint(prepared.capsule);
  const authoritativeReview = await buildHostReviewPacket(prepared, {
    workerResult: review.packet.executorSelfReport,
    lifecycleError: null
  }, options);
  if (!sameReviewBasis(review, authoritativeReview)) {
    throw new DelegationError("stale_review", "Candidate or host evidence changed after review; rebuild the review before recording a terminal decision.");
  }
  if (action === "accept" && authoritativeReview.packet.acceptance.eligible !== true) {
    throw new DelegationError("acceptance_ineligible", "Host acceptance is refused because current host evidence is not eligible.");
  }
  const identity = verifyReviewIdentity(authoritativeReview);
  const packet = bindReviewIdentity({
    ...authoritativeReview.packet,
    lifecycleState: decision.state,
    acceptance: { status: decision.status, eligible: authoritativeReview.packet.acceptance.eligible, decidedBy: actor }
  }, authoritativeReview.candidatePatch, { ...identity, stateRevision: identity.stateRevision + 1 });
  const state = await transitionTaskStateMatching(
    prepared.statePath,
    decision.state,
    stateExpectations(prepared, identity),
    async () => {
      if (await capsuleFingerprint(prepared.capsule) !== beforeReview) {
        throw new DelegationError("stale_review", "The capsule changed during terminal review.");
      }
      const changes = { terminalReviewFingerprint: packet.reviewIdentity.fingerprint, terminalCapsuleFingerprint: beforeReview };
      if (destination) {
        // Keep uncommitted evidence private, including if the process dies before the state rename.
        const task = await archiveDestination(prepared.capsule.taskRoot, undefined, true);
        changes.terminalArchive = { destination, staged: await stageArchive(task, packet, authoritativeReview.candidatePatch) };
        // Host validation and staging may have outlived the original mount.
        const current = await archiveDestination(options.archiveRoot, prepared, true);
        if (current.root !== destination.root || current.rootId !== destination.rootId) {
          throw new DelegationError("invalid_archive_root", "The archive directory changed. No decision was recorded. Check the destination and retry.");
        }
      }
      return changes;
    }
  ).catch(async error => {
    if (error instanceof DelegationError) throw error;
    // A write can fail after state.json has been atomically replaced. Check the signed revision.
    const current = await taskStateStore(prepared.statePath).read().catch(() => null);
    if (current?.taskId === prepared.envelope.taskId && current.stateRevision === identity.stateRevision &&
        current.lifecycleState === "awaiting_review") throw storageError("decision_not_recorded", error);
    if (current?.terminalReviewFingerprint === packet.reviewIdentity.fingerprint &&
        current.stateRevision === packet.reviewIdentity.stateRevision) throw storageError("archive_pending", error);
    throw unknownDecisionError();
  });
  return { ...authoritativeReview, packet, state };
}

function refuse(message = "Terminal evidence or cleanup identity changed. Preserve the remaining files for manual review. Do not force cleanup.") {
  throw new DelegationError("cleanup_refused", message);
}

async function inspect(file) {
  try { return await lstat(file); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
}

function directoryId(info) {
  return info?.isDirectory() ? `${info.dev}:${info.ino}` : null;
}

async function capsuleFingerprint(capsule) {
  const id = directoryId(await inspect(capsule.capsuleRoot));
  if (!id || await realpath(capsule.capsuleRoot) !== capsule.capsuleRoot) refuse();
  const [files, controls] = await Promise.all([
    snapshotFilesystem(capsule.capsuleRoot, { maxBytes: capsule.filesystemEvidenceMaxBytes, exclude: [".git"] }),
    snapshotFilesystem(capsule.taskRoot, { selectedPaths: [
      ...IMMUTABLE_PRIVATE_CONTROL_PATHS, "control/private-control-baseline.json",
      path.basename(capsule.capsuleRoot) + "/.git"
    ] })
  ]);
  return digest(JSON.stringify([id, files.fingerprint, controls.fingerprint]));
}

function inside(root, child) {
  const relative = path.relative(root, child);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

async function archiveDestination(input, prepared, initial = false) {
  const info = path.isAbsolute(input) && await lstat(input).catch(() => null);
  const root = info && await realpath(input).catch(() => null);
  if (!root || !directoryId(info) || (prepared && (
    inside(prepared.capsule.taskRoot, root) || inside(prepared.repository.gitRoot, root)
  ))) {
    throw new DelegationError("invalid_archive_root", initial
      ? "This request did not record a decision. Use an existing real archive directory outside the task and source repository."
      : "Archive directory unavailable. Restore access to the original directory without replacing it. Retry the identical decide-codex command. Do not rerun the worker.");
  }
  return { root, rootId: directoryId(info) };
}

function archivePaths({ root, id, finalId = id }, staged = false) {
  const archivePath = path.join(root, staged ? `.review-${id}` : `review-${finalId}`);
  return {
    archivePath,
    packetPath: path.join(archivePath, "host-review-packet.json"),
    patchPath: path.join(archivePath, "candidate.patch")
  };
}

function digest(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function privateFileId(info) {
  if (!info?.isFile() || info.nlink !== 1 || (info.mode & 0o077)) refuse();
  return `${info.dev}:${info.ino}`;
}

async function checkUnchangedFile(file, before) {
  const after = await inspect(file);
  if (privateFileId(after) !== privateFileId(before) || after.size !== before.size ||
      after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) refuse();
}

async function verifiedText(file, size, hash, expectedId) {
  const info = await inspect(file);
  const id = privateFileId(info);
  // Older signed bindings have content digests but no per-file identities.
  if (info.size !== size || (expectedId !== undefined && id !== expectedId)) refuse();
  const bytes = await readFile(file);
  if (digest(bytes) !== hash) refuse();
  await checkUnchangedFile(file, info);
  return bytes.toString("utf8");
}

async function checkArchiveDirectory(binding, archivePath) {
  const info = await inspect(archivePath);
  if (!info || directoryId(info) !== binding.directoryId || (info.mode & 0o077) ||
      await realpath(archivePath) !== archivePath || directoryId(await inspect(binding.root)) !== binding.rootId) refuse();
}

async function verifyArchive(binding, staged = false) {
  const { archivePath, packetPath, patchPath } = archivePaths(binding, staged);
  await checkArchiveDirectory(binding, archivePath);
  const packet = JSON.parse(await verifiedText(packetPath, binding.packetBytes, binding.packetHash, binding.packetId));
  const candidatePatch = await verifiedText(patchPath, binding.patchBytes, binding.patchHash, binding.patchId);
  await checkArchiveDirectory(binding, archivePath);
  return { packet, candidatePatch };
}

async function discardStaging(binding, interrupted) {
  const { archivePath, packetPath, patchPath } = archivePaths(binding, true);
  await checkArchiveDirectory(binding, archivePath);
  const files = [
    [packetPath, binding.packetId, binding.packetBytes, binding.packetHash],
    [patchPath, binding.patchId, binding.patchBytes, binding.patchHash]
  ];
  const verified = [];
  // Check both files before deleting either. Only the interrupted write may be a prefix.
  for (const [file, id, size, hash] of files) {
    const info = await inspect(file);
    if (!id) {
      if (info) refuse();
      continue;
    }
    if (privateFileId(info) !== id) refuse();
    if (file === interrupted?.file) {
      const expected = Buffer.from(interrupted.content);
      if (info.size > expected.length) refuse();
      await verifiedText(file, info.size, digest(expected.subarray(0, info.size)), id);
    } else {
      await verifiedText(file, size, hash, id);
    }
    verified.push([file, info]);
  }
  for (const [file, info] of verified) {
    await checkArchiveDirectory(binding, archivePath);
    await checkUnchangedFile(file, info);
    await unlink(file);
  }
  await rmdir(archivePath).catch(() => {});
}

async function stageArchive(destination, packet, candidatePatch = "") {
  const packetText = `${JSON.stringify(packet, null, 2)}\n`;
  const binding = {
    ...destination, id: randomUUID(),
    packetBytes: Buffer.byteLength(packetText), packetHash: digest(packetText),
    patchBytes: Buffer.byteLength(candidatePatch), patchHash: digest(candidatePatch)
  };
  const { archivePath, packetPath, patchPath } = archivePaths(binding, true);
  if (directoryId(await inspect(binding.root)) !== binding.rootId || await realpath(binding.root) !== binding.root) refuse();
  await mkdir(archivePath, { mode: 0o700 });
  binding.directoryId = directoryId(await lstat(archivePath));
  if (!binding.directoryId || await realpath(archivePath) !== archivePath) refuse();
  for (const [file, key, content] of [[packetPath, "packetId", packetText], [patchPath, "patchId", candidatePatch]]) {
    try {
      const handle = await open(file, "wx", 0o600);
      try {
        binding[key] = privateFileId(await handle.stat());
        await handle.writeFile(content);
      } finally {
        await handle.close();
      }
    } catch (error) {
      await discardStaging(binding, { file, content });
      throw error;
    }
  }
  // Keep the staging directory intact if verification cannot confirm both files.
  await verifyArchive(binding, true);
  return binding;
}

function matchDecision(state, review) {
  const identity = verifyReviewIdentity(review);
  const { packet } = review;
  const failed = state.lifecycleState === "failed";
  if (packet.taskId !== state.taskId || packet.lifecycleState !== state.lifecycleState ||
      packet.acceptance.status !== (failed ? "pending" : state.lifecycleState) ||
      (!failed && (!packet.acceptance.decidedBy || state.terminalReviewFingerprint !== identity.fingerprint)) ||
      state.stateRevision !== identity.stateRevision || state.correctionSequence !== identity.correctionSequence ||
      state.resultIdentity !== identity.resultIdentity || state.privateControlFingerprint !== identity.privateControlFingerprint) {
    throw new DelegationError("stale_review", "Terminal review no longer matches current task state.");
  }
}

function matchRequest(binding, destination, packet, request) {
  if (binding.root !== destination.root || binding.rootId !== destination.rootId ||
      (request.action && (TERMINAL_ACTIONS[request.action]?.state !== packet.lifecycleState ||
       request.actor !== packet.acceptance.decidedBy))) {
    refuse("Request conflicts with the recorded decision. Verify the original task, profile, action, actor and archive directory. Do not force cleanup.");
  }
}

async function storeReceipt(store, statePath, receipt) {
  const signature = await keyedFingerprint(statePath, "codex-terminal-cleanup-v1", receipt);
  const temporary = `${store.recoveryPath}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify({ receipt, signature }), { flag: "wx", mode: 0o600 });
    await rename(temporary, store.recoveryPath);
  } catch (error) {
    if (error.code !== "EEXIST") await unlink(temporary).catch(() => {});
    throw error;
  }
}

async function readReceipt(store, statePath) {
  const info = await inspect(store.recoveryPath);
  if (!info?.isFile() || info.size > 65536 || (info.mode & 0o077) || info.nlink !== 1) refuse();
  const text = await readFile(store.recoveryPath, "utf8");
  let record;
  try { record = JSON.parse(text); } catch { refuse(); }
  const { receipt, signature } = record ?? {};
  if (!receipt || signature !== await keyedFingerprint(statePath, "codex-terminal-cleanup-v1", receipt)) refuse();
  return receipt;
}

async function verifyQuarantinedEvidence(root, store, { binding, pending }, resuming) {
  // Two-step callers can archive directly without creating a task-local copy.
  if (!binding.finalId) return;
  let local = pending.privateStage;
  const stateFile = path.join(root, "state.json");
  const stateInfo = await inspect(stateFile);
  if (stateInfo) {
    privateFileId(stateInfo);
    const state = JSON.parse(await readFile(stateFile, "utf8"));
    await store.verify(state).catch(() => refuse());
    if (state.integrity !== pending.integrity || !state.terminalArchive?.staged) refuse();
    local = state.terminalArchive.staged;
    await checkUnchangedFile(stateFile, stateInfo);
  } else if (!resuming) refuse();

  // Older receipts retain the staging name and content digests. External file
  // identities belong to a separate copy and must never be used for this one.
  if (local && local.id !== binding.finalId) refuse();
  const { archivePath, packetPath, patchPath } = archivePaths({ root, id: binding.finalId }, true);
  const dir = await inspect(archivePath);
  if (!dir && resuming) return;
  if (!dir?.isDirectory() || (dir.mode & 0o077) || await realpath(archivePath) !== archivePath ||
      (local && directoryId(dir) !== local.directoryId)) refuse();
  const expected = local ?? binding;
  const checked = [];
  for (const [file, size, hash, id] of [
    [packetPath, expected.packetBytes, expected.packetHash, local?.packetId],
    [patchPath, expected.patchBytes, expected.patchHash, local?.patchId]
  ]) {
    const info = await inspect(file);
    if (info) await verifiedText(file, size, hash, id);
    else if (!resuming) refuse();
    checked.push([file, info]);
  }
  // Reading the second file may have outlived the first file or its absence.
  for (const [file, info] of checked) {
    if (info) await checkUnchangedFile(file, info);
    else if (await inspect(file)) refuse();
  }
  const current = await inspect(archivePath);
  if (directoryId(current) !== directoryId(dir) || (current.mode & 0o077)) refuse();
}

// The receipt lives beside the integrity key so partial task deletion cannot destroy the retry instructions.
async function completeCleanup(store, statePath, receipt, request, destination) {
  const { binding, pending } = receipt;
  const taskRoot = path.dirname(statePath);
  const quarantine = `${taskRoot}.cleanup-${binding.id}`;
  const stagedPath = archivePaths(binding, true).archivePath;
  const finalPath = archivePaths(binding).archivePath;
  const staged = await inspect(stagedPath);
  const { packet } = await verifyArchive(binding, Boolean(staged));
  matchRequest(binding, destination, packet, request);
  const original = await inspect(taskRoot);
  const moved = await inspect(quarantine);
  if ((original && moved) || (!pending && (original || moved))) refuse();
  if (pending) {
    const { capsule, gitRoot, integrity, fingerprint } = pending;
    if (capsule.taskRoot !== taskRoot) refuse();
    if (original) {
      if (!original.isDirectory()) refuse();
      const state = await store.read();
      if (state.integrity !== integrity) refuse();
      const privateStage = state.terminalArchive?.staged;
      let removed = false;
      if (capsule.mode === "trusted-worktree") {
        const worktree = await inspect(capsule.capsuleRoot);
        const registration = await inspect(capsule.gitControl.gitDir);
        if (!worktree && !registration && !staged) removed = true;
        else if (!worktree?.isDirectory() || !registration?.isDirectory()) refuse();
      }
      if (!removed && fingerprint && await capsuleFingerprint(capsule) !== fingerprint) refuse();
      if (staged) {
        if (await inspect(finalPath)) refuse();
        if (privateStage) await verifyArchive(privateStage, true);
        await rename(stagedPath, finalPath);
        await verifyArchive(binding);
        if (fingerprint && await capsuleFingerprint(capsule) !== fingerprint) refuse();
      }
      // The capsule fingerprint excludes the task-local archive. It can change during publication.
      if (privateStage) await verifyArchive(privateStage, true);
    } else if (staged) refuse();
    try {
      const verifyEvidence = root => verifyQuarantinedEvidence(root, store, receipt, Boolean(moved));
      if (original) await cleanupCapsule(capsule, { gitRoot }, binding.id, verifyEvidence);
      else if (moved) await removeQuarantinedCapsule(capsule, binding.id, verifyEvidence);
      await storeReceipt(store, statePath, { ...receipt, pending: null });
    } catch (error) {
      if (error instanceof DelegationError && error.code !== "git_error") throw error;
      if (error instanceof SyntaxError) refuse();
      throw storageError("cleanup_pending", error);
    }
  } else if (staged) refuse();
  return { action: request.action, lifecycleState: packet.lifecycleState, acceptance: packet.acceptance, archive: archivePaths(binding) };
}

export async function retryCodexCleanup(taskRoot, profileRegistry, request) {
  const parent = await realpath(path.dirname(taskRoot));
  const statePath = path.join(parent, path.basename(taskRoot), "state.json");
  const store = taskStateStore(statePath);
  if ((await inspect(taskRoot))?.isSymbolicLink()) refuse();
  if (!await inspect(store.recoveryPath)) return null;
  return store.withLock(async () => {
    const receipt = await readReceipt(store, statePath);
    const profile = resolveWorkerProfile(profileRegistry, receipt.profileName);
    if (receipt.profileFingerprint !== profile.fingerprint) refuse();
    return completeCleanup(store, statePath, receipt, request, await archiveDestination(request.archiveRoot)).catch(archiveFailure);
  });
}

export async function finishCodexDecision(prepared, request, decidedReview) {
  const { capsule, repository, statePath } = prepared;
  const store = taskStateStore(statePath);
  let recorded = false;
  return store.withLock(async ({ read }) => {
    const state = await read();
    if (capsule.taskId !== state.taskId || prepared.envelope.taskId !== state.taskId ||
        statePath !== path.join(capsule.taskRoot, "state.json") ||
        !["accepted", "rejected", "abandoned", "failed"].includes(state.lifecycleState)) refuse();
    recorded = Boolean(state.terminalReviewFingerprint);
    const destination = await archiveDestination(request.archiveRoot, prepared);
    if (decidedReview) matchDecision(state, decidedReview);
    if (await inspect(store.recoveryPath)) {
      const receipt = await readReceipt(store, statePath);
      if (receipt.pending?.integrity !== state.integrity) refuse();
      return completeCleanup(store, statePath, receipt, request, destination);
    }
    if (!state.terminalArchive && !decidedReview) refuse();
    // Two-step library callers can supply the destination after recording the decision.
    const review = state.terminalArchive ? await verifyArchive(state.terminalArchive.staged, true) : decidedReview;
    matchDecision(state, review);
    matchRequest(state.terminalArchive?.destination ?? destination, destination, review.packet, request);
    const finalId = state.terminalArchive?.staged.id;
    if (finalId && await inspect(archivePaths({ ...destination, id: finalId }).archivePath)) refuse();
    const binding = await stageArchive(destination, review.packet, review.candidatePatch ?? "");
    if (finalId) binding.finalId = finalId;
    const receipt = {
      binding, profileName: state.profileName, profileFingerprint: state.profileFingerprint,
      pending: {
        integrity: state.integrity, gitRoot: repository.gitRoot, fingerprint: state.terminalCapsuleFingerprint ?? null,
        privateStage: state.terminalArchive?.staged ?? null,
        capsule: {
          taskId: state.taskId, taskRoot: capsule.taskRoot, taskRootIdentity: capsule.taskRootIdentity,
          mode: capsule.mode, capsuleRoot: capsule.capsuleRoot, gitControl: { gitDir: capsule.gitControl.gitDir },
          filesystemEvidenceMaxBytes: review.packet.hostObserved.filesystemEvidenceMaxBytes
        }
      }
    };
    try {
      await storeReceipt(store, statePath, receipt);
    } catch (error) {
      if (!await inspect(store.recoveryPath)) await discardStaging(binding);
      throw error;
    }
    return completeCleanup(store, statePath, await readReceipt(store, statePath), request, destination);
  }).catch(error => {
    if (!recorded) throw error;
    archiveFailure(error);
  });
}

export async function archiveAndCleanupTerminalTask(prepared, decidedReview, archiveRoot) {
  return (await finishCodexDecision(prepared, { archiveRoot }, decidedReview)).archive;
}
