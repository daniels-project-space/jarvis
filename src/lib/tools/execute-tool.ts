import "server-only";
import { withAdminSession } from "../control-context";
import {
  normalizeForegroundBrowserErrandExecution,
  normalizeToolInvocationContext,
  type ToolExecutionHostContext,
} from "../tool-invocation-context";
import { executeToolCases1 } from "./execute-tool-cases-1";
import { executeToolCases2 } from "./execute-tool-cases-2";
import { executeToolCases3 } from "./execute-tool-cases-3";
import { executeToolCases4 } from "./execute-tool-cases-4";
import { executeToolCases5 } from "./execute-tool-cases-5";

export async function executeTool(
  name: string,
  args: any,
  hostContext: ToolExecutionHostContext = {},
): Promise<string> {
  const authTokenHash = hostContext.authTokenHash;
  const invocationContext = normalizeToolInvocationContext(hostContext.invocationContext, {
    allowThreadId: true,
    allowUserMessageId: true,
  });
  const foregroundBrowserErrandExecution = normalizeForegroundBrowserErrandExecution(
    hostContext.foregroundBrowserErrandExecution,
  );
  const boundedHostContext: ToolExecutionHostContext = {
    ...(authTokenHash ? { authTokenHash } : {}),
    ...(invocationContext ? { invocationContext } : {}),
  };
  return await withAdminSession(authTokenHash, async () => {
    for (const run of [executeToolCases1, executeToolCases2, executeToolCases3, executeToolCases4, executeToolCases5]) {
      const handled = await run(
        name,
        args,
        invocationContext,
        foregroundBrowserErrandExecution,
        boundedHostContext,
        authTokenHash,
      );
      if (handled !== undefined) return handled;
    }
    return `Unknown tool ${name}.`;
  });
}
