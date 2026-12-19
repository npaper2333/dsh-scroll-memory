window.__ModuleLoader__.load({
  id: '@local/dsh-scroll-memory',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useLayoutEffect, useRef } = React

    const STORAGE_KEY = 'dsh-scroll-memory-v1'
    const NEAR_BOTTOM_PX = 24
    const SAVE_DEBOUNCE_MS = 180
    const RESTORE_TIMEOUT_MS = 2600
    const RESTORE_PASS_MS = 80
    const RESTORE_STABLE_PASSES = 3
    const RESTORE_MIN_MS = 360
    const RESTORE_MAX_PASSES = 36
    const MAX_ENTRIES = 300

    function readStore() {
      try {
        const raw = window.localStorage.getItem(STORAGE_KEY)
        const parsed = raw ? JSON.parse(raw) : {}
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
      } catch { return {} }
    }

    function writeStore(store) {
      try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify(store)) } catch { /* ignore */ }
    }

    function pruneStore(store) {
      const entries = Object.entries(store)
      if (entries.length <= MAX_ENTRIES) return store
      entries.sort((a, b) => (Number(b[1] && b[1].savedAt) || 0) - (Number(a[1] && a[1].savedAt) || 0))
      const next = {}
      for (const [id, value] of entries.slice(0, MAX_ENTRIES)) next[id] = value
      return next
    }

    function readPosition(sessionId) {
      const entry = readStore()[sessionId]
      if (!entry || typeof entry !== 'object') return null
      const scrollTop = Number(entry.scrollTop)
      if (!Number.isFinite(scrollTop)) return null
      return {
        anchorKey: typeof entry.anchorKey === 'string' ? entry.anchorKey : '',
        anchorTop: Number.isFinite(Number(entry.anchorTop)) ? Number(entry.anchorTop) : 0,
        scrollTop,
      }
    }

    function savePosition(sessionId, position) {
      const store = readStore()
      store[sessionId] = position
      writeStore(pruneStore(store))
    }

    function clearPosition(sessionId) {
      const store = readStore()
      if (!Object.prototype.hasOwnProperty.call(store, sessionId)) return
      delete store[sessionId]
      writeStore(store)
    }

    function clamp(value, min, max) {
      return Math.max(min, Math.min(max, value))
    }

    function maxScrollOf(scroller) {
      return Math.max(0, scroller.scrollHeight - scroller.clientHeight)
    }

    function findScroller(column) {
      let node = column.parentElement
      while (node && node !== document.body) {
        const overflowY = window.getComputedStyle(node).overflowY
        if (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') return node
        node = node.parentElement
      }
      return null
    }

    function findChatParts(anchor) {
      if (!anchor || !anchor.isConnected) return null
      const card = anchor.closest('[data-composer-card]') || anchor
      const cardRect = card.getBoundingClientRect()
      let host = anchor.parentElement
      while (host && host !== document.documentElement) {
        const columns = Array.from(host.querySelectorAll('[data-chat-flow]'))
          .filter(element => element.getClientRects().length > 0)
        if (columns.length > 0) {
          let best = null
          let bestDistance = Infinity
          for (const column of columns) {
            const rect = column.getBoundingClientRect()
            if (rect.width <= 0 || rect.height <= 0) continue
            const distance = Math.abs((rect.left + rect.right) / 2 - (cardRect.left + cardRect.right) / 2)
            if (distance < bestDistance) {
              bestDistance = distance
              best = column
            }
          }
          if (best) {
            const scroller = findScroller(best)
            if (scroller) return { column: best, scroller }
          }
          return null
        }
        host = host.parentElement
      }
      return null
    }

    function isUsableRow(row) {
      return Boolean(row && row.dataset.chatFlowKind !== 'turn-process'
        && row.getClientRects().length > 0 && !row.closest('[hidden]'))
    }

    function findAnchorRow(column, key) {
      if (!key) return null
      const rows = column.querySelectorAll('[data-chat-anchor-key]')
      for (const row of rows) {
        if (row.dataset.chatAnchorKey === key && isUsableRow(row)) return row
      }
      return null
    }

    function capturePosition(scroller, column) {
      const viewport = scroller.getBoundingClientRect()
      if (viewport.height <= 0) return null
      let anchor = null
      if (typeof document.elementsFromPoint === 'function') {
        const content = column.getBoundingClientRect()
        const left = Math.max(viewport.left, content.left)
        const right = Math.min(viewport.right, content.right)
        if (right > left) {
          for (const element of document.elementsFromPoint(left + (right - left) / 2, viewport.top + 1)) {
            const row = element.closest && element.closest('[data-chat-anchor-key]')
            if (row && column.contains(row) && isUsableRow(row)) {
              anchor = row.dataset.chatGroupKey === undefined
                ? row
                : row.querySelector('[data-step-process-content] > [data-chat-anchor-key]:not(:empty):not([hidden]):not([hidden] *)') || row
              break
            }
          }
        }
      }
      if (!anchor) {
        const rows = Array.from(column.querySelectorAll('[data-chat-anchor-key]'))
          .filter(row => row.dataset.chatGroupKey === undefined && isUsableRow(row))
        anchor = rows.find(row => {
          const rect = row.getBoundingClientRect()
          return rect.bottom > viewport.top + 1 && rect.top < viewport.bottom
        }) || rows[0] || null
      }
      if (!anchor) {
        return { anchorKey: '', anchorTop: 0, scrollTop: scroller.scrollTop, savedAt: Date.now() }
      }
      const anchorKey = anchor.dataset.chatAnchorKey || ''
      return {
        anchorKey,
        anchorTop: anchor.getBoundingClientRect().top - viewport.top,
        scrollTop: scroller.scrollTop,
        savedAt: Date.now(),
      }
    }

    function attach(sessionId, scroller, column) {
      let disposed = false
      let restoring = false
      let saveTimer = null
      let restoreTimer = null
      const saved = readPosition(sessionId)

      const persist = () => {
        if (!scroller.isConnected) return
        const metrics = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight
        if (scroller.scrollHeight <= scroller.clientHeight + 1 || metrics <= NEAR_BOTTOM_PX) {
          clearPosition(sessionId)
          return
        }
        const position = capturePosition(scroller, column)
        if (position) savePosition(sessionId, position)
      }

      const scheduleSave = () => {
        if (disposed || restoring || saveTimer !== null) return
        saveTimer = window.setTimeout(() => {
          saveTimer = null
          if (!disposed && !restoring) persist()
        }, SAVE_DEBOUNCE_MS)
      }

      const onScrollEnd = () => {
        if (!disposed && !restoring) persist()
      }

      const onPageHide = () => {
        if (!restoring) persist()
      }

      const onVisibility = () => {
        if (document.visibilityState === 'hidden' && !restoring) persist()
      }

      const cancelRestore = () => {
        if (!restoring) return
        restoring = false
        if (restoreTimer !== null) {
          window.clearTimeout(restoreTimer)
          restoreTimer = null
        }
      }

      const onUserIntent = () => { cancelRestore() }

      scroller.addEventListener('scroll', scheduleSave, { passive: true })
      scroller.addEventListener('scrollend', onScrollEnd, { passive: true })
      scroller.addEventListener('wheel', onUserIntent, { passive: true, capture: true })
      scroller.addEventListener('touchstart', onUserIntent, { passive: true, capture: true })
      scroller.addEventListener('pointerdown', onUserIntent, { passive: true, capture: true })
      scroller.addEventListener('keydown', onUserIntent, { capture: true })
      window.addEventListener('pagehide', onPageHide)
      document.addEventListener('visibilitychange', onVisibility)

      if (saved) {
        restoring = true
        const restoreStarted = performance.now()
        let stable = 0
        let lastHeight = -1
        let anchorRow = null
        let passes = 0
        const finish = () => {
          if (!restoring) return
          restoring = false
          if (restoreTimer !== null) {
            window.clearTimeout(restoreTimer)
            restoreTimer = null
          }
          persist()
        }
        const pass = () => {
          restoreTimer = null
          if (disposed || !restoring) return
          passes += 1
          const elapsed = performance.now() - restoreStarted
          let target = null
          if (anchorRow && !anchorRow.isConnected) anchorRow = null
          if (!anchorRow && saved.anchorKey) anchorRow = findAnchorRow(column, saved.anchorKey)
          if (anchorRow) {
            const viewportTop = scroller.getBoundingClientRect().top
            const rowTop = anchorRow.getBoundingClientRect().top - viewportTop
            target = clamp(scroller.scrollTop + rowTop - saved.anchorTop, 0, maxScrollOf(scroller))
          }
          if (target === null) {
            target = clamp(saved.scrollTop, 0, maxScrollOf(scroller))
          }
          if (target !== null) {
            if (Math.abs(scroller.scrollTop - target) > 1) {
              scroller.scrollTop = target
              stable = 0
              lastHeight = -1
            } else {
              const height = scroller.scrollHeight
              if (height === lastHeight) stable += 1
              else {
                stable = 0
                lastHeight = height
              }
            }
          }
          if (elapsed >= RESTORE_MIN_MS && stable >= RESTORE_STABLE_PASSES) {
            finish()
            return
          }
          if (!scroller.isConnected || elapsed >= RESTORE_TIMEOUT_MS || passes >= RESTORE_MAX_PASSES) {
            restoring = false
            return
          }
          restoreTimer = window.setTimeout(pass, RESTORE_PASS_MS)
        }
        pass()
        window.queueMicrotask(() => {
          if (disposed || !restoring) return
          if (restoreTimer !== null) {
            window.clearTimeout(restoreTimer)
            restoreTimer = null
          }
          pass()
        })
      }

      const dispose = () => {
        if (disposed) return
        if (!restoring) persist()
        disposed = true
        if (restoreTimer !== null) {
          window.clearTimeout(restoreTimer)
          restoreTimer = null
        }
        if (saveTimer !== null) {
          window.clearTimeout(saveTimer)
          saveTimer = null
        }
        scroller.removeEventListener('scroll', scheduleSave)
        scroller.removeEventListener('scrollend', onScrollEnd)
        scroller.removeEventListener('wheel', onUserIntent, true)
        scroller.removeEventListener('touchstart', onUserIntent, true)
        scroller.removeEventListener('pointerdown', onUserIntent, true)
        scroller.removeEventListener('keydown', onUserIntent, true)
        window.removeEventListener('pagehide', onPageHide)
        document.removeEventListener('visibilitychange', onVisibility)
      }

      return { dispose, scroller, column }
    }

    function ScrollMemory({ sessionId }) {
      const anchorRef = useRef(null)
      useLayoutEffect(() => {
        let disposed = false
        let current = null
        let retryTimer = null
        let checkTimer = null
        let attempts = 0

        const sync = () => {
          if (disposed) return
          const anchor = anchorRef.current
          if (!anchor) return
          const parts = findChatParts(anchor)
          if (!parts) {
            if (current) {
              current.dispose()
              current = null
            }
            return
          }
          if (current && current.scroller === parts.scroller && current.column === parts.column) return
          if (current) {
            current.dispose()
            current = null
          }
          current = attach(sessionId, parts.scroller, parts.column)
        }

        const retry = () => {
          if (disposed) return
          retryTimer = null
          sync()
          if (!current && attempts < 60) {
            attempts += 1
            retryTimer = window.setTimeout(retry, 150)
          } else if (!checkTimer) {
            checkTimer = window.setInterval(sync, 1000)
          }
        }

        retry()
        return () => {
          disposed = true
          if (retryTimer !== null) window.clearTimeout(retryTimer)
          if (checkTimer !== null) window.clearInterval(checkTimer)
          if (current) {
            current.dispose()
            current = null
          }
        }
      }, [sessionId])

      return h('span', {
        ref: anchorRef, hidden: true, 'aria-hidden': 'true',
        'data-dsh-scroll-memory-anchor': '', style: { display: 'none' },
      })
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('conversation.input.overlay', () => ctx.slots.register({
          name: 'conversation.input.overlay', id: 'scroll-memory', order: -100,
        }, ScrollMemory))
      },
    }
  },
})
