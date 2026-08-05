#!/usr/bin/env node
/**
 * Shiftyasan MCP server entry point.
 *
 * Launched over stdio by an MCP host (Claude Desktop, Cursor, Continue, and others).
 * Exposed as the `shiftyasan-mcp-server` bin (see package.json).
 *
 * Example configuration (Claude Desktop's claude_desktop_config.json):
 * ```json
 * {
 *   "mcpServers": {
 *     "shift-yasan": {
 *       "command": "npx",
 *       "args": ["-y", "@shiftyasan/mcp-server"],
 *       "env": { "SHIFTYASAN_API_KEY": "sk_live_..." }
 *     }
 *   }
 * }
 * ```
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ShiftyasanClient } from './client/shiftyasan.js';
import { SERVER_INSTRUCTIONS } from './instructions.js';
import { readShiftyasanEnv } from './lib/env.js';
import { makePlanShiftHandler, planShiftConfig } from './prompts/plan_shift.js';
import { getSolveJobConfig, makeGetSolveJobHandler } from './tools/get_solve_job.js';
import { makeSolveShiftHandler, solveShiftConfig } from './tools/solve_shift.js';
import {
  makeValidateShiftInputHandler,
  validateShiftInputConfig,
} from './tools/validate_shift_input.js';

const SERVER_NAME = 'shiftyasan-mcp-server';
// Keep in sync with package.json (version.test.ts enforces it): hosts surface this
// in their MCP server list, so a stale value makes bug reports point at the wrong release.
const SERVER_VERSION = '0.2.0';

export function createServer(client: ShiftyasanClient): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    {
      capabilities: { tools: {}, prompts: {} },
      // Workflow guidance the host MAY add to the model's system prompt. See
      // instructions.ts for what belongs here and the 2 KB budget.
      instructions: SERVER_INSTRUCTIONS,
    },
  );

  server.registerTool(
    'validate_shift_input',
    validateShiftInputConfig,
    makeValidateShiftInputHandler(client),
  );

  server.registerTool('solve_shift', solveShiftConfig, makeSolveShiftHandler(client));

  server.registerTool('get_solve_job', getSolveJobConfig, makeGetSolveJobHandler(client));

  // User-invoked walkthrough. Costs no context until someone picks it, so it carries
  // the interview and presentation guidance that would be too long for instructions.
  server.registerPrompt('plan_shift', planShiftConfig, makePlanShiftHandler());

  return server;
}

// Tests import only createServer, so everything below runs solely on CLI startup.
const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  // Below Node 18 there is no global `fetch`, so the process dies with a
  // ReferenceError whose cause is hard to guess — easy to hit when an MCP host
  // spawns the first `node` on PATH and that happens to be an old nvm install.
  // Check explicitly and tell the user to point at Node 20+ by absolute path.
  const nodeMajor = Number.parseInt(process.versions.node.split('.')[0] ?? '0', 10);
  if (nodeMajor < 20) {
    process.stderr.write(
      `${SERVER_NAME}: Node ${process.versions.node} detected; requires Node >=20.\n` +
        `  This is usually caused by the MCP host (Claude Desktop / Cursor / ...) picking up\n` +
        `  an older node from PATH. Set "command" to an absolute path in your MCP host config:\n` +
        `    "command": "/usr/local/bin/node"          // or\n` +
        `    "command": "/opt/homebrew/bin/node"       // or e.g.\n` +
        `    "command": "/Users/<you>/.nvm/versions/node/v22.x.x/bin/node"\n`,
    );
    process.exit(1);
  }

  const env = readShiftyasanEnv();
  const client = new ShiftyasanClient({ env });
  const server = createServer(client);
  const transport = new StdioServerTransport();

  // Shut down gracefully when the MCP host sends SIGTERM / SIGINT.
  // The stdio transport flushes stdin/stdout on close().
  let shuttingDown = false;
  const shutdown = async (signal: NodeJS.Signals) => {
    if (shuttingDown) return;
    shuttingDown = true;
    process.stderr.write(`${SERVER_NAME}: received ${signal}, shutting down\n`);
    try {
      await server.close();
    } catch (err) {
      process.stderr.write(
        `${SERVER_NAME}: server.close() error: ${err instanceof Error ? err.message : String(err)}\n`,
      );
    }
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  server.connect(transport).catch((err) => {
    process.stderr.write(
      `${SERVER_NAME}: failed to start: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exit(1);
  });
}
