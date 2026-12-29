# RelayPact

[English](README.md) | [简体中文](README.zh-CN.md)

RelayPact gives the Host Agent a stable reference for delegating bounded work
and judging delivery. The Host defines the agreement, keeps authority explicit,
checks actual evidence, handles deviations, and makes the acceptance decision
within the user's authority. Executor integrations supply the compatible
invocation and evidence tools for that work.

The [Host Skill](skills/relaypact/SKILL.md) states those shared requirements;
its references explain the selected tools only when needed. See
[eight review cases](examples/host-delegation-cases.md) for concrete expectations.
Codex is the admitted Host. Cursor and WorkBuddy are experimental executors.

The default root Plugin route is **Codex → Codex**. RelayPact
provides the workflow, isolation, evidence, and acceptance controls; execution
comes from an independent `codex exec` process in the user's existing Codex
CLI. No second Codex installation or executor package is required.

For this Codex-to-Codex route: **No additional executor installation is required.**

## WorkBuddy executors

Version 0.3.0 introduced experimental **Codex → WorkBuddy** (mainland) and
**Codex → WorkBuddy AI** (international) executor routes. Select the edition explicitly; each uses its own native desktop
configuration and requires one exact Host-selected model for each invocation.
The initial macOS route admits bundled CLI 2.137.1 and bounded
Read/Write tasks, with independent Host checks and fresh-task correction.
RelayPact preflights and passes that model without a configured fallback; it
does not change desktop defaults or claim account entitlement or pricing.
Shell execution and same-session continuation are not admitted. See the
[WorkBuddy invocation reference](skills/relaypact/references/workbuddy.md).

## Release status

- Release target: **v0.3.9**. Check [release availability](#install-the-versioned-release)
  before installing. [What changed](#changes-in-v039) covers Codex archive recovery
  and per-attempt measurements.
- Support: `codex-codex` is `public-preview`; `codex-pi` remains
  `experimental` and inactive; `codex-cursor` is source-included,
  `experimental`, and inactive at the root Plugin. WorkBuddy and WorkBuddy AI
  are also explicit, experimental executors.

[`support-matrix.json`](support-matrix.json) is authoritative. The Cursor route
must be selected explicitly and requires a compatible authenticated local Cursor
CLI. Cursor owns its authentication and model selection; RelayPact only observes
model metadata when Cursor reports it. Pi, Cursor, OpenCode CLI, OpenCodex, a
third-party provider, and any particular model are not prerequisites or
fallbacks for the Codex-to-Codex path.

Direct-workspace read-only invocations require `validation: []`. RelayPact
rejects repository validation commands before executor launch because they can
write caches or coverage; run those checks in an external read-only or
disposable environment.

Cursor's one-shot command remains pending-only. Its optional private state-root
mode adds signed persistent review, protected same-session correction, and an
explicit archived terminal decision without changing Cursor's model settings or
applying or reverting changes at the decision step. Direct execution can already
have modified the workspace. Persistent correction preserves the original read-only
or write authority and verifies the bound absolute Cursor launcher plus any
resolved shebang interpreter before resuming. A prepared task or a failed task with signed execution-completion evidence can
be explicitly abandoned and privately cleaned. Cleanup refuses a live execution
owner. An interrupted `running` task, or a legacy failed task without completion
evidence, returns `execution_stop_unverified` and retains private state. Host
exit alone does not prove that detached processes have stopped; automatic
recovery of such orphaned execution is not supported.

This preview is human-reviewed and is not intended for unattended or
production-critical use. Validated prerequisites are Node.js 20 or later, Git,
and Codex CLI 0.147.0 or later with both `codex --version` and
`codex exec --help` available. macOS is locally validated; Ubuntu is claimed
for a release only after its exact candidate passes public CI. Windows support
is not yet claimed.

## Five-minute start with v0.3.9

Before cloning, open the official [v0.3.9 GitHub Release](https://github.com/echopath-labs/relaypact/releases/tag/v0.3.9).
If it is missing, a draft or a prerelease, stop. Keep your existing installation
or follow the [v0.3.8 instructions](https://github.com/echopath-labs/relaypact/blob/v0.3.8/README.md).

Choose the prompt below or [install manually](#install-the-versioned-release).
For guided setup, send this to the coordinating Codex instance.

```text
Check https://github.com/echopath-labs/relaypact/releases/tag/v0.3.9 first.
Stop unless the official v0.3.9 Release is public and marked as a regular release.
Check Node.js 20+, Git, Codex CLI 0.147.0+ and codex exec --help.
Clone the v0.3.9 tag from https://github.com/echopath-labs/relaypact into a new
tools directory outside the target repository. Read README.md and the nearest
AGENTS.md. Require an annotated tag, HEAD equal to the peeled v0.3.9 commit SHA
and version 0.3.9 in both package.json and plugin.json. Stop on any mismatch.
Install the root Plugin from its local marketplace. Run the installed Skill's
support and doctor commands. Report the exact commit, versions, Plugin and Skill
discovery, Codex-to-Codex readiness and any remaining setup. Do not replace an
existing installation, read credentials, contact a model provider, start a
worker, change my project, commit, push or publish.
```

## Install the versioned release

Before cloning, open the official [v0.3.9 GitHub Release](https://github.com/echopath-labs/relaypact/releases/tag/v0.3.9).
If it is missing, a draft or a prerelease, stop. Keep your existing installation
or follow the [v0.3.8 instructions](https://github.com/echopath-labs/relaypact/blob/v0.3.8/README.md).

For a fresh install, run this block once in a tools directory outside your
project. It checks the public GitHub API without credentials, verifies the
annotated tag and both manifests, then registers the plugin. If a check
fails, stop. For an existing installation, follow the [upgrade steps](docs/manual-configuration.md#upgrade-or-replace-an-installation).

```bash
(
set -eu
node --input-type=module <<'NODE'
const response = await fetch("https://api.github.com/repos/echopath-labs/relaypact/releases/tags/v0.3.9", {
  redirect: "error", signal: AbortSignal.timeout(15000)
})
if (!response.ok) throw new Error("Cannot verify the v0.3.9 Release")
const release = await response.json()
if (release.tag_name !== "v0.3.9" || release.draft !== false ||
    release.prerelease !== false || !release.published_at) {
  throw new Error("Expected a public v0.3.9 Release")
}
NODE
git clone --branch v0.3.9 --depth 1 \
  https://github.com/echopath-labs/relaypact.git relaypact-v0.3.9
test "$(git -C relaypact-v0.3.9 cat-file -t refs/tags/v0.3.9)" = tag
test "$(git -C relaypact-v0.3.9 rev-parse --abbrev-ref HEAD)" = HEAD
checkout_commit="$(git -C relaypact-v0.3.9 rev-parse HEAD)"
release_commit="$(git -C relaypact-v0.3.9 rev-parse 'v0.3.9^{}')"
test "$checkout_commit" = "$release_commit"
printf 'RelayPact v0.3.9 %s\n' "$checkout_commit"
cd relaypact-v0.3.9
node -e 'const p=require("./package.json"),q=require("./plugin.json"); if(p.version!=="0.3.9"||q.version!==p.version) process.exit(1)'
codex plugin marketplace add "$PWD" --json
codex plugin add relaypact@relaypact-local --json
codex plugin list --marketplace relaypact-local --json
)
```

Start a new Codex task and confirm that `$relaypact` appears. Follow [Minute 2 of the quickstart](docs/agent-quickstart.md#minute-2-start-a-fresh-codex-task)
to verify `support` and `doctor` before a first delegation. The earlier
`v0.1.2`, `v0.1.1` and `v0.1.0` tags remain available for historical installs.

An official repository tag is a version selector, **not an independent
cryptographic guarantee**. Compare a full commit SHA only when it came through
a separate trusted channel.

To dogfood mutable current source instead, keep the development-only path
distinct from the released installation and record its exact commit. A `main`
checkout includes only merged work, not every revision described by a candidate
branch or uncommitted working tree:

```bash
git clone --branch main --depth 1 \
  https://github.com/echopath-labs/relaypact.git relaypact-current-source
git -C relaypact-current-source rev-parse HEAD
```

## The lifecycle in one minute

For the Codex capsule route, the candidate stays separate from the source:

`completed` != `accept` != `apply`:

1. `completed` is the executor's result plus candidate evidence. It remains
   pending independent host review.
2. `accept` is an explicit host or human terminal decision after reviewing the
   actual patch, scope, validation, credential safety, and residual risk. The
   patch is still unapplied.
3. `apply` is a later, separately authorized source mutation after the accepted
   archive and current source base are rechecked.

Commit, push, tag, GitHub Release, package publication, and deployment are
further separate actions. Acceptance grants none of these permissions; existing
applicable user authorization can be reused without asking again.

Cursor and Pi use direct workspace execution: changes may already exist before
review. Acceptance does not apply a separate capsule patch and rejection does
not revert the workspace. One-shot results remain pending at the tool level;
only supported persistent modes can record a tool terminal decision.

## Safety and observability

- Credentials stay in host-managed configuration or environment grants, never
  in task envelopes, examples, or public documentation.
- The executor receives only declared context and write authority. A read-only
  path is readable, omitted from writable paths, and not forbidden.
- Route or context failure is fail-closed; RelayPact never silently falls back
  to Pi, Cursor, another harness, provider, or model.
- Host review keeps `relaypactPromptBytes`, `relaypactResultSchemaBytes`, and
  `relaypactDeclaredInputBytes` separate from selected context bytes and
  provider-reported tokens. They are not token, quota, cost, or hidden-harness
  estimates.
- An independent executor makes a separate model request and may consume
  additional quota or cost.
- This is not an operating-system security sandbox. Read
  [SECURITY.md](SECURITY.md) before using untrusted code or credentials.

## Install lifecycle and documentation

- [5-minute getting started](docs/agent-quickstart.md)
- [5 分钟开始使用](docs/agent-quickstart.zh-CN.md)
- [Install, version verification, upgrade, uninstall, troubleshooting, and CLI reference](docs/manual-configuration.md)
- [Codex-to-Codex adapter reference](packages/adapter-codex-codex/README.md)
- [Experimental Codex-to-Cursor adapter reference](packages/adapter-codex-cursor/README.md)
- [Experimental Codex-to-Pi adapter reference](packages/adapter-codex-pi/README.md)
- [Examples](examples/README.md)
- [Release checklist](RELEASING.md)
- [Contribution guide](CONTRIBUTING.md)
- [NOTICE](NOTICE) and [Apache License 2.0](LICENSE) (`Apache-2.0`)

## Changes in v0.3.9

- An invalid archive destination leaves a Codex review pending. For
  `archive_pending` or `cleanup_pending`, resolve the storage problem and
  retry the original decision command. The worker does not run again.
- If remaining evidence has changed, cleanup stops. Preserve both the
  private task data and the external archive for inspection.
- Reloaded reviews and archives retain event counts, worker duration and
  reported token usage for the current attempt. A correction replaces those
  measurements. A measured zero stays zero, and missing values stay unavailable.

See the [retry instructions](docs/manual-configuration.md#retry-an-interrupted-codex-decision)
for error codes and older tasks, and the [changelog](CHANGELOG.md) for compatibility notes.

## Development validation

```bash
npm ci --ignore-scripts
npm run check:codex-codex
npm run check:codex-pi
npm run check:codex-cursor
npm run check
```

The default suite is deterministic and offline. Cursor and Pi readiness can be
probed without a model request; real Codex, Cursor execution, Pi, router, and provider
smokes are opt-in and may consume local resources or account quota.

## Large repository evidence

Adapters inspect ignored and untracked content as well as Git changes. The default
filesystem evidence budget is 512 MiB; installed monorepos can exceed it even
with clean Git status. Version 0.3.2 adds explicit Host configuration through
`execution.filesystemEvidenceMaxBytes` (up to 8 GiB), retained throughout the task.
See [the budget reference](skills/relaypact/references/task-envelope.md#filesystem-evidence-budget)
for configuration, costs and remaining limits. Version 0.3.4 separately allows
up to 64 MiB of machine-readable Git stdout; that fixed bound is not expanded by
the filesystem budget. Version 0.3.1 keeps the fixed filesystem limit.
