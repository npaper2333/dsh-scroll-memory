# 会话滚动记忆

## 功能

为每个主会话记住上次滚动到的阅读位置，在切换回该会话、刷新或重启页面后恢复。仅作用于主对话聊天区，不修改副对话插件，也没有可见界面。

## 保存策略

- 判断是否接近底部：`scrollHeight - scrollTop - clientHeight <= 24`。在底部时删除该会话记录，让 DSH 默认跟随最新消息。
- 非底部时保存语义位置：
  - `anchorKey`：官方聊天行的 `data-chat-anchor-key`（排除 `turn-process` 行）。
  - `anchorTop`：该行 `getBoundingClientRect().top` 相对滚动视口顶部的差值。
  - `scrollTop`：兜底像素位置。
  - `savedAt`：保存时间。
- 优先用 `document.elementsFromPoint` 在视口顶部命中当前可见锚点；失败时遍历 `[data-chat-anchor-key]` 可见行，取第一条与视口相交的锚点。
- 保存时机：滚动事件 180ms 防抖、`scrollend` 立即、组件卸载、页面 `pagehide`、页面隐藏（`visibilitychange`）。
- 存储键 `dsh-scroll-memory-v1`：`{ [sessionId]: { anchorKey, anchorTop, scrollTop, savedAt } }`，保留最多 300 条（按 savedAt 清理最旧）。

## 恢复策略

- 插件在 `conversation.input.overlay` 注册不可见的 `ScrollMemory` 组件（standard props 中的 `sessionId`），渲染隐藏 `<span>` 作为 DOM 定位锚点。
- 从锚点向上找最近同时包含当前可见 `[data-chat-flow]` 列的祖先，按与主输入框中心的水平距离选最近的列；列向上找最近的 `overflow-y: auto|scroll` 祖先作为滚动容器。
- 若组件挂载时聊天列尚未出现，会每 150ms 重试；已连接后每 1000ms 检查滚动容器是否被替换（例如聊天视图切换回来），自动重新挂载监听。
- 组件用 `useLayoutEffect` 挂载恢复，绘制前首轮同步定位，并用 `queueMicrotask` 在布局副作用全部结束后、绘制前再复检一次，消除“先闪到底部再恢复”的首帧闪烁。
- 读取该 sessionId 的保存项，用 `setTimeout` 进行离散修正（不是 requestAnimationFrame 每帧循环，避免与官方滚动引擎反复拉扯造成卡顿）：
  - 每次 pass 间隔 80ms，最多 36 次且总时长不超过 2600ms；锚点行元素缓存复用，仅在断开时重新查询，不全量重扫聊天 DOM。
  - 锚点行存在时：`target = scrollTop + (rowTop - viewportTop) - anchorTop`，限制在 `[0, maxScroll]` 内；只有偏差 >1px 才写 `scrollTop`。
  - 锚点行未出现（或保存项无 anchorKey）：首轮起立即用保存的 `scrollTop` 限制写入兜底，不等 1200ms；锚点行出现后再按语义位置修正。
  - 位置偏差 ≤1px 且 `scrollHeight` 连续 3 次 pass 稳定，并且已运行至少 360ms，即完成并保存最新位置；超时则停止恢复。
  - 恢复期间监听用户 `wheel / touchstart / pointerdown / keydown`，有交互立即停止恢复并清除计时器。
- 恢复期间不写保存项；恢复完成或用户接管后由正常滚动监听保存。写入 `scrollTop` 会触发官方 ChatReading 的 scroll 采样，约 500ms 后官方退出贴底跟随并认可新位置。

## 打包

- `package.json`：`@local/dsh-scroll-memory`，纯客户端；`dsh.client.inject` 包含 `@deepseek-ai/dsh-client-locale` 与 `@deepseek-ai/dsh-client-ui-conversation`。
- Host `index.js` 为空 apply；`cordis.patch.yml` 插入 `scroll-memory` 行。
- Client 入口通过 `window.__ModuleLoader__.load` 注册，factory 内 `require('react')`，`inject: ['slots']`。
