# AI Kanban

独立的数据看板项目。React / TypeScript / ECharts 前端，Node.js / Fastify 后端，SQLite 保存目录、看板和数据集定义。

包含目录与看板管理、数据准备、18 种图表、组件字段与筛选、拖动排序/缩放、编辑保存/取消及浅深主题。

## 安装与启动

需要 Node.js 20.19+。PowerShell：

```powershell
npm ci
npm run dev
```

- 页面：<http://127.0.0.1:5178>
- 接口文档：<http://127.0.0.1:8018/docs>
- 健康检查：<http://127.0.0.1:8018/api/health>

`npm run dev` 同时启动前后端，Ctrl+C 停止。后端完全由 Node.js 提供，也可分别执行 `npm run dev:frontend`、`npm run dev:backend`。

首次启动没有内置业务数据。通过“数据准备”创建连接、选择库表、配置字段并保存数据集；创建目录和看板时选择该数据集，进入编辑添加组件。

## 数据源与存储

支持上传 SQLite（.db/.sqlite/.sqlite3）、DuckDB 文件及远程 PostgreSQL、MySQL。上传后使用独立副本，查询使用只读本地连接；远程密码通过 Fernet 加密保存。

默认存储位置为项目内 `data/bi/`：

- `metadata.sqlite3`：连接元数据、数据集、目录及看板。
- `sources/`：上传数据库副本。
- `credentials.key`：首次保存有密码的远程连接时生成；备份连接配置时一并保留。
- `staging/`：待确认的数据库上传文件。

## 目录结构

```text
apps/web/       React 看板查看器、Studio 和浏览器测试
apps/api/       Node/Fastify API、数据源和元数据存储
packages/       schema、renderer、widgets、datasource、agent 边界
dashboards/     可被 Agent 和 Git 管理的声明式看板
tools/          开发、启动和测试工具
docs/           架构、迁移和验收文档
data/           本地运行数据和测试产物（不进 Git）
```

存储目录和凭据不会加入 Git。环境变量通过启动进程设置：

```powershell
$env:AI_KANBAN_DATA_DIR = 'D:\ai-kanban-data'
$env:AI_KANBAN_TIMEZONE = 'Asia/Shanghai'
npm run dev
```

可选 `AI_KANBAN_ENCRYPTION_KEY` 覆盖本地密钥文件；应使用 Fernet 格式。`API_PORT` 默认 8018，`FRONTEND_PORT` 默认 5178；更改后端端口时，同时设置 `API_PROXY_TARGET` 为对应地址。

## 架构方案

静态 HTML / 动态数据源双模式和 Agent 友好架构见 [docs/架构重构方案-静态与动态看板.md](docs/架构重构方案-静态与动态看板.md)。

## 验证

```powershell
npm run check
npm run lint
npm run build
npm test
```

浏览器测试会启动独立测试 API（8019）和前端（5178），使用 `data/test-artifacts/` 下的隔离数据。运行测试前停止开发服务器。测试产物在 `apps/web/test-results/`。

## 生产运行

```powershell
npm run build
npm start
```

访问 <http://127.0.0.1:8018>。Node/Fastify 同时提供前端构建产物与 API，生产运行不需要 Vite。

## 结构与提取边界

`apps/web/src/pages/` 为看板及数据准备页面，`apps/web/src/components/data-dashboard/` 为图表、筛选和拖拽组件；`apps/api/bi/` 为 Node 数据源、语义查询和存储。

项目从 QuantClaw 数据看板模块提取，依赖、配置、运行目录与 Git 仓库均独立。原系统的行情仓库、专用 MA250 视图和其他业务页不包含在本项目；原有看板与数据仍在原工程，未自动复制或迁移。后端运行时已彻底切换为 Node.js，仓库不再包含 Python 服务或 Python 依赖。

提取方案与验证结果见 `docs/方案-独立看板提取.md`、`docs/测试报告-独立项目提取.md`。本次未新增 AI 模型调用功能。
