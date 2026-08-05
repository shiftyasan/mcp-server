/**
 * Environment variable loading and validation.
 *
 * The MCP server is spawned as a process by an MCP host (Claude Desktop, Cursor,
 * and others). Configuration is expected to arrive through the host's config
 * (for example the `env` field in claude_desktop_config.json), so this reads
 * from process.env only and never loads a .env file.
 *
 * Required:
 *   - SHIFTYASAN_API_KEY: Bearer API key in `sk_live_…` / `sk_test_…` form
 * Optional:
 *   - SHIFTYASAN_BASE_URL: base URL of the public API (defaults to production).
 *     Override it for beta endpoints or local verification.
 */

const DEFAULT_BASE_URL = 'https://api.shiftyasan.com';

export interface ShiftyasanEnv {
  apiKey: string;
  baseUrl: string;
}

/**
 * Read the environment and return the MCP server configuration.
 * If a required variable is missing the process exits immediately, writing a
 * human-readable message to stderr so the MCP host surfaces the cause.
 */
export function readShiftyasanEnv(): ShiftyasanEnv {
  const apiKey = process.env['SHIFTYASAN_API_KEY']?.trim();
  if (!apiKey) {
    process.stderr.write(
      'shiftyasan-mcp-server: SHIFTYASAN_API_KEY is not set.\n' +
        '  How to get a key: https://github.com/shiftyasan/mcp-server#setup\n' +
        '  Then add to your MCP host config:\n' +
        '    "env": { "SHIFTYASAN_API_KEY": "sk_live_..." }\n',
    );
    process.exit(1);
  }
  if (!isApiKey(apiKey)) {
    process.stderr.write(
      `shiftyasan-mcp-server: SHIFTYASAN_API_KEY format invalid (expected sk_(live|test)_<64 hex>).\n`,
    );
    process.exit(1);
  }

  const baseUrl = (process.env['SHIFTYASAN_BASE_URL']?.trim() || DEFAULT_BASE_URL).replace(
    /\/+$/,
    '',
  );

  return { apiKey, baseUrl };
}

function isApiKey(token: string): boolean {
  return /^sk_(live|test)_[a-f0-9]{64}$/.test(token);
}
