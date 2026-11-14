# Component Guidelines

> How UI building blocks are structured in the extension.

---

## Overview

The extension uses a **side panel** as its main surface. There is **no component framework** (no React/Vue). "Components" are reusable DOM-building functions or partial HTML fragments rendered by plain JS. Keep rendering logic small, pure, and DOM-light.

---

## Component Structure

A reusable UI block is a plain function that takes state and returns a DOM node:

```js
// views/heatmap.js
export function renderHeatmap(container, heatmap) {
  container.replaceChildren();
  for (const [dayKey, count] of Object.entries(heatmap)) {
    const cell = document.createElement('div');
    cell.className = 'heatmap-cell';
    cell.dataset.day = dayKey;
    cell.title = `${dayKey}: ${count} entries`;
    if (count > 0) cell.classList.add('is-filled');
    container.append(cell);
  }
}
```

Rules:
- A "component" = one exported function, one responsibility.
- **Never** build HTML via `innerHTML` with user content (XSS risk). Use `createElement`/`textContent` for anything user-authored (journal text, todo titles).
- `innerHTML` is allowed only for **static, developer-controlled** markup.
- Rendering functions must be idempotent: calling twice with the same state gives the same DOM.

---

## Props Conventions

No framework props. Instead:

- Pass **plain data** (objects/arrays) into render functions; do not pass DOM nodes.
- Keep render functions **pure**: no storage reads, no side effects — the caller fetches state and passes it in.

```js
// bad — component reads storage itself
renderTodoList(); // reads chrome.storage internally

// good — caller owns data fetching
const todos = await loadTodos();
renderTodoList(todos, onToggle);
```

---

## Styling Patterns

- Plain CSS files per page (`sidepanel.css`, `options.css`).
- **CSS custom properties** for the theme palette, defined in `:root` in `sidepanel.css`:

```css
:root {
  --color-bg: #ffffff;
  --color-accent: #4caf50;   /* heatmap "filled" green */
  --color-muted: #9e9e9e;
}
```

- Class names prefixed by block name (`heatmap-cell`, `todo-item`, `todo-item--done`).
- Support `prefers-color-scheme: dark` via a `[data-theme="dark"]` attribute set on `<html>`.

---

## Accessibility

- All interactive elements are real `<button>` / `<input>` / `<textarea>` — no `div` with click handlers where a native control works.
- Side panel must be fully keyboard-navigable (Tab order, Enter/Space activation).
- `aria-label` on icon-only buttons (e.g. delete, toggle).
- The textarea for journal entry is a plain `<textarea>` with an explicit label.
- Focus states must be visible (don't strip `:focus-visible` outlines).

---

## Common Mistakes

- Concatenating user input into `innerHTML` → **XSS**. Always `textContent`.
- Rendering functions that secretly read storage → hard to test, re-render bugs.
- Multiple listeners attached on every render (leak) → attach once, use event delegation on the container.
- Styling with `!important` to fight specificity → restructure CSS instead.
- Debounce + 日期/上下文切换不同步 → 草稿丢失或写入错误目标（见下方 Gotcha）

---

## Gotcha: 防抖保存 + 上下文切换的竞态

**场景**：textarea 输入用 `debounce(500ms)` 保存，但用户可能在防抖窗口内切换编辑目标（如日历选另一天）。若不处理，待执行的防抖回调会用过期上下文保存，或新上下文内容被旧保存覆盖。

**处理模式（flush-before-switch）**：

> 历史来源：该模式最初用于「每日日志」的 textarea 防抖保存（`sidepanel.js` 时期的 `switchToDate`）。
> **该 UI 已在卡片化改版中移除**，但模式继续有效 —— 任何新引入「防抖异步写入 + 可切换上下文」的路径
> （如未来的行内编辑、批量重命名）都必须沿用，否则会写出错目标或丢草稿。

1. `debounce()` 包装函数暴露 `cancel()` 方法，切换前取消未执行的定时器。
2. 切换函数先**立即落盘**当前内容（flush），再更新状态。
3. 用**序列号**防止并发切换：只有最后一次切换能提交，过期异步加载不覆盖 textarea。

```js
// debounce 需可 cancel
function debounce(fn, ms = 500) {
  let timer = null;
  const wrapped = (...args) => { clearTimeout(timer); timer = setTimeout(() => fn(...args), ms); };
  wrapped.cancel = () => { clearTimeout(timer); timer = null; };
  return wrapped;
}

// 切换前先 flush（模式示意；`switchSeq` 现已归 state/view-state.js 的 vs.switchSeq）
let switchSeq = 0;
async function switchToDate(newDate) {
  if (newDate === selectedDate) return;
  const seq = ++switchSeq;
  debouncedSave.cancel();           // 1. 取消防抖
  await saveJournal(selectedDate, textarea.value);  // 2. 落盘当前上下文
  if (seq !== switchSeq) return;    // 3. 已被更新的切换取代
  selectedDate = newDate;
  const text = await getJournal(newDate);
  if (seq !== switchSeq) return;    // 防过期加载覆盖
  textarea.value = text;
}
```

**原则**：任何「异步写入 + 可切换上下文」的 UI 都必须先 flush 再切换；防抖包装器应支持 cancel。

## 卡片图标原子（components/card-icon.js）

卡片左上的小图标只有一个实现：`cardIconEl(card, {cls, size})`。

- 有 `card.emoji` → emoji 文本（内容 emoji 允许）；否则 → `note` 线稿 SVG（currentColor）。
- 产出 `<span class="cls">`，`cls` 沿用既有布局类名（`.card-type-icon` / `.cardpool-type-icon` /
  `.cc-pill-icon`），因此 CSS 不用改结构，只需补 `svg { display:block }`。
- **禁止**再按 `card.type` 给 📝/☑️/💡：类型已退出 UI（见 design-system §14）。
  新增卡片图标位置一律调本原子，不要就地写一份 emoji 映射。

## Gotcha: 短卡片悬停展开 + 拖拽的 CSS 互斥

**场景**：日程画布上时长 ≤ 30 分钟的卡片只有 30px 高，正文被 `overflow:hidden` 裁掉。做法是给这类卡片加 `.is-short`：紧凑布局（收缩 padding、折叠 footer）+ `:hover` 撑开显示完整内容。

**互斥要点**：
1. **悬停展开必须用 `:not(.is-dragging)` 门控**，否则拖拽中指针停在卡片上会让卡片涨高，拖动定位全乱。因为 `pointerdown` 就加 `.is-dragging`（早于任何移动），整个拖拽期间该选择器被排除；`pointerup/pointercancel` 移除后才允许再展开。
2. **过渡抑制规则要两条都写**：`.is-short { transition: height .2s }` 是 0,2,0；`.timeline-card.is-dragging { transition:none }` 也是 0,2,0 且更靠前 —— 拖拽类的抑制会被短的等权重规则覆盖。必须补一条更高特异性的 `body.is-dragging .timeline-card.is-short { transition:none }`（0,3,1），否则拖拽结束卡片会从槽位高度"动画"回弹而非瞬时收起。
3. **撑开靠 `height:auto !important`**：卡片高度由内联 `style.height`（槽位 px）决定，CSS 必须 `!important` 才能覆盖内联样式。这是唯一合理的 `!important` 用法（覆盖内联布局值）。
4. 收缩 `padding-bottom` 时 resize 手柄（`position:absolute; bottom:0`）不受影响 —— 它绘制在流内内容之上。

**原则**：给"靠状态类互斥的交互"（拖拽/缩放/悬停展开）写 CSS 时，逐条核对同特异性规则的出现顺序，并用更高特异性的门控规则显式关掉不需要的过渡。

## Field Registry（字段注册表）

所有卡片字段（内建必选 title/content/tags、内建可选 status/priority/progress/assignedDate/project/schedule、属性库自定义）**统一为一条 `FieldDef`**。真相源 = `extension/shared/field-registry.js`（纯逻辑模块，无 DOM/storage）。禁用 `BUILTIN_DEFS`/`findPropDef` 分叉；读取一律 `getFieldDef(key)`。

### 三维度解耦（各管一件事）
| 维度 | 回答 | 消费者 |
|---|---|---|
| `type` | 值怎么存、用什么控件 | `buildTplDefaultEditor` / `buildPropControl` |
| `behavior` | 引擎拿到值后做什么（渲染/联动/归一化） | 卡片池徽标、时间线、建卡落位 |
| `storage` | 值落卡片哪个字段 | `createFromTemplate` / `readValueFromCard` |

`FieldDef = {key,label,icon,type,behavior,required,source,locked,options?,storage,empty}`。`source:'builtin'|'user'` 只决定可删改权限；`required:true` = 每卡必有的锁定行。behavior 取值：`none|tags|status|priority|progress|date|project|schedule`。

### 签名
```js
initFieldRegistry({ getUserFields: () => propLibrary })  // loadPropLibrary() 之后调一次
getFieldDef(key)                       // → FieldDef|null（替代 findPropDef）
listFieldDefs({source?,behavior?,required?})  // → FieldDef[]（供下拉/渲染遍历）
isReservedKey(key, RESERVED_PROPS)     // 内建 key + 保留字统一判定
writeValueToCard(card,key,value)       // 按 storage 落位（建卡）
readValueFromCard(card,key)            // 按 storage 读回
```

### 契约：writeValueToCard 语义
- `storage.kind==='card'`：`fields.value` 存在则写一级字段 `v = value ?? empty`（无条件写）；`fields` 无 value（schedule）则按 `{start,end,duration}` 展开写 `startTime/endTime/duration`。
- `storage.kind==='props'`（用户字段默认）：**仅当 value 非 undefined/null/'' 才写** `card.props[key]`。
- **未登记 key**（旧模板里属性库已删除的字段）：`getFieldDef` 返回 null → 退化为 `props` 写入，保持旧 `default:` 分支行为，不得丢值。

### 行为分发取代硬编码 key
卡片池徽标按 `def.behavior` 遍历（**seed 数组顺序 = 渲染顺序**，改动顺序即改视觉顺序）；建卡用 `writeValueToCard` 取代 `switch(key)`。业务规则（如状态筛选 `statusMatches`、时间线布局）**不属于字段分发，不动**。

## Gotcha: 显式 null 与 `??` 的陷阱

**场景**：注册表 `empty` 可能是显式 `null`（progress/assignedDate 等“空即无值”的字段）。

**陷阱**：`const empty = st.empty ?? def?.empty ?? defaultEmpty(type)` —— `??` 把显式 `null` 当“缺失”跳过，继续回退到 `defaultEmpty('number')`（`''`），于是建卡时空进度被写成空串而非 null。

**正解**：用 `hasOwnProperty` 判断“属性是否存在”，而非 nullish 判断。
```js
const empty = Object.prototype.hasOwnProperty.call(st, 'empty') ? st.empty : defaultEmpty(def?.type);
```

**原则**：注册表/配置里的“可能为 null 的显式默认值”不能用 `??` 兜底，只能用属性存在性判断。

## Gotcha: 共享 document 的 Esc 监听器竞争

**场景**：多个浮层（属性行右键菜单 `propRowMenuEl`、行内图标 `rowIconPop`、字段选择 `fieldPickerEl`）各自在 `document` 上注册 keydown，且有一个全局 Esc handler 会关掉整个构建器/编辑器。

**陷阱**：浮层自己的 `onKey`(Esc→close) 与全局 handler 同挂在 document；`stopPropagation` 无效（同节点，stopPropagation 不阻止兄弟监听器；只有 `stopImmediatePropagation` 有效但会破坏全局语义）。若浮层用 `setTimeout(0)` 注册，监听器顺序在全局之后 → Esc 先关浮层再关整个构建器。

**正解**：全局 Esc handler 必须把每个浮层变量列入 early-return 列表，Esc 只关最上层浮层。
```js
if (propRowMenuEl && e.key==='Escape') { e.preventDefault(); closePropRowMenu(); return; }
if (fieldPickerEl  && e.key==='Escape') { e.preventDefault(); closeFieldPicker();  return; }
if (rowIconPop     && e.key==='Escape') { e.preventDefault(); closeRowIconPicker(); return; }
// 都不开时才落到：关整个构建器/编辑器
```

**原则**：新增同域浮层时，三件事成套做——① 声明模块级 `xxxEl` 变量；② 全局 Esc handler 加一行 early-return；③ 重建宿主（`render*()`）时先 `closeXxx()`。

## 组件层三件套（components/ 原子复用）

编辑弹窗里曾有三类重复实现，已收口为 `components/` 下的原子。**新增同类 UI 必须复用，不得就地再写一份。**

| 组件 | 导出 | 何时用 | 消掉的重复 |
|---|---|---|---|
| `seg.js` | `createSegGroup(container,{dataKey,onPick,initial})` / `syncSegValue` | 任何「多选一」分段胶囊（状态/优先级/筛选） | `updateStatusSeg` 与 `updatePrioritySeg` 两份逐行同构的遍历 |
| `chip.js` | `createChip({label,onRemove,static,active,title})` | 任何标签 chip（可删/只读/筛选态） | `card-editor.js` 与 `views/timeline-card.js` 各手写一份 |
| `property-row.js` | `createPropRow({key,label,icon,hint})` / `createPropDivider` | 任何「属性名 + 值」两列行 | 内建属性 `.ce-section` 卡片与自定义属性 `.prop-row` 两套结构 |

### 使用约定

- `createSegGroup` 用**容器级事件委托**（只注册一次），回调只上报值、不写业务状态 —— 状态归属仍在 `features/`。
  同值点击会短路（不回调），因此「重复点当前项」不会产生副作用。
- `createChip` 的 `×` 必须是独立 `.chip-x` 元素 + `aria-hidden`，**禁止** `textContent = name + ' ×'`：
  后者会让读屏念出「乘号」，且整块点击即删除、无法只选中文本。
- `createPropRow` 输出 `.prop-row > .prop-key + .prop-val`，`data-key` 落在行上供 CSS 分流；
  `.prop-row` 在网格容器里是 `display: contents`，所以它既是语义容器又不破坏两列对齐。

### Gotcha: `display: contents` 的行不能再当 flex 容器

自定义属性区（`.props-list`）与内建属性区（`.ce-props`）都用两列网格，行是 `display: contents`。
如果给 `.prop-row` 同时写 `display: flex`，两者互相覆盖，先出现的那条生效取决于书写顺序 ——
曾出现「自定义属性行散成两列、编辑/删除按钮跑到新行」的视觉错位。
**正解**：网格容器负责列宽，行只做 `display: contents`，行内子元素用 `.prop-val` 自己的 flex 排布。

## Unified Card Pool (统一卡片池，阶段 B)

- **待办不是独立区块**：卡片池是唯一主视图，`status ∈ {todo,doing}` 即「待办」筛选（`statusMatches(c,'active')`），与其他筛选（标签/项目）AND 叠加。
- **渲染纯函数**：`renderCardPool()` 从 `allCardsCache`（非 `getPoolCards`）过滤；`statusMatches` / `chipSpan` 为纯辅助。
- **状态着色**：`.cardpool-item.status-{todo|doing|done|none}` 用左侧色条区分；done 卡降透明度。
- **布局**：`.is-list`（列表，隐藏 chips/进度，显示只读元数据行 `.cardpool-sysmeta` = 修改时间 + 🤖AI/👤人工）；默认卡片视图（两行）。
- **只读元数据**：修改时间/来源来自 `card.meta.updatedBy`，仅文本展示不可编辑。
- **命名视图 / 模板 / 属性库** 存 host `meta`（经 `getHostMeta/setHostMeta`），不入 chrome.storage；本机不跨端同步。
- **进度↔状态联动**：`editorStatus.value==='done' ⇒ progress=100`；`progress>=100 ⇒ status='done'`，回退 `doing/todo`。时长↔起止双向：`updateEditorDuration`（起止→时长）+ `onEditorDurationInput`（时长→结束）。
- **保留字保护**：自定义属性 key 必须过 `RESERVED_PROPS`（`title/status/…` 不可用作属性名）。

## Gotcha: 行内编辑（原位替换）+ 数据标识（key）语义

**场景**：模板构建器属性行要支持「双击属性名 → 原位变 input → 回车/失焦确认、Esc 取消」，且新建属性时按属性名自动推断 type/icon/options、key 取属性名。

**行内编辑要点**（`openNameEditor` 模式，`features/template-rows.js`）：
1. **原位替换而非弹窗**：把 `<span>` 用 `replaceWith(input)` 换掉，`input.focus()+select()`；提交/取消后整块 `renderTemplateBuilder()` 重建。
2. **Enter 提交 / blur 提交 / Esc 取消**：`keydown` 里 Enter→`finish(true)`、Esc→`finish(false)`；`blur`→`finish(true)`。`finish` 用局部 `done` 防重入（blur+Enter 连发）。
3. **拒绝提交要能保持编辑态**：`onCommit` 返回 `false` 时（如保留字拦截），`finish` 把 `done` 复位、不重建列表、焦点留在 input —— 用户可继续改。这是「校验失败不吞输入」的关键。
4. **实时推断不能重建列表**：输入过程中要按名字改图标/类型，只能**局部替换** `.tpl-prop-icon` 文本和 `.tpl-prop-value` 的 `replaceChildren()`，重建整棵列表会打断输入焦点。

**数据标识（key）语义**（模板/属性库通用）：
- **key = 数据身份，label = 显示名**：创建时 key 取属性名（自动去重 `(2)`、`(3)`），改名**只改 `def.label`，key 永不变** —— 否则已填卡片数据按旧 key 存、改名即断链。
- **新建属性必须过 `RESERVED_PROPS`**：自定义属性 key 不得撞一等字段（`title/status/priority/project/…`）。注意 `dedupeKey` 会给保留字加后缀绕过，所以**先判原始名、再 dedupe**。
- 图标/显示名覆盖允许，类型锁定（内置三件套）时右键菜单不出现「修改类型/移除」。

**原则**：凡「原地编辑 + 校验失败重来」的交互，onCommit 必须支持「返回 false 拒绝且不丢焦点」；凡「名字即数据标识」的字段，改名路径与 dedupe 路径必须分开，防止校验被去重绕过。

## 日历公共卡片组件（calendar-card.js）

月/周/日三视图的卡片渲染**只有一个实现**：`views/calendar-card.js`。

| 导出 | 用途 | 渲染档位 |
|---|---|---|
| `renderCardPill(card, opts)` | 月格 / 全天行的紧凑 pill | L0（`md-lite` 单行） |
| `renderDayCardList(cards, opts)` | 月格事件列表（最多 `MAX_PILLS_PER_DAY` 条 + `+N`） | L0 |
| `renderDayHeader(dayKey, opts)` | 日期头（大号日号 + 节日副标 + 今天标记 + 计数） | — |
| `renderCardBlock(card, lane, allday, date)` | 周/日时间网格块（拖拽/缩放/`is-short`） | L1（`md-lite` 多行） |
| `renderCardDetail(card, opts)` | 展开态：header + **Milkdown 正文** + footer | L2 |

约定：
- 色系由 `shared/format.js` 的 `cardColorKey(card)` 决定，返回 `red|green|blue|purple|gray`；
  视图只加 `cc-color-{key}` 类，**不自己拼颜色**。CSS 侧映射集中在 `sidepanel.css`
  的 `.cc-color-*` 五条规则（新增色系只改这一处）。
- 视图层禁止再写 `buildCalSummary` 这类「本视图专用摘要」——三视图必须同源，
  否则改一次色要改三处（这正是本轮重构的起因）。
- 层级拆分：`rightview.js` 只做调度（`<200` 行），月历在 `views/month.js`，
  「某天有哪些卡」在 `views/day-cards.js`（`getCardsByDaySync`），
  展开态在 `views/card-expand.js`。把 `getCardsByDaySync` 留在 `rightview.js`
  会让 `month.js ↔ rightview.js` 循环 import。

## Gotcha: 窄侧栏（320–500px）下的日历信息取舍

月视图 7 列在 400px 侧栏里每格只有 **44px**。实测 `pill` 宽 32px 时：
「图标 + 标题 + 时间」三者并排会把标题挤成 **0 宽**（dev-loop 探针实测 `titleW=0`）。

规则（`sidepanel.css` 的 `.cc-pill` 段）：
- 默认（<620px）：隐藏 `.cc-pill-time`，且月格内隐藏 `.cc-pill-icon` —— 类别仍由
  底色 + 描边编码，标题拿到全部剩余宽度（实测 11px → 24px，多显示 2 个字）。
- ≥620px（宽屏模式）：图标 + 标题 + 时间齐全。
- 完整信息兜底在 `title` 属性与 `aria-label` 里，不靠视觉截断猜内容。

**原则**：窄容器里的「图标/时间/标题」三者不可能都保住时，按信息价值排序取舍，
并保证完整的语义仍可从 `title` / `aria-label` 取到。

## Gotcha: 周视图 7 列里的三个“挤压源”

320px 侧栏扣掉刻度尺后每列只有 **~33px**，卡片可用宽度 ≈ 28px。历史上用「min-width:520px
+ 横向滚动」保列宽，代价是「今天」列被滚出视口、卡片标题被压成 1 字宽（逐字竖排）。
正解是**不横滚**，并用下面三条把宽度榨到卡片内容上：

1. **`white-space: pre-wrap` + `word-break: break-word` 是逐字竖排的直接原因。**
   `.card-body` 的这两条是为日视图长文本准备的；周列里必须改回 `nowrap` + `normal`，
   否则每行只能塞 1–2 个字，看起来像竖排。
2. **`.is-short .card-header { flex-shrink: 0 }` 会撑出列宽。**
   短卡片（≤30min）是行内 flex，header 不收缩 + 标题 `nowrap` → 宽度 = 文字 max-content
   （实测 24 字标题算出 238px，直接盖住邻列）。周列里要显式 `flex: 1 1 auto; min-width: 0`。
3. **分道阈值要按实测列宽算，且在**入 DOM 之后**算。**
   `layoutScheduleLanes()` 只给「道号/道数」，不给宽度；2 道 = 每道 ~16px 必被压成竖排。
   做法：先建列壳入 DOM → 读 `body.clientWidth` → `colW / laneCount < 26` 就不分道、
   改为叠放（z-index 递增）+ 列顶 `+N`。这也是唯一能同时满足「不同列卡不重叠」
   与「标题可读」的组合。

**原则**：窄列里的宽度是硬约束，任何 `flex-shrink: 0` / `nowrap` / `min-width` 都可能把内容推出列外；
凡是需要「按实际可用宽度决定布局」的地方，都要走「先布局、再测量、再摆子元素」的二段式。

## Gotcha: 空态铺满滚动容器会溢出视口

时间线画布高度 = 视图时段（08:00–22:30 ≈ 1740px），而滚动容器只有 ~555px。
把空态写成 `position:absolute; inset:0; place-items:center` 会让整块居中到画布中点（~870px），
底部直接落在视口外（dev-loop `smoke` 的「空日引导在视口内可见」会红）。
**正解**：容器仍 `absolute; top:0; left:0; right:0`，高度由 JS 写成 `container.clientHeight`（运行时计算型），
再 `place-content: center`；同时 `pointer-events: none` + 按钮 `auto`，保证点空白仍能按 Y 坐标新建卡片。

## Gotcha: sticky 表头被 `overflow:hidden` 与父容器高度废掉

**场景**：周视图的日期头原本放在每天列（`.calview-week-col`）内部，`position: sticky; top: 0`。

两个独立的失效原因：
1. 外层 `.calview-week-grid` 有 `overflow: hidden` → 它自己成为 sticky 的滚动容器，
   而它从不滚动 → sticky 永远不生效；
2. 即使没有 overflow，sticky 元素的包含块是列容器，而列高 = 内容高，
   没有可移动空间 → 同样不吸附。

**正解**：
- 用 `overflow: clip` 替代 `overflow: hidden`（clip 不建立滚动容器，圆角仍生效）；
- 把表头**提到独立 grid 行**（`grid-template-rows: var(--head-h) auto auto`），
  用显式 `grid-row/grid-column` 定位，避免依赖 DOM 顺序；
- sticky 元素会盖住其下方内容 → 紧随其后的「全天行」也要 sticky 到
  `top: var(--calview-head-h)`，否则滚动后全天卡被表头遮住。

**原则**：`sticky` 失效先查两件事——祖先链上是否有 `overflow` 建立了滚动容器，
以及包含块有没有可移动空间。两者都对了再谈 z-index。

## 拖拽排程（卡片池 → 时间线/周视图，2026-11-11）

排程拖拽的**唯一实现**：`views/drag-ghost.js` 的 `bindScheduleDrop(target, assignedDate)`
（时间线画布与周视图单日列共用）。新增可拖入的时间语境（如未来月历）必须复用它，
不得就地再写一份 dragover/drop。

| 契约 | 说明 |
|---|---|
| 落点换算单一真源 | `shared/model.js` 的 `slotMinutesAtY`（Y→未吸附分钟）+ `clampStartMinutes`（吸附 15 分钟 + 钳制不越界）。**预览与 drop 必须调用同一对函数**；任一处私下 `*15/30` 即缺陷（预览会骗人）。`slotHeight` 由视图传入（`views/timeline.js` 的 `SLOT_HEIGHT`）。 |
| ghost 预览 | `.drop-ghost` 单例，虚线 + `--accent-soft`，`top/height` 走 `scheduleHeight`；**节流**：同容器+同起点+同时长直接 return（dragover 高频，每帧写 DOM 会发涩）。**落位指示只靠 ghost 块**——不画画布/整列蓝底（2026-11-11 用户拍板；旧 `.schedule-canvas.drag-over` / `.calview-week-body.drag-over` 已删）。 |
| 时长链 | `getCardDuration(card)`（起止差）→ `card.duration` → `DEFAULT_CARD_DURATION_MIN`（**30 分钟**，`shared/model.js` 单一真源）。drop **只改日期与起点，不压缩原时长**。同一个常量也管新建卡预填结束时间、保存兜底、「安排到某天」快捷动作与 `getCardEndTime` 兜底——改默认时长只改这一处。 |
| drop 行为 | **不自动打开编辑器**（ghost 已可视化落点；想细调点卡片）。无 toast，落位即反馈。 |
| ghost 三路清除 | drop、目标 `dragleave`、源 `dragend`（`pool.js` 兜底调 `hideDropGhost()`）。新增拖拽源必须接 `dragend`。`dragleave` 需守 `contains(relatedTarget)`：进入子元素时不算离开，否则拖到画布内已排程卡上会误清预览。 |
| 拖拽数据传递 | HTML5 DnD 在 **dragover 阶段处于 protected mode**——`dataTransfer.getData()` 恒返回空串（Chrome/Firefox/Safari 一致），只有 `drop` 能读。拖拽源必须在 `dragstart` 把卡 id 写进 `vs.draggingCardId`（`dragend` 清空），落点预览只能读它；`getData` 仅作兜底。合成 `DataTransfer` 的 dev-loop 能读到数据，**测不出**这个真实浏览器差异。 |
| 写通路 | 落位与反向取消排程统一走 `features/card-actions.js` 的 `patchCard`（失败 toast + 重渲染回滚），不直调 `state/repository.js`。 |
| 反向取消排程 | 已排程卡拖回 `#cardpool-list` → 显式 `null` 清 `assignedDate/time/startTime/endTime`（host PATCH 白名单已支持），**`duration` 保留**以便再次排程。 |
| 依赖方向 | `week.js`/`pool.js`/`timeline.js` → drag-ghost 合法；drag-ghost 取几何需 `timeline.js` 的 `SLOT_HEIGHT/scheduleHeight`，因此 timeline ↔ drag-ghost 是**同层循环 import**（与既有 timeline↔range-select、week↔rightview 同性质）。运行时安全的前提：几何常量与 `bindScheduleDrop` 都只在**函数体内**使用（不在模块顶层求值），否则会踩 TDZ。若未来要严格单向，需把 SLOT_HEIGHT/scheduleHeight 抽到独立几何模块（涉及 4 个消费方，另开任务）。 |

**验证**：`dev-loop --scenario drag-schedule`（合成 `DragEvent` + `DataTransfer` 驱动，
不用真实鼠标 DnD——无法逐帧断言 ghost）。场景要用**确保式播种**并在开头显式切视图
（见 [dev-loop.md](./dev-loop.md) 的两条 Gotcha）。

## 右上角身份区三件套（Skill / MCP / 版本，2026-11-14）

header 右侧三个紧凑徽标（`#btn-skills` / `#btn-mcp` / `#version-chip`），点开各自锚定弹窗。
数据面统一在 host `lib/identity.mjs`（零依赖、只读），前端视图各一份但共享同一套弹窗模式。

### 契约（跨层，host ↔ views 对齐）

| 契约 | 说明 |
|---|---|
| 三态不冒充 | `sameAsSource === null` = 不知道（源缺失/读不到），**不得**被 `Boolean()` 折叠成 false 误报落后；`false` 才是明确落后、`true` 明确一致。徽标：✅ / ⚠️ / ❔。历史 bug：旧 `checkSkillStatus` 用 `Boolean(...)` 把源缺失折叠成 stale。 |
| 物理文件去重 | 多入口指向同一物理文件（junction/链接）必须合并一行（`platforms: []` 累加）。host 用 **realpath 小写** 作 key（Windows 上 ino 不稳定，realpath 才可靠）。 |
| 比对字段不外发 | `hash` / `real` / `ino` 只在服务端内部用，返回前 delete；行数 `lines` 可外发（供「125/344 行」对比展示）。 |
| 指纹算法 | sha256（不要退回 md5；口径与 loop/board 一致）。 |
| MCP 只读 | `buildMcp` 只解析配置文本（JSON / 极简 TOML），**绝不执行 command、绝不连 url**；坏文件单文件 try/catch 记 `errors`，不崩整批。 |
| 界面不代写用户目录 | 未装/落后时只给**可复制的同步命令**（`mkdir -p … && cp …`），复制交给人或 agent 执行；`sourceFile` 缺失时不给命令（`syncCommand` 返回 null，避免给出跑不了的命令）。 |
| 静默降级 | host 离线 / 检测失败 → 徽标灰态 + 标题写原因；`hostFetch` 回 `ok:false` 不抛异常，loader 必须显式判 `res.ok === false` 并转入 err 分支（makePort 离线路径就是这样返回的）。 |
| 统计不信 host | 前端 `normalizeMcp` 由 servers 重推 stats，不透传 host 统计字段。 |

### Gotcha：锚定弹窗的「右对齐」会把浮层推出视口左侧

`right = innerWidth - anchor.right` 只在**触发器贴视口右缘**时成立。header 加了第二个按钮后，
skills/MCP 按钮右缘 ≈ 246px，弹窗（320–340px 宽）左缘被推到 **-68px**（dev-loop 2026-11-14 实测）。
**正解**：两轴都夹到视口内——先右缘对齐锚点，若左缘越界再回退到「视口宽 - 弹宽 - margin」；
垂直同理（底部越界时上移）。唯一实现：`features/popover.js` 的 `anchorPopover(pop, anchor)`
（三个弹窗共用，新弹窗必须复用，不得就地再写一份 getBoundingClientRect 三行式）。
测量前提：调用前必须已 `classList.remove('hidden')`，否则 `offsetWidth = 0` 量不到宽度。

### manifest 顶层 `icons`（浏览器标签页 logo）

只写 `action.default_icon` 时，扩展管理页与扩展页面标签页 favicon 是灰色占位（2026-11-14 实测
「标签栏没 logo」根因）。必须同时写顶层 `icons`（16/32/48/128），HTML 里再补
`<link rel="icon">` 兜底。Chrome 加载的是部署副本——改完必须 robocopy 到
`D:\Apps\ChromeExtensions\journal-dev\extension` 并在 chrome://extensions 重载。

**验证**：`dev-loop --scenario skills --width 320,360,400,500`（覆盖三徽标存在性、
弹窗视口内、MCP 四客户端入口恒全列、版本行数、Esc 生命周期）。
