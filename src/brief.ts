import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { sanitizeRepoSlug } from './card.js';
import { GEMINI_API_BASE, truncateReadme } from './copy.js';
import { DEFAULT_GEMINI_MODEL } from './env.js';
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

export const projectBriefSchema = z.object({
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
});

export type ProjectBrief = z.infer<typeof projectBriefSchema>;

export const cachedProjectBriefSchema = z.object({
  version: z.literal(1),
  repoName: z.string().min(1),
  fullName: z.string().min(1),
  generatedAt: z.string().min(1),
  source: z.enum(['gemini', 'fallback']),
  model: z.string().min(1),
  fallbackReason: z.string().optional(),
  brief: projectBriefSchema,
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
    if (!title && !metaDescription) {
      return null;
    }

    return {
      url: parsed.toString(),
      title,
      metaDescription,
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

  for (const manifest of manifestContents) {
    if (!manifest.content) continue;
    const lower = manifest.filePath.toLowerCase();
    if (lower.endsWith('package.json')) {
      pushStack(parsePackageJsonStack(manifest.content));
    } else if (lower.endsWith('requirements.txt')) {
      pushStack(parseRequirementsTxtStack(manifest.content));
    } else if (lower.endsWith('pyproject.toml')) {
      pushStack(parsePyprojectTomlStack(manifest.content));
    }
  }

  return {
    repoName: repo.name,
    fullName: repo.full_name,
    repoUrl: repo.html_url,
    description: repo.description?.trim() || null,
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

export function buildBriefSystemPrompt(voiceGuide: string): string {
  return [
    'You generate grounded, reusable project briefs for Muhammad Abdullah (BSCS student at NUST SEECS, full-stack developer) that downstream posts, cards, scripts, and videos will draw from.',
    '',
    'Brand Voice Reference:',
    voiceGuide,
    '',
    'Strict Brief Rules:',
    '- ONLY use facts explicitly supported by the repository metadata, README, manifests, tree summary, languages, recent commit titles, and optional live site metadata.',
    '- NEVER invent metrics, user counts, speedups, testimonials, features, or "live" deployment status not supported by the input.',
    '- features: 3 to 5 concise, factual features strictly supported by the repository data.',
    '- buildStory: strictly 2 to 3 sentences in first person describing what was built and how.',
    '- keyNumbers: ONLY numbers explicitly present in the provided data (e.g., file count, language percentages, commit count, or numbers explicitly stated in the README). Return an empty array [] if no meaningful numbers exist in the data.',
    `- contentAngles: MUST contain exactly 5 entries covering each type once: ${CONTENT_ANGLE_TYPES.join(', ')}.`,
    '- confidenceNote: explicitly call out anything uncertain, sparse, or missing from the repository data.',
  ].join('\n');
}

export function buildBriefUserPrompt(input: ProjectBriefInput): string {
  const languageBreakdown = formatLanguageBreakdown(input.languages);
  const readmeSnippet = truncateReadme(input.readme, MAX_BRIEF_README_CHARS);

  return [
    'Create a structured JSON project brief strictly grounded in the following repository data:',
    '',
    `Repository: ${input.fullName}`,
    `Repo URL: ${input.repoUrl}`,
    `Homepage URL: ${input.homepageUrl ?? 'None (do NOT claim the project is live)'}`,
    `Description: ${input.description ?? 'None provided'}`,
    `Primary Language: ${input.language ?? 'Not specified'}`,
    `Language Breakdown: ${languageBreakdown.length > 0 ? languageBreakdown.join(', ') : 'Not available'}`,
    `Topics: ${input.topics.length > 0 ? input.topics.join(', ') : 'None'}`,
    `Detected Stack (package.json / requirements): ${input.detectedStack.length > 0 ? input.detectedStack.join(', ') : 'None detected'}`,
    `Repo Tree Summary: ${input.treeSummary.totalFiles} files; top-level: ${input.treeSummary.topLevelEntries.join(', ') || 'none'}`,
    `Sample Paths: ${input.treeSummary.samplePaths.slice(0, 25).join(', ') || 'none'}`,
    `Recent Commit Titles (${input.recentCommitTitles.length}): ${input.recentCommitTitles.length > 0 ? input.recentCommitTitles.join(' | ') : 'None'}`,
    input.liveSiteMeta
      ? `Live Site HTTPS Metadata: title="${input.liveSiteMeta.title ?? ''}", metaDescription="${input.liveSiteMeta.metaDescription ?? ''}"`
      : 'Live Site HTTPS Metadata: Not fetched / unavailable',
    '',
    `README (up to ${MAX_BRIEF_README_CHARS} chars):`,
    '```markdown',
    readmeSnippet || '(No README content provided)',
    '```',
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
  return stack;
}

export function buildFallbackBrief(input: ProjectBriefInput): ProjectBrief {
  const title = formatRepoTitle(input.repoName);
  const techStack = deriveFallbackStack(input);
  const stackList = techStack.slice(0, 5).join(', ');
  const langBreakdown = formatLanguageBreakdown(input.languages);

  const summaryBase =
    input.description ||
    input.liveSiteMeta?.metaDescription ||
    `${title} is a ${input.language ?? 'software'} repository published at ${input.fullName}.`;

  const oneLiner =
    summaryBase.length > 200 ? `${summaryBase.slice(0, 197).trimEnd()}...` : summaryBase;

  const problem = input.description
    ? `Addresses the workflow covered by ${title}: ${oneLiner}`
    : `Provides a structured codebase for ${title} without relying on manual setup.`;

  const solution = input.homepageUrl
    ? `Implements ${title} using ${stackList}, with source code on GitHub and a linked site at ${input.homepageUrl}.`
    : `Implements ${title} using ${stackList}, with the source code published on GitHub at ${input.repoUrl}.`;

  const features: string[] = [];
  if (input.description) {
    features.push(`Core focus: ${input.description.slice(0, 180)}`);
  }
  if (techStack.length > 0) {
    features.push(`Built with ${stackList} based on repository manifests and language metadata.`);
  }
  if (input.treeSummary.topLevelEntries.length > 0) {
    features.push(
      `Organized repository layout including ${input.treeSummary.topLevelEntries.slice(0, 5).join(', ')}.`,
    );
  }
  if (input.homepageUrl) {
    features.push(`Includes a linked deployment at ${input.homepageUrl}.`);
  }
  if (input.recentCommitTitles.length > 0 && features.length < 5) {
    features.push(`Recent development milestones reflected in commits such as "${input.recentCommitTitles[0]}".`);
  }
  while (features.length < 3) {
    features.push(`Open-source codebase hosted publicly at ${input.repoUrl}.`);
  }

  const keyNumbers: string[] = [];
  if (input.treeSummary.totalFiles > 0) {
    keyNumbers.push(`${input.treeSummary.totalFiles} tracked files in the repository`);
  }
  if (langBreakdown.length > 0) {
    keyNumbers.push(`Language breakdown: ${langBreakdown.slice(0, 3).join(', ')}`);
  }
  if (input.recentCommitTitles.length > 0) {
    keyNumbers.push(`${input.recentCommitTitles.length} recent commit titles inspected`);
  }

  const buildStory = [
    `I put together ${title} using ${stackList} as part of my full-stack work while studying BSCS at NUST SEECS.`,
    input.homepageUrl
      ? `The codebase is tracked in ${input.fullName} and connected to a live site at ${input.homepageUrl}.`
      : `The codebase is tracked publicly in ${input.fullName} on GitHub for review and iteration.`,
  ].join(' ');

  const uncertainties: string[] = [];
  if (!input.description) uncertainties.push('no GitHub description provided');
  if (!input.readme.trim()) uncertainties.push('no README content found');
  if (!input.homepageUrl) uncertainties.push('no live homepage URL detected');
  if (input.detectedStack.length === 0) uncertainties.push('no package.json/requirements manifest detected');
  const confidenceNote =
    uncertainties.length > 0
      ? `Fallback brief generated strictly from available repo data; missing or sparse signals: ${uncertainties.join(', ')}.`
      : 'Fallback brief generated deterministically from repo metadata, README, manifests, and live site metadata; no external user metrics are claimed.';

  return {
    oneLiner,
    problem,
    solution,
    features: features.slice(0, 5),
    techStack,
    targetAudience: `Developers and users looking for ${title} or inspecting practical ${input.language ?? 'full-stack'} implementations.`,
    buildStory,
    keyNumbers,
    contentAngles: [
      {
        type: 'launch',
        hook: `Introducing ${title}`,
        angle: `Share what ${title} does (${oneLiner}) and point readers to ${input.homepageUrl ?? input.repoUrl}.`,
      },
      {
        type: 'behind-the-scenes',
        hook: `How ${title} is structured under the hood`,
        angle: `Walk through the repository organization (${input.treeSummary.topLevelEntries.slice(0, 4).join(', ') || input.repoName}) and recent commits.`,
      },
      {
        type: 'tech-deep-dive',
        hook: `Stack choices behind ${title}`,
        angle: `Break down how ${stackList} fit together in ${input.fullName} based on the codebase manifests.`,
      },
      {
        type: 'lesson-learned',
        hook: `Practical lessons from shipping ${title}`,
        angle: `Reflect on scoping and documenting ${title} cleanly while balancing BSCS coursework at NUST SEECS.`,
      },
      {
        type: 'demo',
        hook: `Quick walkthrough of ${title}`,
        angle: input.homepageUrl
          ? `Show the main flow live on ${input.homepageUrl} alongside the repository structure.`
          : `Walk through the source code and setup steps directly in ${input.repoUrl}.`,
      },
    ],
    confidenceNote,
  };
}

interface GeminiResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{ text?: string }>;
    };
  }>;
  error?: { message?: string };
}

async function callGeminiBriefApi(
  model: string,
  apiKey: string,
  systemPrompt: string,
  contents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }>,
  fetchFn: FetchLike,
): Promise<string> {
  const url = `${GEMINI_API_BASE}/models/${encodeURIComponent(model)}:generateContent`;

  let response: Response;
  try {
    response = await fetchFn(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: systemPrompt }],
        },
        contents,
        generationConfig: {
          temperature: 0.3,
          responseMimeType: 'application/json',
          responseSchema: GEMINI_BRIEF_RESPONSE_SCHEMA,
        },
      }),
    });
  } catch (error) {
    throw new Error(`Gemini brief API network error: ${redactErrorMessage(error, process.env, [apiKey])}`);
  }

  if (!response.ok) {
    let details = '';
    try {
      const errBody = (await response.json()) as GeminiResponse;
      if (errBody.error?.message) {
        details = `: ${redactText(errBody.error.message, process.env, [apiKey])}`;
      }
    } catch {
      // Ignore non-JSON body
    }
    throw new Error(`Gemini brief API failed with HTTP ${response.status}${details}`);
  }

  const payload = (await response.json()) as GeminiResponse;
  const text = (payload.candidates?.[0]?.content?.parts ?? [])
    .map((p) => (typeof p.text === 'string' ? p.text : ''))
    .join('')
    .trim();

  if (!text) {
    throw new Error('Gemini brief response contained empty text.');
  }
  return text;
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
  voiceGuide?: string;
  voiceGuidePath?: string;
  fetchFn?: FetchLike;
}

export interface GenerateBriefResult {
  brief: ProjectBrief;
  source: 'gemini' | 'fallback';
  model: string;
  attempts: number;
  fallbackReason?: string;
}

export async function generateBrief(
  input: ProjectBriefInput,
  options: GenerateBriefOptions = {},
): Promise<GenerateBriefResult> {
  const model = options.model?.trim() || DEFAULT_GEMINI_MODEL;
  const apiKey = options.apiKey?.trim();
  const fetchFn = options.fetchFn ?? fetch;

  if (!apiKey) {
    return {
      brief: buildFallbackBrief(input),
      source: 'fallback',
      model,
      attempts: 0,
      fallbackReason: 'GEMINI_API_KEY is not set; using deterministic fallback brief.',
    };
  }

  const voiceGuide = options.voiceGuide ?? (await loadVoiceGuide(options.voiceGuidePath));
  const systemPrompt = buildBriefSystemPrompt(voiceGuide);
  const userPrompt = buildBriefUserPrompt(input);

  let firstRawText: string;
  try {
    firstRawText = await callGeminiBriefApi(
      model,
      apiKey,
      systemPrompt,
      [{ role: 'user', parts: [{ text: userPrompt }] }],
      fetchFn,
    );
  } catch (error) {
    return {
      brief: buildFallbackBrief(input),
      source: 'fallback',
      model,
      attempts: 1,
      fallbackReason: redactErrorMessage(error, process.env, [apiKey]),
    };
  }

  const firstValidation = validateBriefJson(firstRawText);
  if (firstValidation.success) {
    return {
      brief: firstValidation.data,
      source: 'gemini',
      model,
      attempts: 1,
    };
  }

  // Retry once with exact Zod validation feedback
  const retryFeedback = [
    'Your previous JSON brief failed validation. Fix ONLY these errors while staying strictly grounded in the repo data:',
    ...firstValidation.errors.map((e) => `- ${e}`),
  ].join('\n');

  let retryRawText: string;
  try {
    retryRawText = await callGeminiBriefApi(
      model,
      apiKey,
      systemPrompt,
      [
        { role: 'user', parts: [{ text: userPrompt }] },
        { role: 'model', parts: [{ text: firstRawText }] },
        { role: 'user', parts: [{ text: retryFeedback }] },
      ],
      fetchFn,
    );
  } catch (error) {
    return {
      brief: buildFallbackBrief(input),
      source: 'fallback',
      model,
      attempts: 2,
      fallbackReason: `Retry failed after invalid output (${firstValidation.errors.join('; ')}): ${redactErrorMessage(error, process.env, [apiKey])}`,
    };
  }

  const retryValidation = validateBriefJson(retryRawText);
  if (retryValidation.success) {
    return {
      brief: retryValidation.data,
      source: 'gemini',
      model,
      attempts: 2,
    };
  }

  return {
    brief: buildFallbackBrief(input),
    source: 'fallback',
    model,
    attempts: 2,
    fallbackReason: `Gemini brief failed validation after retry: ${retryValidation.errors.join('; ')}`,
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
    return validated.success ? validated.data : null;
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

  const generated = await generateBrief(input, options);
  const cached: CachedProjectBrief = {
    version: 1,
    repoName: sanitizeRepoSlug(input.repoName),
    fullName: input.fullName,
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
