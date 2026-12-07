# antigravity/
> L2 | Parent: ../GEMINI.md

纯本地、零网络、零凭据监控看板。通过 `statusline_bridge.sh`（部署至 `~/.gemini/antigravity-cli/statusline_bridge.sh`）接收 `agy` 官方 `statusLine` 钩子传入的 stdin JSON 并原子写入 `~/.gemini/antigravity-cli/latest_status.json`，看板仅读取该本地文件渲染 5H/7D 配额、速率标记（Pace Marker）、上下文窗口与实时输出 `tokens/s`。

成员清单：
- antigravity.bar: Metrix.Bar Protocol v0 看板源码（v2.0.0，`title="AGY Quota"`），声明零网络/零凭据最小文件权限，解析 `.quota` 与 `.context_window`，渲染 420px 5H/7D 双焦点圆环（HeroDualRings）、带轨道刻度与 `⇡`/`⇣` 偏差的 PaceBar、实时输出 `tok/s` 测算与迷你趋势卡、上下文窗口/缓存命中率卡、SQLite 本地周期趋势、原生双行富托盘（`tray.content`）及 Notch/Widget
- statusline_bridge.sh: 极简 `agy statusLine` 本地桥接脚本模板，校验并原子写入 `~/.gemini/antigravity-cli/latest_status.json`（`0600`），按需从 `~/.gemini/antigravity-cli/.metrixbar.env` 读取回环配置异步触发 Metrix.Bar 刷新，并支持 `STATUSLINE_CHAIN_CMD` 串联下游状态栏渲染器
- antigravity.test.cjs: Node.js 离线契约与安全约束测试（15 项检查），复用 `../../test-utils/metrixbar-assert.cjs` 在禁用 `fetch` 与 `readCredential` 的 `node:vm` 沙箱中验证零网络/零 OAuth 约束、`statusLine` JSON 解析、Pace Marker 与 `⇡`/`⇣` 偏差、流式与单跳 `tok/s` 测算、`zeroFiveHourWhenWeeklyEmpty`、等待/损坏降级、SQLite 周期平滑、多表面严格契约及 `statusline_bridge.sh` 原子写入与回环守卫

[PROTOCOL]: Update this header on change, then check GEMINI.md
