// Caller-provided output budgets cannot exceed the shared strict ceiling.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.resolve(__dirname, '../../LLMHelper.ts'), 'utf8');

test('AgentRouter output params clamp maxTokens to MAX_OUTPUT_TOKENS', () => {
  const openai = source.slice(source.indexOf('private agentRouterOpenAIParams'), source.indexOf('/**\n   * Anthropic Messages parameters'));
  const anthropic = source.slice(source.indexOf('private agentRouterAnthropicParams'), source.indexOf('/**\n   * The system prompt an AgentRouter turn'));
  const responses = source.slice(source.indexOf('private agentRouterResponsesParams'), source.indexOf('/**\n   * AgentRouter GPT over the OpenAI Responses API'));

  assert.match(openai, /max_tokens:\s*Math\.min\(opts\?\.maxTokens \?\? this\.getDeepseekMaxOutput\(model\), MAX_OUTPUT_TOKENS\)/);
  assert.match(openai, /max_completion_tokens:\s*opts\?\.maxTokens \? Math\.min\(Math\.max\(opts\.maxTokens, 512\), MAX_OUTPUT_TOKENS\)/);
  assert.match(openai, /max_tokens:\s*Math\.min\(opts\.maxTokens, MAX_OUTPUT_TOKENS\)/);
  assert.match(anthropic, /max_tokens:\s*Math\.min\(opts\?\.maxTokens \?\? \(deepseek \? this\.getDeepseekMaxOutput\(model\) : this\.getClaudeMaxOutput\(model\)\), MAX_OUTPUT_TOKENS\)/);
  assert.match(responses, /max_output_tokens:\s*opts\?\.maxTokens \? Math\.min\(Math\.max\(opts\.maxTokens, 512\), MAX_OUTPUT_TOKENS\)/);
});
