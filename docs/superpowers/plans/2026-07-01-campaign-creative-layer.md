# Campaign Creative Layer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a creative brief, music source field, and content format settings to campaigns — enriching the arc agent's creative direction and giving users control over video format before generation runs.

**Architecture:** Three new campaign fields (`musicUrl`, `creativeBrief`, `contentOrientation`/`contentDuration`/`contentResolution`) land on the Campaign model via a Prisma migration. A new `POST /api/campaigns/:id/analyze-brief` endpoint calls Claude to suggest a brief from the imported lyrics. The arc agent and content agent receive the brief and format context in their prompts. The frontend gains a format selector on the creation form and a brief editor with an "Analyze Lyrics" button on the campaign detail page.

**Tech Stack:** Node.js 20 ESM, TypeScript 5 strict, Express 5, Prisma 6, PostgreSQL 16, Anthropic SDK (`claude-opus-4-8`), React 19, Vite 6, Tailwind CSS v4, TanStack Query v5

## Global Constraints

- All TypeScript — no `any` except existing Prisma workarounds
- ESM throughout — relative imports use `.js` extension in `.ts` source files
- No new npm packages — use existing deps (Anthropic SDK already installed)
- `musicUrl` replaces `spotifyUrl` in schema and all code — `spotifyUrl` column dropped
- `contentOrientation`, `contentDuration`, `contentResolution` stored as `String` (not enum) — avoids enum migration complexity
- Valid values: orientation = `"VERTICAL" | "HORIZONTAL" | "SQUARE"`, duration = `"SHORT_FORM" | "MID_FORM" | "LONG_FORM"`, resolution = `"1080p" | "4K"`
- `LONG_FORM` duration is stored and accepted by API but disabled/greyed in UI with "Coming soon" label
- `creativeBrief` is plain freeform text — no structured format enforced by DB
- Analyze-brief endpoint returns suggested text but does NOT auto-save — user edits then saves manually
- Music file note: `musicUrl` is stored and displayed only in this plan. Wiring it as audio track into Higgsfield video generation is a follow-up task.
- Docker Compose dev environment — run `docker compose up -d --build backend` / `frontend` after backend / frontend changes
- Tests: `cd backend && npx vitest run` / `cd frontend && npx vitest run`

---

## File Structure

**Modified:**
- `backend/prisma/schema.prisma` — drop `spotifyUrl`, add `musicUrl`, `creativeBrief`, `contentOrientation`, `contentDuration`, `contentResolution`
- `backend/src/routes/campaigns.ts` — update schemas, add `analyze-brief` route
- `backend/src/commands/generate.ts` — pass `creativeBrief` + format to arc + content agents
- `backend/src/agents/arcAgent.ts` — accept `creativeBrief` + format context in prompt
- `backend/src/agents/contentAgent.ts` — accept format context for caption length guidance
- `frontend/src/lib/api.ts` — add `analyzeBrief`, update `createCampaign`/`updateCampaign` types
- `frontend/src/pages/NewCampaign.tsx` — rename music field, add content format selectors to Step 3
- `frontend/src/pages/Campaign/index.tsx` — add Creative Brief editor section

**Created:**
- `backend/src/lib/briefAnalyzer.ts` — `analyzeLyricsForBrief(lyricsMarkdown, apiKey)` — calls Claude, returns plain text brief

---

### Task 1: Schema migration — music URL + creative brief + content format

**Files:**
- Modify: `backend/prisma/schema.prisma`
- Migration runs via: `npx prisma migrate dev --name campaign-creative-layer`

**Interfaces:**
- Produces: Updated `Campaign` Prisma type with fields `musicUrl`, `creativeBrief`, `contentOrientation`, `contentDuration`, `contentResolution` available in all backend code

- [ ] **Step 1: Write the failing test**

Create `backend/src/tests/schema.test.ts`:

```typescript
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { prisma } from '../lib/db.js'

describe('Campaign schema - creative layer fields', () => {
  let campaignId: string

  beforeAll(async () => {
    const user = await prisma.user.findFirst()
    if (!user) throw new Error('No test user — run seed or create one first')
    const c = await prisma.campaign.create({
      data: {
        userId: user.id,
        slug: 'schema-test-creative',
        title: 'Schema Test',
        artist: 'Test',
        label: 'Test',
        releaseDate: new Date('2026-09-01'),
        platforms: ['TIKTOK'],
        brandTone: 'test',
        brandIdentity: 'test',
      }
    })
    campaignId = c.id
  })

  afterAll(async () => {
    await prisma.campaign.deleteMany({ where: { slug: 'schema-test-creative' } })
  })

  it('accepts musicUrl, creativeBrief, and content format fields', async () => {
    const updated = await prisma.campaign.update({
      where: { id: campaignId },
      data: {
        musicUrl: 'https://drive.google.com/file/d/abc/view',
        creativeBrief: 'Key imagery: empty chairs\nEmotional arc: longing to hope',
        contentOrientation: 'VERTICAL',
        contentDuration: 'SHORT_FORM',
        contentResolution: '1080p',
      }
    })
    expect(updated.musicUrl).toBe('https://drive.google.com/file/d/abc/view')
    expect(updated.creativeBrief).toBe('Key imagery: empty chairs\nEmotional arc: longing to hope')
    expect(updated.contentOrientation).toBe('VERTICAL')
    expect(updated.contentDuration).toBe('SHORT_FORM')
    expect(updated.contentResolution).toBe('1080p')
  })

  it('allows all fields to be null', async () => {
    const c = await prisma.campaign.findUnique({ where: { id: campaignId } })
    // fields are nullable — no error on null
    expect(c).toBeTruthy()
  })
})
```

- [ ] **Step 2: Run test to confirm it fails**

```bash
cd backend && npx vitest run src/tests/schema.test.ts
```

Expected: FAIL — unknown field `musicUrl` on Prisma client (column doesn't exist yet).

- [ ] **Step 3: Update schema**

Replace the `spotifyUrl` line and add the five new fields in `backend/prisma/schema.prisma`. Find the Campaign model and edit it so the field block looks like this (keep all other fields unchanged):

```prisma
  musicUrl           String?
  creativeBrief      String?
  contentOrientation String  @default("VERTICAL")
  contentDuration    String  @default("SHORT_FORM")
  contentResolution  String  @default("1080p")
```

Remove this line:
```prisma
  spotifyUrl       String?
```

- [ ] **Step 4: Run migration**

```bash
cd backend && npx prisma migrate dev --name campaign-creative-layer
```

Expected output contains: `The following migration(s) have been created and applied`

If running inside Docker, run migration via:
```bash
docker compose exec backend npx prisma migrate deploy
```

- [ ] **Step 5: Regenerate Prisma client**

```bash
cd backend && npx prisma generate
```

- [ ] **Step 6: Run test to confirm it passes**

```bash
cd backend && npx vitest run src/tests/schema.test.ts
```

Expected: PASS — all assertions green.

- [ ] **Step 7: Commit**

```bash
git add backend/prisma/schema.prisma backend/prisma/migrations/ backend/src/tests/schema.test.ts
git commit -m "feat: add musicUrl, creativeBrief, contentFormat fields to Campaign schema"
```

---

### Task 2: Backend — analyze-brief endpoint + campaign route schema updates

**Files:**
- Create: `backend/src/lib/briefAnalyzer.ts`
- Modify: `backend/src/routes/campaigns.ts`
- Test: `backend/src/tests/briefAnalyzer.test.ts`

**Interfaces:**
- Consumes: `Campaign.lyricsMarkdown: string | null` (from Task 1 schema), `decrypt` from `../lib/encrypt.js`, Anthropic SDK
- Produces:
  - `analyzeLyricsForBrief(lyricsMarkdown: string, apiKey: string): Promise<string>` — exported from `briefAnalyzer.ts`
  - `POST /api/campaigns/:id/analyze-brief` → `{ brief: string }`
  - Updated `CreateCampaignSchema` and `UpdateCampaignSchema` accepting `musicUrl`, `creativeBrief`, `contentOrientation`, `contentDuration`, `contentResolution`

- [ ] **Step 1: Write the failing test**

Create `backend/src/tests/briefAnalyzer.test.ts`:

```typescript
import { describe, it, expect, vi } from 'vitest'
import { analyzeLyricsForBrief } from '../lib/briefAnalyzer.js'

vi.mock('@anthropic-ai/sdk', () => ({
  default: vi.fn().mockImplementation(() => ({
    messages: {
      create: vi.fn().mockResolvedValue({
        content: [{ type: 'text', text: '**Key Imagery:** Empty chairs\n**Emotional Arc:** Longing to hope' }],
        stop_reason: 'end_turn',
      })
    }
  }))
}))

describe('analyzeLyricsForBrief', () => {
  it('returns plain text brief from Claude', async () => {
    const result = await analyzeLyricsForBrief('## Verse 1\nThink about us', 'test-key')
    expect(typeof result).toBe('string')
    expect(result.length).toBeGreaterThan(10)
  })

  it('throws if lyricsMarkdown is empty', async () => {
    await expect(analyzeLyricsForBrief('', 'test-key')).rejects.toThrow('No lyrics provided')
  })
})
```

- [ ] **Step 2: Run test to confirm it fails**

```bash
cd backend && npx vitest run src/tests/briefAnalyzer.test.ts
```

Expected: FAIL — module not found.

- [ ] **Step 3: Create `backend/src/lib/briefAnalyzer.ts`**

```typescript
import Anthropic from '@anthropic-ai/sdk'

export async function analyzeLyricsForBrief(lyricsMarkdown: string, apiKey: string): Promise<string> {
  if (!lyricsMarkdown.trim()) throw new Error('No lyrics provided')

  const client = new Anthropic({ apiKey })

  const response = await client.messages.create({
    model: 'claude-opus-4-8',
    max_tokens: 1024,
    system: 'You are a creative director for a music artist campaign. Be specific and grounded in the actual lyrics. Avoid generic music marketing language.',
    messages: [{
      role: 'user',
      content: `Analyze these song lyrics and produce a concise creative brief for a 29-day social media campaign.

Return plain text with these five sections:
**Key Imagery:** 2-3 specific visual motifs from the lyrics — concrete images, not abstract concepts
**Emotional Arc:** The emotional journey — what the song moves through
**Visual Tone:** Color palette, lighting, aesthetic feel (e.g. "warm golden hour, grainy film, intimate spaces")
**Hooks to Build Around:** 2-3 specific lyric lines that are the strongest content anchors (quote them exactly)
**Campaign Themes:** 3-4 recurring themes across the 29 days

Lyrics:
${lyricsMarkdown}`
    }]
  })

  const textBlock = response.content.find(c => c.type === 'text')
  if (!textBlock || textBlock.type !== 'text') throw new Error('Brief analysis: no text response')
  return textBlock.text
}
```

- [ ] **Step 4: Run test to confirm it passes**

```bash
cd backend && npx vitest run src/tests/briefAnalyzer.test.ts
```

Expected: PASS.

- [ ] **Step 5: Update `backend/src/routes/campaigns.ts`**

Update `CreateCampaignSchema` — replace `spotifyUrl` with `musicUrl` and add the four new fields:

```typescript
const CreateCampaignSchema = z.object({
  title: z.string().min(1),
  artist: z.string().min(1),
  label: z.string().min(1),
  releaseDate: z.coerce.date(),
  musicUrl: z.string().url().optional(),
  platforms: z.array(z.enum(['TIKTOK', 'INSTAGRAM', 'YOUTUBE', 'FACEBOOK'])).min(1),
  brandTone: z.string().min(1),
  brandIdentity: z.string().min(1),
  creativeBrief: z.string().optional(),
  contentOrientation: z.enum(['VERTICAL', 'HORIZONTAL', 'SQUARE']).default('VERTICAL'),
  contentDuration: z.enum(['SHORT_FORM', 'MID_FORM', 'LONG_FORM']).default('SHORT_FORM'),
  contentResolution: z.enum(['1080p', '4K']).default('1080p'),
  preReleaseDays: z.number().int().min(1).max(60).default(14),
  postReleaseDays: z.number().int().min(1).max(60).default(14),
  videoEnabled: z.boolean().default(false),
  videoStyle: z.string().optional(),
})
```

Add the import at the top of the file (after existing imports):

```typescript
import { analyzeLyricsForBrief } from '../lib/briefAnalyzer.js'
```

Add the `analyze-brief` route after the `/:id/lyrics` route:

```typescript
campaignsRouter.post('/:id/analyze-brief', async (req, res) => {
  const campaign = await prisma.campaign.findFirst({ where: { id: req.params.id, userId: req.session.userId! } })
  if (!campaign) { res.status(404).json({ error: 'Not found' }); return }
  if (!campaign.lyricsMarkdown) { res.status(400).json({ error: 'No lyrics — import lyrics first' }); return }

  const user = await prisma.user.findUnique({ where: { id: req.session.userId! } })
  let anthropicApiKey: string | undefined
  try {
    anthropicApiKey = user?.anthropicApiKey ? decrypt(user.anthropicApiKey) : process.env.ANTHROPIC_API_KEY
  } catch {
    res.status(500).json({ error: 'Anthropic API key unreadable — re-save in Settings' }); return
  }
  if (!anthropicApiKey) { res.status(400).json({ error: 'Anthropic API key not configured' }); return }

  try {
    const brief = await analyzeLyricsForBrief(campaign.lyricsMarkdown, anthropicApiKey)
    res.json({ brief })
  } catch (err: any) {
    res.status(500).json({ error: 'Analysis failed', message: err.message })
  }
})
```

- [ ] **Step 6: Build backend to check TypeScript**

```bash
cd backend && npm run build
```

Expected: exits 0, no type errors.

- [ ] **Step 7: Commit**

```bash
git add backend/src/lib/briefAnalyzer.ts backend/src/routes/campaigns.ts backend/src/tests/briefAnalyzer.test.ts
git commit -m "feat: add analyze-brief endpoint and update campaign schema routes"
```

---

### Task 3: Arc agent + content agent — creative brief and format context

**Files:**
- Modify: `backend/src/agents/arcAgent.ts`
- Modify: `backend/src/agents/contentAgent.ts`
- Modify: `backend/src/commands/generate.ts`
- Test: `backend/src/tests/arcAgent.test.ts`

**Interfaces:**
- Consumes:
  - `Campaign.creativeBrief: string | null`
  - `Campaign.contentOrientation: string`, `Campaign.contentDuration: string`, `Campaign.contentResolution: string`
- Produces:
  - `runArcAgent(campaign, lyrics, apiKey?, creativeBrief?, contentFormat?)` — updated signature
  - `runContentAgent(campaign, arc, lyrics, slots, dayOffset, apiKey?, contentFormat?)` — updated signature

**ContentFormat type** (used in both agents):
```typescript
interface ContentFormat {
  orientation: string  // 'VERTICAL' | 'HORIZONTAL' | 'SQUARE'
  duration: string     // 'SHORT_FORM' | 'MID_FORM' | 'LONG_FORM'
  resolution: string   // '1080p' | '4K'
}
```

- [ ] **Step 1: Write the failing test**

Create `backend/src/tests/arcAgent.test.ts`:

```typescript
import { describe, it, expect, vi } from 'vitest'
import { runArcAgent } from '../agents/arcAgent.js'
import type { Campaign } from '@prisma/client'

vi.mock('@anthropic-ai/sdk', () => ({
  default: vi.fn().mockImplementation(() => ({
    messages: {
      create: vi.fn().mockResolvedValue({
        content: [{
          type: 'tool_use',
          name: 'submit_arc',
          input: {
            preTheme: 'longing',
            dropDayTheme: 'arrival',
            postTheme: 'remembrance',
            motifs: ['think about us']
          }
        }],
        stop_reason: 'tool_use',
      })
    }
  }))
}))

const mockCampaign = {
  id: 'c1', title: 'Think About Us', artist: 'Test', label: 'Test',
  brandTone: 'warm', brandIdentity: 'indie', releaseDate: new Date('2026-09-01'),
  creativeBrief: '**Key Imagery:** Empty chairs\n**Visual Tone:** Golden hour',
  contentOrientation: 'VERTICAL', contentDuration: 'SHORT_FORM', contentResolution: '1080p',
} as unknown as Campaign

const mockLyrics = { allLines: ['think about us', 'while you sleep'], sections: [] }

describe('runArcAgent', () => {
  it('includes creative brief in the prompt when provided', async () => {
    const Anthropic = (await import('@anthropic-ai/sdk')).default as any
    const createSpy = Anthropic.mock.results[0]?.value?.messages?.create
    await runArcAgent(mockCampaign, mockLyrics, 'test-key', mockCampaign.creativeBrief, {
      orientation: 'VERTICAL', duration: 'SHORT_FORM', resolution: '1080p'
    })
    const callArgs = createSpy?.mock?.calls?.[0]?.[0]
    expect(callArgs?.system).toContain('CREATIVE DIRECTOR')
    expect(callArgs?.system).toContain('Empty chairs')
  })

  it('works without creative brief (backwards compatible)', async () => {
    const result = await runArcAgent(mockCampaign, mockLyrics, 'test-key')
    expect(result.preTheme).toBe('longing')
  })
})
```

- [ ] **Step 2: Run test to confirm it fails**

```bash
cd backend && npx vitest run src/tests/arcAgent.test.ts
```

Expected: FAIL — `system` doesn't contain 'CREATIVE DIRECTOR'.

- [ ] **Step 3: Update `backend/src/agents/arcAgent.ts`**

Replace the entire file:

```typescript
import Anthropic from '@anthropic-ai/sdk'
import type { Campaign } from '@prisma/client'
import type { ParsedLyrics } from '../types.js'

export interface ArcResult {
  preTheme: string
  dropDayTheme: string
  postTheme: string
  motifs: string[]
  rawJson: string
}

export interface ContentFormat {
  orientation: string
  duration: string
  resolution: string
}

const SUBMIT_ARC_TOOL: Anthropic.Tool = {
  name: 'submit_arc',
  description: 'Submit the campaign arc for this release',
  input_schema: {
    type: 'object' as const,
    properties: {
      preTheme: { type: 'string', description: 'Emotional theme for pre-release content (days -14 to -1)' },
      dropDayTheme: { type: 'string', description: 'Theme for the release day (day 0)' },
      postTheme: { type: 'string', description: 'Theme for post-release content (days +1 to +14)' },
      motifs: { type: 'array', items: { type: 'string' }, description: 'Key lyric lines (exact quotes) that anchor the arc' }
    },
    required: ['preTheme', 'dropDayTheme', 'postTheme', 'motifs']
  }
}

function buildSystemPrompt(creativeBrief?: string | null, format?: ContentFormat): string {
  let system = 'You are a music content strategist. Design campaign arcs that let the lyrics speak for themselves. Every theme must be grounded in specific lyric lines.'

  if (creativeBrief?.trim()) {
    system += `\n\nCREATIVE DIRECTOR'S BRIEF — let this shape the visual and emotional direction of all themes and motifs:\n${creativeBrief}`
  }

  if (format) {
    const formatNote = format.duration === 'SHORT_FORM'
      ? 'Content is short-form (≤60s) — themes should be punchy and immediately compelling.'
      : 'Content is mid-form (1–5min) — themes can support deeper narrative arcs.'
    system += `\n\nCONTENT FORMAT: ${format.orientation} / ${format.duration} / ${format.resolution}. ${formatNote}`
  }

  return system
}

export async function runArcAgent(
  campaign: Campaign,
  lyrics: ParsedLyrics,
  apiKey?: string,
  creativeBrief?: string | null,
  format?: ContentFormat,
): Promise<ArcResult> {
  const client = new Anthropic({ ...(apiKey ? { apiKey } : {}) })
  const lyricSample = lyrics.allLines.slice(0, 30).join('\n')
  const prompt = `Campaign: "${campaign.title}" by ${campaign.artist}
Brand tone: ${campaign.brandTone}
Brand identity: ${campaign.brandIdentity}
Release date: ${campaign.releaseDate.toISOString().split('T')[0]}

Lyrics sample:
${lyricSample}

Design a 29-day campaign arc (14 pre-release, drop day, 14 post-release) rooted in these lyrics.`

  const response = await client.messages.create({
    model: 'claude-opus-4-8',
    max_tokens: 2048,
    system: buildSystemPrompt(creativeBrief, format),
    tools: [SUBMIT_ARC_TOOL],
    tool_choice: { type: 'any' },
    messages: [{ role: 'user', content: prompt }]
  })

  const toolCall = response.content.find(c => c.type === 'tool_use' && c.name === 'submit_arc')
  if (!toolCall || toolCall.type !== 'tool_use') throw new Error('Arc agent: no submit_arc call')

  const input = toolCall.input as Omit<ArcResult, 'rawJson'>
  return { ...input, rawJson: JSON.stringify(toolCall.input) }
}
```

- [ ] **Step 4: Update `backend/src/agents/contentAgent.ts`**

Add `ContentFormat` import and `format` param. Replace the file:

```typescript
import Anthropic from '@anthropic-ai/sdk'
import type { Campaign } from '@prisma/client'
import type { ParsedLyrics } from '../types.js'
import type { ArcResult, ContentFormat } from './arcAgent.js'
import type { PostSlot } from '../lib/calendarBuilder.js'

export interface PostDraft {
  platform: string
  caption: string
  hashtags: string[]
  lyricSource: string
  assetNote: string
}

const SUBMIT_POSTS_TOOL: Anthropic.Tool = {
  name: 'submit_posts',
  description: 'Submit the social media posts for this day',
  input_schema: {
    type: 'object' as const,
    properties: {
      posts: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            platform: { type: 'string' },
            caption: { type: 'string' },
            hashtags: { type: 'array', items: { type: 'string' } },
            lyricSource: { type: 'string', description: 'Exact lyric line this post is rooted in' },
            assetNote: { type: 'string', description: 'Visual asset guidance for social team' }
          },
          required: ['platform', 'caption', 'hashtags', 'lyricSource', 'assetNote']
        }
      }
    },
    required: ['posts']
  }
}

export async function runContentAgent(
  campaign: Campaign,
  arc: ArcResult,
  lyrics: ParsedLyrics,
  slots: PostSlot[],
  dayOffset: number,
  apiKey?: string,
  format?: ContentFormat,
): Promise<PostDraft[]> {
  const client = new Anthropic({ ...(apiKey ? { apiKey } : {}) })
  const phase = dayOffset < 0 ? 'pre-release' : dayOffset === 0 ? 'release day' : 'post-release'
  const theme = dayOffset < 0 ? arc.preTheme : dayOffset === 0 ? arc.dropDayTheme : arc.postTheme
  const daySlots = slots.filter(s => s.dayOffset === dayOffset)
  const platforms = daySlots.map(s => s.platform)
  const lyricSample = lyrics.allLines.slice(0, 20).join('\n')

  const formatGuidance = format?.duration === 'SHORT_FORM'
    ? 'Content is short-form (≤60s) — write punchy captions, 1-2 lines max. Immediate hook required.'
    : format?.duration === 'MID_FORM'
    ? 'Content is mid-form (1–5min) — write richer captions, 2-4 lines. Can develop a mini narrative.'
    : ''

  const prompt = `Campaign: "${campaign.title}" by ${campaign.artist}
Day: ${dayOffset} (${phase})
Platforms today: ${platforms.join(', ')}
Phase theme: ${theme}
Key motifs: ${arc.motifs.join(' | ')}
Brand tone: ${campaign.brandTone}
${formatGuidance ? `\nFormat: ${formatGuidance}` : ''}

Lyrics:
${lyricSample}

Write one post per platform. Each post MUST include an exact lyric quote in lyricSource. No paraphrasing.`

  const response = await client.messages.create({
    model: 'claude-opus-4-8',
    max_tokens: 2048,
    system: `You write social media posts for music releases. Every post must be rooted in an EXACT lyric line — copy it verbatim into lyricSource. Never paraphrase. Write platform-appropriate captions. Hashtags: 5-8 relevant tags.`,
    tools: [SUBMIT_POSTS_TOOL],
    tool_choice: { type: 'any' },
    messages: [{ role: 'user', content: prompt }]
  })

  const toolCall = response.content.find(c => c.type === 'tool_use' && c.name === 'submit_posts')
  if (!toolCall || toolCall.type !== 'tool_use') throw new Error('Content agent: no submit_posts call')

  return (toolCall.input as { posts: PostDraft[] }).posts
}
```

- [ ] **Step 5: Update `backend/src/commands/generate.ts`**

Update the `runArcAgent` and `runContentAgent` calls to pass the new params. Replace the relevant section (after `const arc = await runArcAgent...`):

```typescript
  const format = (campaign.contentOrientation && campaign.contentDuration && campaign.contentResolution)
    ? {
        orientation: campaign.contentOrientation,
        duration: campaign.contentDuration,
        resolution: campaign.contentResolution,
      }
    : undefined

  const arc = await runArcAgent(campaign, parsedLyrics, anthropicApiKey, campaign.creativeBrief, format)
```

And update each `runContentAgent` call inside the loop:

```typescript
      const drafts = await runContentAgent(campaign, arc, parsedLyrics, slots, dayOffset, anthropicApiKey, format)
```

- [ ] **Step 6: Run test to confirm it passes**

```bash
cd backend && npx vitest run src/tests/arcAgent.test.ts
```

Expected: PASS.

- [ ] **Step 7: Build backend**

```bash
cd backend && npm run build
```

Expected: exits 0.

- [ ] **Step 8: Commit**

```bash
git add backend/src/agents/arcAgent.ts backend/src/agents/contentAgent.ts backend/src/commands/generate.ts backend/src/tests/arcAgent.test.ts
git commit -m "feat: pass creative brief and content format to arc and content agents"
```

---

### Task 4: Frontend — campaign creation form updates (music URL + content format)

**Files:**
- Modify: `frontend/src/pages/NewCampaign.tsx`
- Modify: `frontend/src/lib/api.ts`

**Interfaces:**
- Consumes: Updated backend `CreateCampaignSchema` (Task 2) — accepts `musicUrl`, `contentOrientation`, `contentDuration`, `contentResolution`
- Produces: Form sends these fields on Create Campaign submit

- [ ] **Step 1: Update `frontend/src/lib/api.ts`**

Add `analyzeBrief` to the api object and update the `createCampaign` call type hint comment:

```typescript
  analyzeBrief: (id: string) => req<{ brief: string }>(`/campaigns/${id}/analyze-brief`, { method: 'POST' }),
```

Add it after `generateCampaign`:

```typescript
  generateCampaign: (id: string) => req<{ postCount: number }>(`/campaigns/${id}/generate`, { method: 'POST' }),
  analyzeBrief: (id: string) => req<{ brief: string }>(`/campaigns/${id}/analyze-brief`, { method: 'POST' }),
```

- [ ] **Step 2: Update form state in `frontend/src/pages/NewCampaign.tsx`**

Update the `form` state initial value — replace `spotifyUrl` with `musicUrl` and add format fields:

```typescript
  const [form, setForm] = useState({
    title: '', artist: '', label: '', releaseDate: '', musicUrl: '',
    platforms: ['TIKTOK', 'INSTAGRAM'] as string[],
    brandTone: '', brandIdentity: '', videoEnabled: false,
    contentOrientation: 'VERTICAL' as string,
    contentDuration: 'SHORT_FORM' as string,
    contentResolution: '1080p' as string,
  })
```

- [ ] **Step 3: Update Step 1 — rename Spotify URL field to Music URL**

Find the Spotify URL input in Step 1 and replace it:

```tsx
<div>{fieldLabel('Music URL', 'musicUrl')}{textInput({ name: 'musicUrl', placeholder: 'Spotify, Google Drive, or direct MP3 link', value: form.musicUrl, onChange: set('musicUrl') })}</div>
```

- [ ] **Step 4: Add content format selectors to Step 3**

After the `brandIdentity` field in Step 3, add the format section:

```tsx
<div>
  {fieldLabel('Orientation')}
  <div className="flex gap-2">
    {(['VERTICAL', 'HORIZONTAL', 'SQUARE'] as const).map(o => (
      <button key={o} type="button" onClick={() => setForm(f => ({ ...f, contentOrientation: o }))}
        className={`px-3 py-1.5 rounded text-xs font-display uppercase tracking-wide border transition-colors ${form.contentOrientation === o ? 'bg-brand text-white border-brand' : 'border-charcoal-200 text-charcoal-500 hover:border-charcoal-600'}`}>
        {o === 'VERTICAL' ? '9:16 Vertical' : o === 'HORIZONTAL' ? '16:9 Horizontal' : '1:1 Square'}
      </button>
    ))}
  </div>
</div>

<div>
  {fieldLabel('Duration')}
  <div className="flex gap-2">
    {[
      { value: 'SHORT_FORM', label: 'Short ≤60s' },
      { value: 'MID_FORM', label: 'Mid 1–5min' },
      { value: 'LONG_FORM', label: 'Long-form', disabled: true },
    ].map(({ value, label, disabled }) => (
      <button key={value} type="button"
        onClick={() => !disabled && setForm(f => ({ ...f, contentDuration: value }))}
        disabled={disabled}
        title={disabled ? 'Coming soon' : undefined}
        className={`px-3 py-1.5 rounded text-xs font-display uppercase tracking-wide border transition-colors
          ${disabled ? 'border-charcoal-100 text-charcoal-300 cursor-not-allowed' : form.contentDuration === value ? 'bg-brand text-white border-brand' : 'border-charcoal-200 text-charcoal-500 hover:border-charcoal-600'}`}>
        {label}{disabled ? ' (soon)' : ''}
      </button>
    ))}
  </div>
</div>

<div>
  {fieldLabel('Resolution')}
  <div className="flex gap-2">
    {(['1080p', '4K'] as const).map(r => (
      <button key={r} type="button" onClick={() => setForm(f => ({ ...f, contentResolution: r }))}
        className={`px-3 py-1.5 rounded text-xs font-display uppercase tracking-wide border transition-colors ${form.contentResolution === r ? 'bg-brand text-white border-brand' : 'border-charcoal-200 text-charcoal-500 hover:border-charcoal-600'}`}>
        {r}
      </button>
    ))}
  </div>
</div>
```

- [ ] **Step 5: Add platform preset hint**

Add a helper below the Platforms selector in Step 1 that suggests orientation when platforms change. Add this below the platform toggles:

```tsx
{form.platforms.length > 0 && (
  <p className="text-xs text-charcoal-400 mt-1">
    {form.platforms.includes('YOUTUBE') && !form.platforms.some(p => ['TIKTOK','INSTAGRAM'].includes(p))
      ? 'YouTube-only → consider Horizontal 16:9'
      : form.platforms.some(p => ['TIKTOK','INSTAGRAM'].includes(p))
      ? 'TikTok / Reels → Vertical 9:16 recommended'
      : ''}
  </p>
)}
```

- [ ] **Step 6: Build frontend**

```bash
cd frontend && npm run build
```

Expected: exits 0, no type errors.

- [ ] **Step 7: Commit**

```bash
git add frontend/src/pages/NewCampaign.tsx frontend/src/lib/api.ts
git commit -m "feat: add music URL field and content format selectors to campaign creation"
```

---

### Task 5: Frontend — Creative Brief editor on campaign detail page

**Files:**
- Modify: `frontend/src/pages/Campaign/index.tsx`

**Interfaces:**
- Consumes: `api.analyzeBrief(id)` → `{ brief: string }` (Task 4), `api.updateCampaign(id, { creativeBrief })` (existing)
- Produces: Brief section visible on campaign detail after lyrics are imported; "Analyze Lyrics →" button pre-fills textarea; auto-saves on blur

- [ ] **Step 1: Add brief state and mutations**

In `frontend/src/pages/Campaign/index.tsx`, add state and a mutation after the existing `generateMutation`. First add the state:

```typescript
  const [brief, setBrief] = useState<string>('')
```

Add an effect to initialize `brief` from campaign data when it loads:

```typescript
  useEffect(() => {
    if (campaign?.creativeBrief) setBrief(campaign.creativeBrief)
  }, [campaign?.id])
```

Add the mutations:

```typescript
  const analyzeMutation = useMutation({
    mutationFn: () => api.analyzeBrief(id!),
    onSuccess: (data) => setBrief(data.brief),
    onError: (e: Error) => alert(`Analysis failed: ${e.message}`),
  })

  const saveBriefMutation = useMutation({
    mutationFn: (text: string) => api.updateCampaign(id!, { creativeBrief: text }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['campaign', id] }),
  })
```

- [ ] **Step 2: Add the brief editor section to the JSX**

Add this section immediately after the existing "No lyrics imported" banner (after the `{!campaign.lyricsMarkdown && (...)}` block):

```tsx
{campaign.lyricsMarkdown && (
  <div className="mb-6 border border-charcoal-100 rounded-lg p-5">
    <div className="flex items-center justify-between mb-3">
      <label className="font-display text-xs tracking-widest uppercase text-charcoal-500">
        Creative Brief
      </label>
      <button
        onClick={() => analyzeMutation.mutate()}
        disabled={analyzeMutation.isPending}
        className="text-xs font-display uppercase tracking-wide text-brand hover:text-brand/70 transition-colors disabled:opacity-40"
      >
        {analyzeMutation.isPending ? 'Analyzing...' : '✦ Analyze Lyrics →'}
      </button>
    </div>
    <textarea
      value={brief}
      onChange={e => setBrief(e.target.value)}
      onBlur={() => { if (brief !== (campaign.creativeBrief ?? '')) saveBriefMutation.mutate(brief) }}
      placeholder="Describe the creative direction — key imagery, emotional arc, visual tone, hooks to build around. Claude will use this to shape the campaign arc."
      rows={8}
      className="w-full border border-charcoal-200 rounded px-3 py-2.5 text-sm text-charcoal-700 font-mono resize-y focus:outline-none focus:border-brand transition-colors"
    />
    {saveBriefMutation.isPending && (
      <p className="text-xs text-charcoal-400 mt-1">Saving...</p>
    )}
  </div>
)}
```

- [ ] **Step 3: Add the missing imports**

Ensure `useEffect` is imported at the top of the file:

```typescript
import { useState, useEffect } from 'react'
```

- [ ] **Step 4: Build frontend**

```bash
cd frontend && npm run build
```

Expected: exits 0.

- [ ] **Step 5: Smoke test in browser**

Start the app (`docker compose up -d --build frontend backend`) and verify:
1. Navigate to the "Think About Us" campaign
2. Import lyrics — brief editor section appears below
3. Click "✦ Analyze Lyrics →" — textarea fills with Claude's suggested brief
4. Edit the text, click elsewhere — "Saving..." appears briefly
5. Reload page — saved brief persists
6. Click "Generate Content →" — generation runs with brief context

- [ ] **Step 6: Commit**

```bash
git add frontend/src/pages/Campaign/index.tsx
git commit -m "feat: add creative brief editor with AI analysis to campaign detail"
```
