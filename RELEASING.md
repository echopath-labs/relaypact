# Release Checklist

Use this checklist to verify the 0.3.9 documentation, candidate tree and
distribution. Obtain explicit authorization for each Git or release action.
The package remains private on npm.

## Candidate Validation

From a clean candidate repository with Node.js 20 or later and Git:

```bash
npm ci --ignore-scripts
npm run check
RELAYPACT_CODEX_PLUGIN_SMOKE=1 npm run smoke:codex-plugin
npm pack --dry-run --json
```

`public-files.json` is the exact reviewed public-tree manifest. Any added,
removed, or renamed public file requires an intentional manifest update. The
sole GitHub workflow must also match the reviewed byte digest enforced by the
package validator; changing that digest is a separate security-review event.

The private development workspace additionally runs its exact public allowlist,
sensitive-content, retained-history, clean-clone, OpenSpec, OpenDomain, and
source-backed security-review gates. Raw private scan or dogfood evidence must
not be copied into this repository.

The release candidate must have a post-remediation scan against the exact tree,
no unresolved high-severity finding, no undispositioned medium-severity finding,
and passing adversarial regressions for environment isolation, Git-control
tampering, ignored-file evidence, output truncation, hard timeouts, result
redaction, context budgets and queue pressure, profile projection, concurrent
state changes, archive symlinks, and correction-state validation. Third-party
CI actions must remain pinned to reviewed full commit identifiers.

The candidate `LICENSE` must contain the reviewed Apache License 2.0 text,
`NOTICE` must retain the EchoPath Labs attribution, and `package.json`,
`plugin.json`, both README language entries, and contribution guidance must use
the exact SPDX identifier `Apache-2.0`. License drift is a release blocker.

## 0.3.9 release-time documentation closeout

The checked-in metadata describes 0.3.9 Release, dated 2026-12-28.
This is the human-approved release date for the changelog. Confirm actual
availability on the [official v0.3.9 GitHub Release](https://github.com/echopath-labs/relaypact/releases/tag/v0.3.9).
Until the regular release is public and the annotated tag is verifiable,
keep [v0.3.8](https://github.com/echopath-labs/relaypact/releases/tag/v0.3.8)
as the installation and support fallback. If a tag exists without the Release,
stop the v0.3.9 installation. Never substitute a checkout of `main`.

1. Verify `chasechou007` and the exact repository `echopath-labs/relaypact`.
   Start from the current `main`. Record the base, reviewed tree and full diff.
   Confirm the release date, scope and authority again if the schedule changes.
2. Review the single versioned-documentation change. In
   `scripts/validate-package.mjs`, keep `PROJECT_VERSION` at `0.3.9`,
   `PROJECT_RELEASE_STATE` at `versioned` and `LATEST_PUBLISHED_VERSION`
   at `0.3.8` for the comparison and fallback. Check the changelog date and
   [version comparison](https://github.com/echopath-labs/relaypact/compare/v0.3.8...v0.3.9).
   The comparison resolves only after the new tag exists.
3. Check both README and quickstart languages and the manual. Every install
   path must check the official Release first. Verify the annotated tag,
   the peeled `v0.3.9^{}` commit, and matching package and plugin versions
   before registration. Preserve older-task limits and the previous version's
   installation path. The release notes must explain what to preserve if
   retrying a Codex decision fails.
4. With approval to commit, push and open the documentation PR, validate the
   exact commit using all candidate checks above. Inspect the public inventory,
   retained history, package, security review and independent clean clone.
   Require successful Validate CI for this PR and resolve review discussions.
   Earlier CI on the preparation series covers a different tree.
5. Obtain approval to merge the reviewed PR before creating the release tag.
   Verify the merged `main` tree matches the reviewed tree, its own Validate
   run passed, and the manual gates below hold. Record the exact commit.
6. Only with explicit authorization for the tag and GitHub Release, create
   the annotated `v0.3.9` tag at that commit and push only that tag. Verify
   its peeled commit before creating a regular GitHub Release. If either
   step fails, keep the previous installation guidance available and check
   remote state before any retry. Never move an existing release tag.
7. Verify public visibility, release archive, tag object, peeled commit,
   comparison link, both languages and installation from a fresh directory.
   Record the results and CI identities in the private release evidence.

## Manual GitHub Gates

Verify the existing repository gates for each release:

- establish `main` as the default branch and preserve the reviewed candidate
  history;
- configure the `echopath-labs/relaypact` remote without embedding
  credentials in its URL;
- enable GitHub private vulnerability reporting and verify the link in
  [SECURITY.md](SECURITY.md);
- require the `Validate` workflow on protected release changes;
- verify an active tag ruleset matches `refs/tags/v*`, prohibits updates and
  deletions, and has no bypass actors; new release-tag creation remains allowed;
- verify the first remote Ubuntu workflow succeeds;
- inspect the final GitHub diff and release archive;
- obtain an explicit human Go decision before pushing a version tag or creating
  a release.

## Release Positioning

Describe 0.3.9 as an ordinary GitHub Release for practical Host-supervised
delegation, with Codex as the admitted Host. Continue reviewing and improving
delegation mechanisms and constraints. Preserve the existing route maturity
labels independently: Codex-to-Codex remains the active public-preview route;
Pi, Cursor, WorkBuddy and WorkBuddy AI remain experimental and explicitly selected.
Do not claim unattended, production-ready, complete
cross-platform, provider-neutral live reliability, or operating-system sandbox
guarantees beyond the documented contracts.

Keep `package.json` private for the GitHub Release. npm publication requires a
separate design, package-metadata review, provenance plan, and human approval.

## Rollback

Before publication, stop distribution and preserve the reviewed candidate.
If a correction is needed after merge, use a separately approved PR. After
publication, preserve public history and obtain approval for withdrawal or
a corrected release. Never rewrite a released tag.

Tag rules protect Git refs, not administrators' ability to change repository
settings or edit Release notes. Record the peeled commit and annotated tag object
in release evidence. Never test protection by rewriting or deleting a published tag.
