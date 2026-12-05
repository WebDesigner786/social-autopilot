import { describe, expect, it, vi } from 'vitest';
import { loadPinnedApprovedScript } from '../src/approved-script.js';
import { loadCachedBrief } from '../src/brief.js';
import {
  buildUrduScriptPurityFeedback,
  generateNarrationScript,
  validateNarrationScript,
  type NarrationScript,
  type NarrationScriptInput,
} from '../src/script.js';

/**
 * Real offending tokens Gemini produced in live runs:
 *  - run 47521682428: Bengali letters spliced into Urdu loanwords ("ڈیپلائমেন্ট", "آٹোপাইলٹ")
 *  - run 47510282762: Latin glued to an Urdu word ("ورworkflows")
 */
const BENGALI_DEPLOYMENT = 'ڈیپلائমেন্ট';
const BENGALI_AUTOPILOT = 'آٹোপাইলٹ';
const GLUED_WORKFLOWS = 'ورworkflows';

async function liveTestInput(): Promise<NarrationScriptInput> {
  const cached = await loadCachedBrief('autopilot-live-test', 'briefs');
  if (!cached) throw new Error('briefs/autopilot-live-test.json missing');
  return {
    repoName: 'autopilot-live-test',
    fullName: 'WebDesigner786/autopilot-live-test',
    homepageUrl: cached.homepageUrl ?? null,
    brief: cached.brief,
    language: 'ur',
  };
}

async function approvedUr(): Promise<NarrationScript> {
  const pinned = await loadPinnedApprovedScript('autopilot-live-test', 'ur');
  if (!pinned) throw new Error('pinned autopilot-live-test ur script missing');
  return pinned.file.script as NarrationScript;
}

/** Replaces a word in every Urdu-script field (beats, spokenScript, shot spokenText). */
function injectUrdu(script: NarrationScript, from: string, to: string): NarrationScript {
  const r = (t: string) => t.split(from).join(to);
  return {
    ...script,
    hook: r(script.hook),
    problem: r(script.problem),
    whatItDoes: r(script.whatItDoes),
    proofDetail: r(script.proofDetail),
    callToAction: r(script.callToAction),
    spokenScript: r(script.spokenScript),
    shots: script.shots.map((s) => ({ ...s, spokenText: r(s.spokenText) })),
  };
}

function bengaliScript(base: NarrationScript): NarrationScript {
  return injectUrdu(injectUrdu(base, 'ڈیپلائمنٹ', BENGALI_DEPLOYMENT), 'آٹومیٹڈ', BENGALI_AUTOPILOT);
}

function gluedScript(base: NarrationScript): NarrationScript {
  return injectUrdu(base, ' اور ', ` ${GLUED_WORKFLOWS} `);
}

const geminiOk = (payload: unknown) =>
  new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }] }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });

function sentFeedback(fetchFn: ReturnType<typeof vi.fn<typeof fetch>>, call: number): string {
  const body = JSON.parse(String(fetchFn.mock.calls[call]?.[1]?.body)) as {
    contents: Array<{ role: string; parts: Array<{ text: string }> }>;
  };
  return body.contents.at(-1)?.parts[0]?.text ?? '';
}

describe('Urdu script-purity retry feedback', () => {
  it('the guard rejects the real offending strings and accepts the approved script', async () => {
    const input = await liveTestInput();
    const base = await approvedUr();
    expect(validateNarrationScript(base, input).success).toBe(true);
    expect(buildUrduScriptPurityFeedback(base, 'ur')).toBeNull();
    expect(buildUrduScriptPurityFeedback(base, 'en')).toBeNull();

    const bengali = validateNarrationScript(bengaliScript(base), input);
    expect(bengali.success).toBe(false);
    const glued = validateNarrationScript(gluedScript(base), input);
    expect(glued.success).toBe(false);
    if (!glued.success) expect(glued.errors.join('\n')).toContain(GLUED_WORKFLOWS);
  });

  it('names the exact Bengali tokens, characters, code points, block ranges and fields', async () => {
    const feedback = buildUrduScriptPurityFeedback(bengaliScript(await approvedUr()), 'ur');
    expect(feedback).not.toBeNull();
    const fb = feedback!;
    expect(fb).toContain(`"${BENGALI_DEPLOYMENT}" (in hook, problem, spokenScript, shots[0].spokenText`);
    expect(fb).toContain(`"${BENGALI_AUTOPILOT}"`);
    for (const cp of ['U+09AE', 'U+09C7', 'U+09A8', 'U+09CD', 'U+099F', 'U+09CB', 'U+09AA', 'U+09BE', 'U+0987', 'U+09B2']) {
      expect(fb).toContain(cp);
    }
    expect(fb).toContain('Bengali (U+0980–U+09FF)');
    expect(fb).toMatch(/Rewrite each word above COMPLETELY in plain Urdu letters \(Arabic script, U\+0600–U\+06FF only\)/);
    expect(fb).toMatch(/Persian\/Arabic/);
    // Each token is listed once even though it appears in several fields.
    expect(fb.split(`- "${BENGALI_DEPLOYMENT}"`).length).toBe(2);
  });

  it('names Latin glued to Urdu (run 47510282762) and Devanagari with its range', () => {
    const fb = buildUrduScriptPurityFeedback(
      { hook: 'یہ ڈیپلائमेंट ہے', spokenScript: `ٹیسٹ ${GLUED_WORKFLOWS} کے لیے`, shots: [] },
      'ur',
    )!;
    expect(fb).toContain(`"${GLUED_WORKFLOWS}" (in spokenScript)`);
    expect(fb).toContain('Devanagari (U+0900–U+097F)');
    expect(fb).toContain('"ڈیپلائमेंट" (in hook)');
  });

  it('retries with targeted feedback, alternates primary/fallback models, logs every rejection and validates', async () => {
    const input = await liveTestInput();
    const base = await approvedUr();
    const urls: string[] = [];
    const fetchFn = vi.fn<typeof fetch>(async (url) => {
      urls.push(String(url));
      if (urls.length === 1) return geminiOk(bengaliScript(base));
      if (urls.length === 2) return geminiOk(gluedScript(base));
      return geminiOk(base);
    });
    const logs: string[] = [];
    const res = await generateNarrationScript(input, {
      apiKey: 'secret-ur-retry-key',
      model: 'gemini-3.5-flash-lite',
      fallbackModel: 'gemini-3.6-flash',
      voiceGuide: 'First person, factual.',
      fetchFn,
      logger: (m) => logs.push(m),
    });

    expect(res.scriptSource).toBe('gemini');
    expect(res.attempts).toBe(3);
    expect(urls.map((u) => u.match(/models\/([^:]+):/)?.[1])).toEqual([
      'gemini-3.5-flash-lite',
      'gemini-3.6-flash',
      'gemini-3.5-flash-lite',
    ]);

    const fb1 = sentFeedback(fetchFn, 1);
    expect(fb1).toContain('SCRIPT PURITY ERRORS');
    expect(fb1).toContain(`"${BENGALI_DEPLOYMENT}"`);
    expect(fb1).toContain(`"${BENGALI_AUTOPILOT}"`);
    expect(fb1).toContain('Bengali (U+0980–U+09FF)');
    const fb2 = sentFeedback(fetchFn, 2);
    expect(fb2).toContain(`"${GLUED_WORKFLOWS}"`);
    expect(fb2).not.toContain(BENGALI_DEPLOYMENT);

    expect(res.rejections).toHaveLength(2);
    expect(res.rejections?.[0]).toMatchObject({ attempt: 1, model: 'gemini-3.5-flash-lite' });
    expect(res.rejections?.[0]?.reason).toContain('U+09AE Bengali');
    expect(res.rejections?.[1]).toMatchObject({ attempt: 2, model: 'gemini-3.6-flash' });
    expect(res.rejections?.[1]?.reason).toContain(GLUED_WORKFLOWS);
    expect(logs.filter((l) => l.includes(' rejected: '))).toHaveLength(2);
    expect(logs.some((l) => l.includes('attempt 1/5 guard feedback'))).toBe(true);
    expect(logs.join('\n')).not.toContain('secret-ur-retry-key');
  });

  it('keeps the template fallback as the last resort after 5 rejected attempts', async () => {
    const input = await liveTestInput();
    const bad = bengaliScript(await approvedUr());
    const fetchFn = vi.fn<typeof fetch>(async () => geminiOk(bad));
    const logs: string[] = [];
    const res = await generateNarrationScript(input, {
      apiKey: 'k',
      model: 'gemini-3.5-flash-lite',
      fallbackModel: 'gemini-3.6-flash',
      voiceGuide: 'x',
      fetchFn,
      logger: (m) => logs.push(m),
    });
    expect(res.scriptSource).toBe('template');
    expect(res.attempts).toBe(5);
    expect(fetchFn).toHaveBeenCalledTimes(5);
    expect(res.rejections?.map((r) => r.model)).toEqual([
      'gemini-3.5-flash-lite',
      'gemini-3.6-flash',
      'gemini-3.5-flash-lite',
      'gemini-3.6-flash',
      'gemini-3.5-flash-lite',
    ]);
    expect(res.fallbackReason).toContain('U+09AE Bengali');
    expect(logs.some((l) => l.includes('attempt 5/5') && l.includes('falling back to template'))).toBe(true);
  });

  it('respects the Gemini script call cap (MAX_GEMINI_SCRIPT_CALLS) and falls back to template', async () => {
    const input = await liveTestInput();
    const bad = bengaliScript(await approvedUr());
    const fetchFn = vi.fn<typeof fetch>(async () => geminiOk(bad));
    const res = await generateNarrationScript(input, {
      apiKey: 'k',
      model: 'gemini-3.5-flash-lite',
      fallbackModel: 'gemini-3.6-flash',
      voiceGuide: 'x',
      fetchFn,
      maxGeminiCalls: 2,
      logger: () => {},
    });
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(res.scriptSource).toBe('template');
    expect(res.attempts).toBe(2);
    expect(res.fallbackReason).toMatch(/call cap reached \(2\/2 HTTP calls/);
  });

  it('the call cap also bounds transient HTTP retries inside an attempt', async () => {
    const input = await liveTestInput();
    const fetchFn = vi.fn<typeof fetch>(async () => new Response('{}', { status: 503 }));
    const res = await generateNarrationScript(input, {
      apiKey: 'k',
      model: 'gemini-3.5-flash-lite',
      fallbackModel: 'gemini-3.6-flash',
      voiceGuide: 'x',
      fetchFn,
      maxGeminiCalls: 3,
      retryOptions: { sleepFn: async () => {}, baseDelayMs: 0 },
      logger: () => {},
    });
    expect(fetchFn.mock.calls.length).toBeLessThanOrEqual(3);
    expect(res.scriptSource).toBe('template');
  });
});

describe('pinned approved test scripts for autopilot-live-test', () => {
  it.each(['ur', 'en'] as const)('%s is marked as an approved test script from run 47510282762 and validates', async (lang) => {
    const pinned = await loadPinnedApprovedScript('autopilot-live-test', lang);
    expect(pinned).not.toBeNull();
    const file = pinned!.file as NonNullable<typeof pinned>["file"] & { approval?: string; sourceRun?: number; note?: string };
    expect(file.approval).toBe('test');
    expect(file.sourceRun).toBe(47510282762);
    expect(file.note).toMatch(/^APPROVED TEST SCRIPT/);
    const input = { ...(await liveTestInput()), language: lang };
    expect(validateNarrationScript(file.script, input).success).toBe(true);
  });
});
