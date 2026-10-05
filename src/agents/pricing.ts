// Prices per million tokens, for budgets and cost reports of providers whose SDK
// does not report cost (OpenAI). Claude agents get their cost from the SDK.
// Check the provider's price page before relying on these numbers.
export const PRICES_PER_MTOK: Record<string, { input: number; output: number }> = {
  // Source: web search (2026-10-05), not confirmed on OpenAI's price page.
  "gpt-6-luna": { input: 0.1, output: 0.5 },
};

export function costUsd(model: string, inputTokens: number, outputTokens: number): number | null {
  const p = PRICES_PER_MTOK[model];
  if (!p) return null;
  return (inputTokens * p.input + outputTokens * p.output) / 1e6;
}
