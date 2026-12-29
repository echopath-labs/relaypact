# RelayPact

[English](README.md) | [简体中文](README.zh-CN.md)

RelayPact 给 Host Agent（甲方）一套稳定的委派与验收参考。Host 约定任务、明确权限、
核对真实证据、处理偏差，并在用户授权内做出验收决定；executor（乙方）接入提供兼容的
调用方式与证据工具。

[Host Skill](skills/relaypact/SKILL.md) 说明这些通用要求，具体工具参考按需读取。
[八个审查案例](examples/host-delegation-cases.md) 给出可观察的行为预期。
当前支持的 Host 是 Codex。Cursor 和 WorkBuddy 仍为实验性执行器。

根 Plugin 的默认路线是 **Codex → Codex**。RelayPact 提供流程、
隔离、证据和验收约束；真正执行任务的是用户现有 Codex CLI 中的独立
`codex exec` 进程。不需要安装第二套 Codex 或单独的 executor package。

对这条 Codex-to-Codex 路线：**不需要额外安装 executor。**

> 英文 `README.md` 是规范性默认版本；如中英文冲突，以英文为准。

## WorkBuddy 乙方接入

0.3.0 新增实验性 **Codex → WorkBuddy 大陆版**、**Codex → WorkBuddy AI 国际版**
乙方路线。
每次显式选择版本，并为本次委派指定一个精确模型 ID；账号与登录仍复用各自桌面原生配置。
RelayPact 会在发送任务前检查该 ID，并作为唯一 `--model` 参数传入，不配置 fallback，
也不修改桌面默认设置；该检查不证明账号权益、价格或免费状态。
首版限定 macOS、内置 CLI 2.137.1，以及 Read/Write 文件任务；由 Host 独立检查和验收。
修正通过新的有界任务完成，暂不接纳 shell 执行和同会话续跑。详见
[WorkBuddy 调用参考](skills/relaypact/references/workbuddy.md)。

## 发布状态

- 安装目标版本：**v0.3.9**。安装前请[确认正式发布页可见](#安装目标版本)。
  [本版变更](#v039-变更)涵盖 Codex 归档恢复和本轮执行指标。
- 支持状态：`codex-codex` 是 `public-preview`；`codex-pi` 保持
  `experimental`、inactive；`codex-cursor` 已包含源码，但仍是
  `experimental`，且不在根 Plugin 中激活。WorkBuddy 两版同样为显式选择的实验性乙方。

以 [`support-matrix.json`](support-matrix.json) 为准。Cursor 路线必须显式选择，
并要求本地存在兼容且已登录的 Cursor CLI。Cursor 自己管理认证与模型选择；只有
Cursor 主动报告模型元数据时，RelayPact 才进行观察和展示。Pi、Cursor、OpenCode
CLI、OpenCodex、第三方 provider 或特定模型都不是 Codex-to-Codex 的前置条件或
fallback。

直接工作区的只读调用必须使用 `validation: []`。验证命令可能写入缓存或覆盖率文件，
因此 RelayPact 会在乙方启动前拒绝这类仓库内验证；请改在外部只读或一次性环境中执行。

Cursor 的一次性命令仍只返回 pending；可选的私有 state-root 模式增加签名持久审查、
受保护的同 session correction，以及显式归档的终态决策。它不会修改 Cursor 模型设置，
终态决策步骤也不会应用或撤销变更；直接执行期间可能已经修改了工作区。持久 correction 会保留原始只读或写入权限，并在恢复 session 前
校验绑定的 Cursor 绝对启动路径，以及存在时已解析的 shebang 解释器身份。`prepared` 任务或具有签名执行结束证据的失败任务，可由 Host 显式 abandon
并清理私有状态；活跃执行 owner 仍存活时会拒绝清理。中断的 `running` 任务
或缺少结束证据的旧失败状态返回 `execution_stop_unverified` 并保留私有状态。
Host 退出不能证明分离进程已停止；当前不支持这类遗留执行的自动恢复。

这是由人类审查的预览版，不适合无人值守或生产关键任务。已验证前置条件包括
Node.js 20 或更高版本、Git、Codex CLI 0.147.0 或更高版本，并且
`codex --version` 与 `codex exec --help` 都可用。macOS 已完成本地验证；只有当
某个版本的精确候选通过公开 CI 后才声明该版本通过 Ubuntu 验证。暂不声明支持
Windows。

## 用 v0.3.9 在五分钟内开始

克隆前先查看官方 [v0.3.9 GitHub Release](https://github.com/echopath-labs/relaypact/releases/tag/v0.3.9)。
若页面不可见、仍是草稿或标为预发布，请停止安装。保留现有安装，或使用
[v0.3.8 的安装说明](https://github.com/echopath-labs/relaypact/blob/v0.3.8/README.zh-CN.md)。

可将下面的提示词交给协调任务的 Codex，也可以选择[手动安装](#安装目标版本)。两种方式任选一种。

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

## 安装目标版本

克隆前先查看官方 [v0.3.9 GitHub Release](https://github.com/echopath-labs/relaypact/releases/tag/v0.3.9)。
若页面不可见、仍是草稿或标为预发布，请停止安装。保留现有安装，或使用
[v0.3.8 的安装说明](https://github.com/echopath-labs/relaypact/blob/v0.3.8/README.zh-CN.md)。

首次安装时，在项目之外的工具目录运行一次以下命令。命令会匿名查询 GitHub
公开 API，核对附注标签和两个版本文件，再注册插件。任何检查失败都请停止。
已有安装请按[升级步骤](docs/manual-configuration.md#upgrade-or-replace-an-installation)处理。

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

安装后新建 Codex 任务，确认可发现 `$relaypact`，再按[开始指南第 2 分钟](docs/agent-quickstart.zh-CN.md#第-2-分钟新建-codex-任务)
运行 `support` 和 `doctor`，确认就绪后再发起首次委派。
历史版本 `v0.1.2`、`v0.1.1` 和 `v0.1.0` 仍可按各自标签安装。

官方仓库 tag 只是版本选择器，**不是独立的密码学保证**。只有通过另一个可信渠道
获得完整 commit SHA 时才做独立精确比对。

如需 dogfood 可变的当前源码，应把 development-only 路径与 release 安装明确
分开，并记录精确 commit。`main` checkout 只包含已合并内容，不一定包含候选分支
或未提交工作区描述的全部修订：

```bash
git clone --branch main --depth 1 \
  https://github.com/echopath-labs/relaypact.git relaypact-current-source
git -C relaypact-current-source rev-parse HEAD
```

## 一分钟理解生命周期

对 Codex capsule 路线，候选与源码保持分离：

`completed` != `accept` != `apply`：

1. `completed` 是 executor 结果和候选证据，仍需独立 host 审查。
2. `accept` 是 host 或人类审查实际 patch、范围、验证、凭据安全和剩余风险后做出
   的明确终态决定；patch 此时仍未应用。
3. `apply` 是之后单独授权的源码修改，执行前还要重新核对 accepted archive 和
   当前 source base。

Commit、push、tag、GitHub Release、包发布和部署还是更进一步的独立动作。
验收不会赋予这些权限；已有且适用的用户授权可以沿用，无需重复询问。

Cursor 与 Pi 直接在工作区执行，审查前可能已经发生修改。接受不会应用另一份 capsule
patch，拒绝也不会自动撤销工作区变更。一次性结果在工具层仍为 pending；只有支持的
持久模式才能记录工具终态决策。

## 安全与可观测性

- 凭据只保留在 host 管理的配置或环境授权中，不能进入 task envelope、示例或
  公开文档。
- Executor 只能获得声明的上下文和写权限。只读路径可读、不可写，也不能被禁止。
- 路线或上下文失败时 fail closed，绝不会静默 fallback 到 Pi、Cursor、其他
  harness、provider 或模型。
- Host review 会把 `relaypactPromptBytes`、`relaypactResultSchemaBytes`、
  `relaypactDeclaredInputBytes`、选中上下文字节与 provider token 分开记录；这些
  字段不是 token、额度、费用或隐藏 harness 开销估算。
- 独立 executor 会产生独立模型请求，可能额外消耗额度或费用。
- 本项目不是操作系统级安全沙箱。处理不受信任代码或凭据前请阅读
  [SECURITY.md](SECURITY.md)。

## 安装生命周期与文档

- [5 分钟开始使用](docs/agent-quickstart.zh-CN.md)
- [5-minute getting started](docs/agent-quickstart.md)
- [安装、版本验证、升级、卸载、排障与 CLI 参考](docs/manual-configuration.md)
- [Codex-to-Codex adapter 参考](packages/adapter-codex-codex/README.md)
- [实验性 Codex-to-Cursor adapter 参考](packages/adapter-codex-cursor/README.md)
- [实验性 Codex-to-Pi adapter 参考](packages/adapter-codex-pi/README.md)
- [示例](examples/README.md)
- [发布清单](RELEASING.md)
- [贡献指南](CONTRIBUTING.md)
- [NOTICE](NOTICE) 与 [Apache License 2.0](LICENSE)（`Apache-2.0`）

## v0.3.9 变更

- 归档目录无效时，Codex 评审仍处于待审状态。遇到 `archive_pending` 或
  `cleanup_pending`，先解决存储问题，再原样重试决定命令，无需重新执行任务。
- 如果剩余证据发生变化，清理会停止。请保留任务私有数据和外部归档以供核查。
- 重新载入评审和归档时，保留本轮事件数、执行耗时和已报告的 token 用量。
  纠正后采用新一轮数据，实测的零保留为零，缺失值仍显示为不可用。

错误码和旧任务处理见[归档重试说明](docs/manual-configuration.md#retry-an-interrupted-codex-decision)，
兼容性说明见[变更日志](CHANGELOG.md)。

## 开发验证

```bash
npm ci --ignore-scripts
npm run check:codex-codex
npm run check:codex-pi
npm run check:codex-cursor
npm run check
```

默认测试是离线确定性测试。Cursor 与 Pi readiness 可以在不发起模型请求的情况下检查；
真实 Codex、Cursor 执行、Pi、router 和 provider smoke 必须显式启用，并可能
消耗本地资源或账户额度。

## 大型仓库的证据预算

适配器会检查忽略文件、未跟踪文件及 Git 变化。默认文件系统证据预算为
512 MiB，安装依赖后的 monorepo 即使 Git 干净也可能超限。v0.3.2 支持 Host
通过 `execution.filesystemEvidenceMaxBytes` 显式配置最高 8 GiB 的预算，
并在任务全程保持一致。配置、扫描成本和独立限制见
[预算说明](skills/relaypact/references/task-envelope.md#filesystem-evidence-budget)。
v0.3.4 另行允许最多 64 MiB 的机器可读 Git stdout；文件系统预算不会扩大
这一固定上限。v0.3.1 安装版仍使用固定的 512 MiB 文件系统限制。
