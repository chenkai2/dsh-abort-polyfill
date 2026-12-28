// dsh-abort-polyfill — client half (self-contained; no imports on purpose).
//
// WHY HERE: `window.__ModuleLoader__.load(...)` runs while the client module
// table is being constructed — earlier than every client plugin factory, and
// therefore earlier than any lazy view (the workspace) that would call
// `AbortSignal.any`. Putting the polyfill in this file's body (outside the
// factory) is what buys that ordering; do not move it inside.
//
// WHY NEEDED: `AbortSignal.any` shipped in Safari/iOS WebKit 17.4, Chrome 116,
// Firefox 124. Older iOS cannot upgrade its engine (every iOS browser is
// WebKit), so the gateway client throws
//   TypeError: AbortSignal.any is not a function
// and the workspace never loads.
(function installAbortSignalAny() {
  if (typeof AbortSignal === 'undefined') return
  if (typeof AbortSignal.any === 'function') return

  AbortSignal.any = function any(signals) {
    var controller = new AbortController()
    var cleanups = []

    function abort(reason) {
      for (var i = 0; i < cleanups.length; i += 1) {
        try { cleanups[i]() } catch (e) { /* ignore */ }
      }
      controller.abort(reason)
    }

    var list = signals == null ? [] : signals
    for (var i = 0; i < list.length; i += 1) {
      var signal = list[i]
      // Slightly more forgiving than the spec: a missing entry is skipped
      // instead of throwing, so an undefined upstream signal cannot break a
      // request that would otherwise work.
      if (signal == null || typeof signal.addEventListener !== 'function') continue
      if (signal.aborted) { abort(signal.reason); return controller.signal }
      var onAbort = (function (s) {
        return function () { abort(s.reason) }
      })(signal)
      signal.addEventListener('abort', onAbort, { once: true })
      cleanups.push((function (s, handler) {
        return function () { s.removeEventListener('abort', handler) }
      })(signal, onAbort))
    }
    return controller.signal
  }
})()

window.__ModuleLoader__.load({
  id: 'dsh-abort-polyfill',
  factory: () => ({
    name: 'dsh-abort-polyfill',
    apply() { /* polyfill already installed above */ },
  }),
})
;

// ---------------------------------------------------------------------------
// Safari 17.4 那一批的其余 API：iOS 16.x（Safari 16）全缺。
// 实测：Promise.withResolvers 缺失会让 session-controller / ui-session 的
// "选工作区"流程静默失败（Promise 永不 settle → 界面转圈后回退，控制台只是
// 一条 TypeError）。逐个 if (!…) 守空，新浏览器完全不受影响。
// ---------------------------------------------------------------------------
;(function installSafari174APIs() {
  if (typeof Promise === 'function' && typeof Promise.withResolvers !== 'function') {
    Promise.withResolvers = function withResolvers() {
      var resolve, reject
      var promise = new Promise(function (res, rej) { resolve = res; reject = rej })
      return { promise: promise, resolve: resolve, reject: reject }
    }
  }

  if (typeof Object.groupBy !== 'function') {
    Object.groupBy = function groupBy(items, callback) {
      var out = Object.create(null)
      var i = 0
      for (var item of items) {
        var key = callback(item, i++)
        if (out[key] === undefined) out[key] = []
        out[key].push(item)
      }
      return out
    }
  }

  if (typeof Map.groupBy !== 'function') {
    Map.groupBy = function groupBy(items, callback) {
      var out = new Map()
      var i = 0
      for (var item of items) {
        var key = callback(item, i++)
        var bucket = out.get(key)
        if (bucket === undefined) { bucket = []; out.set(key, bucket) }
        bucket.push(item)
      }
      return out
    }
  }

  if (typeof Set.prototype.union !== 'function') {
    var toSet = function (other) {
      if (other instanceof Set) return other
      try { return new Set(other) } catch (e) { return new Set(other.keys ? other.keys() : other) }
    }
    Object.defineProperties(Set.prototype, {
      union: { writable: true, configurable: true, value: function (other) { var out = new Set(this); for (var v of toSet(other)) out.add(v); return out } },
      intersection: { writable: true, configurable: true, value: function (other) { var out = new Set(); var o = toSet(other); for (var v of this) if (o.has(v)) out.add(v); return out } },
      difference: { writable: true, configurable: true, value: function (other) { var out = new Set(); var o = toSet(other); for (var v of this) if (!o.has(v)) out.add(v); return out } },
      symmetricDifference: { writable: true, configurable: true, value: function (other) { var o = toSet(other); var out = new Set(); for (var v of this) if (!o.has(v)) out.add(v); for (var w of o) if (!this.has(w)) out.add(w); return out } },
      isSubsetOf: { writable: true, configurable: true, value: function (other) { var o = toSet(other); for (var v of this) if (!o.has(v)) return false; return true } },
      isSupersetOf: { writable: true, configurable: true, value: function (other) { for (var v of toSet(other)) if (!this.has(v)) return false; return true } },
      isDisjointFrom: { writable: true, configurable: true, value: function (other) { var o = toSet(other); for (var v of this) if (o.has(v)) return false; return true } },
    })
  }

  if (typeof Array.prototype.toSorted !== 'function') {
    Object.defineProperty(Array.prototype, 'toSorted', { writable: true, configurable: true, value: function (cmp) { return Array.prototype.slice.call(this).sort(cmp) } })
  }
  if (typeof Array.prototype.toReversed !== 'function') {
    Object.defineProperty(Array.prototype, 'toReversed', { writable: true, configurable: true, value: function () { return Array.prototype.slice.call(this).reverse() } })
  }
  if (typeof Array.prototype.with !== 'function') {
    Object.defineProperty(Array.prototype, 'with', { writable: true, configurable: true, value: function (i, v) { var out = Array.prototype.slice.call(this); out[i < 0 ? out.length + i : i] = v; return out } })
  }
  if (typeof String.prototype.isWellFormed !== 'function') {
    Object.defineProperty(String.prototype, 'isWellFormed', { writable: true, configurable: true, value: function () { return !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(this) } })
  }

  // URL.canParse（Safari 17.0）/ URL.parse（Safari 18）：iOS 16.7 都没有。
  // 缺 URL.canParse 时 markdown 渲染的 parseFileLink() 直接抛
  // TypeError: URL.canParse is not a function → conversation.chat.node Slot
  // 被错误边界吞成空节点，assistant 正文（含"总结"）整段不显示、只剩行距。
  if (typeof URL === 'function' && typeof URL.canParse !== 'function') {
    Object.defineProperty(URL, 'canParse', {
      writable: true, configurable: true,
      value: function canParse(url, base) {
        try { new URL(url, base); return true } catch (e) { return false }
      },
    })
  }
  if (typeof URL === 'function' && typeof URL.parse !== 'function') {
    Object.defineProperty(URL, 'parse', {
      writable: true, configurable: true,
      value: function parse(url, base) {
        try { return new URL(url, base) } catch (e) { return null }
      },
    })
  }
})()

// ---------------------------------------------------------------------------
// CSS anchor positioning fallback：Safari / iOS < 26 没有 position-anchor /
// position-area / anchor()。DSH 的模型选择弹层（[data-model-menu]）和通用
// Menu 弹层（[data-anchor-side]）都靠这些声明贴到触发按钮上；老内核会丢弃
// 不认识的声明，position: fixed 的弹层退到 body 末尾的静态位置（屏幕底部
// 之外 / 被 composer 挡住）→ 点了「选择模型」看不到弹层。
//
// 只在特性缺失时介入：用触发按钮的 getBoundingClientRect() 复刻基础摆位
// （上方优先 / 下方翻转 / 视口夹取），并随弹层或触发按钮尺寸变化重排。
// 现代浏览器（Safari 26+ / Chrome / Firefox）有原生能力，直接 return。
// ---------------------------------------------------------------------------
;(function installAnchorPositioningFallback() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return
  if (typeof CSS !== 'undefined' && typeof CSS.supports === 'function'
    && CSS.supports('position-anchor', '--dsh-probe')) return

  var CARD_SELECTOR = '[data-model-menu],[data-anchor-side]'
  var tracked = []
  var scheduled = false
  var started = false

  function clamp(value, min, max) {
    return Math.min(Math.max(value, min), Math.max(min, max))
  }

  function viewport() {
    return {
      width: document.documentElement.clientWidth || window.innerWidth,
      height: window.innerHeight,
    }
  }

  function setStyle(element, name, value) {
    try { element.style.setProperty(name, value) } catch (e) { /* unknown property */ }
  }

  function findAnchor(card) {
    if (!card.id) return null
    var anchor = document.querySelector('[aria-controls~="' + card.id.replace(/"/g, '\\"') + '"]')
    if (anchor === null || card.contains(anchor)) return null
    return anchor
  }

  function place(card, anchor) {
    var vp = viewport()
    var margin = 12
    var rect = anchor.getBoundingClientRect()
    // 在支持 anchor 的内核里也能验证本兜底：显式撤掉 anchor 声明，按自然尺寸量。
    // 在不支持的内核里 setProperty 是空操作。
    setStyle(card, 'position-anchor', 'none')
    setStyle(card, 'position-area', 'none')
    setStyle(card, 'position-try-fallbacks', 'none')
    setStyle(card, 'margin', '0')
    setStyle(card, 'right', 'auto')
    setStyle(card, 'bottom', 'auto')
    setStyle(card, 'left', '0px')
    setStyle(card, 'top', '0px')
    var width = card.offsetWidth
    var height = card.offsetHeight
    var left
    var top
    if (card.hasAttribute('data-model-menu')) {
      // 与 ModelSelect.module.css 的 position-area: top span-left 对齐：
      // 右边缘贴触发按钮右边缘，位于按钮上方 8px，放不下则翻到下方，再夹进视口。
      var modelGap = 8
      left = rect.right - width
      top = rect.top - modelGap - height
      if (top < margin) {
        var below = rect.bottom + modelGap
        top = below + height <= vp.height - margin ? below : clamp(top, margin, vp.height - margin - height)
      }
    } else {
      var gap = 4
      var side = card.getAttribute('data-anchor-side') || 'bottom'
      var align = card.getAttribute('data-anchor-align') || 'start'
      if (side === 'top') {
        top = rect.top - gap - height
        if (top < margin) top = rect.bottom + gap
      } else if (side === 'right') {
        left = rect.right + gap
        if (left + width > vp.width - margin) left = rect.left - gap - width
        top = Math.max(margin, rect.top)
      } else {
        top = rect.bottom + gap
        if (top + height > vp.height - margin) top = rect.top - gap - height
      }
      if (side !== 'right') left = align === 'end' ? rect.right - width : rect.left
      if (card.hasAttribute('data-match-anchor-width')) setStyle(card, 'min-width', rect.width + 'px')
    }
    left = clamp(left, margin, vp.width - margin - width)
    top = clamp(top, margin, vp.height - margin - height)
    setStyle(card, 'position', 'fixed')
    setStyle(card, 'left', Math.round(left) + 'px')
    setStyle(card, 'top', Math.round(top) + 'px')
    card.setAttribute('data-dsh-anchor-fallback', '')
  }

  function sync() {
    scheduled = false
    var next = []
    for (var i = 0; i < tracked.length; i += 1) {
      var entry = tracked[i]
      if (!entry.card.isConnected) {
        if (entry.observer) entry.observer.disconnect()
        continue
      }
      if (!entry.anchor.isConnected) entry.anchor = findAnchor(entry.card)
      if (entry.anchor === null) continue
      next.push(entry)
      place(entry.card, entry.anchor)
    }
    tracked = next
    var cards = document.querySelectorAll(CARD_SELECTOR)
    for (var j = 0; j < cards.length; j += 1) {
      var card = cards[j]
      var seen = false
      for (var k = 0; k < tracked.length; k += 1) if (tracked[k].card === card) { seen = true; break }
      if (seen) continue
      var anchor = findAnchor(card)
      if (anchor === null) continue
      var added = { card: card, anchor: anchor, observer: null }
      if (typeof ResizeObserver === 'function') {
        added.observer = new ResizeObserver(schedule)
        added.observer.observe(card)
        added.observer.observe(anchor)
      }
      tracked.push(added)
      place(card, anchor)
    }
  }

  function schedule() {
    if (scheduled) return
    scheduled = true
    var raf = typeof window.requestAnimationFrame === 'function'
      ? window.requestAnimationFrame.bind(window)
      : function (fn) { return setTimeout(fn, 16) }
    raf(sync)
  }

  function relevant(node) {
    if (node === null || node === undefined || node.nodeType !== 1) return false
    if (typeof node.matches === 'function' && node.matches(CARD_SELECTOR)) return true
    return typeof node.querySelector === 'function' && node.querySelector(CARD_SELECTOR) !== null
  }

  function start() {
    if (started) return
    started = true
    window.addEventListener('resize', schedule)
    window.addEventListener('orientationchange', schedule)
    document.addEventListener('scroll', schedule, true)
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', schedule)
      window.visualViewport.addEventListener('scroll', schedule)
    }
    if (typeof MutationObserver === 'function') {
      var observer = new MutationObserver(function (records) {
        var changed = false
        for (var i = 0; i < records.length && !changed; i += 1) {
          var record = records[i]
          if (record.type === 'attributes') {
            changed = relevant(record.target)
            continue
          }
          for (var a = 0; a < record.addedNodes.length && !changed; a += 1) changed = relevant(record.addedNodes[a])
          for (var r = 0; r < record.removedNodes.length && !changed; r += 1) changed = relevant(record.removedNodes[r])
        }
        if (changed) schedule()
      })
      observer.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['aria-controls', 'data-anchor-side', 'data-anchor-align', 'data-match-anchor-width'],
      })
    }
    sync()
    // aria-controls 可能比弹层晚一拍写入：开头几帧再扫两次。
    schedule()
    setTimeout(schedule, 60)
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true })
  else start()
})()
