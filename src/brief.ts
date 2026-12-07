import { createHash } from 'node:crypto';
import { linkOverridesSchema } from './link-strategy.js';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { sanitizeRepoSlug } from './card.js';
import { truncateReadme } from './copy.js';
import { DEFAULT_GEMINI_MODEL, getGeminiFallbackModel } from './env.js';
import { callGeminiWithRetry, type GeminiRetryOptions } from './gemini.js';
import {
  fetchRepoByName,
  fetchRepoFileText,
  fetchRepoLanguages,
  fetchRepoReadme,
  fetchRepoRecentCommitTitles,
  fetchRepoTreePaths,
  resolveLiveUrl,
  type FetchLike,
  type GitHubRequestOptions,
} from './github.js';
import { redactErrorMessage, redactText } from './redact.js';
import { loadVoiceGuide } from './voice.js';

export const DEFAULT_BRIEFS_DIR = 'briefs';
export const MAX_BRIEF_README_CHARS = 8000;
const LIVE_SITE_TIMEOUT_MS = 8_000;
const LIVE_SITE_MAX_BYTES = 65_536;

export const CONTENT_ANGLE_TYPES = [
  'launch',
  'behind-the-scenes',
  'tech-deep-dive',
  'lesson-learned',
  'demo',
] as const;

export type ContentAngleType = (typeof CONTENT_ANGLE_TYPES)[number];

export interface LiveSiteMetadata {
  url: string;
  title: string | null;
  metaDescription: string | null;
  headings?: string[];
}

export interface RepoTreeSummary {
  totalFiles: number;
  topLevelEntries: string[];
  samplePaths: string[];
}

export interface ProjectBriefInput {
  repoName: string;
  fullName: string;
  repoUrl: string;
  description: string | null;
  packageDescription?: string | null;
  homepageUrl: string | null;
  language: string | null;
  languages: Record<string, number>;
  topics: string[];
  readme: string;
  detectedStack: string[];
  treeSummary: RepoTreeSummary;
  recentCommitTitles: string[];
  liveSiteMeta: LiveSiteMetadata | null;
  createdAt?: string;
  pushedAt?: string | null;
  stargazersCount?: number;
  forksCount?: number;
}

export const contentAngleSchema = z.object({
  type: z.enum(CONTENT_ANGLE_TYPES),
  hook: z.string().trim().min(8, 'contentAngles.hook is too short').max(220),
  angle: z.string().trim().min(15, 'contentAngles.angle is too short').max(500),
});

export function countSentences(text: string): number {
  const normalized = text
    .trim()
    // Mask common dotted technical names and URLs so they aren't miscounted as sentence breaks
    .replace(/https?:\/\/\S+/gi, 'URL')
    .replace(/\b(?:Node|Next|React|Vue|Nuxt|Express|Nest|Svelte|Three|D3|Socket)\.js\b/gi, 'FrameworkJS')
    .replace(/\b[a-z0-9_-]+\.(?:json|ts|tsx|js|jsx|py|md|yml|yaml|toml|txt|jpg|png|me|app|dev|io|com|org)\b/gi, 'FILE');

  if (!normalized) return 0;
  const segments = normalized
    .split(/[.!?]+(?:\s+|$)/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 6);
  return segments.length;
}

export interface BriefContentViolation {
  field: string;
  rule:
    | 'file-name'
    | 'dotfile'
    | 'repo-layout'
    | 'manifest'
    | 'commit-or-quote'
    | 'raw-url'
    | 'trailing-ellipsis'
    | 'language-percentage';
  message: string;
}

const ALLOWED_DOTTED_TERMS_RE =
  /\b(?:Node|Next|React|Vue|Nuxt|Express|Nest|Svelte|Three|D3|Socket|Chart|Alpine|Solid|Hono|Bun|Deno|ASP)\.(?:js|io|NET)\b|(?:\B|^)\.NET\b/gi;

const FILE_EXTENSION_RE =
  /\b[a-z0-9_/-]+\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|mdx|yml|yaml|toml|py|sql|css|scss|sass|less|html|htm|xml|svg|png|jpg|jpeg|webp|gif|env|lock|txt|sh|bash|ps1|bat|cmd|go|rs|java|kt|swift|rb|php|c|cpp|h|hpp|cs|prisma|graphql|gql|csv|ini|cfg|conf|log|map|wasm|example|sample|local|prod|dev)\b/i;

const REPO_SPECIAL_FILENAME_RE =
  /\b(?:Dockerfile|Makefile|Procfile|Jenkinsfile|Vagrantfile|README|CHANGELOG|LICENSE)\b/;

const REPO_DIR_PATH_RE =
  /(?:^|[\s(,`'"])(?:src|tests?|__tests__|app|pages|components|lib|utils|config|scripts|public|assets|docs|prisma|supabase|migrations|workflows)\/[\w./-]*/i;

const DOTFILE_RE =
  /(?:^|[\s(,`'"])(\.[a-z][a-z0-9._-]*\/?)(?=$|[\s),.;:`'"])/i;

const REPO_LAYOUT_RE =
  /\b(?:repository\s+layout|repo(?:sitory)?\s+(?:structure|organization|tree)|tracked\s+files?\s+in\s+the\s+repo(?:sitory)?|codebase\s+spans\s+\d+\s+files?|structured\s+codebase)\b/i;

const MANIFEST_RE = /\bmanifests?\b/i;

const COMMIT_REF_RE =
  /\b(?:recent\s+)?commits?\b|\bcommit\s+(?:messages?|titles?|history|logs?)\b/i;

const CONVENTIONAL_COMMIT_RE =
  /(?:^|[\s"'`])(?:feat|fix|chore|checkpoint|refactor|docs|test|ci|build|style|perf)(?:\([^)]+\))?:\s/i;

const QUOTED_SNIPPET_RE = /"[^"]+"|[\u201C\u201D]/;

const RAW_URL_RE =
  /https?:\/\/\S+|\bwww\.[a-z0-9-]+\.[a-z]{2,}|\bgithub\.com\/\S+|\b[a-z0-9-]+\.(?:vercel\.app|netlify\.app|github\.io|pages\.dev|herokuapp\.com|railway\.app|render\.com|fly\.dev)\b/i;

const TRAILING_ELLIPSIS_RE = /(?:\.{3}|…)\s*$/;

const LANGUAGE_PERCENTAGE_RE =
  /\b(?:TypeScript|JavaScript|Python|PLpgSQL|CSS|HTML|Go|Rust|Java|SQL|Shell|Dockerfile)\s*\(\d{1,3}%\)|\b\d{1,3}%\s+(?:TypeScript|JavaScript|Python|PLpgSQL|CSS|HTML|Go|Rust|Java|SQL|Shell)\b|\blanguage\s+(?:breakdown|metadata|percentages?)\b/i;

function maskAllowedDottedTerms(text: string): string {
  return text.replace(ALLOWED_DOTTED_TERMS_RE, 'FrameworkTerm');
}

export function validateProductBriefText(text: string, field: string): BriefContentViolation[] {
  const violations: BriefContentViolation[] = [];
  const trimmed = text.trim();
  if (!trimmed) return violations;

  const rawUrlMatch = trimmed.match(RAW_URL_RE);
  if (rawUrlMatch) {
    violations.push({
      field,
      rule: 'raw-url',
      message: `must not contain raw URLs ("${rawUrlMatch[0]}")`,
    });
  }

  // Mask raw URLs and allowed framework names before checking file names/dotfiles so URLs don't double-trigger
  const withoutUrls = maskAllowedDottedTerms(trimmed.replace(RAW_URL_RE, 'URL'));

  const dotfileMatch = withoutUrls.match(DOTFILE_RE);
  if (dotfileMatch?.[1]) {
    violations.push({
      field,
      rule: 'dotfile',
      message: `must not mention dotfiles ("${dotfileMatch[1]}")`,
    });
  }

  const fileExtMatch = withoutUrls.match(FILE_EXTENSION_RE);
  const specialFileMatch = withoutUrls.match(REPO_SPECIAL_FILENAME_RE);
  const dirPathMatch = withoutUrls.match(REPO_DIR_PATH_RE);
  if (fileExtMatch || specialFileMatch || dirPathMatch) {
    const matched = (fileExtMatch?.[0] ?? specialFileMatch?.[0] ?? dirPathMatch?.[0] ?? '').trim();
    violations.push({
      field,
      rule: 'file-name',
      message: `must not mention file names, extensions, or repo paths ("${matched}")`,
    });
  }

  const repoLayoutMatch = trimmed.match(REPO_LAYOUT_RE);
  if (repoLayoutMatch) {
    violations.push({
      field,
      rule: 'repo-layout',
      message: `must not mention repository layout or structure ("${repoLayoutMatch[0]}")`,
    });
  }

  const manifestMatch = trimmed.match(MANIFEST_RE);
  if (manifestMatch) {
    violations.push({
      field,
      rule: 'manifest',
      message: `must not mention repository manifests ("${manifestMatch[0]}")`,
    });
  }

  const commitMatch = trimmed.match(COMMIT_REF_RE) ?? trimmed.match(CONVENTIONAL_COMMIT_RE);
  const quoteMatch = trimmed.match(QUOTED_SNIPPET_RE);
  if (commitMatch || quoteMatch) {
    const matched = (commitMatch?.[0] ?? quoteMatch?.[0] ?? '').trim();
    violations.push({
      field,
      rule: 'commit-or-quote',
      message: `must not mention commit messages or quoted snippets ("${matched.slice(0, 60)}")`,
    });
  }

  if (TRAILING_ELLIPSIS_RE.test(trimmed)) {
    violations.push({
      field,
      rule: 'trailing-ellipsis',
      message: 'must not end with an ellipsis ("..." or "…")',
    });
  }

  const langPctMatch = trimmed.match(LANGUAGE_PERCENTAGE_RE);
  if (langPctMatch) {
    violations.push({
      field,
      rule: 'language-percentage',
      message: `must not mention language percentages or metadata ("${langPctMatch[0]}")`,
    });
  }

  return violations;
}

export function validateBriefProductQuality(brief: {
  oneLiner: string;
  problem: string;
  solution: string;
  features: string[];
  targetAudience: string;
  buildStory: string;
}): BriefContentViolation[] {
  const violations: BriefContentViolation[] = [
    ...validateProductBriefText(brief.oneLiner, 'oneLiner'),
    ...validateProductBriefText(brief.problem, 'problem'),
    ...validateProductBriefText(brief.solution, 'solution'),
    ...validateProductBriefText(brief.targetAudience, 'targetAudience'),
    ...validateProductBriefText(brief.buildStory, 'buildStory'),
  ];

  brief.features.forEach((feature, index) => {
    violations.push(...validateProductBriefText(feature, `features.${index}`));
  });

  return violations;
}

export const projectBriefSchema = z
  .object({
    oneLiner: z.string().trim().min(15, 'oneLiner is too short').max(220, 'oneLiner is too long'),
    problem: z.string().trim().min(20, 'problem is too short').max(500, 'problem is too long'),
    solution: z.string().trim().min(20, 'solution is too short').max(600, 'solution is too long'),
    features: z
      .array(z.string().trim().min(6).max(220))
      .min(3, 'features must contain 3 to 5 items')
      .max(5, 'features must contain 3 to 5 items'),
    techStack: z
      .array(z.string().trim().min(1).max(48))
      .min(1, 'techStack must contain at least 1 item')
      .max(12, 'techStack must contain at most 12 items'),
    targetAudience: z
      .string()
      .trim()
      .min(10, 'targetAudience is too short')
      .max(260, 'targetAudience is too long'),
    buildStory: z
      .string()
      .trim()
      .min(40, 'buildStory is too short')
      .max(700, 'buildStory is too long')
      .refine((val) => {
        const count = countSentences(val);
        return count >= 2 && count <= 3;
      }, 'buildStory must be 2-3 sentences'),
    keyNumbers: z
      .array(
        z
          .string()
          .trim()
          .min(3)
          .max(140)
          .refine((val) => /\d/.test(val), 'each keyNumbers item must contain an explicit number from repo data'),
      )
      .max(8, 'keyNumbers must contain at most 8 items'),
    contentAngles: z
      .array(contentAngleSchema)
      .min(5, 'contentAngles must include all 5 required angle types')
      .max(5, 'contentAngles must include exactly the 5 required angle types')
      .refine((angles) => {
        const seen = new Set(angles.map((a) => a.type));
        return CONTENT_ANGLE_TYPES.every((required) => seen.has(required));
      }, `contentAngles must include one entry each for: ${CONTENT_ANGLE_TYPES.join(', ')}`),
    confidenceNote: z
      .string()
      .trim()
      .min(15, 'confidenceNote must state what is verified vs uncertain')
      .max(500, 'confidenceNote is too long'),
  })
  .superRefine((data, ctx) => {
    const violations = validateBriefProductQuality(data);
    for (const v of violations) {
      const pathSegments = v.field.split('.').map((seg) => (/^\d+$/.test(seg) ? Number(seg) : seg));
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: pathSegments,
        message: v.message,
      });
    }
  });

export type ProjectBrief = z.infer<typeof projectBriefSchema>;

export const cachedProjectBriefSchema = z.object({
  version: z.literal(1),
  repoName: z.string().min(1),
  fullName: z.string().min(1),
  homepageUrl: z.string().nullable().optional(),
  generatedAt: z.string().min(1),
  source: z.enum(['gemini', 'fallback']),
  model: z.string().min(1),
  fallbackReason: z.string().optional(),
  brief: projectBriefSchema,
  // Decision 19: hand-set link overrides (never written by Gemini; kept when the brief is regenerated).
  // Outside `brief` so they never change the brief hash that pins approved scripts.
  ...linkOverridesSchema.shape,
});

export type CachedProjectBrief = z.infer<typeof cachedProjectBriefSchema>;

export const GEMINI_BRIEF_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    oneLiner: { type: 'STRING' },
    problem: { type: 'STRING' },
    solution: { type: 'STRING' },
    features: { type: 'ARRAY', items: { type: 'STRING' } },
    techStack: { type: 'ARRAY', items: { type: 'STRING' } },
    targetAudience: { type: 'STRING' },
    buildStory: { type: 'STRING' },
    keyNumbers: { type: 'ARRAY', items: { type: 'STRING' } },
    contentAngles: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          type: {
            type: 'STRING',
            enum: [...CONTENT_ANGLE_TYPES],
          },
          hook: { type: 'STRING' },
          angle: { type: 'STRING' },
        },
        required: ['type', 'hook', 'angle'],
      },
    },
    confidenceNote: { type: 'STRING' },
  },
  required: [
    'oneLiner',
    'problem',
    'solution',
    'features',
    'techStack',
    'targetAudience',
    'buildStory',
    'keyNumbers',
    'contentAngles',
    'confidenceNote',
  ],
} as const;

const KNOWN_JS_PACKAGES: Record<string, string> = {
  react: 'React',
  'react-dom': 'React',
  next: 'Next.js',
  vite: 'Vite',
  tailwindcss: 'Tailwind CSS',
  typescript: 'TypeScript',
  express: 'Express',
  fastify: 'Fastify',
  hono: 'Hono',
  prisma: 'Prisma',
  '@prisma/client': 'Prisma',
  'drizzle-orm': 'Drizzle ORM',
  mongoose: 'MongoDB / Mongoose',
  pg: 'PostgreSQL',
  '@supabase/supabase-js': 'Supabase',
  firebase: 'Firebase',
  zod: 'Zod',
  vitest: 'Vitest',
  jest: 'Jest',
  playwright: 'Playwright',
  satori: 'Satori',
  '@resvg/resvg-js': 'Resvg',
  sharp: 'Sharp',
  'framer-motion': 'Framer Motion',
  'lucide-react': 'Lucide Icons',
  '@google/genai': 'Gemini API',
  openai: 'OpenAI API',
  'socket.io': 'Socket.io',
  graphql: 'GraphQL',
  trpc: 'tRPC',
  '@trpc/server': 'tRPC',
  astro: 'Astro',
  vue: 'Vue',
  svelte: 'Svelte',
  '@angular/core': 'Angular',
  redux: 'Redux',
  zustand: 'Zustand',
  '@tanstack/react-query': 'TanStack Query',
};

const KNOWN_PY_PACKAGES: Record<string, string> = {
  fastapi: 'FastAPI',
  django: 'Django',
  flask: 'Flask',
  streamlit: 'Streamlit',
  pytorch: 'PyTorch',
  torch: 'PyTorch',
  tensorflow: 'TensorFlow',
  'scikit-learn': 'scikit-learn',
  pandas: 'pandas',
  numpy: 'NumPy',
  pydantic: 'Pydantic',
  sqlalchemy: 'SQLAlchemy',
  celery: 'Celery',
  pytest: 'pytest',
  langchain: 'LangChain',
  'google-genai': 'Gemini API',
  openai: 'OpenAI API',
  uvicorn: 'Uvicorn',
  beautifulsoup4: 'BeautifulSoup',
  playwright: 'Playwright',
  selenium: 'Selenium',
};

export function parsePackageJsonStack(rawJson: string): string[] {
  try {
    const parsed = JSON.parse(rawJson) as {
      dependencies?: Record<string, unknown>;
      devDependencies?: Record<string, unknown>;
    };
    const allDeps = [
      ...Object.keys(parsed.dependencies ?? {}),
      ...Object.keys(parsed.devDependencies ?? {}),
    ];

    const detected: string[] = [];
    const seen = new Set<string>();

    for (const dep of allDeps) {
      const mapped = KNOWN_JS_PACKAGES[dep.toLowerCase()];
      if (mapped && !seen.has(mapped.toLowerCase())) {
        seen.add(mapped.toLowerCase());
        detected.push(mapped);
      }
    }

    // If none matched known presets, include first few direct dependencies cleanly
    if (detected.length === 0) {
      for (const dep of Object.keys(parsed.dependencies ?? {}).slice(0, 6)) {
        if (!seen.has(dep.toLowerCase())) {
          seen.add(dep.toLowerCase());
          detected.push(dep);
        }
      }
    }

    return detected.slice(0, 10);
  } catch {
    return [];
  }
}

export function parsePackageJsonDescription(rawJson: string): string | null {
  try {
    const parsed = JSON.parse(rawJson) as { description?: unknown };
    if (typeof parsed.description !== 'string') return null;
    const trimmed = parsed.description.replace(/\s+/g, ' ').trim();
    return trimmed.length > 0 ? trimmed.slice(0, 320) : null;
  } catch {
    return null;
  }
}

export function parsePyprojectTomlDescription(rawToml: string): string | null {
  const match = rawToml.match(/^\s*description\s*=\s*["']([^"'\r\n]+)["']/im);
  const trimmed = match?.[1]?.replace(/\s+/g, ' ').trim();
  return trimmed && trimmed.length > 0 ? trimmed.slice(0, 320) : null;
}

export function parseRequirementsTxtStack(rawText: string): string[] {
  const detected: string[] = [];
  const seen = new Set<string>();

  for (const rawLine of rawText.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line || line.startsWith('-')) continue;
    const match = line.match(/^([A-Za-z0-9_.-]+)/);
    const pkg = match?.[1]?.toLowerCase();
    if (!pkg) continue;
    const label = KNOWN_PY_PACKAGES[pkg] ?? pkg;
    if (!seen.has(label.toLowerCase())) {
      seen.add(label.toLowerCase());
      detected.push(label);
    }
    if (detected.length >= 10) break;
  }

  return detected;
}

export function parsePyprojectTomlStack(rawToml: string): string[] {
  const detected: string[] = [];
  const seen = new Set<string>();

  // Extract quoted dependency specs in [project] dependencies = [...]
  const depBlock = rawToml.match(/dependencies\s*=\s*\[([\s\S]*?)\]/i)?.[1] ?? '';
  for (const match of depBlock.matchAll(/["']([A-Za-z0-9_.-]+)/g)) {
    const pkg = match[1]?.toLowerCase();
    if (!pkg) continue;
    const label = KNOWN_PY_PACKAGES[pkg] ?? pkg;
    if (!seen.has(label.toLowerCase())) {
      seen.add(label.toLowerCase());
      detected.push(label);
    }
    if (detected.length >= 10) break;
  }

  return detected;
}

const IGNORED_TREE_RE = /(?:^|\/)(?:node_modules|dist|build|coverage|\.git|\.next|\.venv|__pycache__|vendor)\//i;

export function summarizeRepoTree(paths: readonly string[], maxSamples = 40): RepoTreeSummary {
  const filtered = paths
    .map((p) => p.replace(/\\/g, '/').replace(/^\/+/, ''))
    .filter((p) => p.length > 0 && !IGNORED_TREE_RE.test(p));

  const topLevelSet = new Set<string>();
  for (const filePath of filtered) {
    const first = filePath.split('/')[0];
    if (first) {
      topLevelSet.add(filePath.includes('/') ? `${first}/` : first);
    }
  }

  return {
    totalFiles: filtered.length,
    topLevelEntries: [...topLevelSet].sort().slice(0, 25),
    samplePaths: filtered.slice(0, maxSamples),
  };
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractHtmlTitleAndDescription(html: string): {
  title: string | null;
  metaDescription: string | null;
} {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch?.[1] ? decodeHtmlEntities(titleMatch[1]).slice(0, 160) || null : null;

  let metaDescription: string | null = null;
  const metaTags = html.match(/<meta\s+[^>]*>/gi) ?? [];
  for (const tag of metaTags) {
    const nameMatch = tag.match(/\b(?:name|property)\s*=\s*["']([^"']+)["']/i);
    const key = nameMatch?.[1]?.trim().toLowerCase();
    if (key !== 'description' && key !== 'og:description') {
      continue;
    }
    const contentMatch = tag.match(/\bcontent\s*=\s*["']([^"']*)["']/i);
    if (contentMatch?.[1]) {
      const decoded = decodeHtmlEntities(contentMatch[1]).slice(0, 320);
      if (decoded) {
        metaDescription = decoded;
        if (key === 'description') break;
      }
    }
  }

  return { title, metaDescription };
}

export function extractHtmlHeadings(html: string): string[] {
  const cleaned = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, ' ');

  const headings: string[] = [];
  const seen = new Set<string>();

  for (const match of cleaned.matchAll(/<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]>/gi)) {
    const rawInner = match[1] ?? '';
    const stripped = decodeHtmlEntities(rawInner.replace(/<[^>]+>/g, ' '));
    if (stripped.length < 4 || !/[a-zA-Z]/.test(stripped)) continue;
    const trimmed = stripped.slice(0, 160).trim();
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      headings.push(trimmed);
    }
    if (headings.length >= 12) break;
  }

  return headings;
}

function isDisallowedLiveHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (
    lower === 'localhost' ||
    lower === '127.0.0.1' ||
    lower === '0.0.0.0' ||
    lower === '::1' ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal')
  ) {
    return true;
  }
  // Reject RFC1918 / link-local numeric IPv4 addresses
  if (/^(?:10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(lower)) {
    return true;
  }
  return false;
}

export async function fetchLiveSiteMetadata(
  homepageUrl: string | null | undefined,
  options: { fetchFn?: FetchLike; timeoutMs?: number } = {},
): Promise<LiveSiteMetadata | null> {
  const trimmed = homepageUrl?.trim();
  if (!trimmed) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  // Strictly require HTTPS and public hostname
  if (parsed.protocol !== 'https:' || isDisallowedLiveHost(parsed.hostname)) {
    return null;
  }

  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? LIVE_SITE_TIMEOUT_MS;

  try {
    const response = await fetchFn(parsed.toString(), {
      method: 'GET',
      headers: {
        Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1',
        'User-Agent': 'social-autopilot/1.0',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!response.ok) {
      return null;
    }

    const contentType = response.headers.get('content-type') ?? '';
    if (contentType && !/text\/html|application\/xhtml/i.test(contentType)) {
      return null;
    }

    const html = (await response.text()).slice(0, LIVE_SITE_MAX_BYTES);
    const { title, metaDescription } = extractHtmlTitleAndDescription(html);
    const headings = extractHtmlHeadings(html);
    if (!title && !metaDescription && headings.length === 0) {
      return null;
    }

    return {
      url: parsed.toString(),
      title,
      metaDescription,
      ...(headings.length > 0 ? { headings } : {}),
    };
  } catch {
    return null;
  }
}

export function formatLanguageBreakdown(languages: Record<string, number>): string[] {
  const entries = Object.entries(languages).filter(([, bytes]) => bytes > 0);
  const totalBytes = entries.reduce((sum, [, bytes]) => sum + bytes, 0);
  if (totalBytes <= 0) return [];

  return entries
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([lang, bytes]) => {
      const pct = Math.max(1, Math.round((bytes / totalBytes) * 100));
      return `${lang} (${pct}%)`;
    });
}

export async function collectProjectBriefInput(
  owner: string,
  repoName: string,
  options: GitHubRequestOptions & { includeLiveSite?: boolean } = {},
): Promise<ProjectBriefInput> {
  const repo = await fetchRepoByName(owner, repoName, options);
  const defaultBranch = repo.default_branch ?? 'main';

  const [readme, treePaths, languages, recentCommitTitles] = await Promise.all([
    fetchRepoReadme(owner, repo.name, options),
    fetchRepoTreePaths(owner, repo.name, defaultBranch, options),
    fetchRepoLanguages(owner, repo.name, options),
    fetchRepoRecentCommitTitles(owner, repo.name, 15, options),
  ]);

  const homepageUrl = resolveLiveUrl(repo.homepage, readme);

  // Locate manifest files in repo tree (root or shallow subdirectories)
  const manifestCandidates = [
    treePaths.find((p) => p.toLowerCase() === 'package.json'),
    treePaths.find((p) => p.toLowerCase() === 'requirements.txt'),
    treePaths.find((p) => p.toLowerCase() === 'pyproject.toml'),
  ].filter((p): p is string => Boolean(p));

  const [manifestContents, liveSiteMeta] = await Promise.all([
    Promise.all(
      manifestCandidates.map(async (filePath) => ({
        filePath,
        content: await fetchRepoFileText(owner, repo.name, filePath, options),
      })),
    ),
    options.includeLiveSite === false
      ? Promise.resolve(null)
      : fetchLiveSiteMetadata(homepageUrl, { fetchFn: options.fetchFn }),
  ]);

  const detectedStack: string[] = [];
  const seenStack = new Set<string>();
  const pushStack = (items: readonly string[]) => {
    for (const item of items) {
      const key = item.trim().toLowerCase();
      if (key && !seenStack.has(key)) {
        seenStack.add(key);
        detectedStack.push(item.trim());
      }
    }
  };

  let packageDescription: string | null = null;

  for (const manifest of manifestContents) {
    if (!manifest.content) continue;
    const lower = manifest.filePath.toLowerCase();
    if (lower.endsWith('package.json')) {
      pushStack(parsePackageJsonStack(manifest.content));
      if (!packageDescription) {
        packageDescription = parsePackageJsonDescription(manifest.content);
      }
    } else if (lower.endsWith('requirements.txt')) {
      pushStack(parseRequirementsTxtStack(manifest.content));
    } else if (lower.endsWith('pyproject.toml')) {
      pushStack(parsePyprojectTomlStack(manifest.content));
      if (!packageDescription) {
        packageDescription = parsePyprojectTomlDescription(manifest.content);
      }
    }
  }

  return {
    repoName: repo.name,
    fullName: repo.full_name,
    repoUrl: repo.html_url,
    description: repo.description?.trim() || null,
    packageDescription,
    homepageUrl,
    language: repo.language,
    languages,
    topics: [...(repo.topics ?? [])],
    readme: truncateReadme(readme, MAX_BRIEF_README_CHARS),
    detectedStack,
    treeSummary: summarizeRepoTree(treePaths),
    recentCommitTitles,
    liveSiteMeta,
    createdAt: repo.created_at,
    pushedAt: repo.pushed_at,
    stargazersCount: repo.stargazers_count,
    forksCount: repo.forks_count,
  };
}

export interface ReadmeProductSections {
  summary: string | null;
  problemOrWhy: string | null;
  solution: string | null;
  features: string[];
  audience: string | null;
}

const SKIP_README_SECTION_RE =
  /\b(?:install(?:ation)?|setup|getting\s+started|quick\s*start|local\s+dev|development|contributing|license|acknowledg|env(?:ironment)?|config(?:uration)?|scripts?|commands?|cli|folder|directory|project\s+structure|repo(?:sitory)?\s+(?:structure|layout)|architecture|tech\s*stack|stack|built\s+with|dependencies|deployment|deploy|testing|tests|roadmap|changelog|migration|api\s+reference|database\s+schema|schema|troubleshooting|security|credits|author|contact|prerequisites|requirements)\b/i;

const PROBLEM_SECTION_RE =
  /\b(?:why|problem|motivation|background|story|why\s+i\s+built|why\s+we\s+built|pain\s+points?|challenge)\b/i;

const FEATURES_SECTION_RE =
  /\b(?:features?|what\s+it\s+does|capabilities|highlights|key\s+features?|core\s+features?|functionality|what['’]?s\s+included|modules|workflow)\b/i;

const SOLUTION_SECTION_RE =
  /\b(?:solution|how\s+it\s+works|overview|about|what\s+is|introduction|summary)\b/i;

const AUDIENCE_SECTION_RE =
  /\b(?:who\s+(?:it(?:'s|’s|s|\s+is)|this\s+is)\s+for|who\s+is\s+(?:this|it)\s+for|target\s+audience|audience|built\s+for|made\s+for|for\s+whom|users|use\s+cases?)\b/i;

function cleanMarkdownInline(text: string): string {
  return text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/["\u201C\u201D]/g, '')
    .replace(RAW_URL_RE, '')
    .replace(/^\s*(?:[-*+]|\d+\.)\s+/, '')
    .replace(/^[\p{Emoji_Presentation}\p{Extended_Pictographic}\u2600-\u27BF\uFE0F\s]+/u, '')
    .replace(/\s+/g, ' ')
    .replace(/(?:\.{3}|…)\s*$/, '')
    .trim();
}

function trimCleanNoEllipsis(text: string, maxLen: number): string {
  const cleaned = text.replace(/\s+/g, ' ').replace(/(?:\.{3}|…)\s*$/, '').trim();
  if (cleaned.length <= maxLen) return cleaned;

  // Prefer cutting at a sentence boundary within maxLen
  const within = cleaned.slice(0, maxLen);
  const lastSentenceEnd = Math.max(within.lastIndexOf('. '), within.lastIndexOf('! '), within.lastIndexOf('? '));
  if (lastSentenceEnd >= Math.floor(maxLen * 0.45)) {
    return within.slice(0, lastSentenceEnd + 1).trim();
  }

  // Otherwise cut at last word boundary without adding ellipsis
  const lastSpace = within.lastIndexOf(' ');
  const cut = (lastSpace >= Math.floor(maxLen * 0.5) ? within.slice(0, lastSpace) : within)
    .replace(/[,;:\-–—]+$/, '')
    .trim();
  return cut;
}

function isValidProductCandidate(text: string, minLen = 12): boolean {
  const trimmed = text.trim();
  if (trimmed.length < minLen) return false;
  if (!/[a-zA-Z]/.test(trimmed)) return false;
  return validateProductBriefText(trimmed, 'candidate').length === 0;
}

function extractCleanProseParagraph(lines: readonly string[], maxLen = 420): string | null {
  const proseParts: string[] = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      if (proseParts.length > 0) break;
      continue;
    }
    // Skip badges, images, tables, horizontal rules, list items, and pure link bars
    if (
      /^[-*_]{3,}$/.test(line) ||
      /^!\[/.test(line) ||
      /^\[!\[/.test(line) ||
      /^\|/.test(line) ||
      /^[-*+]\s+/.test(line) ||
      /^\d+\.\s+/.test(line)
    ) {
      continue;
    }
    const cleaned = cleanMarkdownInline(line.replace(/^>\s*/, ''));
    if (cleaned.length >= 10 && isValidProductCandidate(cleaned, 10)) {
      proseParts.push(cleaned);
    }
  }

  if (proseParts.length === 0) return null;
  const joined = trimCleanNoEllipsis(proseParts.join(' '), maxLen);
  return isValidProductCandidate(joined, 15) ? joined : null;
}

function extractCleanBullets(lines: readonly string[], maxItems = 8): string[] {
  const results: string[] = [];
  const seen = new Set<string>();

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!/^(?:[-*+]|\d+\.)\s+/.test(trimmed)) continue;
    const cleaned = trimCleanNoEllipsis(cleanMarkdownInline(trimmed), 200);
    if (!isValidProductCandidate(cleaned, 12)) continue;
    const key = cleaned.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      results.push(cleaned);
    }
    if (results.length >= maxItems) break;
  }

  return results;
}

export function extractReadmeProductSections(readme: string): ReadmeProductSections {
  if (!readme.trim()) {
    return { summary: null, problemOrWhy: null, solution: null, features: [], audience: null };
  }

  // Strip fenced code blocks and HTML comments so code/trees never leak into product text
  const stripped = readme
    .replace(/```[\s\S]*?```/g, '\n')
    .replace(/~~~[\s\S]*?~~~/g, '\n')
    .replace(/<!--[\s\S]*?-->/g, '\n');

  interface Section {
    level: number;
    heading: string;
    parentCategory: 'intro' | 'skip' | 'problem' | 'features' | 'solution' | 'audience' | 'other';
    lines: string[];
  }

  const classifyHeading = (
    heading: string,
  ): 'skip' | 'problem' | 'features' | 'solution' | 'audience' | 'other' => {
    if (SKIP_README_SECTION_RE.test(heading)) return 'skip';
    if (PROBLEM_SECTION_RE.test(heading)) return 'problem';
    if (AUDIENCE_SECTION_RE.test(heading)) return 'audience';
    if (FEATURES_SECTION_RE.test(heading)) return 'features';
    if (SOLUTION_SECTION_RE.test(heading)) return 'solution';
    return 'other';
  };

  const sections: Section[] = [{ level: 0, heading: '', parentCategory: 'intro', lines: [] }];
  let currentTopCategory: Section['parentCategory'] = 'intro';

  for (const line of stripped.split(/\r?\n/)) {
    const headingMatch = line.match(/^(#{1,4})\s+(.+?)\s*#*$/);
    if (headingMatch) {
      const level = headingMatch[1]?.length ?? 2;
      const headingText = cleanMarkdownInline(headingMatch[2] ?? '');
      let category: Section['parentCategory'];
      if (level === 1 && sections.length === 1 && sections[0]!.lines.every((l) => !l.trim())) {
        category = 'intro';
      } else if (level <= 2) {
        category = classifyHeading(headingText);
        currentTopCategory = category;
      } else {
        // Subheading (### / ####): inherit parent category if parent is skip or features
        const own = classifyHeading(headingText);
        if (currentTopCategory === 'skip') {
          category = 'skip';
        } else if (own !== 'other') {
          category = own;
        } else {
          category = currentTopCategory;
        }
      }
      sections.push({ level, heading: headingText, parentCategory: category, lines: [] });
    } else {
      sections[sections.length - 1]!.lines.push(line);
    }
  }

  let summary: string | null = null;
  let problemOrWhy: string | null = null;
  let solution: string | null = null;
  let audience: string | null = null;
  const features: string[] = [];
  const seenFeatures = new Set<string>();

  const addFeature = (candidate: string) => {
    const cleaned = trimCleanNoEllipsis(candidate, 200);
    if (!isValidProductCandidate(cleaned, 12)) return;
    const key = cleaned.toLowerCase();
    if (!seenFeatures.has(key) && features.length < 8) {
      seenFeatures.add(key);
      features.push(cleaned);
    }
  };

  for (const sec of sections) {
    if (sec.parentCategory === 'skip') continue;

    if (sec.parentCategory === 'intro') {
      if (!summary) {
        summary = extractCleanProseParagraph(sec.lines, 320);
      }
      // Capture intro bullets only as secondary feature candidates later if needed
      continue;
    }

    if (sec.parentCategory === 'problem') {
      if (!problemOrWhy) {
        problemOrWhy = extractCleanProseParagraph(sec.lines, 420);
        if (!problemOrWhy) {
          const bullets = extractCleanBullets(sec.lines, 2);
          if (bullets.length > 0) {
            problemOrWhy = trimCleanNoEllipsis(bullets.join('. '), 420);
          }
        }
      }
    } else if (sec.parentCategory === 'audience') {
      if (!audience) {
        audience = extractCleanProseParagraph(sec.lines, 240);
        if (!audience) {
          const bullets = extractCleanBullets(sec.lines, 3);
          if (bullets.length > 0) {
            audience = trimCleanNoEllipsis(bullets.join('; '), 240);
          }
        }
      }
    } else if (sec.parentCategory === 'features') {
      const bullets = extractCleanBullets(sec.lines, 8);
      for (const b of bullets) addFeature(b);

      // Handle ### Feature Subheading + prose paragraph under ## Features
      if (sec.level >= 3 && sec.heading && bullets.length === 0) {
        const para = extractCleanProseParagraph(sec.lines, 160);
        if (para) {
          addFeature(`${sec.heading}: ${para}`);
        } else if (isValidProductCandidate(sec.heading, 12)) {
          addFeature(sec.heading);
        }
      }
    } else if (sec.parentCategory === 'solution') {
      if (!solution) {
        solution = extractCleanProseParagraph(sec.lines, 420);
      }
      const bullets = extractCleanBullets(sec.lines, 5);
      for (const b of bullets) addFeature(b);
    }
  }

  // Fallback to intro bullets if no dedicated features section produced items
  if (features.length < 3) {
    for (const sec of sections) {
      if (sec.parentCategory === 'intro') {
        for (const b of extractCleanBullets(sec.lines, 5)) addFeature(b);
      }
    }
  }

  return { summary, problemOrWhy, solution, features, audience };
}

export function buildBriefSystemPrompt(voiceGuide: string): string {
  return [
    'You generate grounded, product-focused project briefs for Muhammad Abdullah that downstream slides, captions, scripts, and videos will draw from.',
    'Slides and captions MUST be about the PRODUCT (what it does, who it helps, and why it exists) — NEVER about the GitHub repository itself.',
    '',
    'Brand Voice Reference:',
    voiceGuide,
    '',
    'Source Priority Order (strictly follow this order for product fields):',
    '1. Live homepage <title>, meta description, and page headings.',
    '2. README sections about what the product does, who it is for, and why it was built.',
    '3. Package description (and GitHub repository description).',
    '',
    'Strict Separation Rules:',
    '- Repo structure, dotfiles, config files, file names or extensions, "repository layout", "repository manifests" / "manifest", language percentages, and commit messages may ONLY be used for the `techStack` field.',
    '- NEVER mention file names or extensions (e.g. package.json, README.md, index.ts, schema.sql), dotfiles (e.g. .env.example, .eslintrc.json, .github/, .gitignore, .prettierrc), repo paths (e.g. src/, tests/), "repository layout", "manifest", commit messages or quoted snippets, raw URLs (http://, https://, www., *.vercel.app, github.com/...), or language percentages in `oneLiner`, `problem`, `solution`, `features`, `targetAudience`, or `buildStory`.',
    '- NEVER end `oneLiner`, `problem`, `solution`, `features`, `targetAudience`, or `buildStory` with an ellipsis ("..." or "…").',
    '- NEVER invent metrics, user counts, speedups, testimonials, features, or "live" deployment status not supported by the input.',
    '- `problem` (displayed under "Why I Built This"): MUST be grounded in the README or live site text. If the provided data does not state a specific reason or pain point, write a neutral, factual one-liner about what the product does instead of a generic filler sentence.',
    '- `features`: 3 to 5 concise, user-facing product capabilities strictly supported by the live site, README, or package description.',
    '- Write `oneLiner` and `features` in plain language a student or non-developer understands (e.g. "Ask questions and get answers with exact page citations, only from your own PDFs."). No jargon such as chunks, embeddings, vector search, RAG, RLS, pipelines or grounded; never call the project open source or official.',
    '- `techStack`: core application stack only (framework, language, database, styling); omit dev/test/lint/validation tooling (Vitest, Jest, ESLint, Prettier, Playwright, Zod, Yup, Joi, pytest, Husky, Biome, etc.) unless the product itself is a developer tool.',
    '- `buildStory`: strictly 2 to 3 sentences grounded in the README or live site text explaining the product and why it was built (or a neutral product summary if no build motivation is stated).',
    '- `keyNumbers`: ONLY concrete product numbers explicitly present in the live site or README (e.g., "60 seconds" for invoice creation). Return an empty array [] if no product numbers exist in the data. Do NOT use file counts, commit counts, or language percentages.',
    `- ` + `contentAngles: MUST contain exactly 5 entries covering each type once: ${CONTENT_ANGLE_TYPES.join(', ')}.`,
    '- `confidenceNote`: explicitly call out what came from live site / README / package description vs what was missing or sparse.',
  ].join('\n');
}

export function buildBriefUserPrompt(input: ProjectBriefInput): string {
  const languageBreakdown = formatLanguageBreakdown(input.languages);
  const readmeSnippet = truncateReadme(input.readme, MAX_BRIEF_README_CHARS);
  const readmeSections = extractReadmeProductSections(input.readme);
  const headings = input.liveSiteMeta?.headings ?? [];

  const detectedStackForPrompt = filterDevToolsFromTechStack(
    input.detectedStack,
    isDeveloperToolProduct(input),
  );
  return [
    'Create a structured JSON project brief strictly about the PRODUCT, prioritizing the product sources below in order:',
    '',
    '=== PRIORITY 1: LIVE HOMEPAGE (title, meta description, headings) ===',
    input.liveSiteMeta
      ? [
          `Title: ${input.liveSiteMeta.title ?? 'None'}`,
          `Meta Description: ${input.liveSiteMeta.metaDescription ?? 'None'}`,
          `Headings: ${headings.length > 0 ? headings.join(' | ') : 'None'}`,
        ].join('\n')
      : 'Not available (do NOT claim the project is live)',
    '',
    '=== PRIORITY 2: README PRODUCT SECTIONS (what it does, who it is for, why it was built) ===',
    `Extracted Summary: ${readmeSections.summary ?? 'None'}`,
    `Extracted Problem / Why: ${readmeSections.problemOrWhy ?? 'None explicitly stated — use a neutral one-liner about the product for "Why I built this"'}`,
    `Extracted Solution / How It Works: ${readmeSections.solution ?? 'None'}`,
    `Extracted Target Audience: ${readmeSections.audience ?? 'None'}`,
    `Extracted Product Features (${readmeSections.features.length}): ${readmeSections.features.length > 0 ? readmeSections.features.join(' | ') : 'None'}`,
    '',
    `Full README (up to ${MAX_BRIEF_README_CHARS} chars — ignore setup, dotfiles, folder trees, and config snippets for product fields):`,
    '```markdown',
    readmeSnippet || '(No README content provided)',
    '```',
    '',
    '=== PRIORITY 3: PACKAGE & REPO DESCRIPTION ===',
    `Product Name: ${formatRepoTitle(input.repoName)}`,
    `Package Description: ${input.packageDescription ?? 'None provided'}`,
    `GitHub Description: ${input.description ?? 'None provided'}`,
    '',
    '=== TECH STACK ONLY (use ONLY for the techStack field — NEVER mention in features, problem, solution, or buildStory) ===',
    `Primary Language: ${input.language ?? 'Not specified'}`,
    `Language Breakdown: ${languageBreakdown.length > 0 ? languageBreakdown.join(', ') : 'Not available'}`,
    `Detected Stack Dependencies: ${detectedStackForPrompt.length > 0 ? detectedStackForPrompt.join(', ') : 'None detected'}`,
    `Topics: ${input.topics.length > 0 ? input.topics.join(', ') : 'None'}`,
  ].join('\n');
}

function formatRepoTitle(repoName: string): string {
  return repoName
    .replace(/[-_]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ') || repoName;
}

export const DEV_TOOL_STACK_NAMES = new Set([
  'vitest',
  'jest',
  'mocha',
  'chai',
  'jasmine',
  'cypress',
  'playwright',
  'pytest',
  'unittest',
  'testing library',
  'react testing library',
  '@testing-library/react',
  'supertest',
  'msw',
  'storybook',
  'eslint',
  'prettier',
  'biome',
  'oxlint',
  'stylelint',
  'husky',
  'lint-staged',
  'commitlint',
  'semantic-release',
  'zod',
  'yup',
  'joi',
  'valibot',
  'ajv',
  'superstruct',
  'class-validator',
  'nodemon',
  'tsx',
  'ts-node',
  'tsup',
  'esbuild',
  'knip',
  'typedoc',
  'concurrently',
  'rimraf',
  'cross-env',
  'dotenv',
  'black',
  'flake8',
  'ruff',
  'mypy',
  'isort',
  'pre-commit',
  'pylint',
  'autopep8',
  'bandit',
]);

const DEV_TOOL_PRODUCT_RE =
  /\b(?:developer\s+tool|dev\s*tool|cli\s+(?:tool|utility|app)|command[- ]line\s+(?:tool|utility|interface)|sdk|library|framework|linter|formatter|test\s+runner|testing\s+framework|build\s+tool|bundler|compiler|transpiler|debugger|profiler|ide\s+plugin|vs\s*code\s+extension|webhook\s+(?:debugger|inspector|testing|pipeline)|incident\s+response|api\s+(?:client|gateway|testing|mock)|code\s+generator|static\s+analysis)\b/i;

const DEV_TOOL_TOPICS = new Set([
  'devtools',
  'developer-tools',
  'dev-tools',
  'cli',
  'sdk',
  'linter',
  'formatter',
  'testing',
  'test-runner',
  'bundler',
  'compiler',
]);

/**
 * Returns true when the product itself is a developer tool (CLI, SDK, linter, test runner,
 * webhook/incident engineering tool, etc.), so dev-tooling stack items remain relevant.
 */
export function isDeveloperToolProduct(
  input: Pick<
    ProjectBriefInput,
    'repoName' | 'description' | 'packageDescription' | 'topics' | 'readme' | 'liveSiteMeta'
  >,
): boolean {
  if (input.topics.some((t) => DEV_TOOL_TOPICS.has(t.trim().toLowerCase()))) {
    return true;
  }
  const productText = [
    input.liveSiteMeta?.title ?? '',
    input.liveSiteMeta?.metaDescription ?? '',
    ...(input.liveSiteMeta?.headings ?? []),
    input.packageDescription ?? '',
    input.description ?? '',
    input.readme.slice(0, 1500),
  ].join(' ');
  return DEV_TOOL_PRODUCT_RE.test(productText);
}

/**
 * Returns true when an already-generated ProjectBrief describes a developer tool product.
 * Used when filtering cached briefs and validating narration scripts.
 */
export function isDeveloperToolBrief(
  brief: Pick<
    ProjectBrief,
    'oneLiner' | 'problem' | 'solution' | 'features' | 'targetAudience' | 'buildStory'
  >,
  repoName?: string,
): boolean {
  const productText = [
    repoName ?? '',
    brief.oneLiner,
    brief.problem,
    brief.solution,
    brief.targetAudience,
    brief.buildStory,
    ...brief.features,
  ].join(' ');
  return DEV_TOOL_PRODUCT_RE.test(productText);
}

/**
 * Removes dev-only tooling and validation-library names (Vitest, ESLint, Prettier, Jest,
 * Playwright, Zod, pytest, etc.) from a project brief's techStack unless the product itself
 * is a developer tool.
 */
export function filterDevToolsFromTechStack(
  stack: readonly string[],
  isDevTool: boolean,
): string[] {
  if (isDevTool) {
    return [...stack];
  }
  const filtered = stack.filter((item) => !DEV_TOOL_STACK_NAMES.has(item.trim().toLowerCase()));
  if (filtered.length > 0) {
    return filtered;
  }
  return stack.length > 0 ? [stack[0]!] : ['Software Development'];
}

/**
 * Returns a copy of `brief` with dev/testing/linting/validation tools removed from `techStack`
 * unless the product itself is a developer tool.
 */
export function sanitizeBriefTechStack(
  brief: ProjectBrief,
  isDevTool?: boolean,
  repoName?: string,
): ProjectBrief {
  const devTool = isDevTool ?? isDeveloperToolBrief(brief, repoName);
  const filteredStack = filterDevToolsFromTechStack(brief.techStack, devTool);
  return {
    ...brief,
    techStack: filteredStack,
  };
}

/**
 * Computes a deterministic SHA-256 fingerprint of a ProjectBrief (after dev-tool techStack
 * sanitization) so downstream voiceover reuse can detect when the brief content changed.
 */
export function computeBriefHash(brief: ProjectBrief, repoName?: string): string {
  const normalized = sanitizeBriefTechStack(brief, undefined, repoName);
  const canonical = JSON.stringify({
    oneLiner: normalized.oneLiner.trim(),
    problem: normalized.problem.trim(),
    solution: normalized.solution.trim(),
    features: normalized.features.map((f) => f.trim()),
    techStack: normalized.techStack.map((t) => t.trim()),
    targetAudience: normalized.targetAudience.trim(),
    buildStory: normalized.buildStory.trim(),
    keyNumbers: normalized.keyNumbers.map((k) => k.trim()),
  });
  return createHash('sha256').update(canonical, 'utf8').digest('hex').slice(0, 24);
}

function deriveFallbackStack(input: ProjectBriefInput): string[] {
  const stack: string[] = [];
  const seen = new Set<string>();
  const add = (val: string | null | undefined) => {
    const trimmed = val?.trim();
    if (!trimmed || trimmed.toLowerCase() === 'announce') return;
    const key = trimmed.toLowerCase();
    if (!seen.has(key) && stack.length < 10) {
      seen.add(key);
      stack.push(trimmed);
    }
  };

  add(input.language);
  for (const item of input.detectedStack) add(item);
  for (const lang of Object.keys(input.languages)) add(lang);
  for (const topic of input.topics) add(topic);

  if (stack.length === 0) {
    stack.push('Software Development');
  }
  return filterDevToolsFromTechStack(stack, isDeveloperToolProduct(input));
}

function ensureSentenceEnd(text: string): string {
  const trimmed = text.trim().replace(/(?:\.{3}|…)\s*$/, '').trim();
  if (!trimmed) return trimmed;
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

function firstValidProductText(candidates: ReadonlyArray<string | null | undefined>, maxLen: number, minLen = 15): string | null {
  for (const raw of candidates) {
    if (!raw) continue;
    const cleaned = trimCleanNoEllipsis(cleanMarkdownInline(raw), maxLen);
    if (isValidProductCandidate(cleaned, minLen)) {
      return cleaned;
    }
  }
  return null;
}

export function buildFallbackBrief(input: ProjectBriefInput): ProjectBrief {
  const title = formatRepoTitle(input.repoName);
  const techStack = deriveFallbackStack(input);
  const stackList = techStack.slice(0, 5).join(', ');
  const readmeSections = extractReadmeProductSections(input.readme);
  const liveHeadings = (input.liveSiteMeta?.headings ?? [])
    .map((h) => trimCleanNoEllipsis(cleanMarkdownInline(h), 180))
    .filter((h) => isValidProductCandidate(h, 12) && h.toLowerCase() !== title.toLowerCase());

  // Priority order:
  // 1. Live homepage <title> / meta description / headings
  // 2. README sections about what it does and who it is for
  // 3. Package description (and GitHub description)
  const liveTitleLine =
    input.liveSiteMeta?.title && input.liveSiteMeta.title.trim().length >= 15
      ? input.liveSiteMeta.title
      : input.liveSiteMeta?.title
        ? `${title} — ${input.liveSiteMeta.title}`
        : null;

  const oneLiner =
    firstValidProductText(
      [
        input.liveSiteMeta?.metaDescription,
        readmeSections.summary,
        input.packageDescription,
        input.description,
        liveTitleLine,
        liveHeadings[0],
      ],
      200,
      15,
    ) ?? `${title} is a software product focused on its core user workflow.`;

  // "Why I built this" (problem): MUST be grounded in README/site text;
  // if the data doesn't support a reason, use the neutral product one-liner instead of a generic sentence.
  const problem =
    firstValidProductText([readmeSections.problemOrWhy], 450, 20) ??
    (oneLiner.length >= 20 ? oneLiner : `${title}: ${oneLiner}`);

  const solution =
    firstValidProductText(
      [
        readmeSections.solution,
        input.liveSiteMeta?.metaDescription,
        readmeSections.summary,
        input.packageDescription,
        input.description,
        liveHeadings[0],
      ],
      550,
      20,
    ) ?? `${title} brings its core product workflow together in a single interface.`;

  // Features strictly about the PRODUCT: live homepage headings + README features + descriptions
  const features: string[] = [];
  const seenFeatures = new Set<string>();
  const pushFeature = (candidate: string | null | undefined) => {
    if (!candidate || features.length >= 5) return;
    const cleaned = trimCleanNoEllipsis(cleanMarkdownInline(candidate), 200);
    if (!isValidProductCandidate(cleaned, 12)) return;
    const key = cleaned.toLowerCase();
    if (!seenFeatures.has(key)) {
      seenFeatures.add(key);
      features.push(cleaned);
    }
  };

  for (const feature of readmeSections.features) {
    pushFeature(feature);
  }
  for (const heading of liveHeadings) {
    pushFeature(heading);
  }
  if (features.length < 3) {
    pushFeature(input.liveSiteMeta?.metaDescription);
    pushFeature(readmeSections.summary);
    pushFeature(input.packageDescription);
    pushFeature(input.description);
  }

  // Clearly-labelled minimal fallback items only when product sources are genuinely sparse
  const minimalFillers = [
    oneLiner,
    `${title} focuses on a streamlined workflow for its target users`,
    `Minimal fallback feature summary for ${title} pending richer product details`,
  ];
  for (const filler of minimalFillers) {
    if (features.length >= 3) break;
    pushFeature(filler);
  }

  const targetAudience =
    firstValidProductText([readmeSections.audience], 240, 10) ??
    `Users looking for ${title} to handle this workflow cleanly.`;

  // Grounded 2-sentence buildStory (no dotfiles, file names, repo paths, manifests, commits, raw URLs, or generic filler)
  const storyFirst = ensureSentenceEnd(
    firstValidProductText([readmeSections.problemOrWhy], 280, 20) ?? oneLiner,
  );
  const storySecondCandidate = firstValidProductText(
    [
      readmeSections.solution && readmeSections.solution.toLowerCase() !== storyFirst.toLowerCase().replace(/[.!?]$/, '')
        ? readmeSections.solution
        : null,
      readmeSections.summary && readmeSections.summary.toLowerCase() !== storyFirst.toLowerCase().replace(/[.!?]$/, '')
        ? readmeSections.summary
        : null,
      features[0] && features[0].toLowerCase() !== storyFirst.toLowerCase().replace(/[.!?]$/, '')
        ? `${title} supports ${features[0].charAt(0).toLowerCase()}${features[0].slice(1)}`
        : null,
    ],
    280,
    20,
  );
  const storySecond = ensureSentenceEnd(
    storySecondCandidate ?? `${title} focuses on keeping the core workflow direct and usable.`,
  );
  let buildStory = `${storyFirst} ${storySecond}`;
  if (countSentences(buildStory) > 3) {
    const firstSingle = ensureSentenceEnd(storyFirst.split(/(?<=[.!?])\s+/)[0] ?? oneLiner);
    const secondSingle = ensureSentenceEnd(storySecond.split(/(?<=[.!?])\s+/)[0] ?? `${title} keeps the workflow direct and usable.`);
    buildStory = `${firstSingle} ${secondSingle}`;
  }

  // Do not populate keyNumbers with repo file counts, commit counts, or language percentages
  const keyNumbers: string[] = [];

  const sourcesUsed: string[] = [];
  if (input.liveSiteMeta?.title || input.liveSiteMeta?.metaDescription || liveHeadings.length > 0) {
    sourcesUsed.push('live homepage metadata');
  }
  if (input.readme.trim()) {
    sourcesUsed.push('README product sections');
  }
  if (input.packageDescription) {
    sourcesUsed.push('package description');
  }
  if (input.description) {
    sourcesUsed.push('GitHub description');
  }

  const uncertainties: string[] = [];
  if (!input.liveSiteMeta) uncertainties.push('no live homepage metadata available');
  if (!input.readme.trim()) uncertainties.push('no README content found');
  if (!readmeSections.problemOrWhy) uncertainties.push('no explicit why/problem section found');
  if (!input.packageDescription && !input.description) uncertainties.push('no package or repository description provided');

  const confidenceNote =
    uncertainties.length > 0
      ? `Minimal fallback brief generated from ${sourcesUsed.length > 0 ? sourcesUsed.join(', ') : 'minimal product metadata'}; missing or sparse signals: ${uncertainties.join(', ')}.`
      : `Minimal fallback brief generated deterministically from ${sourcesUsed.join(', ')}; no external user metrics are claimed.`;

  return {
    oneLiner,
    problem,
    solution,
    features: features.slice(0, 5),
    techStack,
    targetAudience,
    buildStory,
    keyNumbers,
    contentAngles: [
      {
        type: 'launch',
        hook: `Introducing ${title}`,
        angle: `Share what ${title} does: ${oneLiner}`,
      },
      {
        type: 'behind-the-scenes',
        hook: `Why ${title} works the way it does`,
        angle: `Walk through the core product decisions behind ${title} and how it simplifies the workflow.`,
      },
      {
        type: 'tech-deep-dive',
        hook: `Stack choices behind ${title}`,
        angle: `Break down how ${stackList} power ${title} for its end users.`,
      },
      {
        type: 'lesson-learned',
        hook: `Practical lessons from shipping ${title}`,
        angle: `Reflect on scoping ${title} around the core user workflow and keeping the product focused.`,
      },
      {
        type: 'demo',
        hook: `Quick walkthrough of ${title}`,
        angle: `Show the main user flow in ${title} from start to finish.`,
      },
    ],
    confidenceNote,
  };
}

function validateBriefJson(
  rawText: string,
): { success: true; data: ProjectBrief } | { success: false; errors: string[] } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { success: false, errors: [`Invalid JSON: ${message}`] };
  }

  const result = projectBriefSchema.safeParse(parsed);
  if (result.success) {
    return { success: true, data: result.data };
  }

  return {
    success: false,
    errors: result.error.issues.map(
      (issue) => `${issue.path.length > 0 ? issue.path.join('.') : 'root'}: ${issue.message}`,
    ),
  };
}

export interface GenerateBriefOptions {
  apiKey?: string;
  model?: string;
  fallbackModel?: string;
  voiceGuide?: string;
  voiceGuidePath?: string;
  fetchFn?: FetchLike;
  retryOptions?: GeminiRetryOptions;
}

export interface GenerateBriefResult {
  brief: ProjectBrief;
  source: 'gemini' | 'fallback';
  model: string;
  usedFallbackModel?: boolean;
  attempts: number;
  fallbackReason?: string;
}

export async function generateBrief(
  input: ProjectBriefInput,
  options: GenerateBriefOptions = {},
): Promise<GenerateBriefResult> {
  const model = options.model?.trim() || DEFAULT_GEMINI_MODEL;
  const fallbackModel =
    options.fallbackModel !== undefined ? options.fallbackModel.trim() || undefined : getGeminiFallbackModel();
  const apiKey = options.apiKey?.trim();
  const fetchFn = options.fetchFn ?? fetch;

  if (!apiKey) {
    return {
      brief: buildFallbackBrief(input),
      source: 'fallback',
      model,
      attempts: 0,
      fallbackReason: 'GEMINI_API_KEY is not set; using minimal product fallback brief.',
    };
  }

  const voiceGuide = options.voiceGuide ?? (await loadVoiceGuide(options.voiceGuidePath));
  const systemPrompt = buildBriefSystemPrompt(voiceGuide);
  const userPrompt = buildBriefUserPrompt(input);
  const generationConfig = {
    temperature: 0.3,
    responseMimeType: 'application/json',
    responseSchema: GEMINI_BRIEF_RESPONSE_SCHEMA,
  };

  let firstCall: Awaited<ReturnType<typeof callGeminiWithRetry>>;
  try {
    firstCall = await callGeminiWithRetry({
      label: 'brief',
      primaryModel: model,
      fallbackModel,
      apiKey,
      systemPrompt,
      contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
      generationConfig,
      fetchFn,
      retryOptions: options.retryOptions,
    });
  } catch (error) {
    return {
      brief: buildFallbackBrief(input),
      source: 'fallback',
      model,
      attempts: 1,
      fallbackReason: redactErrorMessage(error, process.env, [apiKey]),
    };
  }

  const isDevTool = isDeveloperToolProduct(input);
  const firstRawText = firstCall.text;
  const firstValidation = validateBriefJson(firstRawText);
  if (firstValidation.success) {
    return {
      brief: {
        ...firstValidation.data,
        techStack: filterDevToolsFromTechStack(firstValidation.data.techStack, isDevTool),
      },
      source: 'gemini',
      model: firstCall.model,
      usedFallbackModel: firstCall.source === 'gemini-fallback-model',
      attempts: 1,
    };
  }

  // Retry once with exact Zod + product-quality validation feedback
  const retryFeedback = [
    'Your previous JSON brief failed product-quality validation. Rewrite ONLY the offending fields to describe the PRODUCT (never repository files, dotfiles, layouts, manifests, commits, quotes, raw URLs, or trailing ellipses) while staying strictly grounded in the live site, README, and package description:',
    ...firstValidation.errors.map((e) => `- ${e}`),
  ].join('\n');

  let retryCall: Awaited<ReturnType<typeof callGeminiWithRetry>>;
  try {
    retryCall = await callGeminiWithRetry({
      label: 'brief',
      primaryModel: firstCall.model,
      fallbackModel: firstCall.source === 'gemini' ? fallbackModel : undefined,
      apiKey,
      systemPrompt,
      contents: [
        { role: 'user', parts: [{ text: userPrompt }] },
        { role: 'model', parts: [{ text: firstRawText }] },
        { role: 'user', parts: [{ text: retryFeedback }] },
      ],
      generationConfig,
      fetchFn,
      retryOptions: options.retryOptions,
    });
  } catch (error) {
    return {
      brief: buildFallbackBrief(input),
      source: 'fallback',
      model: firstCall.model,
      attempts: 2,
      fallbackReason: `Retry failed after invalid output (${firstValidation.errors.join('; ')}): ${redactErrorMessage(error, process.env, [apiKey])}`,
    };
  }

  const retryValidation = validateBriefJson(retryCall.text);
  if (retryValidation.success) {
    return {
      brief: {
        ...retryValidation.data,
        techStack: filterDevToolsFromTechStack(retryValidation.data.techStack, isDevTool),
      },
      source: 'gemini',
      model: retryCall.model,
      usedFallbackModel:
        firstCall.source === 'gemini-fallback-model' || retryCall.source === 'gemini-fallback-model',
      attempts: 2,
    };
  }

  return {
    brief: buildFallbackBrief(input),
    source: 'fallback',
    model: retryCall.model,
    attempts: 2,
    fallbackReason: `Gemini brief failed product-quality validation after retry (${retryValidation.errors.join('; ')}); using minimal product fallback brief.`,
  };
}

export function getBriefCachePath(repoName: string, briefsDir = DEFAULT_BRIEFS_DIR): string {
  const slug = sanitizeRepoSlug(repoName);
  return path.join(path.resolve(briefsDir), `${slug}.json`);
}

export async function loadCachedBrief(
  repoName: string,
  briefsDir = DEFAULT_BRIEFS_DIR,
): Promise<CachedProjectBrief | null> {
  const filePath = getBriefCachePath(repoName, briefsDir);
  let raw: string;
  try {
    raw = await readFile(filePath, 'utf8');
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && (error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    throw error;
  }

  try {
    const parsed = JSON.parse(raw) as unknown;
    const validated = cachedProjectBriefSchema.safeParse(parsed);
    if (!validated.success) {
      return null;
    }
    return {
      ...validated.data,
      brief: sanitizeBriefTechStack(validated.data.brief, undefined, validated.data.repoName),
    };
  } catch {
    return null;
  }
}

export async function saveCachedBrief(
  cached: CachedProjectBrief,
  briefsDir = DEFAULT_BRIEFS_DIR,
): Promise<string> {
  const filePath = getBriefCachePath(cached.repoName, briefsDir);
  await mkdir(path.dirname(filePath), { recursive: true });
  const sanitized: CachedProjectBrief = {
    ...cached,
    fallbackReason: cached.fallbackReason ? redactText(cached.fallbackReason) : undefined,
  };
  await writeFile(filePath, `${JSON.stringify(sanitized, null, 2)}\n`, 'utf8');
  return filePath;
}

export interface GetOrGenerateBriefOptions extends GenerateBriefOptions {
  briefsDir?: string;
  forceRefresh?: boolean;
  dryRun?: boolean;
}

export async function getOrGenerateBrief(
  input: ProjectBriefInput,
  options: GetOrGenerateBriefOptions = {},
): Promise<{ cached: CachedProjectBrief; fromCache: boolean; cachePath: string }> {
  const briefsDir = options.briefsDir ?? DEFAULT_BRIEFS_DIR;
  const cachePath = getBriefCachePath(input.repoName, briefsDir);

  if (!options.forceRefresh) {
    const existing = await loadCachedBrief(input.repoName, briefsDir);
    if (existing) {
      return { cached: existing, fromCache: true, cachePath };
    }
  }

  const previous = options.forceRefresh ? await loadCachedBrief(input.repoName, briefsDir).catch(() => null) : null;
  const generated = await generateBrief(input, options);
  const cached: CachedProjectBrief = {
    ...(previous?.sourceUrl ? { sourceUrl: previous.sourceUrl } : {}),
    ...(previous?.linkOrder ? { linkOrder: previous.linkOrder } : {}),
    ...(previous?.caseStudySlug ? { caseStudySlug: previous.caseStudySlug } : {}),
    version: 1,
    repoName: sanitizeRepoSlug(input.repoName),
    fullName: input.fullName,
    homepageUrl: input.homepageUrl,
    generatedAt: new Date().toISOString(),
    source: generated.source,
    model: generated.model,
    fallbackReason: generated.fallbackReason
      ? redactText(generated.fallbackReason, process.env, [options.apiKey])
      : undefined,
    brief: generated.brief,
  };

  if (!options.dryRun) {
    await saveCachedBrief(cached, briefsDir);
  }

  return { cached, fromCache: false, cachePath };
}
