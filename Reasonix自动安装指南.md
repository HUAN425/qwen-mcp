# Reasonix 自动安装指南

> 本指南面向 **Reasonix** 用户：下载本项目后，不需要手写任何配置文件，直接让 Reasonix 帮你完成安装、配置和连接。

## 适用版本

Reasonix 支持标准 MCP（stdio 传输）与项目级 `.mcp.json` 声明，本指南适用于桌面版/命令行版 Reasonix。

---

## 方式一：让 Reasonix 自动安装（推荐，零配置）

### 第 1 步：下载项目

任选一种：

```bash
# 方式 A：git 克隆
git clone https://github.com/HUAN425/reasonix-qwen-mcp.git

# 方式 B：GitHub 页面 Code → Download ZIP，解压到本地
```

> 建议放到一个固定目录，例如 `D:\reasonix-qwen-mcp` 或 `~/reasonix-qwen-mcp`。

### 第 2 步：打开 Reasonix，把项目目录作为工作区

在 Reasonix 中打开（或新建一个位于该项目目录的工作区），让 Reasonix 能看到 `server.js` 等文件。

### 第 3 步：直接对 Reasonix 说

把下面这句话发给 Reasonix（路径换成你实际的下载位置）：

> 请把 `D:\reasonix-qwen-mcp` 这个项目安装为 MCP 插件：读取项目里的 `server.js` 注册为 stdio MCP server，帮我配置好 API Key，并说明使用方法。

Reasonix 会自动完成：

1. ✅ 识别项目中的 `server.js`（MCP server 入口）与 `package.json`；
2. ✅ 安装依赖（`npm install`，如尚未安装）；
3. ✅ 注册到项目级 `.mcp.json`（等价于下方"手动配置"的写法）；
4. ✅ 提示你提供 API Key（见下方"API Key 配置"），并写入本地 `config.json`（不会被提交到 git）；
5. ✅ 连接并刷新工具列表。

### 第 4 步：验证

- 运行 `/mcp` 查看 `qwen-mcp` 是否显示 `connected`；
- 三个工具应出现在工具列表中：
  - `mcp__qwen-mcp__qwen_vision`（看图）
  - `mcp__qwen-mcp__qwen_search`（联网搜索）
  - `mcp__qwen-mcp__qwen_chat`（对话）

然后就可以直接用了，例如：

> 帮我看一下这张图：C:\图片\截图.png
> 帮我查一下今天的最新科技新闻

---

## 方式二：手动配置（不想让 AI 代劳时）

### 1. 安装依赖

```bash
cd reasonix-qwen-mcp
npm install
```

### 2. 配置 API Key

二选一：

**环境变量（推荐）**

```powershell
$env:DASHSCOPE_API_KEY = "sk-你的Key"
```

**配置文件**（复制模板后填写）

```bash
cp config.example.json config.json
# Windows: copy config.example.json config.json
```

编辑 `config.json`，填入 `apiKey`。

### 3. 注册到 Reasonix

在项目根目录创建（或合并）`.mcp.json`：

```json
{
  "mcpServers": {
    "qwen-mcp": {
      "command": "node",
      "args": ["/绝对路径/reasonix-qwen-mcp/server.js"]
    }
  }
}
```

重启 Reasonix（或运行 `/mcp` 刷新），工具即出现在列表中。

---

## API Key 配置

在[百炼控制台](https://bailian.console.aliyun.com/)申请 API Key，然后：

- 优先推荐**环境变量** `DASHSCOPE_API_KEY`（不会写入任何文件）；
- 或用项目内 `config.json`（已被 `.gitignore` 忽略，不会上传 git）；
- ⚠️ 修改 `config.json` 后需重启 MCP server（配置有进程内缓存）。

## 常见问题

**Q：安装后工具不出现？**
运行 `/mcp` 查看连接状态；若未连接，重启 Reasonix 或让 Reasonix 重新连接。确认 `.mcp.json` 里的路径是绝对路径、`node` 在 PATH 中。

**Q：为什么显示"未配置 DashScope API Key"？**
按上文配置环境变量或 `config.json`，然后重启 MCP server。

**Q：搜索回答像是模型记忆，没有实时信息？**
确认使用的是本项目原版代码——联网搜索必须走百炼**原生**接口（本项目已内置），OpenAI 兼容端点会静默忽略 `enable_search`。

**Q：可以换视觉模型吗？**
改 `config.json` 的 `visionModel`（如 `qwen-vl-max`、`qwen3-vl-max`）。
