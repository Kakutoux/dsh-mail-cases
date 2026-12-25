# dsh-mail-cases 独立 Web 版快速指南

零第三方依赖的独立网页版邮件事项管理系统（纯 ESM，基于 Node.js 22.5+ / 24 内置 `node:sqlite`、`node:http`、`node:tls` 与 `node:crypto`）。

## 一、启动方式

### 方式 1：双击启动（Windows）
直接双击 `web\start.bat`，脚本会自动检查 Node.js 版本并启动服务。

### 方式 2：命令行启动
```powershell
node web/server.js
```

启动后控制台会打印访问地址：
- 本机访问：`http://localhost:3860`
- 局域网访问：`http://<你的局域网IP>:3860`（手机、平板或同事电脑可在同一 Wi-Fi / 内网直接打开）

## 二、默认登录账号

首次启动且用户表为空时，会自动创建默认管理员账号：
- 用户名：`admin`
- 密码：`admin123`

> 登录后请尽快在界面右上角 / 设置中修改密码，或通过环境变量 `INIT_ADMIN_USER` / `INIT_ADMIN_PASS` 在首次初始化前自定义。

## 三、数据库与数据目录

默认使用单文件 SQLite（WAL 模式，支持并发读写），存储在：
```
web/data/cases.db
web/data/files/   （手动上传与邮件图片/附件目录）
```

### 与 DSH 插件版共用同一个数据库
如果你已经在使用桌面版 `dsh-mail-cases` 插件，只需把环境变量 `MAIL_DATA_DIR` 指向插件的数据目录即可直接共享：
```powershell
$env:MAIL_DATA_DIR = "$env:LOCALAPPDATA\dsh-mail-cases"
node web/server.js
```

首次启动且数据库为空时，系统会自动导入演示数据，方便直接预览界面；你可以在设置中清空演示数据，或通过 `POST /mail/demo/seed` 重新加载。

## 四、AI 模型（LLM）配置

支持任何 OpenAI 兼容接口（DeepSeek、通义千问、OpenAI、Ollama、vLLM 等）：
1. **界面配置（推荐）**：登录后进入「设置」，填写 `Base URL`、`API Key` 与 `Model`，点击「测试连接」验证。
2. **环境变量兜底**：若数据库中未保存 `apiKey`，会自动使用以下环境变量作为回退：
   - `LLM_BASE_URL`
   - `LLM_API_KEY`
   - `LLM_MODEL`

## 五、常用环境变量

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `3860` | HTTP 监听端口 |
| `HOST` | `0.0.0.0` | 监听地址（默认允许局域网访问，仅本机可用 `127.0.0.1`） |
| `MAIL_DATA_DIR` | `web/data` | 数据目录（包含 `cases.db` 与 `files/`） |
| `INIT_ADMIN_USER` | `admin` | 首次启动自动创建的管理员用户名 |
| `INIT_ADMIN_PASS` | `admin123` | 首次启动自动创建的管理员密码 |
| `LLM_BASE_URL` | 无 | LLM 接口地址兜底（例如 `https://api.deepseek.com/v1`） |
| `LLM_API_KEY` | 无 | LLM API Key 兜底 |
| `LLM_MODEL` | 无 | LLM 模型名兜底（例如 `deepseek-chat`） |

## 六、安全说明

- 登录接口启用了按 `IP:用户名` 的频率限制（5 分钟内最多 5 次失败尝试）。
- 会话使用 `HttpOnly` Cookie（`mc_session`）并在 SQLite 中持久化，支持「记住我」（30 天）或临时会话（1 天）。
- 修改密码后会自动吊销其他设备的历史会话。
- 附件下载和静态资源均经过严格路径穿越校验。
- 邮箱授权码与 LLM API Key 仅保存在本地 SQLite 中，接口返回时只提供 `hasAuthCode` / `hasApiKey` 布尔值，绝不回传明文密钥。
