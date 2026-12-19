/**
 * Single source of truth for the `dsh-subagents` MCP tool schemas.
 * Imported by both the local Node stdio server (`src/mcp-bridge-server.js`)
 * and the embedded remote SSH Python stdio server (`src/subagent-bridge.js`)
 * so local and remote hosts always advertise byte-identical tool declarations.
 */
export const MCP_TOOLS = [
  {
    name: 'dsh_list_targets',
    description:
      'List available DSH subagent targets (codex, antigravity, dsh), models, and configured local/SSH hosts & mounted workspaces.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {},
    },
  },
  {
    name: 'dsh_spawn_subagent',
    description:
      "Spawn a DSH child conversation (optional workspace/host/cwd). Async by default (wait=false): auto-wakes on completion; do not poll, end turn to wait.",
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        target: {
          type: 'string',
          enum: ['codex', 'dsh', 'antigravity'],
          description: "Engine: 'codex', 'antigravity', or 'dsh' (local DeepSeek preset).",
        },
        prompt: {
          type: 'string',
          description: 'Self-contained task prompt (child starts with fresh context, already running directly inside the target host/cwd — do not tell it to ssh into the target host).',
        },
        workspace: { type: 'string', description: "Mounted workspace id/title or 'local'." },
        host: { type: 'string', description: "Target host id/name/sshTarget or 'local'." },
        cwd: { type: 'string', description: 'Working directory override on target host.' },
        label: { type: 'string', description: 'Short display label in Subagent directory.' },
        name: { type: 'string', description: "Unique lowercase slug ([a-z0-9-], not 'lead')." },
        model: { type: 'string', description: 'Optional model ID override.' },
        reasoning_effort: { type: 'string', description: 'Optional effort (low/medium/high/xhigh).' },
        preset: { type: 'string', description: "Optional DSH preset ID when target='dsh'." },
        wait: { type: 'boolean', description: 'Sync wait (default false; async auto-wakes).' },
        timeout_seconds: { type: 'number', description: 'Sync wait cap (s, default 90, max 120).' },
      },
      required: ['target', 'prompt'],
    },
  },
  {
    name: 'dsh_wait_subagent',
    description: 'Optional short wait/check; not needed for wait=false (auto-wakes). Do not poll.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        child_ids: {
          type: 'array',
          items: { type: 'string' },
          description: 'childId list returned by dsh_spawn_subagent.',
        },
        timeout_seconds: { type: 'number', description: 'Max wait seconds (default 90, max 120).' },
      },
      required: ['child_ids'],
    },
  },
  {
    name: 'dsh_send_subagent_message',
    description: 'Send a follow-up to an existing DSH child (async children auto-notify).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        child_id: { type: 'string', description: 'childId from dsh_spawn_subagent.' },
        message: { type: 'string', description: 'Follow-up prompt.' },
      },
      required: ['child_id', 'message'],
    },
  },
  {
    name: 'dsh_list_subagents',
    description: 'List DSH child conversations launched from this session with status and previews.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {},
    },
  },
  {
    name: 'dsh_schedule',
    description:
      'Manage durable DSH native schedules (survive restarts; wake up & inject into DSH when due). Use instead of local timers when a reminder must wake up this DSH conversation. Required per action: create(title, prompt, kind + matching timing field); list(); update/pause/resume/delete/run_now(id).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: {
          type: 'string',
          enum: ['create', 'list', 'update', 'pause', 'resume', 'delete', 'run_now'],
        },
        id: { type: 'string', description: 'Schedule ID (for update/pause/resume/delete/run_now).' },
        title: { type: 'string', description: 'Short title <=120 chars (create/update).' },
        prompt: { type: 'string', description: 'Prompt injected on trigger (create/update).' },
        kind: {
          type: 'string',
          enum: ['after', 'at', 'every', 'daily', 'weekly', 'cron', 'rrule'],
          description: 'Timing kind (create/update).',
        },
        after_seconds: { type: 'number', description: 'Positive integer delay (kind=after).' },
        at: { type: 'string', description: 'RFC3339 offset timestamp e.g. 2026-12-01T09:00:00+08:00 (kind=at).' },
        every_seconds: { type: 'number', description: 'Interval >=60s (kind=every).' },
        time: { type: 'string', description: 'HH:mm or HH:mm:ss (kind=daily/weekly).' },
        time_zone: { type: 'string', description: 'IANA zone, default host local.' },
        weekdays: { type: 'array', items: { type: 'integer' }, description: 'ISO weekdays 1-7 e.g. [1,3,5] (kind=weekly).' },
        cron_expression: { type: 'string', description: '5-field cron (kind=cron).' },
        rrule: { type: 'string', description: 'RFC 5545 RRULE (kind=rrule).' },
        target: {
          type: 'string',
          enum: ['this_session', 'new_once', 'new'],
          description: "Destination (default 'this_session').",
        },
        active_only: { type: 'boolean', description: 'Filter for list.' },
        limit: { type: 'number', description: 'Max items 1-500 for list.' },
      },
      required: ['action'],
    },
  },
  {
    name: 'dsh_job',
    description:
      'Run and manage post-turn background monitor scripts via DSH native jobs (outlives this turn; visible in DSH Jobs UI; auto-wakes/injects into this DSH conversation when finished). Required per action: start(command); list(); output/kill(job_id).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: {
          type: 'string',
          enum: ['start', 'list', 'output', 'kill'],
        },
        command: { type: 'string', description: 'Shell script/command (start).' },
        label: { type: 'string', description: 'Short label in DSH Jobs UI (start).' },
        wakeup_prompt: { type: 'string', description: 'Extra instruction appended on wakeup (start).' },
        notify_on_complete: { type: 'boolean', description: 'Auto-wakeup on finish (default true).' },
        max_runtime_seconds: { type: 'number', description: 'Lifetime cap 10..86400s (default 3600).' },
        shell: { type: 'string', enum: ['auto', 'powershell', 'pwsh', 'cmd', 'bash'] },
        workspace: { type: 'string', description: 'Optional mounted workspace override (start).' },
        host: { type: 'string', description: 'Optional host override (start).' },
        cwd: { type: 'string', description: 'Optional cwd override (start).' },
        job_id: { type: 'string', description: 'Job ID (output/kill).' },
        wait: { type: 'boolean', description: 'Block until finished/timeout (output).' },
        timeout_seconds: { type: 'number', description: 'Max wait 1..115s when wait=true (output).' },
        reason: { type: 'string', description: 'Optional stop reason (kill).' },
      },
      required: ['action'],
    },
  },
];

export function selectMcpTools({ subagents, schedule, jobs }) {
  return MCP_TOOLS.filter(({ name }) => {
    if (name === 'dsh_schedule') return schedule;
    if (name === 'dsh_job') return jobs;
    return subagents;
  });
}

function matchesSchema(value, schema) {
  if (schema.enum && !schema.enum.includes(value)) return false;
  switch (schema.type) {
    case 'object': {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
      const properties = schema.properties || {};
      return (schema.required || []).every((key) => Object.hasOwn(value, key))
        && Object.entries(value).every(([key, item]) => Object.hasOwn(properties, key) && matchesSchema(item, properties[key]));
    }
    case 'array': return Array.isArray(value) && value.every((item) => matchesSchema(item, schema.items));
    case 'integer': return Number.isInteger(value);
    case 'number': return Number.isFinite(value);
    case 'boolean': return typeof value === 'boolean';
    case 'string': return typeof value === 'string';
    default: return false;
  }
}

export function validateMcpToolArgs(tool, args) {
  return matchesSchema(args, tool.inputSchema);
}
