# Implement — 右上角项目身份区

## 执行清单

### A. Host 数据面
1. [x] 新增 `host/lib/identity.mjs`：`fileInfo` / `checkSkillStatus` / `buildMcp` / `fromJsonFile` / `fromTomlFile`（零依赖，sha256，realpath 去重，三态 sameAsSource）
2. [x] 新增 `host/test/fixtures/identity/`：
   - `skill/source/SKILL.md`（内容 A）、`skill/store/SKILL.md`（A 副本）、`skill/stale/SKILL.md`（内容 B）
   - `mcp/.claude.json`（2 user + 1 project）、`mcp/.codex/config.toml`（1 个 http）、`mcp/config/mcporter.json`（坏 JSON）
   - `empty/`（空目录）
3. [x] 新增 `host/test/identity.test.mjs`：七类断言（一致 / 落后 / 源缺失不冒充 / 同物理文件合并 / 全未装 / 坏 JSON 只记 error / 空目录 total=0）
4. [x] 改 `host/server.js`：`checkSkillStatus` 换调 lib（homedir 推导 + 三态），删旧实现；新增 `GET /api/mcp`、`GET /api/version`
5. [x] `host/test/server.test.mjs`：新路由冒烟（mcp / version / skill-status 形状）

### B. 前端
6. [x] `extension/shared/protocol.js`：ROUTES 增 `mcp`、`version`
7. [x] `extension/views/skills.js`：三态 unknown 渲染（灰）；`syncCommand()` + needSync 区块（可复制命令）；`skills.test.js` 补断言
8. [x] 新增 `extension/views/mcp.js`：normalize / summary / load / popover（对齐 skills.js 模式）
9. [x] 新增 `extension/views/mcp.test.js`：normalize 与 summary 纯逻辑 + 渲染冒烟
10. [x] 新增 `extension/views/version.js`：`versionChipModel()` 纯函数（dev/stale↑/? + title + copy 串）+ load + popover
11. [x] 新增 `extension/views/version.test.js`
12. [x] `extension/sidepanel.html`：header-right 增 `#btn-mcp`、`#version-chip`（含隐藏 span）；增 `#mcp-popover`、`#version-popover`；删 `#app-version`
13. [x] `extension/entries/sidepanel.js`：删 renderVersionBadge 直调（改由 version 视图接管）
14. [x] `extension/components/dom-refs.js`：增 mcpBtn/mcpPopover/versionChip/versionPopover 等 refs
15. [x] `extension/entries/bind-views.js` / `entries/app.js`：绑定交互 + 加载时机（失败静默）
16. [x] `extension/sidepanel.css`：`.mcp-popover` / `.version-popover` / `.version-chip` 样式

### C. 验证
17. [x] `npm run build:css`（dist 同步）
18. [x] `npm run lint`（根，含 extension eslint + host eslint）
19. [x] `npm test`（extension vitest + host node:test + dev-loop）
20. [x] 手动核对：删/改名 `~/.claude/skills/journal/SKILL.md` → ❌ + 同步命令；改内容 → ⚠️（dev 环境）
21. [x] `git -C E:/primary/projects/loop status --porcelain` 确认参考仓库零改动

## 回滚点

- 每步独立可编译；A（host）与 B（前端）分开 commit 也可运行（旧前端读新 skill-status 兼容）。
- 纯新增文件删除即回滚；server.js / skills.js 改动用 git checkout 回滚。

## 验证命令

```bash
npm run build:css
npm run lint
npm test
git -C E:/primary/projects/loop status --porcelain  # 必须为空
```
