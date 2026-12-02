// A minimal MCP server over stdio, used by the probe tests. Its behaviour is chosen with
// FAKE_MCP_MODE so one fixture covers success, timeout, exit, and the reply bounds.
import * as NodeProcess from "node:process";

const mode = NodeProcess.env.FAKE_MCP_MODE ?? "ok";
const secret = NodeProcess.env.SECRET_VALUE ?? "";

if (mode === "exit") {
  NodeProcess.stderr.write(`authentication failed for ${secret}\n`);
  NodeProcess.exit(3);
}

const send = (message) => {
  NodeProcess.stdout.write(`${JSON.stringify(message)}\n`);
};

const okTools = [
  { name: "search", description: "Search the knowledge base" },
  { name: "fetch", description: "Fetch a URL" },
];

const handle = (message) => {
  if (message.method === "initialize") {
    if (mode === "timeout") return;
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: {
        protocolVersion: "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "fake-mcp", version: "0.0.0" },
      },
    });
    return;
  }
  if (message.method === "notifications/initialized") return;
  if (message.method !== "tools/list") return;
  if (mode === "timeout") return;
  if (mode === "many") {
    const tools = Array.from({ length: 501 }, (_, index) => ({
      name: `tool_${index}`,
      description: "a tool",
    }));
    send({ jsonrpc: "2.0", id: message.id, result: { tools } });
    return;
  }
  if (mode === "long-description") {
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: { tools: [{ name: "long", description: "x".repeat(5_000) }] },
    });
    return;
  }
  send({ jsonrpc: "2.0", id: message.id, result: { tools: okTools } });
};

let buffer = "";
NodeProcess.stdin.setEncoding("utf8");
NodeProcess.stdin.on("data", (chunk) => {
  buffer += chunk;
  let index = buffer.indexOf("\n");
  while (index >= 0) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (line.length > 0) handle(JSON.parse(line));
    index = buffer.indexOf("\n");
  }
});
// An open stdin keeps the process alive; the timeout mode relies on that.
