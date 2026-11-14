/**
 * popover.js — 把锚定浮层摆到触发按钮下方（features 层，纯 DOM 工具）
 *
 * 右上角三件套（Skill / MCP / 版本）与其它 header 浮层共用这一份定位逻辑。
 * 为什么抽出来：`right = innerWidth - anchor.right` 在「触发器不在最右」时会
 * 把浮层推出视口左侧（2026-11-14 header 加按钮后实测 left=-68），
 * 必须在两轴上都夹到视口内。
 *
 * 契约：只写 `style.top` / `style.right`，不改其它样式；无副作用、不注册监听。
 * 调用前浮层必须已 `classList.remove('hidden')`（否则 offsetWidth 为 0，量不到宽度）。
 *
 * @param {HTMLElement} pop 浮层元素（`position: fixed`）
 * @param {HTMLElement} anchor 触发按钮
 * @param {{gap?: number, margin?: number}} [opts]
 */
export function anchorPopover(pop, anchor, { gap = 6, margin = 8 } = {}) {
  if (!pop || !anchor) return;
  const r = anchor.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const w = pop.offsetWidth || 320;
  const h = pop.offsetHeight || 0;

  // 先按「浮层右缘对齐锚点右缘」，再夹到视口内（防止窄侧栏里向左溢出）
  let right = Math.max(margin, Math.round(vw - r.right));
  if (vw - right - w < margin) right = Math.max(margin, vw - w - margin);
  pop.style.right = `${right}px`;

  // 垂直：默认贴按钮下方；底部越界时上移（顶到 margin）
  let top = Math.round(r.bottom + gap);
  if (h > 0 && top + h > vh - margin) top = Math.max(margin, vh - h - margin);
  pop.style.top = `${top}px`;
}
