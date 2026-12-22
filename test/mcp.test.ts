import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, it } from "vitest";
import { mcpCommand } from "../src/config.js";

it("advertises only the local board queries as read-only", async () => {
  const client = new Client({ name: "test", version: "1" });
  const transport = new StdioClientTransport({ ...mcpCommand(), env: { TT_DB: ":memory:" } });
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    const reads = tools.filter(tool => tool.annotations?.readOnlyHint);
    expect(reads.map(tool => tool.name).sort()).toEqual(["agent_log", "get_skill", "get_task", "get_workflow", "list_projects", "list_sessions", "list_skills", "list_tasks", "list_workflows", "read_canvas", "task_tree"]);
    for (const tool of reads) expect(tool.annotations?.openWorldHint).toBe(false);
  } finally {
    await client.close();
  }
});

it.each(["read", "plan", "manage", "shell"])("limits board tools in %s mode", async access => {
  const client = new Client({ name: "test", version: "1" });
  try {
    await client.connect(new StdioClientTransport({
      ...mcpCommand(), env: { TT_DB: ":memory:", TT_BOARD_ACCESS: access },
    }));
    const { tools } = await client.listTools();
    const writes = tools.filter(t => !t.annotations?.readOnlyHint).map(t => t.name).sort();
    if (access === "read") expect(writes).toEqual([]);
    if (access === "plan") expect(writes).toEqual(["create_task", "duplicate_workflow", "import_issues", "import_jira_issues", "move_task", "post_update", "save_workflow", "set_dependencies", "set_hooks", "write_canvas"]);
    if (access === "manage") { expect(writes).toContain("launch_agent"); expect(writes).not.toContain("run_shell"); }
    if (access === "shell") { expect(writes).toContain("launch_agent"); expect(writes).toContain("run_shell"); }
    if (access === "read" || access === "plan") {
      const result = await client.callTool({ name: "launch_agent", arguments: { id: "fake" } })
        .catch(error => ({ isError: true, content: String(error) }));
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.content)).toMatch(/not found|unknown tool/i);
    }
  } finally { await client.close(); }
});
