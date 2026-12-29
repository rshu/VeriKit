# VeriKit — HarmonyOS Kit selection

[![Verify VeriKit](https://github.com/rshu/VeriKit/actions/workflows/compatibility.yml/badge.svg)](https://github.com/rshu/VeriKit/actions/workflows/compatibility.yml)
[![MIT license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Claude Code 2.1.295 and later](https://img.shields.io/badge/Claude_Code-2.1.295%2B-a4472f)](#claude-code)
[![Codex CLI and desktop](https://img.shields.io/badge/Codex-CLI%20%26%20desktop-2e6c54)](#codex)
[![OpenCode 2.x](https://img.shields.io/badge/OpenCode-2.x-9ec5e8)](#opencode-2x)

[Install](#install) · [First use](#first-use) · [SDK and offline use](#sdk-and-offline-use) · [中文](#中文)

## English

VeriKit selects HarmonyOS SDK Kits and references for your workspace before your coding
agent writes code. It works with **Claude Code**, **Codex**, and **OpenCode** in the terminal
and in local desktop sessions.

### Install

Use **Node.js 22 or later** on the `PATH` of the agent session or server.

For a versioned install, download the `.tgz` and `SHA256SUMS` from the same
[GitHub release](https://github.com/rshu/VeriKit/releases). In the download directory,
verify and extract the package.

```bash
shasum -a 256 -c SHA256SUMS && tar -xzf verikit-claude-code-plugin-*.tgz
```

Use the extracted `package` directory's absolute path in the steps below, shown as
`/absolute/path/to/VeriKit`. To follow development, clone the repository and use the
checkout directory instead.

#### Claude Code

Use Claude Code **2.1.295 or later**.

**CLI.** Run these in a Claude Code session and choose **Install for you** to share the
installation with local sessions in the Claude desktop app.

```text
/plugin marketplace add /absolute/path/to/VeriKit
/plugin install verikit@verikit-local
```

**Desktop.** If the marketplace is new, run `claude plugin marketplace add "/absolute/path/to/VeriKit"`
in your shell. Open a local session in the Claude app's **Code** tab. Next to the prompt box,
choose **+ → Add plugins** or **Plugins → Browse plugins**, then select `verikit` and install
it. If you installed it at user scope in the CLI, open a new local desktop session to use it.
[Claude Code plugin docs](https://code.claude.com/docs/en/plugins/install)

#### Codex

##### Codex CLI

Use Codex **0.164.0 or later**. Run these in your shell with the absolute path to VeriKit.

```bash
codex plugin marketplace add "/absolute/path/to/VeriKit"
codex plugin add verikit@verikit-codex
```

##### Codex desktop

1. In Codex in the ChatGPT desktop app, add your VeriKit directory as a local project and restart the app.
2. Open **Plugins**, select the **VeriKit for Codex** source, and install **VeriKit**.
3. Open your HarmonyOS project in a new local chat.

**Enable automatic routing.** Review and trust the VeriKit hook in `/hooks` in the CLI or
**Settings → Hooks** in the desktop app. Review it again after an update changes the hook.
[Codex local marketplaces](https://developers.openai.com/plugins/build/plugins#how-local-marketplaces-work) · [Codex hooks](https://learn.chatgpt.com/docs/hooks)

#### OpenCode 2.x

**CLI and desktop.** Use OpenCode **2.2.5 or later in the 2.x series**. Add the VeriKit
directory to `plugins` in `opencode.jsonc` or `opencode.json`.
Use the `~/.config/opencode/` directory for all projects, or the HarmonyOS project root for
one project. Keep any existing plugin entries.

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["/absolute/path/to/VeriKit"]
}
```

Start the CLI or open the project in OpenCode Desktop. Restart OpenCode if it was already
running. If Desktop connects to a separate server, use that server's config and a plugin
path it can access. The terminal package is `@opencode/cli`.
[OpenCode configuration](https://opencode.ai/docs/config/) · [OpenCode plugins](https://opencode.ai/docs/plugins/#desktop)

### First use

Open a HarmonyOS project and describe the feature you want to build.

> Add a Show Completed toggle to my HarmonyOS to-do app. Persist the setting with ArkData Preferences.

VeriKit supplies the relevant Kits and references to the agent. If the recommendations
conflict, choose a Kit or recipe when prompted. To request a route explicitly, put one of
these commands before your task.

| Agent | Command in the prompt box |
| --- | --- |
| Claude Code | `/verikit:verikit-route`, `/verikit:verikit-verify`, `/verikit:verikit-doctor` |
| Codex | `$verikit:verikit-route`, `$verikit:verikit-verify`, `$verikit:verikit-doctor` (or select from the desktop skill picker) |
| OpenCode | `/verikit-route`, `/verikit-remember`, `/verikit-doctor` (plus tools `verikit_route`, `verikit_check_file`, `verikit_verify_ui`, `verikit_docs_coverage`, `verikit_doctor`) |

You can also run the bundled router from the VeriKit directory.

```bash
node dist/verikit-cli.js route --workspace "/path/to/HarmonyOS-project" \
  --task "Persist a HarmonyOS setting with ArkData Preferences" --compose --deep
```

Check `evidence` for each Kit's role and `coverage` for required, additional and
excluded Kits. Automatic guidance includes the leading references for the requested
topics. Use the manual commands above or set `VERIKIT_CONTEXT=full` for more references.

- “Let the user choose a picture from the gallery or take a photo. Build both paths.”
  VeriKit recommends the Kits for both operations.
- “Add one button. Ask me whether to copy the text to the clipboard or open the
  system share sheet.” VeriKit offers two options. Both include ArkUI for the button.
- “Ask me whether to share directly or after a fingerprint check.” Both paths use
  Share Kit. Only the second needs User Authentication Kit.

VeriKit can offer up to eight distinct implementations. It keeps common work in
every option. A missing alternative or a conflict between a required operation
and an excluded Kit triggers a clarification before editing. The CLI returns
`routing.status` of `clarify` and lists any blocked Kits in `coverage.blocked`.
Features described as already complete or planned for a later release are
excluded unless you ask to change them now.

`routing.confidence` ranks the strength of the evidence. It does not predict the
probability of a correct answer. The default local matcher uses English and Chinese
actions, objects and constraints alongside the Kit catalog. High confidence requires
explicit Kit names, recognized API or workspace evidence, or an exact saved choice.
Set `VERIKIT_SEMANTIC=off`
to disable the extra action and object matching.

Automatic guidance has a soft JSON budget of 4,096 bytes. Set `VERIKIT_CONTEXT_BYTES`
between 512 and 65,536 to adjust it. Reference paths, SDK guards and UI checks can exceed
the budget. When space remains, VeriKit can attach concise `micro_excerpts` from top local
references (set `VERIKIT_INLINE_EXCERPTS=off` to disable). Within a session, unchanged
guidance and repeated reference paths compact automatically for 30 minutes. The local cache
stores fingerprints only. Set `VERIKIT_CONTEXT_REUSE=off` to disable it.

For a named API call in a project with a build profile, VeriKit can check its owner
in up to three explicitly referenced, project-relative `.ets` or `.ts` files
(up to 128 KiB each). This runs locally. Set `VERIKIT_WORKSPACE_EVIDENCE=off` to skip it.

### Remember a Kit correction

In Claude Code, Codex, or OpenCode, submit the original task with your preferred Kit slugs.

```text
verikit remember network-kit,arkui | Make an HTTP GET request and render a JSON list.
```

OpenCode also accepts `/verikit-remember` in place of `verikit remember`.
OpenCode 2.2.5 passes a quoted command on stdin to plugins in the same form as
a positional command. To discuss an example without saving it, introduce it
with text such as “Explain this command” instead of sending the command alone.

Claude Code also saves a different Kit list explicitly named in response to a displayed
conflict menu. A remembered choice is used for the same workspace and SDK when you repeat
the task or use a supported rephrasing, such as changing “show a search box” to “display a search field.”
The matcher recognizes limited English and Chinese wording changes. It preserves
details such as quantities, quoted labels, HTTP methods and the order of actions.
If similar records disagree, VeriKit falls back to routing the request again.
The current prompt's Kit requirements and exclusions still apply. Include all
common work and one complete alternative when saving a choice. A preference
cannot remove an identified API owner, a required action or its prerequisite.

With the standalone CLI, add `--remember` to an explicit `route --deep --kit …` selection.
Use `route --compose --deep` to see whether the saved choice applies.
Use the original task to inspect a choice and its last three changes, or forget it.

```bash
node dist/verikit-cli.js review-feedback --workspace /path/to/workspace \
  --task "Make an HTTP GET request and render a JSON list."
node dist/verikit-cli.js forget-feedback --workspace /path/to/workspace \
  --task "Make an HTTP GET request and render a JSON list."
```

Feedback stores Kit slugs, timestamps and task fingerprints locally under `~/.verikit/feedback`.
Workspace choices expire after 90 days by default. Set `VERIKIT_FEEDBACK_MAX_AGE_DAYS`
to change the lifetime. For choices limited to one session and at most a day, use
`VERIKIT_FEEDBACK=session`. The agent supplies the session ID. For standalone CLI use,
also set `VERIKIT_FEEDBACK_SESSION` consistently.
Set `VERIKIT_FEEDBACK_DIR` to share a specific directory across agents, or set
`VERIKIT_FEEDBACK=off` to disable saving and reusing choices.

### SDK and offline use

VeriKit reads the workspace's `build-profile.json5` and uses the compile SDK when available,
then the target SDK or minimum compatible SDK. It filters Huawei's official references using
published API version markers and caches a matching Kit. Use `--product` to choose a build
product or `--api-version` to specify the API version in the bundled CLI. In an agent session,
set `VERIKIT_SDK_PRODUCT` or `VERIKIT_API_VERSION` in the environment.
[Huawei documentation index](https://developer.huawei.com/consumer/cn/doc/start/llms-0000002670606713)

| Documentation mode | Behavior |
| --- | --- |
| `auto` (default) | Automatic hooks in a resolved HarmonyOS workspace use cached or bundled references immediately and refresh missing or stale documentation in the background. Manual lookups can wait up to 2.5 seconds on a cache miss. |
| `offline` | Use cached or bundled references without fetching docs. |
| `refresh` | Recheck the selected official references immediately. |

VeriKit fetches public reference pages from `developer.huawei.com`. Add `--docs offline`
to the bundled CLI command, or set `VERIKIT_DOCS_MODE=offline` in the agent or server environment.
Set `VERIKIT_DOCS_LANG` to `cn` (default), `en`, or `auto` to choose the documentation index language.
Set `VERIKIT_DOCS_CACHE_DIR` to use a specific cache directory. For topics covered by a bundled
fallback, open the filtered `local_path` if supplied, otherwise use the relative `path`.
Check API availability against the workspace SDK. Some guides lack complete version
markers. The CLI reports missing topics per Kit and flags documented APIs above the
minimum supported version for runtime checks.

To check how many official articles are cached for each Kit and SDK, run

```bash
node dist/verikit-cli.js docs-coverage --workspace /path/to/workspace
```

Add `--prefetch` to warm up to three missing or stale Kits in the background.
VeriKit scans up to 60 local production ArkTS files for API use. Only public documentation
requests leave the machine. Prefetch is disabled in offline mode.

Set `VERIKIT_SDK_ROOT` to the absolute path of a trusted installed `openharmony/ets`
directory, or use `--sdk-root` with the CLI. When the version matches, a request such as
`preferences.getPreferences` or `RdbStore.query` can include declared overloads, enums, and
minimum API levels, and unannotated official guides (such as Hypium) can be independently
corroborated against matching local declarations. Missing or ambiguous declarations provide
no compatibility evidence.

### Updates and troubleshooting

- **Diagnostics**. Run `node dist/verikit-cli.js doctor --workspace /path/to/workspace` to inspect Node.js compatibility, catalog integrity, resolved SDK product, workspace Kit usage, cache coverage, feedback health, and `gate.log` edit advisories.
- **MCP server**. For MCP-compatible hosts outside Claude Code, Codex, and OpenCode, run `node integrations/mcp/server.js` over stdio (also exported as `@verikit/claude-code-plugin/mcp`) for `verikit_route`, `verikit_check_file`, `verikit_verify_ui`, `verikit_docs_coverage`, `verikit_doctor`, and allowlisted `verikit_read_reference`.
- **Post-edit static checks**. Claude Code runs a fast static ArkTS check after `.ets` edits to flag common layout, import, lifecycle, and API-guard issues before building. Set `VERIKIT_POST_EDIT_CHECK=off` to disable it.
- **Release installs**. Download and verify the desired release before replacing files in the registered VeriKit directory. Reinstall the plugin from the same marketplace in Claude Code or Codex. Restart the agent or server. To roll back, repeat these steps with the earlier release.
- **Source checkouts**. Update the checkout and restart the agent or server. Refresh the local marketplace and update the installed plugin in Claude Code, or reinstall the plugin in Codex.
- **Node.js**. If routing fails in a desktop session, check that the session or server can run `node --version`. In OpenCode, you can use an explicit executable path by replacing the VeriKit string in `plugins` with this entry.

  ```jsonc
  {
    "package": "/absolute/path/to/VeriKit",
    "options": { "nodePath": "/absolute/path/to/node" }
  }
  ```

### Verify output

Use the bundled CLI to run a Kit's declared checks on a captured answer or source file.

```bash
node dist/verikit-cli.js verify --skill arkdata --output @answer.txt \
  --judge /absolute/path/to/trusted-judge.mjs
```

VeriKit runs a judge only when you supply its path. The script receives one JSON object
per invocation on stdin with `skill`, the check's `prompt`, and the captured `text`.
It must print a JSON object with a `verdict` of `pass`, `fail`, or `uncertain`. Use a
script you trust with the captured content. The judge has a 30-second total budget,
a 2 MiB input limit per check, and a 16 KiB output limit per check.

The exit codes are 0 when all checks pass, 1 when any check fails, and 2 when verification
is inconclusive. Semantic checks defer without a judge. Run the target SDK build and
relevant device tests to verify that the implementation works in the workspace.

### Check a reactive ArkUI list

For search, filtering and adding rows, the route can include `ui_checks`. Exercise the interactions on an
emulator or device. Use a small fixture whose rows fit on screen. Give each row a stable
string ID. Set `all` and `matching` from the fixture and record `observed` independently
from the rendered rows in display order after each interaction.

```bash
node dist/verikit-cli.js verify-ui --trace search.json
```

For example, enter a query matching only row B, clear it, enter a query with no matches,
then clear it again. If rows load asynchronously, repeat the matching query on a fresh
start while the load is still pending. Record the first rows shown after loading in
`observed.queryBeforeSeed`. They should match the active query without another keystroke.
`verify-change` requests this extra step when a load appears to overwrite filtered
rows, including whole-list copies such as `tasks.slice()`. For asynchronous lists,
include the step even when static checks find nothing. Omit it for synchronous lists.

```json
{
  "scenario": "search",
  "all": ["A", "B", "C"],
  "matching": ["B"],
  "observed": {
    "initial": ["A", "B", "C"],
    "filtered": ["B"],
    "cleared": ["A", "B", "C"],
    "noMatch": [],
    "restored": ["A", "B", "C"],
    "queryBeforeSeed": ["B"]
  }
}
```

For `"scenario": "filter"`, record `initial`, `filtered`, `restored`, `filteredAgain` and
`afterChange`. Set the top-level `removed` field to the ID of a matching row you changed
while the filter was active. It should disappear immediately. The command checks the supplied
trace locally and returns 0 for a match, 1 for a mismatch and 2 for insufficient evidence.
It does not drive the device. Report untested interactions separately from a successful build.

For `"scenario": "add"`, supply the initial IDs in `all` and two new IDs in `added`.
Record `observed.initial`, `observed.afterFirst` and `observed.afterSecond` without
reloading. Use `"position": "start"` for prepending. Appending is the default.

To review one or more changed ArkTS files (or every modified `.ets` file in git with `--changed-files`) together with a fresh Hvigor log and an interaction trace, run

```bash
node dist/verikit-cli.js verify-change --workspace /path/to/workspace \
  --output @Page.ets --build-log hvigor.log --trace search.json
node dist/verikit-cli.js verify-change --workspace /path/to/workspace --changed-files
```

Reference `hvigorw` and `UiTest` adapter scripts for `verify-run --trust-commands` are
included under `examples/adapters/hvigorw-build.mjs` and `examples/adapters/uitest-behavior.mjs`.

The command checks supplied evidence only. Review `findings` and `next`, correct the
affected code, then capture fresh results. Missing build evidence, unresolved SDKs and
untested list interactions can produce an inconclusive result. Run semantic checks
separately. Limits are 512 KiB for source and 2 MiB per log or trace.

### Verify a build and retry a repair

Use `verify-run` with your own trusted adapters. This example assumes two executables
that you have already reviewed. Each command is a JSON argument array, starting with an
absolute executable path. VeriKit runs it directly in the workspace.

```bash
node dist/verikit-cli.js verify-run --workspace /path/to/workspace \
  --output @entry/src/main/ets/pages/Index.ets --task "Add an ArkUI search field" \
  --build '["/absolute/path/build-hap"]' --behavior '["/absolute/path/check-search"]' \
  --trust-commands
```

The build adapter must emit the Hvigor result. The behavior adapter must print one
rendered UI trace in the format above. Each run covers one source file and one list
scenario. Pass `--module entry/src/main/module.json5` to check permissions.
Use `--kit arkui --judge /absolute/path/judge.js` for the Kit's semantic checks.

An optional `--repair '["/absolute/path/repair"]'` adapter reads the failed attempt as
JSON on stdin and edits the selected file or manifest. VeriKit rebuilds and rechecks once.
Use `--max-repairs 2` for a second retry. Commands can modify your files and run with
your privileges. Missing or contradictory evidence requires review.

Add `--record-outcome` with a task, Kit list, judge and behavior adapter to save a
successful check locally in workspace feedback mode. Only a matching task, Kit set,
workspace and SDK can display that historical result. It expires within 90 days,
does not change routing, and cannot establish that later edits still work.

### Extract recipes from past projects

Scan a local directory of HarmonyOS projects and save the draft evidence report.

```bash
node dist/verikit-cli.js extract-recipes --corpus /path/to/codelabs > recipe-candidates.json
```

Each candidate needs at least two feature Kits with evidence from the same production file,
direct calls to local helpers, or an ArkUI interaction or state update tied to an API. The scan
follows exact calls up to two steps from the feature and records files, usage lines, call links,
and the observed SDK.
It counts versioned copies and identical source as one project family and flags existing recipes
that already contain the Kits. Use `--min-projects 2` to focus on repeated combinations.

Check the evidence behind a suggestion. A draft has routing examples. A
`source-audited` entry adds a specific interaction observed in production source,
the SDK versions involved and the number of distinct project families. A historical
example can also carry a source audit. These checks do not certify the feature on
your SDK. A locally compiled review has its own `source-reviewed` status.

Read the cited source and check how the APIs work together. Write the feature's trigger
phrases and guidance in a `verikit-recipe-reviews/v2` review file. Put the headline Kit first
in `skills` and copy `evidence_id` from the chosen observation's `id`.

```json
{
  "format": "verikit-recipe-reviews/v2",
  "recipes": [{
    "id": "dismiss-on-tap",
    "name": "Cancel a reminder notification from a button",
    "when": ["Cancel a reminder notification when the user taps an ArkUI button."],
    "skills": ["notification-kit", "arkui"],
    "roles": { "notification-kit": "Cancel by ID", "arkui": "Handle the button tap" },
    "requirements": [["notification", "通知"], ["button", "按钮"]],
    "tests": {
      "positive": ["Dismiss a reminder notification by tapping an ArkUI button."],
      "negative": ["Cancel a reminder edit when the user taps an ArkUI button."]
    },
    "notes": "Cancel the published notification from the button handler.",
    "evidence_id": "paste the observation id here",
    "reviewed_by": "Your name",
    "reviewed_at": "2026-12-11"
  }]
}
```

```bash
node dist/verikit-cli.js compile-recipes --corpus /path/to/codelabs \
  --reviews recipe-reviews.json > reviewed-recipes.json
```

Each requirement group needs a matching phrase. Compilation tests the triggers, a
separate positive example and a similar request that must bypass the recipe. Version 1
reviews remain readable. Without routing tests, a source recipe can supply
guidance only when the task independently supports every Kit in the recipe.
An optional `feedback_choice` from `review-feedback` can
record the motivation for a review. It cannot replace source evidence.

Compilation rescans the corpus and checks each source in the selected evidence. It rejects changed
evidence, unsupported Kits, and duplicate recipe IDs. The output includes the existing catalog plus
the reviewed recipes. Set
`VERIKIT_COMPOSITIONS_FILE` to its absolute path in the agent or server environment. Before
adopting a recipe, run `route --compose` on a matching prompt and a similar prompt that needs
a different feature. The observed SDK describes the historical source. Verify API availability
and build the feature on the target SDK before treating a recipe as validated.

## 中文

VeriKit 根据 HarmonyOS 工作区选择 SDK Kit 和参考文档，支持 Claude Code、Codex 和 OpenCode
的命令行与本地桌面会话。运行代理或服务端的环境需要 Node.js 22 或更新版本。

### 安装

从 [GitHub Releases](https://github.com/rshu/VeriKit/releases) 下载校验文件和安装包，
校验后解压。以下示例中的 `/absolute/path/to/VeriKit` 是解压后的 `package` 目录绝对路径。
[校验和解压步骤](#install)

**Claude Code 2.1.295+**。在终端 Claude Code 会话中运行以下命令，选择用户范围后，
同一台机器上的桌面应用也可使用这份安装。

```text
/plugin marketplace add /absolute/path/to/VeriKit
/plugin install verikit@verikit-local
```

从桌面安装时，先在终端运行 `claude plugin marketplace add "/absolute/path/to/VeriKit"` 添加市场。然后在
Claude 的 **Code** 标签页打开本地会话，在输入框旁选择 **+ → Add plugins** 或
**Plugins → Browse plugins**，安装 `verikit`。

**Codex 0.164.0+**。终端用户用 VeriKit 目录的绝对路径执行以下命令。

```bash
codex plugin marketplace add "/absolute/path/to/VeriKit"
codex plugin add verikit@verikit-codex
```

桌面用户在 ChatGPT 的 Codex 中将 VeriKit 目录添加为本地项目，然后重启应用。在
**Plugins** 中选择 **VeriKit for Codex**，安装 **VeriKit**，再打开 HarmonyOS 项目。
通过终端的 `/hooks` 或桌面的 **Settings → Hooks** 审核并信任钩子，即可启用自动路由。

**OpenCode 2.x（2.2.5 或更新版本）**。将 VeriKit 目录的绝对路径加入
`opencode.jsonc` 或 `opencode.json` 的 `plugins` 数组。配置文件可放在
`~/.config/opencode/` 或项目根目录。桌面应用使用所连接服务端的配置。[配置示例](#opencode-2x)

### 使用

打开 HarmonyOS 项目，直接描述要实现的功能，例如“在待办应用中添加一个显示已完成任务的开关，
并用 ArkData 用户首选项保存设置”。如果代理提示 Kit 或组合配方有冲突，请按提示选择。
如果需求是“让用户选择从图库选照片或用相机拍摄，两种方式都要实现”，VeriKit 会推荐两种操作所需的 Kit。
如果需求是“添加一个按钮，先让我决定是复制到剪贴板还是调起系统分享面板”，则会给出两个方案，
都保留按钮所需的 ArkUI。直接分享与指纹认证后分享也可作为两个方案，只有后一种需要身份认证。
VeriKit 最多列出八种实现方案。无法识别某个备选方案或必需操作与禁用的 Kit 冲突时，
代理会先请你澄清需求。可在 `coverage.blocked` 中查看受限的 Kit。
已经完成或留到以后开发的功能默认不参与本次推荐。保存偏好时，应包含共同需求、所选方案和必要的依赖。

需要手动查询时，在任务前加路由指令。

| 代理 | 指令 |
| --- | --- |
| Claude Code | `/verikit:verikit-route`、`/verikit:verikit-verify`、`/verikit:verikit-doctor` |
| Codex | `$verikit:verikit-route`、`$verikit:verikit-verify`、`$verikit:verikit-doctor`（或在桌面应用的技能选择器中选择） |
| OpenCode | `/verikit-route`、`/verikit-remember`、`/verikit-doctor`（内置工具 `verikit_route`、`verikit_check_file`、`verikit_verify_ui`、`verikit_docs_coverage`、`verikit_doctor`，并支持编号菜单直接回复确认） |

VeriKit 根据 `build-profile.json5` 检测 SDK 版本。确认 HarmonyOS 版本后，自动路由立即返回匹配的缓存 Kit 或内置参考，在后台补充缺失或过期的文档。手动查询未命中缓存时，网络等待上限为 2.5 秒。设置 `VERIKIT_DOCS_MODE=offline` 可关闭文档网络请求，设置 `VERIKIT_DOCS_LANG=cn|en|auto` 可指定文档索引语言。
[SDK 与离线模式说明](#sdk-and-offline-use) · [更新与排查](#updates-and-troubleshooting)

路由结果的 `evidence` 说明各 Kit 的作用，`coverage` 列出必要、附加和排除的 Kit；当工程包含 `module.json5` 且所选 Kit 声明了尚未配置的权限时，还会提示 `missing_permissions`。自动路由只提供各主题的首选参考，在预算允许时附带精简的 `micro_excerpts`（可通过 `VERIKIT_INLINE_EXCERPTS=off` 关闭），手动指令可查看更完整的结果。设置 `VERIKIT_WORKSPACE_EVIDENCE=off` 可关闭对任务中明确提到的项目源文件的本地检查。

用 `verikit remember <Kit 列表> | <原始任务>` 保存选择。工作区偏好默认有效 90 天，`VERIKIT_FEEDBACK=session` 将偏好限制在当前会话，最长一天。`review-feedback` 可查看原始任务的选择记录，`forget-feedback` 可清除。新配方需要源码证据、各 Kit 的职责及正反例路由测试。[查看配方审核方法](#extract-recipes-from-past-projects)

OpenCode 2.2.5 会把标准输入中用双引号包裹的整条命令和位置参数以相同形式传给插件。如果只想讨论示例，请在命令前写上“解释这条命令”，以免保存选择。

偏好匹配支持部分中英文改写，同时保留数量、引号内的文案、HTTP 方法和操作顺序等条件。相似记录的选择不一致时，VeriKit 会重新路由。
配方中的源码核查记录说明具体的协作方式、原项目的 API 版本和独立项目族数量。仍需在目标 SDK 上构建并验证实际行为。

对 ArkUI 搜索、筛选或连续添加任务，按 `ui_checks` 在模拟器或设备上测试，从界面记录各步骤实际显示
的行标识。使用 `verify-ui --trace` 与预设数据比较，确认清空搜索后恢复列表，筛选状态下
修改条目后立即刷新，连续添加两项后均能显示。对于异步加载的列表，再次打开页面，在数据返回前输入搜索词。将加载后首次显示的行 ID 记入 `observed.queryBeforeSeed`，确认无需再次输入即可看到匹配结果。
即使静态检查未发现问题，也请保留这一步。`verify-change` 会检查加载结果是否覆盖了筛选后的列表，包括用 `tasks.slice()` 等方式复制全部数据的情况。

使用 `verify-change`（支持单文件、多文件 `@a.ets,b.ets` 或 `--changed-files` 自动检查 git 改动）联合检查源码、Hvigor 日志和界面记录。Claude Code 也会在编辑 `.ets` 文件后自动运行静态检查（可通过 `VERIKIT_POST_EDIT_CHECK=off` 关闭）。仅编译通过时，应说明交互尚未验证。[查看记录格式](#check-a-reactive-arkui-list)

使用 `docs-coverage --workspace <目录>` 查看各 Kit 的版本化文档缓存，追加 `--prefetch` 可根据项目中的实际调用在后台预取资料；使用 `doctor --workspace <目录>` 检查环境、SDK 检测、工作区 Kit 依赖、缓存健康度、偏好记录与 `gate.log` 提示。
设置 `VERIKIT_SDK_ROOT` 可查阅版本完全匹配的本地 SDK 声明（函数、类/接口方法与枚举），并辅助核验缺少版本标注的官方指南（如 Hypium）。通过 `VERIKIT_CONTEXT_BYTES` 调整自动提示的字节预算，
通过 `VERIKIT_CONTEXT_REUSE=off` 关闭会话内复用。其他兼容 MCP 的宿主可通过 `node integrations/mcp/server.js`（或 `@verikit/claude-code-plugin/mcp`）接入本地 stdio MCP 服务。置信等级表示证据强弱，不能解读为正确率。

使用 `verify-run` 可串联编译、界面验证和最多两轮修复（仓库内置 `examples/adapters/hvigorw-build.mjs` 和 `examples/adapters/uitest-behavior.mjs` 参考适配器）。仅对自己审核过的命令启用 `--trust-commands`。
`--record-outcome` 单独保存验证记录，后续匹配时可查看，记录不会改变 Kit 选择。修改代码后需要重新验证。
[查看验证流程](#verify-a-build-and-retry-a-repair)

## Development

Agent integrations live in `integrations/claude-code/`, `integrations/codex/`, and
`integrations/opencode/`. They share the router and Kit catalog shipped in `dist/` and
`skills/`. Install from the repository root, where the plugin discovery manifests live.

```bash
npm ci
npm run build
npm test
npm run check:build
```

To evaluate routing offline, run `node scripts/evaluate-routing.mjs cases.json /path/to/workspace`.
Supply a JSON object with a `cases` array. Each case needs a `prompt`, a `required` array of
Kit slugs and optionally an `optional` array. Use empty arrays for expected silence.
See [the bilingual regression cases](test/fixtures/routing-apps.json) for examples.
Label new cases before running them. Every required Kit must be present, with no extra Kit
outside the allowed set. For a design decision, supply two or more distinct complete
Kit lists in `choices` and put their intersection in `required`. One option may
contain every Kit in another. Only the exact set of menu options passes.
For an incompatible request, use `"kind": "clarify"`, empty `required` and the
expected `blocked` Kits. See [decision examples](test/fixtures/routing-decisions.json).
The script measures hook latency and guidance length in characters.
It makes no model calls. The [development cases](test/fixtures/capability-development.json)
cover abstention, single and multi-Kit tasks, and choice menus.

- Append `--all-agents --api 22` to the routing command for a fixed API 22 workspace.
  Replace 22 with the expected workspace API. This replays the cases in order in one
  session per adapter, checks SDK resolution and reports reference coverage. It runs
  the installed-format hooks and OpenCode handlers offline, without a model or GUI.
- Run `node scripts/evaluate-feedback.mjs --workspace /path/to/workspace` against a
  workspace with a resolved SDK. Each choice uses an isolated temporary store.
- Run `node scripts/recipe-audit.mjs --strict --corpus /path/to/codelabs` to compare
  source evidence and paired positive and negative probes for bundled recipes.
  Strict mode rejects missing core Kits, additions outside the recipe, and leaks
  of the target recipe or the removed Kit into the adjacent negative case.
  Add `--verify-source` with the original corpus to detect changes in the audited
  interactions. A different corpus can be scanned without this flag.
- Run `node scripts/evaluate-transfer.mjs --corpus /path/to/codelabs` to compare the
  three adapters on development prompts. Use `--help` for the held-out protocol.
- Run `node scripts/feature-cost.mjs paired-features.json` with one record per feature
  and arm. Each record needs `feature`, `arm` (`enabled` or `disabled`), the complete
  `verify-run` result in `verification`, and cumulative `input_tokens` (uncached),
  `output_tokens`, `cache_creation_input_tokens`, `cache_read_input_tokens` and
  `duration_ms`. Include failed attempts. The denominator counts features with passing
  build, behavior and semantic evidence. With no verified features the ratio is undefined.
  The separate `verified_in_both` comparison covers only features verified in both arms.
  Paired runs must exercise the same UI scenario when both traces specify one.

Run the host smoke tests with the respective agent installed. CI runs them against an extracted
npm package. The Codex desktop check uses its app-server protocol. Set the optional executable
path to test a binary bundled with a desktop app.

| Agent | Smoke test | Desktop executable override |
| --- | --- | --- |
| Claude Code | `npm run check:claude` and `npm run check:claude-resume` | `VERIKIT_CLAUDE_DESKTOP_BIN` for `check:claude` |
| Codex | `npm run check:codex` and `npm run check:codex -- --desktop` | `VERIKIT_CODEX_CLI` |
| OpenCode | `npm run check:opencode` | `VERIKIT_OPENCODE_CLI` |

[Compatibility workflow](.github/workflows/compatibility.yml) · [SkillContract Core snapshot](vendor/skillcontract-core/) · [License](LICENSE)

### Release

Use a pull request to update the package, lockfile, and plugin manifest versions together.
After it merges, push a `v<version>` tag on that commit. The [release workflow](.github/workflows/release.yml)
runs the pinned compatibility checks and publishes the package with its SHA-256 checksum.
The separate [weekly canary](.github/workflows/compatibility-canary.yml) checks current agent releases.
