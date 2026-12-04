# VeriKit — HarmonyOS Kit selection for Claude Code, Codex CLI, and OpenCode

[![Verify VeriKit](https://github.com/rshu/VeriKit/actions/workflows/compatibility.yml/badge.svg)](https://github.com/rshu/VeriKit/actions/workflows/compatibility.yml)
[![MIT license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Claude Code 2.1.295 and later](https://img.shields.io/badge/Claude_Code-2.1.295%2B-a4472f)](#install)
[![Codex CLI](https://img.shields.io/badge/Codex-CLI-2e6c54)](#codex-cli)
[![OpenCode 2.x](https://img.shields.io/badge/OpenCode-2.x-24292f)](#opencode-2x)

[中文](#中文) · [English](#english)

## 中文

VeriKit 支持 Claude Code、Codex CLI 和 OpenCode。在编写 HarmonyOS 代码前，它从 100 个 SDK Kit
中选择适合任务的 Kit，并列出相关参考文档。它结合 BM25、Kit 触发规则和多 Kit
组合配方。排序与配方发生冲突时，代理会请你选择，并按原任务为选中的
Kit 查找文档。无关提示会直接通过。

### 安装

使用 Claude Code 版需要 Node.js 20 或更新版本，以及 Claude Code 2.1.295 或更新版本。
在 Claude Code 中运行这些命令。

```text
/plugin marketplace add rshu/VeriKit
/plugin install verikit@verikit-local
```

已安装时，可以运行 `/plugin marketplace update verikit-local`，再运行
`/plugin update verikit@verikit-local`，然后重新启动 Claude Code。也可以在仓库
根目录用 `claude --plugin-dir .` 试用当前检出版本。

其他安装方式见 [Codex CLI](#codex-cli) 和 [OpenCode 2.x](#opencode-2x)。

### 使用

在 Claude Code 中可以直接描述所需功能，也可以显式调用
`/verikit:verikit-route`。例如：

```text
/verikit:verikit-route 用 ArkData 用户首选项持久化本地设置
```

在 Codex CLI 中，通过 `/hooks` 审核并信任 VeriKit 钩子后，描述 HarmonyOS 功能即可自动选择 Kit。
也可以用 `$verikit:verikit-route` 手动查询。

在仓库根目录，也可直接运行已提交的 CLI：

```bash
node dist/verikit-cli.js route --task "用 ArkData 用户首选项持久化本地设置" --compose --deep
```

冲突时，`routing.status` 为 `conflict`，确认前 `bundle` 为空。
关闭 Claude Code 后，可在七天内恢复同一会话并回答已显示的选项。
使用 `--deep --kit arkdata,arkts` 可按原任务为指定 Kit 查找参考文档。
`verify` 返回 `pass`、`fail` 或 `inconclusive`，退出码分别为 0、1、2。
发布版未配置模型评审，因此依赖模型评审的检查返回未判定结果。
编辑诊断需要可读取的 Claude Code 会话记录。

### 文档更新与离线使用

`--deep` 默认使用 `auto` 模式。VeriKit 先用本地 Kit 排序，再通过华为官方
文档索引为选定的 Kit 查找、下载和缓存少量 Markdown。任务文字只在本地用于
排序。自动联网的总等待约为 2.5 秒，只查询最多两个分类索引和三篇文章。
如果已有与当前 SDK 和任务匹配的 Kit，会直接返回该 Kit，并在后台更新过期引用。

- `--docs offline` 完全关闭网络，使用已有缓存及内置参考。
- `--docs refresh` 立即重新检查选定文档及索引。自动模式下索引缓存保鲜
  七天，文章缓存保鲜一天。网络或站点不可用时，可以继续读取过期缓存或内置文档。

`official_references` 包含官方 URL、本地 Markdown 路径、来源状态和最近检查
时间。`VERIKIT_DOCS_MODE=offline` 可为 Claude Code 设置离线默认值，
`VERIKIT_DOCS_CACHE_DIR` 可指定缓存位置。请根据项目 SDK 核对具体 API 的
最低版本要求。[华为文档索引说明](https://developer.huawei.com/consumer/cn/doc/start/llms-0000002670606713)

### 按工作区 SDK 重建 Kit

VeriKit 从项目级 `build-profile.json5` 选择当前模块适用的产品。优先使用
`compileSdkVersion`，缺失时依次参考目标和最低兼容 SDK，并标明来源。
多个产品的配置冲突时，可以用 `--product` 明确选择，或用
`--api-version` 指定版本。

华为从 API 15 起维护统一文档。VeriKit 根据官方 API 版本标注过滤较新的接口，
清理页面内容，并将兼容引用、`SKILL.md` 和清单重建到独立的版本缓存。
`adaptive_kits` 返回可供代理使用的 Kit 路径。缺少兼容性证据时，结果
标记为内置参考回退。已有缓存可用于离线重建。
[华为文档维护策略](https://developer.huawei.com/consumer/cn/doc/harmonyos-releases/doc-updates/)

### 开发与检查

运行 `npm ci`、`npm run build` 和 `npm test`。
`npm run check:build` 检查提交的 CLI 是否与源码同步。
安装 Claude Code 后，`npm run check:claude` 可校验插件和市场清单，并在不调用
模型的情况下测试实际钩子。
`npm run check:claude-resume` 通过本地模拟接口检查退出后恢复会话的流程。
`npm run check:codex` 用 Codex CLI 安装插件，并通过本地模拟接口检查选 Kit 的流程。
[GitHub Actions 工作流](.github/workflows/compatibility.yml) 会定期使用最新版
Claude Code、Codex CLI 和 OpenCode 2.x 执行兼容性检查。

HarmonyOS SDK 参考文档来自公开开发者文档，以官方版本为准。部分存档图片
使用有时效的外链。标记为 `validated` 的组合配方记录了历史样例及其 SDK
版本，样例项目位于上游工作区。[许可证](LICENSE)

## English

VeriKit is a plugin for Claude Code, Codex CLI, and OpenCode. It chooses HarmonyOS
SDK Kits and reference docs before the agent writes code. It ranks 100 Kits using
BM25 and Kit-specific triggers, then checks for recipes for multi-Kit features.
When the ranking and the recipe disagree, Claude asks which Kits to use and
retrieves references for that choice using the original task. Unrelated prompts
pass through.

### Install

Use Node.js 20 or later and Claude Code 2.1.295 or later. In Claude Code, run:

```text
/plugin marketplace add rshu/VeriKit
/plugin install verikit@verikit-local
```

To update an existing installation, run `/plugin marketplace update verikit-local`
then `/plugin update verikit@verikit-local`, and restart Claude Code. To try this
checkout from the repository root, run `claude --plugin-dir .`.
[Claude Code plugin docs](https://code.claude.com/docs/en/plugins)

### Codex CLI

Install Codex CLI and make Node.js 20 or later available on `PATH`. Clone this
repository and replace the placeholder with the absolute path to your checkout.
[Codex CLI installation](https://learn.chatgpt.com/docs/codex/cli)

```bash
codex plugin marketplace add "/absolute/path/to/VeriKit"
codex plugin add verikit@verikit-codex
```

Open `/hooks` in the CLI or **Settings > Hooks** in the Codex app, then review
and trust the VeriKit hook to enable automatic routing. Describe a HarmonyOS
feature or invoke the routing skill directly. [Codex hooks](https://learn.chatgpt.com/docs/hooks)

```text
$verikit:verikit-route Use ArkData Preferences to persist local settings in a HarmonyOS app
```

Codex uses the same workspace SDK detection, compatible references, and adaptive
Kit cache as the other hosts. Set `VERIKIT_DOCS_MODE=offline` before launching
Codex to use the cache and bundled references without fetching docs.

### OpenCode 2.x

With Node.js 20 or later available to the OpenCode server, clone this repository
and add its absolute directory to the `plugins` array in your OpenCode
`opencode.jsonc`. You can set it globally or in a HarmonyOS workspace.
OpenCode 2 uses the `@opencode/cli` package.
[OpenCode installation](https://opencode.ai/docs/) · [Plugin configuration](https://opencode.ai/docs/plugins/)

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["/absolute/path/to/VeriKit"]
}
```

Restart OpenCode after updating the checkout. Describe a HarmonyOS feature for
automatic routing, or run `/verikit-route <task>`. The `verikit_route` tool
also accepts explicit Kit slugs after you choose them. Routing context is added
to the model request while preserving the original chat message.

OpenCode uses the same workspace SDK detection, adaptive Kit cache, and
background refresh as the bundled CLI. Set `VERIKIT_DOCS_MODE=offline` in the
server environment to disable fetching. OpenCode applies its usual permissions
when the agent opens a Kit file.

### Use in Claude Code

Describe a HarmonyOS feature in Claude Code or run the routing command explicitly:

```text
/verikit:verikit-route Use ArkData Preferences to persist local settings in a HarmonyOS app
```

To try the bundled CLI without a build, run this from the repository root:

```bash
node dist/verikit-cli.js route --task "Use ArkData Preferences to persist local settings in a HarmonyOS app" --compose --deep
```

With `--compose`, read `routing.status` first. A `conflict` has an empty
`bundle` until a person chooses. You can resume the same Claude Code session
within seven days and answer a displayed conflict menu. With
`--deep --kit arkdata,arkts`, the CLI
ranks references for those Kits using the original `--task`. A Kit with no
matching documents can still be explored through its skill's reference index.
Use `--root` for a separate catalog with its own `skills/` and metadata.

The `verify` command accepts text, `@file`, or `-` for stdin. It returns
`pass`, `fail`, or `inconclusive`, with exit codes 0, 1, and 2 respectively.
The release has no model judge configured, so checks that require one are
reported as deferred and cannot produce a passing result.
Edit diagnostics require a readable Claude Code session transcript.

### Documentation freshness and offline use

With `--deep`, VeriKit ranks the bundled Kits and references locally, then
uses Huawei’s public index to find Markdown for the selected Kits. Only
official document URLs are requested. Task text stays local. Automatic
lookup gives the network 2.5 seconds and fetches at most two section indexes
and three articles per route.

| Mode | Behavior |
| --- | --- |
| `auto` (default) | Return a cached Kit immediately when it matches the workspace SDK and task. Revalidate its expired references in the background. On a cache miss, try online discovery within the 2.5-second network budget and fall back to cached or bundled references. |
| `offline` | Use cached Markdown and bundled references without a network request. |
| `refresh` | Recheck indexes and up to six relevant articles immediately, with an eight-second network budget. |

On a matching Kit cache hit, `documentation.cache_status` is `fresh-cache`
or `stale-cache`. Each reference reports its last check time. Background jobs
revalidate up to three used articles after one day and publish finished snapshots
atomically. Indexes expire after seven days and are revalidated on discovery.
When Huawei removes a cached article, the worker also checks the current index
for a replacement.

```bash
node dist/verikit-cli.js route --task "Persist local settings with ArkData Preferences in ArkTS" --deep --kit arkdata --docs refresh
```

`official_references` reports the source URL, local Markdown path, freshness
status, and last check time. `deep_references` continues to provide the bundled
paths. Set `VERIKIT_DOCS_MODE=offline` before starting the host for fully
offline routing. Set `VERIKIT_DOCS_CACHE_DIR` to choose where the cache is kept.
The default is Claude Code’s plugin data directory or your local user cache.
The cache is bounded to 128 resources and 48 MiB, including local Markdown.
Check each API’s minimum version against your project’s SDK.
[Huawei documentation index](https://developer.huawei.com/consumer/cn/doc/start/llms-0000002670606713)

### Rebuild a Kit for the workspace SDK

With `--deep`, VeriKit finds the project-level `build-profile.json5`, including
when Claude starts in a nested module. It chooses the product applicable to
that module and uses the compile SDK as the documentation ceiling. With no
compile SDK in the profile, it records whether it used the target SDK or the
minimum compatible SDK as a conservative fallback. If products disagree,
choose one with `--product` or supply an explicit `--api-version`. Both hosts
can use `VERIKIT_SDK_PRODUCT` and `VERIKIT_API_VERSION` for the same overrides.
[Huawei build-profile reference](https://developer.huawei.com/consumer/en/doc/harmonyos-guides/ide-hvigor-build-profile-app/)

Use `--product` when the applicable products specify different runtimes.

```bash
node dist/verikit-cli.js route --workspace /path/to/app --product default \
  --task "Persist settings with ArkData Preferences in ArkTS" \
  --deep --kit arkdata --docs refresh
```

Huawei maintains one evolving documentation set from API 15 onward. VeriKit
uses published API introduction markers to filter newer sections and entries
and update field lists that refer to those entries. It then builds a local Kit with
clean references, a `SKILL.md`, and a reference manifest. The
`adaptive_kits.<kit>.skill_path` is the entry point the agent reads. An unchanged
source reuses its snapshot. Changes create a new snapshot while older paths
remain available during their retention window.
[Huawei documentation maintenance policy](https://developer.huawei.com/consumer/cn/doc/harmonyos-releases/doc-updates/)

The output labels these snapshots as projections of the unified documentation.
Without explicit compatibility evidence, a page stays outside the generated
Kit and the bundled fallback is marked as unverified for that SDK. An offline
run can reuse or rebuild a versioned Kit from cached official pages. When the
projection rules change, VeriKit rebuilds from the cached source. If that
source is unavailable, it uses the bundled fallback. APIs introduced above
the minimum deployment SDK may require runtime guards.

### Develop and check compatibility

```bash
npm ci
npm run build
npm test
npm run check:build
npm run check:claude
npm run check:claude-resume
npm run check:codex
npm run check:opencode
```

The build uses the [pinned SkillContract Core snapshot](vendor/skillcontract-core/)
and writes the checked-in Node bundle. `check:build` verifies that the bundle
matches its source. With Claude Code installed, `check:claude` validates both
manifests and exercises the live prompt hook without using a model.
`check:claude-resume` checks a restart against a scripted loopback API.
`check:codex` installs the plugin with the native Codex CLI and tests routing
against a local model stub without provider credentials.
`check:opencode` runs the native OpenCode 2.x client against a local model stub
and checks routing without provider credentials.
The [compatibility workflow](.github/workflows/compatibility.yml) tests the bundle
across operating systems and runs the native checks against the latest
Claude Code, Codex CLI, and OpenCode 2.x releases every week.

The bundled HarmonyOS reference text comes from public developer documentation.
Consult the official docs for current API guidance. Some archived images use
expiring external URLs. Recipes marked `validated` record the SDK and example
used for historical validation. The sample projects live in the upstream
workspace. [License](LICENSE)
