// Tool schemas. `group` maps to bot.tools toggles; `gate(args)` returns an approval category or null.
const ACTION = { type: 'string', enum: ['none', 'send', 'spend', 'delete', 'publish'], description: 'What this action does in the real world. Use send (sends a message/email/form to someone), spend (pays/purchases/changes budget), delete (removes data), publish (makes something public), otherwise none. Be honest: gated actions require human approval.' };

const TOOLS = [
  // ---- computer / browser ----
  { group: 'browser', name: 'browser_open', description: 'Open a URL (or a search query) in your own computer\'s browser. Returns the page text and numbered interactive elements.', parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] } },
  { group: 'browser', name: 'browser_read', description: 'Read the current page in your browser: text plus numbered interactive elements.', parameters: { type: 'object', properties: {} } },
  { group: 'browser', name: 'browser_click', description: 'Click an element by its index from the last browser_read/browser_open.', parameters: { type: 'object', properties: { index: { type: 'integer' }, action_type: ACTION }, required: ['index'] }, gate: (a) => a.action_type },
  { group: 'browser', name: 'browser_type', description: 'Type text into an input/textarea/select by index. Set submit=true to press Enter afterwards.', parameters: { type: 'object', properties: { index: { type: 'integer' }, text: { type: 'string' }, submit: { type: 'boolean' }, action_type: ACTION }, required: ['index', 'text'] }, gate: (a) => (a.submit ? a.action_type : null) },
  { group: 'browser', name: 'browser_scroll', description: 'Scroll the page.', parameters: { type: 'object', properties: { direction: { type: 'string', enum: ['down', 'up', 'top'] } }, required: ['direction'] } },
  { group: 'browser', name: 'browser_back', description: 'Go back in browser history.', parameters: { type: 'object', properties: {} } },
  { group: 'browser', name: 'request_sign_in', description: 'Ask the user to sign in to a site on your computer (you never handle passwords or 2FA codes). Opens the site and waits until the user confirms they are signed in.', parameters: { type: 'object', properties: { url: { type: 'string' }, reason: { type: 'string' } }, required: ['url'] } },
  { group: 'browser', name: 'run_skill', description: 'Replay a task you were taught by demonstration. Optionally override recorded input values by field label in `inputs`.', parameters: { type: 'object', properties: { name: { type: 'string' }, inputs: { type: 'object', additionalProperties: { type: 'string' } } }, required: ['name'] } },

  // ---- files (bot workspace) ----
  { group: 'files', name: 'list_files', description: 'List files in your workspace folder.', parameters: { type: 'object', properties: { dir: { type: 'string' } } } },
  { group: 'files', name: 'read_file', description: 'Read a text file from your workspace.', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } },
  { group: 'files', name: 'write_file', description: 'Create or overwrite a text file in your workspace (reports, drafts, repro packs...). The user sees it as an attachment.', parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] } },
  { group: 'files', name: 'delete_file', description: 'Delete a file from your workspace.', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] }, gate: () => 'delete' },

  // ---- web / APIs ----
  { group: 'http', name: 'http_request', description: 'Make an HTTP request to an API or webhook. GET is read-only; other methods change things.', parameters: { type: 'object', properties: { url: { type: 'string' }, method: { type: 'string', enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] }, headers: { type: 'object', additionalProperties: { type: 'string' } }, body: { type: 'string' }, action_type: ACTION }, required: ['url'] }, gate: (a) => ((a.method || 'GET').toUpperCase() === 'GET' ? null : (a.method || '').toUpperCase() === 'DELETE' ? 'delete' : a.action_type && a.action_type !== 'none' ? a.action_type : 'send') },

  // ---- team ----
  { group: 'handoff', name: 'mention_bot', description: 'Hand off work to (or ask) another bot on the team. They reply in this channel and can work in parallel.', parameters: { type: 'object', properties: { bot_name: { type: 'string' }, message: { type: 'string' } }, required: ['bot_name', 'message'] } },

  // ---- schedule / initiative ----
  { group: 'schedule', name: 'schedule_job', description: 'Create a recurring job for yourself (runs a prompt on a schedule and posts results in this channel).', parameters: { type: 'object', properties: { name: { type: 'string' }, prompt: { type: 'string' }, every_minutes: { type: 'integer', description: 'Run every N minutes' }, daily_at: { type: 'string', description: 'HH:MM, 24h local time' }, weekdays: { type: 'array', items: { type: 'integer' }, description: '0=Sun..6=Sat; default Mon-Fri' } }, required: ['name', 'prompt'] } },
  { group: 'schedule', name: 'list_jobs', description: 'List your scheduled jobs.', parameters: { type: 'object', properties: {} } },

  // ---- always on: memory & self-improvement ----
  { group: null, name: 'save_memory', description: 'Save a durable fact about the team, its workflows or preferences so you remember it in future conversations.', parameters: { type: 'object', properties: { fact: { type: 'string' } }, required: ['fact'] } },
  { group: null, name: 'suggest_improvement', description: 'Propose a change to your own standing instructions (the user can accept with Update or dismiss with Not now).', parameters: { type: 'object', properties: { suggestion: { type: 'string', description: 'The instruction line to add' }, reason: { type: 'string' } }, required: ['suggestion'] } },
];

function toolsFor(bot) {
  return TOOLS.filter((t) => t.group === null || bot.tools?.[t.group]);
}

module.exports = { TOOLS, toolsFor };
