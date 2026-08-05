/**
 * Qwen MCP Server
 * 把阿里云百炼（DashScope）的通义千问（Qwen）模型接入 Reasonix：
 *   - qwen_vision : 用 qwen3-vl-plus 视觉模型理解本地图片 / 图片 URL
 *   - qwen_search : 用 qwen-plus 开启联网搜索（enable_search），返回带来源的实时信息
 *   - qwen_chat   : 通用文本对话
 *
 * 配置（config.json，与代码同目录，已被 .gitignore 忽略）：
 *   {
 *     "apiKey": "sk-...",
 *     "baseUrl": "https://dashscope.aliyuncs.com/compatible-mode/v1",
 *     "visionModel": "qwen3-vl-plus",
 *     "searchModel": "qwen-plus",
 *     "chatModel": "qwen-plus"
 *   }
 * 也可以只用环境变量 DASHSCOPE_API_KEY，无需 config.json。
 * 参考 config.example.json 复制一份为 config.json 后填写。
 */

const { McpServer } = require("@modelcontextprotocol/sdk/server/mcp.js");
const { StdioServerTransport } = require("@modelcontextprotocol/sdk/server/stdio.js");
const { z } = require("zod");
const fs = require("node:fs");
const path = require("node:path");
const sharp = require("sharp");

const CONFIG_FILE = path.join(__dirname, "config.json");
const DEFAULT_BASE_URL = "https://dashscope.aliyuncs.com/compatible-mode/v1";
const MIME_BY_EXT = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
};

// 视觉提速参数：
//  - 图片最长边超过该值就等比缩放（qwen3-vl-plus 对超大图会降采样/变慢）
//  - 超过该体积的图片转 JPEG 压缩后再上传
const MAX_IMAGE_EDGE = 1568;
const JPEG_QUALITY = 82;
const COMPRESS_MIN_BYTES = 300 * 1024; // 小于 300KB 的图不折腾，直接原样上传
const MAX_DOWNLOAD_BYTES = 10 * 1024 * 1024; // 网络图片下载大小上限 10MB
const API_TIMEOUT_MS = 180_000; // 模型调用超时
const DOWNLOAD_TIMEOUT_MS = 10_000; // 图片下载超时

// 配置缓存：启动后首次读取生效，避免每次调用都读文件
let _configCache = null;

/** 读取配置：环境变量优先于 config.json */
function loadConfig() {
  if (_configCache) return _configCache;
  let file = {};
  try {
    file = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"));
  } catch (err) {
    // 没有 config.json 或解析失败都允许，仅用环境变量
    if (err?.code !== "ENOENT") {
      console.error(
        `[qwen-mcp] 警告: config.json 解析失败，已回退默认值: ${err?.message}`
      );
    }
  }
  _configCache = {
    apiKey: process.env.DASHSCOPE_API_KEY || file.apiKey || "",
    baseUrl: file.baseUrl || DEFAULT_BASE_URL,
    visionModel: file.visionModel || "qwen3-vl-plus",
    searchModel: file.searchModel || "qwen-plus",
    chatModel: file.chatModel || "qwen-plus",
  };
  return _configCache;
}

/** 解析本地图片路径（支持相对工作目录 / 绝对路径 / ~ 展开） */
function resolveImagePath(p) {
  if (p === "~") return os_homedir();
  if (p.startsWith("~/") || p.startsWith("~\\")) {
    return path.join(os_homedir(), p.slice(2));
  }
  return path.isAbsolute(p) ? p : path.resolve(process.cwd(), p);
}

function os_homedir() {
  return require("node:os").homedir();
}

/** 调用百炼 OpenAI 兼容接口（对话与视觉） */
async function chat(messages, { model, maxTokens } = {}) {
  const cfg = loadConfig();
  if (!cfg.apiKey) {
    throw new Error(
      "未配置 DashScope API Key：请设置环境变量 DASHSCOPE_API_KEY，或在 qwen-mcp/config.json 中填入 apiKey（参考 config.example.json）"
    );
  }
  const body = { model, messages };
  if (maxTokens) body.max_tokens = maxTokens;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), API_TIMEOUT_MS);
  try {
    const resp = await fetch(`${cfg.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.apiKey}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!resp.ok) {
      const text = await resp.text();
      throw new Error(`DashScope API ${resp.status}: ${text.slice(0, 500)}`);
    }
    let data;
    try {
      data = await resp.json();
    } catch {
      throw new Error("DashScope 响应不是有效 JSON");
    }
    return data.choices?.[0]?.message?.content ?? JSON.stringify(data);
  } catch (err) {
    if (err?.name === "AbortError") {
      throw new Error(`请求超时（${API_TIMEOUT_MS / 1000} 秒），请重试`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 调用百炼【原生】接口开启联网搜索。
 * 注意：OpenAI 兼容端点会忽略 enable_search，只有原生
 * /api/v1/services/aigc/text-generation/generation 端点才真正执行搜索。
 * 返回 { content, searchCount }，searchCount 来自 usage.plugins.search.count。
 */
async function chatNativeSearch(messages, { model, maxTokens } = {}) {
  const cfg = loadConfig();
  if (!cfg.apiKey) {
    throw new Error(
      "未配置 DashScope API Key：请设置环境变量 DASHSCOPE_API_KEY，或在 qwen-mcp/config.json 中填入 apiKey（参考 config.example.json）"
    );
  }
  const body = {
    model,
    input: { messages },
    parameters: {
      enable_search: true,
      result_format: "message",
      ...(maxTokens ? { max_tokens: maxTokens } : {}),
    },
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), API_TIMEOUT_MS);
  try {
    const resp = await fetch(
      "https://dashscope.aliyuncs.com/api/v1/services/aigc/text-generation/generation",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${cfg.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      }
    );
    if (!resp.ok) {
      const text = await resp.text();
      throw new Error(`DashScope API ${resp.status}: ${text.slice(0, 500)}`);
    }
    let data;
    try {
      data = await resp.json();
    } catch {
      throw new Error("DashScope 响应不是有效 JSON");
    }
    const content = data.output?.choices?.[0]?.message?.content ?? JSON.stringify(data);
    const searchCount = data.usage?.plugins?.search?.count;
    return { content, searchCount };
  } catch (err) {
    if (err?.name === "AbortError") {
      throw new Error(`请求超时（${API_TIMEOUT_MS / 1000} 秒），请重试`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/** 把本地图片文件转成 data URL（多模态输入要求） */
function toDataUrl(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const mime = MIME_BY_EXT[ext] || "image/png";
  const b64 = fs.readFileSync(filePath).toString("base64");
  return `data:${mime};base64,${b64}`;
}

/**
 * 用 sharp 预压缩图片：等比缩放到 MAX_IMAGE_EDGE 内，转 JPEG quality=JPEG_QUALITY。
 * 返回压缩后的 data URL；处理失败返回 null（由调用方回退原图）。
 */
async function prepareImageDataUrl(input) {
  try {
    let img = sharp(input, { failOn: "none" });
    const meta = await img.metadata();
    if (meta.width > MAX_IMAGE_EDGE || meta.height > MAX_IMAGE_EDGE) {
      img = img.resize({
        width: MAX_IMAGE_EDGE,
        height: MAX_IMAGE_EDGE,
        fit: "inside",
        withoutEnlargement: true,
      });
    }
    const buf = await img.jpeg({ quality: JPEG_QUALITY }).toBuffer();
    return "data:image/jpeg;base64," + buf.toString("base64");
  } catch {
    return null;
  }
}

/** 本地图片智能转 data URL：大体积（>300KB）或超分辨率（>1568px）才压缩，小图直接原样 */
async function toDataUrlSmart(filePath) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    throw new Error(`本地图片不存在: ${filePath}`);
  }
  if (!stat.isFile()) {
    throw new Error(`不是文件: ${filePath}`);
  }
  if (stat.size <= COMPRESS_MIN_BYTES) {
    // 体积小但分辨率可能超高，读一下尺寸再决定
    try {
      const meta = await sharp(filePath, { failOn: "none" }).metadata();
      if (meta.width <= MAX_IMAGE_EDGE && meta.height <= MAX_IMAGE_EDGE) {
        return toDataUrl(filePath);
      }
    } catch {
      return toDataUrl(filePath);
    }
  }
  const compressed = await prepareImageDataUrl(filePath);
  return compressed || toDataUrl(filePath);
}

/**
 * 网络图片：下载（限 10MB）→ 压缩成 data URL；
 * 下载超限/失败/压缩失败均返回 null（调用方回退原 URL）。
 */
async function toDataUrlFromUrl(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
  try {
    const resp = await fetch(url, { signal: controller.signal });
    if (!resp.ok) return null;
    const contentLength = Number(resp.headers.get("content-length") || 0);
    if (contentLength > MAX_DOWNLOAD_BYTES) return null;
    const reader = resp.body?.getReader();
    if (!reader) return null;
    const chunks = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > MAX_DOWNLOAD_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
    const arr = Buffer.concat(chunks);
    return await prepareImageDataUrl(arr); // 压缩失败返回 null
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** 判断输入是本地文件还是网络图片 */
function isHttpUrl(s) {
  return /^https?:\/\//i.test(s);
}

/** 把文本包装成 MCP CallToolResult（SDK v1 要求返回对象而非裸字符串） */
function textResult(text) {
  return { content: [{ type: "text", text: String(text) }] };
}

const server = new McpServer({
  name: "qwen-mcp",
  version: "1.0.0",
});

// ---------------------------------------------------------------------------
// 工具 1：视觉理解
// ---------------------------------------------------------------------------
server.tool(
  "qwen_vision",
  "用通义千问视觉模型 qwen3-vl-plus 理解一张图片（支持本地文件路径或 http(s) 图片 URL），并回答关于图片的问题",
  {
    image: z.string().describe("本地图片路径（绝对路径，或相对当前工作目录）或 http(s) 图片 URL"),
    prompt: z
      .string()
      .optional()
      .describe("关于图片的问题或指令；省略时默认要求模型简要描述（150 字内）"),
    detail: z
      .enum(["low", "high"])
      .optional()
      .describe("视觉采样分辨率：low 更快更省，high 细节更清晰（默认 low）"),
    max_tokens: z
      .number()
      .int()
      .min(64)
      .max(8192)
      .optional()
      .describe("回答最大 token 数（默认 800；调低更快，调高更详细）"),
  },
  async ({ image, prompt, detail, max_tokens }) => {
    const cfg = loadConfig();
    let imageUrl;
    if (isHttpUrl(image)) {
      const downloaded = await toDataUrlFromUrl(image);
      imageUrl = downloaded || image; // 下载失败则直接让模型访问原 URL
    } else {
      imageUrl = await toDataUrlSmart(resolveImagePath(image));
    }

    const question = prompt || "请用中文简要描述这张图片，控制在150字以内，突出关键信息。";
    const messages = [
      {
        role: "user",
        content: [
          { type: "text", text: question },
          {
            type: "image_url",
            image_url: { url: imageUrl, detail: detail || "low" },
          },
        ],
      },
    ];
    return textResult(
      await chat(messages, { model: cfg.visionModel, maxTokens: max_tokens || 800 })
    );
  }
);

// ---------------------------------------------------------------------------
// 工具 2：联网搜索（搜索增强）
// ---------------------------------------------------------------------------
server.tool(
  "qwen_search",
  "用通义千问模型开启联网搜索（enable_search），检索最新信息并返回带来源引用的综合回答；适合时效性问题、新闻、事件、产品信息等",
  {
    query: z.string().describe("要检索的问题或关键词"),
    max_tokens: z
      .number()
      .int()
      .min(1)
      .max(8192)
      .optional()
      .describe("回答最大 token 数（默认 2000）"),
  },
  async ({ query, max_tokens }) => {
    const cfg = loadConfig();
    const messages = [
      {
        role: "user",
        content: `请基于实时联网搜索结果回答以下问题，并尽量给出信息来源：\n${query}`,
      },
    ];
    const { content, searchCount } = await chatNativeSearch(messages, {
      model: cfg.searchModel,
      maxTokens: max_tokens || 2000,
    });
    const header =
      searchCount != null
        ? `[已联网检索 ${searchCount} 条实时结果]\n\n`
        : "[注意：本次调用未检测到联网检索，以下为模型自身知识]\n\n";
    return textResult(header + content);
  }
);

// ---------------------------------------------------------------------------
// 工具 3：通用文本对话
// ---------------------------------------------------------------------------
server.tool(
  "qwen_chat",
  "与通义千问文本模型进行普通对话（不联网），用于总结、改写、翻译、代码生成等通用任务",
  {
    message: z.string().describe("要发送给模型的消息内容"),
  },
  async ({ message }) => {
    const cfg = loadConfig();
    const messages = [{ role: "user", content: message }];
    return textResult(await chat(messages, { model: cfg.chatModel }));
  }
);

// ---------------------------------------------------------------------------
// stdio 启动
// ---------------------------------------------------------------------------
async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("[qwen-mcp] 已启动，等待调用…");
}

main().catch((err) => {
  console.error("[qwen-mcp] 启动失败:", err);
  process.exit(1);
});
