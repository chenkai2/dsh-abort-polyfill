# 老 WebKit（Safari / iOS < 17.4）启动即报错：注入的 boot-readiness 内联脚本无条件调用 `Promise.withResolvers`

## TL;DR

dsh 在服务端注入的 boot-readiness 尾部内联脚本直接使用 `Promise.withResolvers`，没有任何特性检测。
Safari 17.4 之前的内核（**iOS / iPadOS 16.x 全系**，所有 iOS 浏览器共用系统 WebKit，升级浏览器无效）
没有这个 API，于是该脚本在 HTML 解析阶段就抛 `TypeError: Promise.withResolvers is not a function`。
这行代码是 dsh 自己注入的，**客户端插件在结构上无法在其之前执行**，只能在宿主注入处加兜底。
（同一次加载中还并列观察到 WS / sidebar 报错，成因待定，见 §3 与 §5 —— 本 issue 不主张因果。）

---

## 1. 环境与版本

| 项目 | 值 |
| --- | --- |
| dsh 版本 | `0.2.1-alpha.2` |
| 构建 | 本地 checkout `master @ d743267388` |
| 服务页面 | `http://<host>:3080/`（dsh web，服务端注入后的 index.html） |
| 设备 | iPhone，**iOS 16.7** |
| 浏览器 | Safari 16，UA `AppleWebKit/605.1.15` |

同一设备上的地址栏探测结果（原始值，未加工）：

| 探测 | 结果 |
| --- | --- |
| `typeof Promise.withResolvers` | **`undefined`** |
| `typeof AbortSignal.any` | `undefined`（装了 `AbortSignal.any` polyfill 之后为 `function`） |
| `typeof Set.prototype.union` | `undefined` |
| `typeof Array.prototype.toSorted` | `function` |

参考支持门槛（caniuse / MDN；上表实测列为准）：

| API | 首次可用（Safari / Chrome / Firefox） |
| --- | --- |
| `Promise.withResolvers` | 17.4 / 119 / 121 |
| `AbortSignal.any` | 17.4 / 116 / 124 |
| `Set.prototype.union` | 17.0 / 122 / 127 |
| `Array.prototype.toSorted` | 16.0 / 110 / 115 |

`toSorted` 已在、而同批的 17.4-only API 全部缺失 —— 说明这是真实的 Safari 16.x 内核按 API 粒度缺失，
不是 UA 误判、也不是「这台机器 JS 太老」。

## 2. 复现步骤（一次走完）

1. 在 iOS 16.7 设备的 Safari 中打开 dsh web 页面（`http://<host>:3080/`）。
2. 地址栏输入 `javascript:typeof Promise.withResolvers` → 返回 **`undefined`**。
3. （可选对照）`javascript:typeof Array.prototype.toSorted` → 返回 `function`，排除「整机 API 都很旧」。
4. 打开页面控制台，可见：

   ```
   TypeError: Promise.withResolvers is not a function   @ :47（全局代码）
   ```

   对应服务端返回的 HTML 第 47 行（用 grep 定位，不依赖注入后的行号）：

   ```bash
   curl -s http://<host>:3080/ | grep -o '<script>(globalThis.__DSH_BOOT_READY__[^<]*</script>'
   # <script>(globalThis.__DSH_BOOT_READY__ ??= Promise.withResolvers()).resolve()</script>
   ```

   更宽的匹配（不依赖上面那个前缀形态，修前修后都命中）：

   ```bash
   curl -s http://<host>:3080/ | grep -o '<script>[^<]*__DSH_BOOT_READY__[^<]*</script>'
   ```

5. 同一次加载中，在该错误之后还观察到下面两条日志（成因见 §3，本 issue 不作因果主张）：

   ```
   [dsh-better-sidebar] agent-opens connection failed; stopping reconnect loop
   WebSocket … Socket is not connected
   ```

## 3. 根因

注入的 HTML 原文（服务页面第 47 行，逐字）：

```html
<script>(globalThis.__DSH_BOOT_READY__ ??= Promise.withResolvers()).resolve()</script>
```

代码位置：

| 位置 | 内容 |
| --- | --- |
| `packages/host/webserver/src/injections.ts` `READY_MARKUP`（修复前 `:86`，应用本修法后 `:91`） | 上面这条内联脚本的唯一来源（注释见同文件 `:79-85`） |
| `packages/host/webserver/tests/webserver.spec.ts:539` | 规格断言把整条字符串钉死了（修的时候这条断言要一起改） |
| `apps/desktop/src/web-document.ts:10` | 桌面变体，**同一个无守卫调用**：`const BOOT = '<script>globalThis.__DSH_BOOT_READY__ = Promise.withResolvers()</script>'`（影响面见 §5，Electron 44 原生已有此 API） |
| `packages/experimental/webworker-runtime/src/client/index.ts:87` | 浏览器侧 glue：`__DSH_BOOT_READY__ ??= Promise.withResolvers<void>()`（**页面 realm**） |
| `packages/experimental/webworker-runtime/src/worker-host.ts:239` | **Worker realm** 的同一无守卫调用：`const started = Promise.withResolvers<void>()`（构建产物 `packages/experimental/webworker-runtime/lib/worker.js:2675`）；唯一入口是 `apps/web/src/preview.ts:7` 的 `new DshWorker()`。页面侧 shim **覆盖不到**它，见 §4 |
| `packages/client/web/src/boot.ts:57` | 消费方：`await globalThis.__DSH_BOOT_READY__?.promise` |
| `apps/web/src/main.ts:22` | 桌面路径消费方，未设时直接 `throw new Error('desktop web: boot readiness is missing')` |

失败链条：

1. 这是页面内**经典内联脚本**（非 module），在 HTML 解析阶段同步执行 —— 早于任何 module / 插件代码。
2. 老内核上 `Promise.withResolvers` 为 `undefined`，调用即抛 `TypeError`；`??=` 赋值与 `.resolve()` 都不会发生，
   `globalThis.__DSH_BOOT_READY__` 始终是 `undefined`。
3. Web 路径把「全局不存在」当作「没有 bootstrap 需要等待」，会继续启动；桌面路径会在
   `apps/web/src/main.ts:22` 直接判定 boot readiness 缺失。桌面端使用 Electron ^44.7.0（Chromium ≫ 119），
   原生已提供该 API，因此现网桌面端不会走到这个分支（见 §5）。
4. 同一 API 家族的其它落点（建议一并纳入统一 shim，**但不构成本 issue 的因果论据**）：
   `packages/api/gateway/src/client/stream-client.ts:177` 在浏览器端流式 / 重连路径上调用
   `stopped = Promise.withResolvers<...>()`。

**现象并列记录（成因待定）**：同一次页面加载中还观察到下列两条，时序上出现在上面的 `TypeError` 之后：

```
[dsh-better-sidebar] agent-opens connection failed; stopping reconnect loop
WebSocket … Socket is not connected
```

**本 issue 不主张这两条日志由 `Promise.withResolvers` 缺失造成。** 它们的成因需要与反向代理的
upstream keep-alive 复用竞态区分排查：同期的 Apache `error_log` 出现 `AH01102` +
`(54) Connection reset by peer`（上游连接复用的特征签名），而同期 dsh 自身日志无异常。
这里只作并列记录，不进入本 issue 的论证。

客户端包里同一 API 的其它已知调用点（建议一并纳入 shim 覆盖范围）：

- `packages/api/gateway/src/client/stream-client.ts:177`
- `packages/client/product-analytics/src/index.ts:60,68`
- `packages/client/ui-approval/src/client/index.ts:54`、`.../contract/slots.ts:109`
- `packages/client/ui-agent-preset/src/client/seat-store.ts:218`、`.../section-store.ts:103`
- `packages/client/ui-settings-models/src/client/store.ts:189`
- `packages/client/ui-user-questions/src/client/index.ts:236`、`.../contract/slots.ts:177`
- `packages/client/ui-sidebar-documentpreview/src/client/pdf/runtime.ts:22,23,79`
- `packages/experimental/webworker-runtime/src/client/client.ts:315`

## 4. 最小修法

在 `READY_MARKUP` 的脚本最前面，插入一段带守卫的兜底赋值。

**注意字面量形态**：`READY_MARKUP` 是**单引号字符串字面量**（`injections.ts:91`），
所以片段内**只能用双引号，且必须写在一行**——粘入含单引号或换行的多行片段会截断该字面量、
直接变成语法错误。

可直接粘贴的单行形态（与候选修复的形态一致，便于直接对照落地）：

```js
if(typeof Promise.withResolvers!=="function")Promise.withResolvers=function(){let resolve,reject;const promise=new Promise(function(res,rej){resolve=res;reject=rej});return{promise:promise,resolve:resolve,reject:reject}};
```

修完后服务页面第 47 行的完整内容（`d743267388` 上会变成这样）：

```html
<script>if(typeof Promise.withResolvers!=="function")Promise.withResolvers=function(){let resolve,reject;const promise=new Promise(function(res,rej){resolve=res;reject=rej});return{promise:promise,resolve:resolve,reject:reject}};(globalThis.__DSH_BOOT_READY__ ??= Promise.withResolvers()).resolve()</script>
```

同一段逻辑的多行等价写法（**仅供阅读**；要落地必须压成上面的一行，或把 `READY_MARKUP` 改成模板字符串）：

```js
if (typeof Promise.withResolvers !== "function") Promise.withResolvers = function () {
  let resolve, reject
  const promise = new Promise(function (res, rej) { resolve = res; reject = rej })
  return { promise: promise, resolve: resolve, reject: reject }
}
```

三处页面 realm 入口：

1. `packages/host/webserver/src/injections.ts` 的 `READY_MARKUP`（修复前 `:86`）→ 服务端注入的页面；
2. `apps/desktop/src/web-document.ts:10` 的 `BOOT` → 桌面 Web 文档（防御性：Electron 44 原生已有）；
3. `packages/experimental/webworker-runtime/src/client/index.ts:87` 的 `bootReadyGate()` → 浏览器侧 glue。

**realm caveat（本修法未覆盖的一处）**：以上三处都在**页面 realm**。
`packages/experimental/webworker-runtime/src/worker-host.ts:239` 的
`const started = Promise.withResolvers<void>()` 运行在 **Worker realm** —— Worker 有自己独立的 `Promise`
全局，页面上装好的 shim **不能跨 realm 生效**。因此按上面三处改完，iOS < 17.4 上 `/preview/`
（入口 `apps/web/src/preview.ts:7` 的 `new DshWorker()`）仍会在 worker 内抛错。
这一处需要单独跟进（或明确接受 `/preview/` 在老内核不可用）；本 issue 不覆盖它。

**新浏览器行为不变**：守卫为真时新旧内核走同一个构造语义 —— 返回 `{ promise, resolve, reject }`，
`resolve` / `reject` 与 `promise` 的兑现一一对应，与原生实现的契约一致；守卫为假（Safari ≥ 17.4、
Chrome ≥ 119、Firefox ≥ 121）时**完全不触碰原生函数**，一行都不执行。

配套事项：

- 更新 `packages/host/webserver/tests/webserver.spec.ts:539` 的字符串钉死断言。
- 建议顺手做一次全量核对，把 `Promise.withResolvers` 之外同属 17.4 门槛的调用（`AbortSignal.any` 等）
  收口成同一个共享 shim 常量，避免下次再出现「宿主注入先炸、插件来不及救」的同类问题；
  Worker realm 的 `worker-host.ts:239` 需要单独的 worker 内 shim（页面 shim 到不了那里）。

## 5. 影响面

- **设备 / 浏览器**：Safari < 17.4 与 iOS / iPadOS < 17.4 的**所有浏览器**（iOS 上全部浏览器共用系统 WebKit，
  换 Chrome / Edge / Firefox 都换不掉内核）；iPadOS 16.x 同理；macOS Safari 16.x 以及任何 WebView 复用它的情况同样命中。
- **破坏范围**：
  - 服务端注入的 boot-readiness 脚本**每次加载必抛** `TypeError @ :47`，`__DSH_BOOT_READY__` 永不建立；
  - Web 路径失去 boot gate（当前 served 形态下注入行已在文档文本里，影响不放大，但契约已被破坏）；
  - 桌面端：`apps/desktop/src/web-document.ts:10` 是同一个无守卫调用，但 `apps/desktop/package.json:65`
    使用 `electron ^44.7.0`（Chromium ≫ 119），**原生已提供** `Promise.withResolvers`，因此现网 Electron
    桌面端不命中；`desktop web: boot readiness is missing` 只在宿主内核 < Chromium 119（老 WebView /
    降级运行时）时才可能出现 —— 属防御性一致性，不是现网故障；
  - **Worker realm（`/preview/`）不受页面修法保护**：`worker-host.ts:239` 在 Worker 内调用同一 API，
    页面侧 shim 改的是页面的 `Promise`，Worker 有自己的 `Promise`，跨不了 realm；iOS < 17.4 上
    `/preview/` 仍会在 worker 内抛错（本 issue 的修法未覆盖，见 §4）；
  - 并列观察（**成因待定**，见 §3）：`[dsh-better-sidebar] agent-opens connection failed; stopping reconnect loop`
    与 `WebSocket … Socket is not connected`；需与反向代理 upstream keep-alive 复用竞态（Apache `AH01102` +
    `(54) Connection reset by peer`）区分排查，本 issue 不主张其由 `Promise.withResolvers` 缺失引起。
- 因为报错发生在解析阶段（早于一切 module），**任何依赖客户端插件去补这个 API 的方案都追不上这一行**。

## 6. 为什么客户端插件修不了

客户端插件是经 `window.__ModuleLoader__.load(...)` 在**客户端模块表构建阶段**执行的
（见 `packages/client/web/src/boot.ts:57` 之后的模块装载流程），而这条注入脚本是页面里的经典内联脚本、
在 HTML 解析时就已同步执行并抛错 —— 插件无论把 polyfill 写在文件体还是 factory 里，都**结构上晚于**它，
只能事后补救，无法阻止这次异常在解析阶段发生。这个兜底只能由 dsh 宿主在注入点自己加。
同理，页面侧的 shim 也**跨不了 realm**：Worker 有自己的 `Promise`（见 §4、§5）。
