/**
 * Tests never reach the real portfolio: the decision-19 case-study check (HTTP 200 just before
 * posting) gets a stub 200 for https://www.m-abdullah.me/projects/* unless a test injects its own
 * checker or fetch. Every other request goes to the original fetch as before.
 */
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (url.startsWith('https://www.m-abdullah.me/projects/')) {
    return new Response('<!doctype html><title>stub case study</title>', { status: 200, headers: { 'content-type': 'text/html' } });
  }
  return realFetch(input, init);
}) as typeof fetch;
