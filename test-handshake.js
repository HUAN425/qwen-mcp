// 临时测试脚本：验证 MCP 握手 + 工具列表（不依赖 API Key）
const { spawn } = require("node:child_process");

const child = spawn(process.execPath, ["server.js"], {
  cwd: __dirname,
  stdio: ["pipe", "pipe", "pipe"],
});

let buf = "";
const responses = [];
child.stdout.on("data", (d) => {
  buf += d.toString("utf8");
  let idx;
  while ((idx = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (line) {
      try {
        responses.push(JSON.parse(line));
      } catch (e) {
        console.log("非JSON输出:", line);
      }
    }
  }
});

child.stderr.on("data", (d) => process.stderr.write("[server] " + d));

function send(obj) {
  child.stdin.write(JSON.stringify(obj) + "\n");
}

const timeout = setTimeout(() => {
  console.error("超时，退出");
  child.kill();
  process.exit(1);
}, 15000);

child.stdin.on("error", (e) => console.error("stdin error:", e.message));

send({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "handshake-test", version: "1.0.0" },
  },
});

setTimeout(() => {
  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
}, 500);

setTimeout(() => {
  clearTimeout(timeout);
  const init = responses.find((r) => r.id === 1);
  const tools = responses.find((r) => r.id === 2);
  if (!init) {
    console.error("❌ 未收到 initialize 响应，responses =", JSON.stringify(responses));
    child.kill();
    process.exit(1);
  }
  console.log("✅ initialize 响应: serverInfo =", JSON.stringify(init.result?.serverInfo));
  if (!tools || !tools.result?.tools?.length) {
    console.error("❌ tools/list 异常:", JSON.stringify(tools));
    child.kill();
    process.exit(1);
  }
  console.log("✅ 工具列表:");
  for (const t of tools.result.tools) {
    const params = t.inputSchema?.properties || {};
    console.log(`   - ${t.name}  ${Object.keys(params).join(", ")}`);
  }
  child.kill();
  process.exit(0);
}, 2000);
