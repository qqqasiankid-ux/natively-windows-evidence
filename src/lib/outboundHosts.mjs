// Shared reviewed inventory of main-process outbound origins.
// Imported by the static verifier, the runtime audit, and the enforcement guard.

// Single reviewed inventory of main-process outbound origins.
// Used by verify-outbound-hosts (static) and audit-runtime-egress (live).

// Reviewed origins, grouped by why they are contacted.
const ALLOWED = new Map(Object.entries({
  // ── LLM / embedding / rerank / speech providers (BYOK, only when selected)
  'api.openai.com': 'OpenAI',
  'auth.openai.com': 'OpenAI OAuth',
  'chatgpt.com': 'OpenAI sign-in',
  'api.anthropic.com': 'Anthropic',
  'platform.claude.com': 'Anthropic docs link',
  'generativelanguage.googleapis.com': 'Gemini API',
  'cloudcode-pa.googleapis.com': 'Gemini CLI (Code Assist)',
  'daily-cloudcode-pa.googleapis.com': 'Gemini CLI daily endpoint',
  'api.groq.com': 'Groq',
  'console.groq.com': 'Groq console link',
  'api.deepseek.com': 'DeepSeek',
  'openrouter.ai': 'OpenRouter',
  'agentrouter.org': 'AgentRouter gateway',
  'integrate.api.nvidia.com': 'NVIDIA NIM',
  'api.voyageai.com': 'Voyage embeddings',
  'dashboard.voyageai.com': 'Voyage dashboard link',
  'api.jina.ai': 'Jina embeddings',
  'jina.ai': 'Jina link',
  'api.elevenlabs.io': 'ElevenLabs speech',
  'soniox.com': 'Soniox speech',
  'fluxionai.world': 'Fluxion/Sidrune provider',
  'huggingface.co': 'model downloads',
  'raw.githubusercontent.com': 'extension payloads',

  // ── Google services (calendar / speech / mail / OAuth)
  'accounts.google.com': 'Google OAuth',
  'oauth2.googleapis.com': 'Google token endpoint',
  'www.googleapis.com': 'Google APIs',
  'gmail.googleapis.com': 'Gmail API',
  'mail.google.com': 'Gmail link',
  'www.google.com': 'Google link',
  'cloud.google.com': 'Google Cloud docs link',
  'gravatar.com': 'avatar',
  'aka.ms': 'Microsoft docs link',

  // ── Microsoft
  'login.microsoftonline.com': 'Microsoft OAuth',
  'graph.microsoft.com': 'Microsoft Graph',

  // ── user-configured integrations (the key/URL is the user's)
  'api.notion.com': 'Notion',
  'api.hubapi.com': 'HubSpot',
  'api.pipedrive.com': 'Pipedrive',
  'api.affinity.co': 'Affinity',
  'api.attio.com': 'Attio',
  'api.github.com': 'GitHub',
  'company.clearbit.com': 'Clearbit company lookup',
  'person.clearbit.com': 'Clearbit person lookup',
  'hooks.slack.com': 'Slack webhook',
  'hooks.zapier.com': 'Zapier webhook',

  // ── own distribution / updates / docs
  'github.com': 'releases, source, docs',
  'electronjs.org': 'Electron docs link',
  'natively.software': 'product site + update feed',
  'api.natively.software': 'managed API (only when a Natively key is configured) + opt-in telemetry',
  'us-relay.natively.software': 'managed STT relay',
  'asia-relay.natively.software': 'managed STT relay',
  'divine-sun-927d.natively.workers.dev': 'managed edge endpoint',

  // ── code execution sandbox used by verified-answer tests
  'emkc.org': 'Piston code execution',
  'cp.cloudflare.com': 'connectivity probe (Cloudflare trace)',
}));

// Placeholders in comments/docs that are not real origins.
const IGNORE = new Set([
  '', '...', 'host', 'gw', 'api.', 'my-host.tld', 'proxy.vendor.com', 'gw.example.com',
  'acme.pipedrive.com', 'acme.my.salesforce.com', 'yourorg.my.salesforce.com',
  '2130706433', '127.0.0.1', 'localhost', 'api', 'example.test', 'www.w3.org',
]);


export const OUTBOUND_HOSTS = ALLOWED;
export const IGNORED_HOSTS = IGNORE;

/** True when a runtime host is either reviewed or a documented placeholder. */
export function isReviewedHost(host) {
  const h = String(host || '').toLowerCase().replace(/\.$/, '');
  return OUTBOUND_HOSTS.has(h) || IGNORED_HOSTS.has(h);
}
