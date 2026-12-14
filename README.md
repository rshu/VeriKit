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
| Claude Code | `/verikit:verikit-route` |
| Codex | `$verikit:verikit-route` or select the VeriKit routing skill from the desktop skill picker |
| OpenCode | `/verikit-route` |

You can also run the bundled router from the VeriKit directory.

```bash
node dist/verikit-cli.js route --workspace "/path/to/HarmonyOS-project" \
  --task "Persist a HarmonyOS setting with ArkData Preferences" --compose --deep
```

Run `node dist/verikit-cli.js --help` for Kit selection and verification options.

### Remember a Kit correction

In Claude Code, Codex, or OpenCode, submit the original task with your preferred Kit slugs.

```text
verikit remember network-kit,arkui | Make an HTTP GET request and render a JSON list.
```

OpenCode also accepts `/verikit-remember` in place of `verikit remember`.

Claude Code also saves a different Kit list explicitly named in response to a displayed
conflict menu. A remembered choice is used for the same workspace and SDK when you repeat
the task or make a small wording change such as adding “please.”
The current prompt's Kit requirements and exclusions still apply.

With the standalone CLI, add `--remember` to an explicit `route --deep --kit …` selection.
Use `route --compose --deep` to see whether the saved choice applies.
To clear a choice for an original task, run the following from the VeriKit checkout.

```bash
node dist/verikit-cli.js forget-feedback --workspace /path/to/workspace \
  --task "Make an HTTP GET request and render a JSON list."
```

Feedback stores Kit slugs and task fingerprints locally under `~/.verikit/feedback`.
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
Set `VERIKIT_DOCS_CACHE_DIR` to use a specific cache directory. For topics covered by a bundled
fallback, check API availability against the workspace SDK.

### Updates and troubleshooting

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

For search and filtering, the route includes `ui_checks`. Exercise the interactions on an
emulator or device. Use a small fixture whose rows fit on screen. Give each row a stable
string ID. Set `all` and `matching` from the fixture and record `observed` independently
from the rendered rows in display order after each interaction.

```bash
node dist/verikit-cli.js verify-ui --trace search.json
```

For example, enter a query matching only row B, clear it, enter a query with no matches,
then clear it again. The following example shows the resulting trace.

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
    "restored": ["A", "B", "C"]
  }
}
```

For `"scenario": "filter"`, record `initial`, `filtered`, `restored`, `filteredAgain` and
`afterChange`. Set the top-level `removed` field to the ID of a matching row you changed
while the filter was active. It should disappear immediately. The command checks the supplied
trace locally and returns 0 for a match, 1 for a mismatch and 2 for insufficient evidence.
It does not drive the device. Report untested interactions separately from a successful build.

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

Read the cited source and check how the APIs work together. Write the feature's trigger
phrases and guidance in a `verikit-recipe-reviews/v1` review file. Put the headline Kit first
in `skills` and copy `evidence_id` from the chosen observation's `id`.

```json
{
  "format": "verikit-recipe-reviews/v1",
  "recipes": [{
    "id": "tappable-download-progress",
    "name": "Tappable download-progress notification",
    "when": ["Show download progress in a notification that opens the app when tapped"],
    "skills": ["notification-kit", "ability-kit"],
    "notes": "Create a WantAgent for the destination and attach it to the published notification.",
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
需要手动查询时，在任务前加路由指令。

| 代理 | 指令 |
| --- | --- |
| Claude Code | `/verikit:verikit-route` |
| Codex | `$verikit:verikit-route`，或在桌面应用的技能选择器中选择 VeriKit 路由技能 |
| OpenCode | `/verikit-route` |

VeriKit 根据 `build-profile.json5` 检测 SDK 版本。确认 HarmonyOS 版本后，自动路由立即返回匹配的缓存 Kit 或内置参考，在后台补充缺失或过期的文档。手动查询未命中缓存时，网络等待上限为 2.5 秒。设置 `VERIKIT_DOCS_MODE=offline` 可关闭文档网络请求，使用缓存或内置参考。
[SDK 与离线模式说明](#sdk-and-offline-use) · [更新与排查](#updates-and-troubleshooting)

对 ArkUI 搜索或筛选任务，按 `ui_checks` 在模拟器或设备上测试，从界面记录各步骤实际显示
的行标识。使用 `verify-ui --trace` 与预设数据比较，确认清空搜索后恢复列表，筛选状态下
修改条目后立即刷新。仅编译通过时，应说明交互尚未验证。[查看记录格式](#check-a-reactive-arkui-list)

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
