# RelayPact：5 分钟 Codex-to-Codex 开始指南

[English](agent-quickstart.md) | [简体中文](agent-quickstart.zh-CN.md)

本指南会让一个 clean Git 仓库从安装走到第一个有边界、可审查的
Codex-to-Codex candidate。RelayPact 使用现有 Codex CLI 中的独立
`codex exec`，不需要第二个 executor package。

[Host 规约](../skills/relaypact/SKILL.md) 说明了谁有权做出验收决定。
候选补丁需要另行授权才能应用到源码。

- 本指南面向 `v0.3.9`。安装 `v0.1.2`、`v0.1.1` 等历史版本时，请查阅对应版本的说明。
- Pi 是 experimental、inactive；本流程不会安装、加载或调用它。

精确 CLI 与 JSON 字段见[手工配置参考](manual-configuration.md)。

## 第 0 分钟：检查前置条件

需要 Node.js 20 或更高版本、Git、Codex CLI 0.147.0 或更高版本：

```bash
node --version
git --version
codex --version
codex exec --help
```

仅安装 Codex Desktop 不能证明 CLI 或 `codex exec` 可用。独立 worker 会产生
独立模型请求，可能额外消耗额度或费用。

## 第 1 分钟：安装并验证 v0.3.9

克隆前先查看官方 [v0.3.9 GitHub Release](https://github.com/echopath-labs/relaypact/releases/tag/v0.3.9)。
若页面不可见、仍是草稿或标为预发布，请停止安装。保留现有安装，或使用
[v0.3.8 的安装说明](https://github.com/echopath-labs/relaypact/blob/v0.3.8/README.zh-CN.md)。

若已按 README 核验并安装此版本，直接进入第 2 分钟。
否则，在以下两种方式中任选一种。可以向协调任务的 Codex 发送下列提示词。

```text
先核对 https://github.com/echopath-labs/relaypact/releases/tag/v0.3.9 。
只有在官方 v0.3.9 正式发布页公开可见时才继续。检查 Node.js 20 或更高版本、
Git、Codex CLI 0.147.0 或更高版本以及 codex exec --help。
从 https://github.com/echopath-labs/relaypact 克隆 v0.3.9 标签到目标仓库之外的
新工具目录。读取 README.md 和最近的 AGENTS.md。确认标签是附注标签，
HEAD 等于该标签指向的完整 commit SHA，package.json 和 plugin.json
的版本均为 0.3.9。任一检查失败都要停止。
通过本地市场安装根插件，运行已安装 Skill 的 support 和 doctor 命令。
报告提交、版本、插件与 Skill 的发现结果、Codex-to-Codex 就绪状态及待完成配置。
请勿替换现有安装、读取凭据、调用模型服务、启动执行器、修改项目、提交、推送或发布。
```

首次安装时，在项目之外的工具目录运行一次以下命令。命令会匿名查询 GitHub
公开 API，核对附注标签和两个版本文件，再注册插件。任何检查失败都请停止。
已有安装请按[升级步骤](manual-configuration.md#upgrade-or-replace-an-installation)处理。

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

官方 tag 只是版本选择器，不是独立的密码学保证。如需 dogfood 当前源码，应使用
单独的 development-only checkout、记录精确 commit，且绝不能把它描述为 release
安装：

```bash
git clone --branch main --depth 1 \
  https://github.com/echopath-labs/relaypact.git relaypact-current-source
git -C relaypact-current-source rev-parse HEAD
```

## 第 2 分钟：新建 Codex 任务

新建 Codex 任务，让 `$relaypact` 出现在 Skill catalog。让 Agent 再次运行安装后
Skill-local 的 `support` 和 `doctor`；这些命令不会加载 Pi、读取凭据、连接
provider 或启动 worker。

预期 readiness 报告包括：

- Codex CLI 与 `codex exec` 版本/能力；
- Plugin、marketplace `relaypact-local` 与 Skill discovery；
- 静态 `codex-codex: public-preview` 支持状态；
- 本机 `ready`、`needs_setup` 或 `blocked` 状态及修复建议。

## 第 3 分钟：执行一个真实的首次委派

选择一个适合新增单个文档文件的 clean Git 仓库。替换下面的
`<目标仓库绝对路径>` 后发送：

```text
请使用 $relaypact 执行下面这个有边界的 Codex-to-Codex 委派。

目标仓库：<目标仓库绝对路径>
目标：创建 docs/relaypact-first-delegation.md，写一份简洁 onboarding checklist：
如何找到最近的 Agent 指令、如何运行项目已记录的验证，以及何时必须停止并请求
人类授权。

执行前只读取 README.md，以及存在时最近的 AGENTS.md。只允许写入
docs/relaypact-first-delegation.md。禁止修改 .git、凭据、环境文件、现有源码和
其他所有路径。只使用 Codex-to-Codex public-preview 路线与 host 批准的 Codex
profile；不得 fallback 到 Pi、其他 harness、provider 或模型。

使用等价的 host validation：
- ["git", "diff", "--check"]
- ["test", "-s", "docs/relaypact-first-delegation.md"]

Envelope、profile、state 和 archive 数据只能放在目标仓库之外的私有目录。启动
worker 前展示 host/executor 身份、精确可读与可写路径、验证、路线、私有位置和
尚未解决的权限问题。Worker 返回后，检查实际 patch、范围与验证证据、凭据安全和
剩余风险。

报告 executor 是否返回 completed，以及 candidate 是否具备 acceptance 资格后
停止。不要 accept、apply、commit、push、tag、publish、release 或 deploy。
```

如果目标仓库 dirty，除非每个既有路径都被明确确认，否则 Agent 应拒绝继续。只读
路径属于 `readablePaths`，不属于 `allowedPaths`，也不能匹配
`forbiddenPaths`。完全没有输出权限的任务使用 `allowedPaths: []`，不要虚构一个
可写占位路径。

## 第 4 分钟：审查 candidate

Executor 的 `completed` 只是自我报告，不是验收。协调 host 必须独立解释：

- 实际 changed paths 与 candidate patch；
- source/capsule baseline 与范围证据；
- host 执行的验证结果；
- credential-evidence 安全；
- 尚未解决的风险与 acceptance eligibility。

Review metrics 会把 `relaypactPromptBytes`、
`relaypactResultSchemaBytes`、`relaypactDeclaredInputBytes`、复制的上下文
字节与 provider token 分开记录。RelayPact 字节数不是 token、额度、费用、隐藏
harness 或额外开销估算。

重新载入评审后仍可查看本轮事件数、耗时和已报告的用量。纠正后采用新一轮数据。
`unavailable` 表示缺失，实测的零仍为零。

需要改变 scope、context 或 route authority 时，应创建新任务。Same-session
correction 只用于原身份和权限范围内的缺陷。

## 第 5 分钟：先决定，再单独 apply

`completed` != `accept` != `apply`：

- `completed`：executor 结果；仍待审查。
- `accept`：独立审查证据后由 host/人类明确决定；candidate patch 仍未应用。
- `apply`：重新核对 accepted archive identity 与当前 source base 后，在另一次
  授权下修改源码。

另外两个终态选择是 `reject` 和 `abandon`。决定命令失败时，请查看 `error.code`
并按[恢复表](manual-configuration.md#retry-an-interrupted-codex-decision)处理。
归档中断时，决定可能已经写入。保留证据，避免重新运行执行器。
只有验收完成且归档核验通过后，才使用下面的独立提示词。

```text
本次委派已经 accept。请重新读取归档 candidate patch，确认它的 evidence identity
与已验收记录一致，解释准备应用的每个文件，并确认 source base 没有漂移。等待我
单独授权。现在不要 apply、commit 或 push。
```

Commit、push、tag、GitHub Release、包发布和部署都还需要进一步的独立授权。

## 首次运行排障

| 症状 | 处理 |
| --- | --- |
| `codex` 或 `codex exec` 不可用 | 安装或升级受支持 CLI；不存在单独 executor package。 |
| `doctor` 返回 `needs_setup` | 把 source checkout 重新添加为 `relaypact-local`，安装 Plugin，新建任务并重跑 doctor。 |
| Plugin 已安装但没有 `$relaypact` | 新建 Codex 任务，并检查 `codex plugin list --marketplace relaypact-local --json`。 |
| 目标仓库 dirty | 使用 clean 仓库，或明确确认每个既有路径及额外审查负担。 |
| Native Codex 认证不可用 | 修复选中的 host-owned Codex profile；不要把凭据粘贴进任务文件。 |
| Context 或 scope 不足 | 停止并申请一个新的有界任务；不得静默扩大 correction。 |
| Validation 或范围证据失败 | 不得 accept；保存证据并在原边界内修正，或创建新任务。 |
| Provider 或 stream 失败 | Fail closed；未获新批准前不得改变 harness、provider、模型或路线。 |

安装/版本验证、已发布 `v0.1.0` 安装、升级、卸载、私有 archive 保存以及完整排障
见[手工配置参考](manual-configuration.md)。Provider-specific 配置不属于首次
路径；只有明确选择时才阅读 [OpenCode Go / Luna](opencode-go-luna.md)。

RelayPact 使用 [Apache License 2.0](../LICENSE)（`Apache-2.0`）。
