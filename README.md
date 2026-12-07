# metrix.bar

个人维护的 [Metrix.Bar](https://metrix.bar) 自定义菜单栏看板插件仓库。

## 目录结构

```text
.
├── dashboards/                # 自定义看板集合，每个看板独占一个子目录
│   ├── antigravity/           # AGY Quota 纯本地状态快照监控看板（5H/7D 额度、Pace Marker 与 tok/s）
│   │   ├── antigravity.bar    # Metrix.Bar Protocol v0 看板源码（v2.0.0，零网络/零凭据，含富托盘 / Notch / Widget / SQLite）
│   │   ├── statusline_bridge.sh # agy 官方 statusLine 极简本地桥接脚本（原子落盘 + 本机回环刷新）
│   │   └── antigravity.test.cjs # Node.js 离线契约与安全约束测试（15 项检查）
│   └── beszel/                # Beszel 主机与容器监控看板
│       ├── beszel.bar         # Metrix.Bar Protocol v0 看板源码
│       ├── beszel.test.cjs    # Node.js 离线契约测试
│       └── references/        # 上游 Beszel 0.21.1 接口与类型参考
├── designs/                   # 看板交互式 HTML/JSX 界面原型与视觉方案探索
│   └── antigravity-ui/        # Antigravity 主面板 3 套变体与全表面交互评审原型
├── test-utils/                # 仓库内所有看板离线测试共享的零依赖契约断言库与统一运行器
│   ├── metrixbar-assert.cjs   # Metrix.Bar Protocol v0 契约断言库
│   └── run-all.cjs            # 自动发现并执行全部 dashboards/*/*.test.cjs 的统一运行器
├── types/                     # 仓库内所有看板共享的 Metrix.Bar 运行时类型定义
│   └── metrixbar-runtime.d.ts
├── .github/                   # GitHub Actions 持续集成工作流
│   └── workflows/
│       └── ci.yml             # push(main) / PR 自动执行全量离线契约测试
├── .agents/                   # 已安装的 metrix-bar Agent Skill
└── skills-lock.json           # Skill 来源与校验锁定清单
```

## 看板列表

| 看板 ID | 路径 | 版本 | 协议 | 说明 |
| --- | --- | --- | --- | --- |
| `antigravity` | [`dashboards/antigravity/antigravity.bar`](dashboards/antigravity/antigravity.bar) | `2.0.0` | `AGPL-3.0-only` | **AGY Quota**：零网络、零 OAuth 凭据纯本地读取 `agy statusLine` 桥接写入的 `~/.gemini/antigravity-cli/latest_status.json`，渲染 420px 5H/7D 双焦点圆环、Pace Marker（轨道刻度 + `⇡`/`⇣` 偏差与耗尽预测）、实时输出 `tokens/s`、上下文窗口与缓存命中率、SQLite 周期趋势、原生双行富托盘及 Notch/Widget |
| `beszel` | [`dashboards/beszel/beszel.bar`](dashboards/beszel/beszel.bar) | `1.0.0` | `AGPL-3.0-only` | 通过 Tailscale 查看 Beszel 主机状态、1h/24h 资源趋势与容器用量 |

## AGY Quota（`antigravity`）本地 `statusLine` 桥接配置

`antigravity` v2.0.0 严格遵守**零 OAuth 凭据读取、零 Google 远端网络请求**约束，全部指标均来自 `agy` CLI 官方 `statusLine` 钩子主动推送到本地的 JSON 快照：

```text
agy statusLine (stdin JSON)
  -> ~/.gemini/antigravity-cli/statusline_bridge.sh
  -> ~/.gemini/antigravity-cli/latest_status.json (0600 原子写入)
  -> Metrix.Bar 本地回环刷新 POST /v0/dashboards/<instance-id>/refresh
```

1. **安装桥接脚本**：

   ```bash
   cp dashboards/antigravity/statusline_bridge.sh ~/.gemini/antigravity-cli/statusline_bridge.sh
   chmod 700 ~/.gemini/antigravity-cli/statusline_bridge.sh
   ```

2. **创建本机回环配置文件** `~/.gemini/antigravity-cli/.metrixbar.env`（`chmod 600`，勿提交至仓库）：

   ```bash
   METRIXBAR_URL="http://127.0.0.1:6387"
   METRIXBAR_TOKEN="<your-metrixbar-local-api-token>"
   METRIXBAR_DASHBOARD_ID="<your-antigravity-instance-id>"
   # 可选：串联下游 statusLine 渲染器（例如 npx -y agy-powerline）
   STATUSLINE_CHAIN_CMD=""
   ```

3. **在 `~/.gemini/antigravity-cli/settings.json` 中启用 `statusLine` 钩子**：

   ```json
   {
     "statusLine": {
       "type": "command",
       "command": "~/.gemini/antigravity-cli/statusline_bridge.sh",
       "enabled": true,
       "stack_with_default": true
     }
   }
   ```

   > 若通过 `STATUSLINE_CHAIN_CMD` 串联了 `agy-powerline` 等自定义终端状态栏，可将 `stack_with_default` 设为 `false`。

## 本地测试

所有契约测试仅依赖 Node.js 内置模块（`node:vm`、`node:assert`），可在仓库根目录一键执行全部看板测试，或按看板单独运行：

```bash
# 运行全部看板离线契约测试（自动发现 dashboards/*/*.test.cjs，与 CI 一致）
node test-utils/run-all.cjs

# 或单独运行某个看板测试
node dashboards/antigravity/antigravity.test.cjs
node dashboards/beszel/beszel.test.cjs
```

## 与 Metrix.Bar 本地 API 同步

1. 在 Metrix.Bar 应用中开启 **Agent → Enable local API**，获取本地地址与 Bearer Token。
2. 校验看板语法与运行态：
   - `POST /v0/validate`
   - `POST /v0/check`
3. 安装或更新看板：
   - 新增：`POST /v0/dashboards`
   - 更新：先 `GET /v0/dashboards/{id}/source` 读取 `ETag`，再携带 `If-Match` 执行 `PUT /v0/dashboards/{id}/source`。

> 请勿在仓库源码、测试夹具或提交记录中写入本地 API Bearer Token、账号密码或会话令牌。

## 新增看板约定

- 在 `dashboards/<id>/` 下创建 `<id>.bar` 与配套 `<id>.test.cjs`（[`test-utils/run-all.cjs`](test-utils/run-all.cjs) 与 GitHub Actions CI 会自动扫描纳入）。
- 在 `<id>.test.cjs` 中复用 [`test-utils/metrixbar-assert.cjs`](test-utils/metrixbar-assert.cjs) 校验 Panel / Notch / Widget / TrayContent 协议子集。
- 将接口/类型参考按需归档至 `dashboards/<id>/references/`，避免提交大型仓库树或临时抓包文件。
- 复用根目录 [`types/metrixbar-runtime.d.ts`](types/metrixbar-runtime.d.ts) 对照宿主运行时接口。
