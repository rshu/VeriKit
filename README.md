# VeriKit — HarmonyOS Kit selection for Claude Code

[中文](#中文) · [English](#english)

## 中文

VeriKit 是 Claude Code 插件。它在编写 HarmonyOS 代码前，从 100 个 SDK Kit
中选择适合任务的 Kit，并列出相关参考文档。它结合 BM25、Kit 触发规则和多 Kit
组合配方。排序与配方发生冲突时，Claude 会请你选择，并按原任务为选中的
Kit 查找文档。无关提示会直接通过。

### 安装

需要 Node.js 20 或更新版本，以及 Claude Code 2.1.295 或更新版本。在 Claude Code 中运行：

```text
/plugin marketplace add rshu/VeriKit
/plugin install verikit@verikit-local
```

已安装时，可以运行 `/plugin marketplace update verikit-local`，再运行
`/plugin update verikit@verikit-local`，然后重新启动 Claude Code。也可以在仓库
根目录用 `claude --plugin-dir .` 试用当前检出版本。

### 使用

在 Claude Code 中可以直接描述所需功能，也可以显式调用
`/verikit:verikit-route`。例如：

```text
/verikit:verikit-route 用 ArkData 用户首选项持久化本地设置
```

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

### 开发与检查

运行 `npm ci`、`npm run build` 和 `npm test`。
`npm run check:build` 检查提交的 CLI 是否与源码同步。
安装 Claude Code 后，`npm run check:claude` 可校验插件和市场清单，并在不调用
模型的情况下测试实际钩子。
`npm run check:claude-resume` 通过本地模拟接口检查退出后恢复会话的流程。
[GitHub Actions 工作流](.github/workflows/compatibility.yml) 会定期使用最新版
Claude Code 执行这些检查。

HarmonyOS SDK 参考文档来自公开开发者文档，以官方版本为准。部分存档图片
使用有时效的外链。标记为 `validated` 的组合配方记录了历史样例及其 SDK
版本，样例项目位于上游工作区。[许可证](LICENSE)

## English

VeriKit is a Claude Code plugin that chooses HarmonyOS SDK Kits and reference
docs before the agent writes code. It ranks 100 Kits using BM25 and Kit-specific
triggers, then checks for recipes for multi-Kit features. When the ranking and the
recipe disagree, Claude asks which Kits to use and retrieves references for that
choice using the original task. Unrelated prompts pass through.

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

### Use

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

### Develop and check compatibility

```bash
npm ci
npm run build
npm test
npm run check:build
npm run check:claude
npm run check:claude-resume
```

The build uses the [pinned SkillContract Core snapshot](vendor/skillcontract-core/)
and writes the checked-in Node bundle. `check:build` verifies that the bundle
matches its source. With Claude Code installed, `check:claude` validates both
manifests and exercises the live prompt hook without using a model.
`check:claude-resume` checks a restart against a scripted loopback API.
The [compatibility workflow](.github/workflows/compatibility.yml) tests the bundle
and hooks across operating systems and runs these checks against the latest
Claude Code release every week.

The bundled HarmonyOS reference text comes from public developer documentation.
Consult the official docs for current API guidance. Some archived images use
expiring external URLs. Recipes marked `validated` record the SDK and example
used for historical validation. The sample projects live in the upstream
workspace. [License](LICENSE)
