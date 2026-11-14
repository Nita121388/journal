# PRD — 右上角项目身份区（Skill 状态 · MCP 状态 · 版本）

## 背景

用户无法在界面上回答「我在这台机器上装对了没有」：

- Skill 弹窗已有（`/api/skill-status` + `views/skills.js`），但判定口径有一处冒充 bug（见下）且缺同步命令。
- MCP 配置概况完全没有入口。
- 版本徽标只在左上角是一行 hidden 小字，无 dev/stale 标记、无完整身份。

参考实现：`E:/primary/projects/loop/board`（identity.mjs / identity.test.mjs / IdentityChips.tsx），照抄结构与判定口径，不抄死路径。loop 仓库只读。

## 需求

页面右上角（header-right）三个紧凑徽标，点开各自弹窗详情：

1. **Skill 状态**（复用现有 `#btn-skills` + 弹窗，修口径 + 补功能）
   - 状态：✅ 已装且与项目源一致 / ⚠️ 已装但落后于项目源 / ❌ 未安装 / 灰 = 检测中或无法比对。
   - 未装或落后时，弹窗里给出**可复制的同步命令**（`mkdir -p "<dir>" && cp "<源>/SKILL.md" "<dir>/SKILL.md"`），由人或 agent 执行——**界面绝不代写用户目录**。
2. **MCP 状态**（新增）
   - 徽标显示 server 总数；弹窗列每个 server（名称 / stdio|http / 来源客户端）。
   - 列出全部四个客户端配置文件路径（不存在的标「未创建」，可复制路径）。
   - 0 个 server 时给引导文案：「把 [mcp_servers.名字] 或 mcpServers 条目加进任一文件后刷新」。
3. **版本**（从左上角迁到右上角，升级为 chip）
   - `vX.Y.Z` + dev / stale↑ / ? 标记；title 带完整版本身份；点开弹窗显示完整身份 + 可复制版本串。

## 不可破的判定口径（照抄 loop）

- **只读**：只 stat + 读文件；MCP 只解析配置文本，绝不执行其中的 command、不连 url。
- **三态不冒充**：项目源缺失 → `sameAsSource = null`（unknown），已装的副本不许被冒充成 stale 或 ok；源在且内容不同 → false；相同 → true。
- **物理文件去重**：多个入口若指向同一物理文件（junction/链接），合并为一行展示（journal 用 realpathSync 去重，等效 loop 的 inode 去重，且 Windows 上更稳）。
- **内容比对用 sha256**；比对用字段（real/hash）不出服务端。
- **静默降级**：检测失败 → 灰色徽标 + 标题写明原因；不弹错、不阻塞页面其它功能。
- **零依赖**：服务端新模块只用 node 内置（fs / path / crypto）；TOML 用极简手写解析（只抠 [mcp_servers.*] 段）。

## 适配决策（已与用户确认）

- 版本 stale 判定：host 读仓库 `extension/manifest.json` 版本 vs 运行中 manifest 版本对比（命中 version-badge.js 注释记录的「Chrome 加载旧部署副本看不出变化」痛点）。host 不可达 → `?`。
- dev 标记：manifest `name` 含 `(dev)`。
- 左上角 `#app-version` 移除，版本只出现在右上角身份区。
- 项目无 i18n、无 typecheck，这两个口径不适用。
- 弹窗交互复用现有 layer-stack 弹窗模式（Esc / 外点关闭 / 锚点右对齐），不新造交互。

## 验收标准

- [ ] 右上角三个徽标可见，状态与真实磁盘一致（手动改名/删文件可验证 ❌ 与 ⚠️ 态）
- [ ] 未装 skill 时弹窗能复制出一条可直接执行的同步命令
- [ ] MCP 解析对坏配置文件只记 error 不崩；缺失文件标「未创建」
- [ ] 服务端新模块有单测（夹具覆盖：一致 / 落后 / 源缺失 / 同物理文件合并 / 全未装 / 坏 JSON / 空目录），全绿
- [ ] `npm run lint` + `npm test`（extension + host + dev-loop）全过；`npm run build:css` 重建 dist
- [ ] loop 参考仓库零改动

## 红线

- 界面绝不代写用户目录（只给可复制命令）。
- MCP server 定义里的 command 绝不执行、url 绝不连接。
