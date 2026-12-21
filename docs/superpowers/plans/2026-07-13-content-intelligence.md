# Content Intelligence Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Upgrade the BSF Platform's generate pipeline with viral-quality content prompts, a Google Drive assets folder browser, and Spotify/Drive-based music analysis — all wired into the arc and content agents so generated posts are anchored to real assets and timed to the song's structure.

**Architecture:** Three independent layers that compose: (1) prompt rewrites in existing agent files; (2) new schema columns + Drive/Spotify helpers + API routes + frontend panels for assets and music analysis; (3) wiring of the new data into the existing `generate.ts` orchestration pipeline by extending the `runArcAgent` and `runContentAgent` signatures with optional `assets` and `songAnalysis` params. Each layer is backward-compatible — passing `undefined` for new params leaves existing behavior unchanged.

**Tech Stack:** Node.js 20 ESM · TypeScript 5 strict · Express 5 · Prisma 6 · PostgreSQL 16 · Anthropic `claude-opus-4-8` · `music-metadata` npm package · Spotify Web API (client credentials) · Google Drive API v3 · React 19 · Vite 6 · TanStack Query v5 · Vitest

## Global Constraints

- Node.js 20 ESM: all relative imports in `.ts`/`.tsx` source files use `.js` extension (e.g., `from '../lib/driveClient.js'`)
- TypeScript 5 strict: no implicit `any`, no `@ts-ignore`
- Vitest for all tests: `cd backend && npx vitest run` must pass after each task
- Frontend build check: `cd frontend && npm run build` must exit 0 after Tasks 3 and 6
- Prisma 6: schema changes require a migration SQL file at `backend/prisma/migrations/YYYYMMDDHHMMSS_<name>/migration.sql` AND a `prisma generate` run
- All campaign routes are already behind `requireAuth` middleware (applied at `campaignsRouter.use(requireAuth)`) — no new auth wiring needed
- `music-metadata` must be installed in `backend/` before Task 5: `cd backend && npm install music-metadata`
- `SPOTIFY_CLIENT_ID` and `SPOTIFY_CLIENT_SECRET` must be added to `backend/.env` by the operator before Task 5's Spotify path will work (document this; the Drive path does not require them)
- `DriveFile` interface must be exported from `backend/src/lib/driveClient.ts` and re-exported from `frontend/src/lib/api.ts` for frontend use
- Campaign `songAnalysis` is `Json?` in Prisma — cast as `SongAnalysis | null` when reading it from a campaign row
- YAGNI: implement exactly what is specified, no extra features
- All new routes follow the existing pattern: `prisma.campaign.findFirst({ where: { id, userId } })` before any operation

---

### Task 1: Viral content quality — rewrite arc + content agent prompts

**Files:**
- Modify: `backend/src/agents/arcAgent.ts` (function `buildSystemPrompt`)
- Modify: `backend/src/agents/contentAgent.ts` (inline system string in `runContentAgent`)
- Create: `backend/src/tests/viralContent.test.ts`

**Interfaces:**
- Consumes: `buildSystemPrompt(creativeBrief?: string | null, format?: ContentFormat): string` — existing function, no signature change
- Produces: same signatures as before; only prompt strings change

---

- [ ] **Step 1: Write the failing tests**

Create `backend/src/tests/viralContent.test.ts`:

```typescript
import { describe, it, expect, vi } from 'vitest'

vi.mock('@anthropic-ai/sdk', () => ({
  default: vi.fn().mockImplementation(() => ({
    messages: {
      create: vi.fn().mockResolvedValue({
        content: [{
          type: 'tool_use',
          name: 'submit_arc',
          input: { preTheme: 'longing', dropDayTheme: 'arrival', postTheme: 'remembrance', motifs: ['think about us'] }
        }],
        stop_reason: 'tool_use',
      })
    }
  }))
}))

vi.mock('@anthropic-ai/sdk', async () => {
  const contentMock = vi.fn().mockResolvedValue({
    content: [{
      type: 'tool_use',
      name: 'submit_posts',
      input: { posts: [{ platform: 'TIKTOK', caption: 'test', hashtags: [], lyricSource: 'think about us', assetNote: 'close-up' }] }
    }],
    stop_reason: 'tool_use',
  })
  const arcMock = vi.fn().mockResolvedValue({
    content: [{
      type: 'tool_use',
      name: 'submit_arc',
      input: { preTheme: 'longing', dropDayTheme: 'arrival', postTheme: 'remembrance', motifs: ['think about us'] }
    }],
    stop_reason: 'tool_use',
  })
  const createMock = vi.fn().mockImplementation((args: any) => {
    if (args.tools?.[0]?.name === 'submit_arc') return arcMock(args)
    return contentMock(args)
  })
  return {
    default: vi.fn().mockImplementation(() => ({ messages: { create: createMock } }))
  }
})

describe('viral content prompts', () => {
  it('arc agent buildSystemPrompt contains VIRAL CREATIVE DIRECTION', async () => {
    const { runArcAgent } = await import('../agents/arcAgent.js')
    const Anthropic = (await import('@anthropic-ai/sdk')).default as any
    const mockCampaign = {
      id: 'c1', title: 'T', artist: 'A', label: 'L', brandTone: 'warm', brandIdentity: 'indie',
      releaseDate: new Date('2026-09-01'),
      creativeBrief: null,
    } as any
    const mockLyrics = { allLines: ['think about us'], sections: [] }
    await runArcAgent(mockCampaign, mockLyrics, 'test-key')
    const instance = Anthropic.mock.results[Anthropic.mock.results.length - 1]?.value
    const callArgs = instance?.messages?.create?.mock?.calls?.[0]?.[0]
    expect(callArgs?.system).toContain('VIRAL CREATIVE DIRECTION')
    expect(callArgs?.system).toContain('content moment')
  })

  it('content agent system contains VIRAL STRUCTURE and HOOK requirement', async () => {
    const { runContentAgent } = await import('../agents/contentAgent.js')
    const Anthropic = (await import('@anthropic-ai/sdk')).default as any
    const mockCampaign = {
      id: 'c1', title: 'T', artist: 'A', label: 'L', brandTone: 'warm', brandIdentity: 'indie',
      releaseDate: new Date('2026-09-01'),
    } as any
    const mockArc = { preTheme: 'longing', dropDayTheme: 'arrival', postTheme: 'remembrance', motifs: ['think about us'], rawJson: '{}' }
    const mockLyrics = { allLines: ['think about us'], sections: [] }
    const mockSlots = [{ dayOffset: -1, platform: 'TIKTOK', scheduledAt: new Date() }]
    await runContentAgent(mockCampaign, mockArc, mockLyrics, mockSlots, -1, 'test-key')
    const instance = Anthropic.mock.results[Anthropic.mock.results.length - 1]?.value
    const callArgs = instance?.messages?.create?.mock?.calls?.[0]?.[0]
    expect(callArgs?.system).toContain('VIRAL STRUCTURE')
    expect(callArgs?.system).toContain('HOOK')
    expect(callArgs?.system).toContain('TIKTOK')
  })

  it('content agent system contains platform voice rules for INSTAGRAM and YOUTUBE', async () => {
    const { runContentAgent } = await import('../agents/contentAgent.js')
    const Anthropic = (await import('@anthropic-ai/sdk')).default as any
    const mockCampaign = {
      id: 'c1', title: 'T', artist: 'A', label: 'L', brandTone: 'warm', brandIdentity: 'indie',
      releaseDate: new Date('2026-09-01'),
    } as any
    const mockArc = { preTheme: 'longing', dropDayTheme: 'arrival', postTheme: 'remembrance', motifs: ['test'], rawJson: '{}' }
    const mockLyrics = { allLines: ['test'], sections: [] }
    const mockSlots = [{ dayOffset: 0, platform: 'INSTAGRAM', scheduledAt: new Date() }]
    await runContentAgent(mockCampaign, mockArc, mockLyrics, mockSlots, 0, 'test-key')
    const instance = Anthropic.mock.results[Anthropic.mock.results.length - 1]?.value
    const callArgs = instance?.messages?.create?.mock?.calls?.[0]?.[0]
    expect(callArgs?.system).toContain('INSTAGRAM')
    expect(callArgs?.system).toContain('YOUTUBE')
  })
})
```

- [ ] **Step 2: Run tests to confirm they fail**

```bash
cd backend && npx vitest run src/tests/viralContent.test.ts
```

Expected: tests fail because the current system prompts don't contain `VIRAL STRUCTURE`, `VIRAL CREATIVE DIRECTION`, etc.

- [ ] **Step 3: Rewrite `buildSystemPrompt` in `arcAgent.ts`**

Open `backend/src/agents/arcAgent.ts`. Replace the body of `buildSystemPrompt` (lines 34–51):

```typescript
function buildSystemPrompt(creativeBrief?: string | null, format?: ContentFormat): string {
  let system = 'You are a music content strategist. Design campaign arcs that let the lyrics speak for themselves. Every theme must be grounded in specific lyric lines.'

  system += '\n\nVIRAL CREATIVE DIRECTION: Each theme must have a specific visual or emotional "content moment" to build around — not a genre description, but a concrete scene or feeling. Motifs must be specific lyric lines with high shareability (unexpected, emotionally raw, or surprisingly relatable). Avoid generic phrases like "introspective journey" — be concrete.'

  if (creativeBrief?.trim()) {
    system += `\n\nCREATIVE DIRECTOR'S BRIEF — let this shape the visual and emotional direction of all themes and motifs:\n${creativeBrief}`
  }

  if (format) {
    const formatNote = format.duration === 'SHORT_FORM'
      ? 'Content is short-form (≤60s) — themes should be punchy and immediately compelling.'
      : format.duration === 'MID_FORM'
      ? 'Content is mid-form (1–5min) — themes can support deeper narrative arcs.'
      : ''
    system += `\n\nCONTENT FORMAT: ${format.orientation} / ${format.duration} / ${format.resolution}. ${formatNote}`
  }

  return system
}
```

- [ ] **Step 4: Rewrite the system string in `contentAgent.ts`**

Open `backend/src/agents/contentAgent.ts`. Replace the inline system string in the `client.messages.create` call (the string currently starting with `'You write social media posts for music releases...'`):

```typescript
  const VIRAL_SYSTEM = `You are a viral music content strategist. Your posts stop scrolls and earn shares.

VIRAL STRUCTURE (required for every post):
1. HOOK (line 1): Must earn the watch in under 2 seconds. Use one of: bold emotional statement, surprising question, pattern interrupt, or unexpected specific detail. NEVER start with the artist name, album title, "Introducing", "Check out", "New music", or "Out now" — these are scroll-past death.
2. ANCHOR: Root the post in an exact lyric line — the rawer and more specific, the better. Quote it verbatim in lyricSource.
3. PAYOFF: Deliver the emotional punch. Make the audience feel something they want to send to a friend.

PLATFORM VOICE:
- TIKTOK: Raw, authentic, lowercase preferred. Sound-on assumption. "this song—" energy. Max 150 chars.
- INSTAGRAM: Visual-first language. "the feeling of—" energy. Slightly more polished. Max 200 chars.
- YOUTUBE: Storytelling hook. Why this song matters. 2-3 sentences OK.
- FACEBOOK: Warm, community feel. Share-worthy story angle.

Write like a fan who can't stop thinking about this song, not a press release.`
```

Replace the `system:` field in `client.messages.create`:

```typescript
    system: VIRAL_SYSTEM,
```

The `VIRAL_SYSTEM` const must be declared inside the `runContentAgent` function body, before the `client.messages.create` call. Place it directly above the `const response = await client.messages.create(...)` block.

- [ ] **Step 5: Run the tests to confirm they pass**

```bash
cd backend && npx vitest run src/tests/viralContent.test.ts
```

Expected: all 3 tests pass.

- [ ] **Step 6: Run the full test suite to confirm no regressions**

```bash
cd backend && npx vitest run
```

Expected: all tests pass (existing `arcAgent.test.ts` still passes because it checks for `CREATIVE DIRECTOR` which remains in the prompt).

- [ ] **Step 7: Commit**

```bash
git add backend/src/agents/arcAgent.ts backend/src/agents/contentAgent.ts backend/src/tests/viralContent.test.ts
git commit -m "feat: rewrite arc + content agent prompts for viral-quality output"
```

---

### Task 2: Assets folder — schema, migration, Drive listing, route, api.ts

**Files:**
- Modify: `backend/prisma/schema.prisma` — add `assetsFolderUrl String?` to Campaign
- Create: `backend/prisma/migrations/20260713000001_assets_folder/migration.sql`
- Modify: `backend/src/lib/driveClient.ts` — add `DriveFile` interface + `listFolderFiles`
- Modify: `backend/src/routes/campaigns.ts` — add `assetsFolderUrl` to schema + GET `/:id/assets` route
- Modify: `frontend/src/lib/api.ts` — add `getAssets` call + re-export `DriveFile`
- Create: `backend/src/tests/assets.test.ts`

**Interfaces:**
- Produces: `DriveFile { id, name, mimeType, webViewLink, size? }` exported from `driveClient.ts`
- Produces: `listFolderFiles(folderUrl: string, accessToken: string): Promise<DriveFile[]>` exported from `driveClient.ts`
- Produces: `GET /api/campaigns/:id/assets` → `DriveFile[]`
- Produces: `api.getAssets(id: string): Promise<DriveFile[]>` in `api.ts`
- Consumes: `extractFileId(url)` and `getDriveClient(accessToken)` — already in `driveClient.ts` (note: `getDriveClient` is currently unexported; export it in this task)

---

- [ ] **Step 1: Write the failing tests**

Create `backend/src/tests/assets.test.ts`:

```typescript
import { describe, it, expect, vi, beforeEach } from 'vitest'

// Mock googleapis before any imports that use it
vi.mock('googleapis', () => {
  const listMock = vi.fn()
  const drive = { files: { list: listMock } }
  return {
    google: {
      auth: { OAuth2: vi.fn().mockImplementation(() => ({ setCredentials: vi.fn() })) },
      drive: vi.fn().mockReturnValue(drive),
    },
    __listMock: listMock,
  }
})

describe('listFolderFiles', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('returns mapped DriveFile array from googleapis response', async () => {
    const { google } = await import('googleapis') as any
    // Access the list mock via the drive instance
    const driveInstance = google.drive()
    driveInstance.files.list.mockResolvedValue({
      data: {
        files: [
          { id: 'f1', name: 'promo.mp4', mimeType: 'video/mp4', webViewLink: 'https://drive.google.com/file/d/f1', size: '10000' },
          { id: 'f2', name: 'cover.jpg', mimeType: 'image/jpeg', webViewLink: 'https://drive.google.com/file/d/f2' },
        ]
      }
    })

    const { listFolderFiles } = await import('../lib/driveClient.js')
    const result = await listFolderFiles('https://drive.google.com/drive/folders/FOLDER123', 'token')

    expect(result).toHaveLength(2)
    expect(result[0]).toMatchObject({ id: 'f1', name: 'promo.mp4', mimeType: 'video/mp4' })
    expect(result[1]).toMatchObject({ id: 'f2', name: 'cover.jpg' })
  })

  it('returns empty array when files list is null', async () => {
    const { google } = await import('googleapis') as any
    const driveInstance = google.drive()
    driveInstance.files.list.mockResolvedValue({ data: { files: null } })

    const { listFolderFiles } = await import('../lib/driveClient.js')
    const result = await listFolderFiles('https://drive.google.com/drive/folders/FOLDER456', 'token')
    expect(result).toEqual([])
  })

  it('calls Drive API with correct query', async () => {
    const { google } = await import('googleapis') as any
    const driveInstance = google.drive()
    driveInstance.files.list.mockResolvedValue({ data: { files: [] } })

    const { listFolderFiles } = await import('../lib/driveClient.js')
    await listFolderFiles('https://drive.google.com/drive/folders/MYFOLDER', 'mytoken')

    expect(driveInstance.files.list).toHaveBeenCalledWith(
      expect.objectContaining({
        q: expect.stringContaining('MYFOLDER'),
      })
    )
  })
})
```

- [ ] **Step 2: Run tests to confirm they fail**

```bash
cd backend && npx vitest run src/tests/assets.test.ts
```

Expected: tests fail because `listFolderFiles` does not exist yet.

- [ ] **Step 3: Add `assetsFolderUrl` to schema**

Open `backend/prisma/schema.prisma`. In the `Campaign` model, add after `lyricsMarkdown String?`:

```prisma
  assetsFolderUrl  String?
```

The full block of Campaign optional fields should now read:
```prisma
  lyricsDocUrl     String?
  lyricsMarkdown   String?
  assetsFolderUrl  String?
```

- [ ] **Step 4: Create the migration SQL file**

Create directory `backend/prisma/migrations/20260713000001_assets_folder/` and file `migration.sql`:

```sql
-- AlterTable: Campaign — add assetsFolderUrl
ALTER TABLE "Campaign" ADD COLUMN "assetsFolderUrl" TEXT;
```

- [ ] **Step 5: Run prisma generate**

```bash
cd backend && npx prisma generate
```

Expected: `Prisma Client generated` with no errors.

- [ ] **Step 6: Export `getDriveClient` and add `DriveFile` + `listFolderFiles` to `driveClient.ts`**

Open `backend/src/lib/driveClient.ts`. Make `getDriveClient` exported, then add the new interface and function at the end of the file.

Change:
```typescript
function getDriveClient(accessToken: string) {
```
To:
```typescript
export function getDriveClient(accessToken: string) {
```

Then append at the end of the file:

```typescript
export interface DriveFile {
  id: string
  name: string
  mimeType: string
  webViewLink: string
  size?: string
}

export async function listFolderFiles(folderUrl: string, accessToken: string): Promise<DriveFile[]> {
  const folderId = extractFileId(folderUrl)
  const drive = getDriveClient(accessToken)
  const res = await drive.files.list({
    q: `'${folderId}' in parents and trashed = false`,
    fields: 'files(id,name,mimeType,webViewLink,size)',
    orderBy: 'name',
  })
  return (res.data.files ?? []) as DriveFile[]
}
```

- [ ] **Step 7: Run the failing tests to confirm they now pass**

```bash
cd backend && npx vitest run src/tests/assets.test.ts
```

Expected: all 3 tests pass.

- [ ] **Step 8: Add `assetsFolderUrl` to the Zod schema in `campaigns.ts`**

Open `backend/src/routes/campaigns.ts`. In `CreateCampaignSchema`, add after `videoStyle`:

```typescript
  assetsFolderUrl: z.string().url().optional(),
```

The schema object's last entries should now look like:
```typescript
  videoEnabled: z.boolean().default(false),
  videoStyle: z.string().optional(),
  assetsFolderUrl: z.string().url().optional(),
```

- [ ] **Step 9: Add `GET /:id/assets` route to `campaigns.ts`**

Open `backend/src/routes/campaigns.ts`. Add this import at the top (alongside existing driveClient imports):

```typescript
import { fetchDocAsText, listFolderFiles } from '../lib/driveClient.js'
```

(Replace the existing `import { fetchDocAsText }` line — add `listFolderFiles` to it.)

Then add the new route after the `GET /:id/status` route (at the end of the file):

```typescript
campaignsRouter.get('/:id/assets', async (req, res) => {
  const campaign = await prisma.campaign.findFirst({ where: { id: req.params.id, userId: req.session.userId! } })
  if (!campaign) { res.status(404).json({ error: 'Not found' }); return }
  if (!campaign.assetsFolderUrl) { res.json([]); return }
  try {
    const user = await prisma.user.findUnique({ where: { id: req.session.userId! } })
    if (!user?.accessToken) { res.status(401).json({ error: 'No Drive token — sign out and sign in again' }); return }
    const files = await listFolderFiles(campaign.assetsFolderUrl, user.accessToken)
    res.json(files)
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to list assets', message: err.message })
  }
})
```

- [ ] **Step 10: Add `getAssets` and `DriveFile` re-export to `api.ts`**

Open `frontend/src/lib/api.ts`. Add the `DriveFile` re-export interface above the `api` object (alongside the existing `SettingsResponse` interface):

```typescript
export interface DriveFile {
  id: string
  name: string
  mimeType: string
  webViewLink: string
  size?: string
}
```

Then add `getAssets` to the `api` object, after `getCampaignStatus`:

```typescript
  getAssets: (id: string) => req<DriveFile[]>(`/campaigns/${id}/assets`),
```

- [ ] **Step 11: Run full test suite**

```bash
cd backend && npx vitest run
```

Expected: all tests pass.

- [ ] **Step 12: Commit**

```bash
git add backend/prisma/schema.prisma \
        backend/prisma/migrations/20260713000001_assets_folder/migration.sql \
        backend/src/lib/driveClient.ts \
        backend/src/routes/campaigns.ts \
        backend/src/tests/assets.test.ts \
        frontend/src/lib/api.ts
git commit -m "feat: assets folder — schema, Drive listing, route, api.ts"
```

---

### Task 3: Assets folder UI on campaign detail

**Files:**
- Modify: `frontend/src/pages/Campaign/index.tsx` — add assets folder state, query, mutation, JSX panel

**Interfaces:**
- Consumes: `api.getAssets(id: string): Promise<DriveFile[]>` (from Task 2)
- Consumes: `api.updateCampaign(id: string, data: any): Promise<any>` (existing)
- Consumes: `DriveFile` interface re-exported from `api.ts` (from Task 2)
- Produces: UI panel below Creative Brief showing a URL input and chip list of Drive files

---

- [ ] **Step 1: Add the `DriveFile` import to the Campaign page**

Open `frontend/src/pages/Campaign/index.tsx`. Update the `api` import line to also import `DriveFile`:

```typescript
import { api, type DriveFile } from '../../lib/api.js'
```

- [ ] **Step 2: Add `assetsFolder` state and `saveFolderMutation`**

Inside `CampaignDetail`, after the `saveBriefMutation` declaration, add:

```typescript
  const [assetsFolder, setAssetsFolder] = useState('')

  useEffect(() => {
    if (campaign?.assetsFolderUrl != null) setAssetsFolder(campaign.assetsFolderUrl)
  }, [campaign?.id])

  const { data: assets } = useQuery({
    queryKey: ['assets', id],
    queryFn: () => api.getAssets(id!),
    enabled: Boolean(campaign?.assetsFolderUrl),
  })

  const saveFolderMutation = useMutation({
    mutationFn: (url: string) => api.updateCampaign(id!, { assetsFolderUrl: url }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['campaign', id] })
      qc.invalidateQueries({ queryKey: ['assets', id] })
    },
    onError: (e: Error) => alert(`Failed to save assets folder: ${e.message}`),
  })
```

Note: the existing `useEffect` for `brief` initialisation already exists (syncs on `campaign?.id`). Place the new `assetsFolder` effect immediately after it.

- [ ] **Step 3: Add the Assets Folder JSX panel**

In the JSX, locate the closing `</div>` of the Creative Brief section (the one wrapping the textarea and `saveBriefMutation.isPending` message). Immediately after that closing `</div>`, add the following block (before the tab bar `<div className="flex gap-1 border-b...">`):

```tsx
        <div className="mb-6 border border-charcoal-100 rounded-lg p-5">
          <label className="font-display text-xs tracking-widest uppercase text-charcoal-500 block mb-3">Assets Folder</label>
          <div className="flex gap-2 mb-3">
            <input
              type="url"
              placeholder="https://drive.google.com/drive/folders/..."
              value={assetsFolder}
              onChange={e => setAssetsFolder(e.target.value)}
              onBlur={() => {
                if (assetsFolder !== (campaign.assetsFolderUrl ?? '')) {
                  saveFolderMutation.mutate(assetsFolder)
                }
              }}
              className="flex-1 border border-charcoal-200 rounded px-3 py-2.5 text-sm focus:outline-none focus:border-brand transition-colors"
            />
            {saveFolderMutation.isPending && (
              <span className="text-xs text-charcoal-400 self-center">Saving...</span>
            )}
          </div>
          {assets && assets.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {assets.map((f: DriveFile) => (
                <a
                  key={f.id}
                  href={f.webViewLink}
                  target="_blank"
                  rel="noreferrer"
                  className="flex items-center gap-1.5 px-2 py-1 bg-charcoal-50 border border-charcoal-100 rounded text-xs text-charcoal-600 hover:border-brand transition-colors"
                >
                  <span>
                    {f.mimeType.startsWith('video') ? '🎬' : f.mimeType.startsWith('image') ? '🖼' : '📄'}
                  </span>
                  <span className="max-w-[140px] truncate">{f.name}</span>
                </a>
              ))}
            </div>
          )}
        </div>
```

The Assets Folder panel must appear whether or not `campaign.lyricsMarkdown` is set (it is not inside the lyrics conditional block). Place it outside the `{campaign.lyricsMarkdown && ...}` block, between the Creative Brief section and the tab bar.

- [ ] **Step 4: Verify frontend build**

```bash
cd frontend && npm run build
```

Expected: exits 0, no TypeScript errors.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/pages/Campaign/index.tsx
git commit -m "feat: assets folder UI — input, save-on-blur, Drive file chips"
```

---

### Task 4: Wire assets into generate pipeline

**Files:**
- Modify: `backend/src/agents/arcAgent.ts` — add `assets?: DriveFile[]` param + prompt injection
- Modify: `backend/src/agents/contentAgent.ts` — add `assets?: DriveFile[]` param + prompt injection + updated tool description
- Modify: `backend/src/commands/generate.ts` — fetch assets and pass to both agents

**Interfaces:**
- Consumes: `DriveFile` from `driveClient.ts` (Task 2)
- Consumes: `listFolderFiles` from `driveClient.ts` (Task 2)
- Produces: updated `runArcAgent` signature: `(campaign, lyrics, apiKey?, creativeBrief?, format?, assets?: DriveFile[])`
- Produces: updated `runContentAgent` signature: `(campaign, arc, lyrics, slots, dayOffset, apiKey?, format?, assets?: DriveFile[])`

---

- [ ] **Step 1: Write the failing tests**

Add to `backend/src/tests/viralContent.test.ts` a new `describe` block at the end of the file:

```typescript
describe('assets wired into prompts', () => {
  it('arc agent injects asset filenames into system prompt', async () => {
    const { runArcAgent } = await import('../agents/arcAgent.js')
    const Anthropic = (await import('@anthropic-ai/sdk')).default as any
    const mockCampaign = {
      id: 'c1', title: 'T', artist: 'A', label: 'L', brandTone: 'warm', brandIdentity: 'indie',
      releaseDate: new Date('2026-09-01'), creativeBrief: null,
    } as any
    const mockLyrics = { allLines: ['think about us'], sections: [] }
    const mockAssets = [
      { id: 'f1', name: 'promo-video.mp4', mimeType: 'video/mp4', webViewLink: 'https://drive.google.com/file/d/f1' },
      { id: 'f2', name: 'cover-art.jpg', mimeType: 'image/jpeg', webViewLink: 'https://drive.google.com/file/d/f2' },
    ]
    await runArcAgent(mockCampaign, mockLyrics, 'test-key', null, undefined, mockAssets)
    const instance = Anthropic.mock.results[Anthropic.mock.results.length - 1]?.value
    const callArgs = instance?.messages?.create?.mock?.calls?.[0]?.[0]
    expect(callArgs?.system).toContain('AVAILABLE ASSETS')
    expect(callArgs?.system).toContain('promo-video.mp4')
    expect(callArgs?.system).toContain('cover-art.jpg')
  })

  it('content agent injects asset names into user prompt', async () => {
    const { runContentAgent } = await import('../agents/contentAgent.js')
    const Anthropic = (await import('@anthropic-ai/sdk')).default as any
    const mockCampaign = {
      id: 'c1', title: 'T', artist: 'A', label: 'L', brandTone: 'warm', brandIdentity: 'indie',
      releaseDate: new Date('2026-09-01'),
    } as any
    const mockArc = { preTheme: 'longing', dropDayTheme: 'arrival', postTheme: 'remembrance', motifs: ['test'], rawJson: '{}' }
    const mockLyrics = { allLines: ['test'], sections: [] }
    const mockSlots = [{ dayOffset: -1, platform: 'TIKTOK', scheduledAt: new Date() }]
    const mockAssets = [{ id: 'f1', name: 'studio-shot.jpg', mimeType: 'image/jpeg', webViewLink: 'https://x' }]
    await runContentAgent(mockCampaign, mockArc, mockLyrics, mockSlots, -1, 'test-key', undefined, mockAssets)
    const instance = Anthropic.mock.results[Anthropic.mock.results.length - 1]?.value
    const callArgs = instance?.messages?.create?.mock?.calls?.[0]?.[0]
    const userMsg = callArgs?.messages?.[0]?.content as string
    expect(userMsg).toContain('studio-shot.jpg')
  })
})
```

- [ ] **Step 2: Run tests to confirm they fail**

```bash
cd backend && npx vitest run src/tests/viralContent.test.ts
```

Expected: the two new tests fail because `assets` param doesn't exist yet.

- [ ] **Step 3: Update `arcAgent.ts` — add import, update signature, update `buildSystemPrompt`**

Open `backend/src/agents/arcAgent.ts`. Add the `DriveFile` import:

```typescript
import type { DriveFile } from '../lib/driveClient.js'
```

Update `buildSystemPrompt` signature and body to accept `assets`:

```typescript
function buildSystemPrompt(creativeBrief?: string | null, format?: ContentFormat, assets?: DriveFile[]): string {
  let system = 'You are a music content strategist. Design campaign arcs that let the lyrics speak for themselves. Every theme must be grounded in specific lyric lines.'

  system += '\n\nVIRAL CREATIVE DIRECTION: Each theme must have a specific visual or emotional "content moment" to build around — not a genre description, but a concrete scene or feeling. Motifs must be specific lyric lines with high shareability (unexpected, emotionally raw, or surprisingly relatable). Avoid generic phrases like "introspective journey" — be concrete.'

  if (creativeBrief?.trim()) {
    system += `\n\nCREATIVE DIRECTOR'S BRIEF — let this shape the visual and emotional direction of all themes and motifs:\n${creativeBrief}`
  }

  if (format) {
    const formatNote = format.duration === 'SHORT_FORM'
      ? 'Content is short-form (≤60s) — themes should be punchy and immediately compelling.'
      : format.duration === 'MID_FORM'
      ? 'Content is mid-form (1–5min) — themes can support deeper narrative arcs.'
      : ''
    system += `\n\nCONTENT FORMAT: ${format.orientation} / ${format.duration} / ${format.resolution}. ${formatNote}`
  }

  if (assets && assets.length > 0) {
    system += `\n\nAVAILABLE ASSETS (${assets.length} files in campaign folder):\n${assets.map(f => `- ${f.name} (${f.mimeType})`).join('\n')}\nReference these specific filenames in motifs and themes when relevant.`
  }

  return system
}
```

Update `runArcAgent` signature and the internal `buildSystemPrompt` call:

```typescript
export async function runArcAgent(
  campaign: Campaign,
  lyrics: ParsedLyrics,
  apiKey?: string,
  creativeBrief?: string | null,
  format?: ContentFormat,
  assets?: DriveFile[],
): Promise<ArcResult> {
```

And update the `buildSystemPrompt` call inside:

```typescript
    system: buildSystemPrompt(creativeBrief, format, assets),
```

- [ ] **Step 4: Update `contentAgent.ts` — add import, update signature, inject assets**

Open `backend/src/agents/contentAgent.ts`. Add import:

```typescript
import type { DriveFile } from '../lib/driveClient.js'
```

Update `runContentAgent` signature:

```typescript
export async function runContentAgent(
  campaign: Campaign,
  arc: ArcResult,
  lyrics: ParsedLyrics,
  slots: PostSlot[],
  dayOffset: number,
  apiKey?: string,
  format?: ContentFormat,
  assets?: DriveFile[],
): Promise<PostDraft[]> {
```

Update the `assetNote` description in `SUBMIT_POSTS_TOOL`:

```typescript
            assetNote: { type: 'string', description: 'Reference a specific filename from available assets when possible, otherwise describe the visual' }
```

Update the `prompt` string inside `runContentAgent` to append assets when present. After the existing `lyricSample` line in the prompt template, add a conditional line:

```typescript
  const assetsLine = assets && assets.length > 0
    ? `\nAvailable assets: ${assets.map(f => f.name).join(', ')}`
    : ''

  const prompt = `Campaign: "${campaign.title}" by ${campaign.artist}
Day: ${dayOffset} (${phase})
Platforms today: ${platforms.join(', ')}
Phase theme: ${theme}
Key motifs: ${arc.motifs.join(' | ')}
Brand tone: ${campaign.brandTone}
${formatGuidance ? `\nFormat: ${formatGuidance}` : ''}${assetsLine}

Lyrics:
${lyricSample}

Write one post per platform. Each post MUST include an exact lyric quote in lyricSource. No paraphrasing.`
```

- [ ] **Step 5: Update `generate.ts` — fetch assets and pass to both agents**

Open `backend/src/commands/generate.ts`. Add imports:

```typescript
import { listFolderFiles } from '../lib/driveClient.js'
import type { DriveFile } from '../lib/driveClient.js'
```

After the `anthropicApiKey` resolution block (and before `await prisma.post.deleteMany`), add the asset fetch:

```typescript
  let assets: DriveFile[] = []
  if (campaign.assetsFolderUrl && user?.accessToken) {
    try {
      assets = await listFolderFiles(campaign.assetsFolderUrl, user.accessToken)
    } catch {
      // non-fatal — proceed without assets
    }
  }
```

Update the `runArcAgent` call to pass `assets`:

```typescript
    const arc = await runArcAgent(campaign, parsedLyrics, anthropicApiKey, campaign.creativeBrief, format, assets)
```

Update the `runContentAgent` call inside the `for` loop to pass `assets`:

```typescript
      const drafts = await runContentAgent(campaign, arc, parsedLyrics, slots, dayOffset, anthropicApiKey, format, assets)
```

- [ ] **Step 6: Run tests to confirm they pass**

```bash
cd backend && npx vitest run src/tests/viralContent.test.ts
```

Expected: all 5 tests pass (3 from Task 1 + 2 new ones).

- [ ] **Step 7: Run the full test suite**

```bash
cd backend && npx vitest run
```

Expected: all tests pass.

- [ ] **Step 8: Commit**

```bash
git add backend/src/agents/arcAgent.ts \
        backend/src/agents/contentAgent.ts \
        backend/src/commands/generate.ts \
        backend/src/tests/viralContent.test.ts
git commit -m "feat: wire assets folder into generate pipeline (arc + content agents)"
```

---

### Task 5: Music analysis — `musicAnalyzer.ts`, schema, migration, route

**Files:**
- Create: `backend/src/lib/musicAnalyzer.ts`
- Modify: `backend/prisma/schema.prisma` — add `songAnalysis Json?` to Campaign
- Create: `backend/prisma/migrations/20260713000002_song_analysis/migration.sql`
- Modify: `backend/src/routes/campaigns.ts` — add `POST /:id/analyze-music` route
- Modify: `frontend/src/lib/api.ts` — add `analyzeMusic` + export `SongAnalysis`/`SongSection`
- Create: `backend/src/tests/musicAnalyzer.test.ts`

**Interfaces:**
- Produces:
  ```typescript
  interface SongSection { label: string; startSecs: number | null; durationSecs: number | null; description: string }
  interface SongAnalysis { bpm: number | null; durationSecs: number | null; key: string | null; timeSignature: string | null; sections: SongSection[]; energyNotes: string; hookMoment: string; source: 'spotify' | 'drive' }
  analyzeMusicUrl(musicUrl: string, accessToken: string, anthropicApiKey: string, lyricsMarkdown?: string | null): Promise<SongAnalysis>
  ```
- Consumes: `decrypt` from `encrypt.ts` (existing, via route handler)
- Consumes: `getDriveClient` from `driveClient.ts` (Task 2 export)

**Prerequisites:**
- Run `cd backend && npm install music-metadata` before Step 3
- Add `SPOTIFY_CLIENT_ID=<your-id>` and `SPOTIFY_CLIENT_SECRET=<your-secret>` to `backend/.env` (Spotify path only; Drive path works without them)

---

- [ ] **Step 1: Write the failing tests**

Create `backend/src/tests/musicAnalyzer.test.ts`:

```typescript
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('googleapis', () => ({
  google: {
    auth: { OAuth2: vi.fn().mockImplementation(() => ({ setCredentials: vi.fn() })) },
    drive: vi.fn().mockReturnValue({
      files: {
        get: vi.fn().mockResolvedValue({ data: { stream: null } })
      }
    }),
  }
}))

vi.mock('music-metadata', () => ({
  parseStream: vi.fn().mockResolvedValue({
    common: { bpm: 128 },
    format: { duration: 213.5 },
  })
}))

vi.mock('@anthropic-ai/sdk', () => ({
  default: vi.fn().mockImplementation(() => ({
    messages: {
      create: vi.fn().mockResolvedValue({
        content: [{
          type: 'text',
          text: JSON.stringify({
            sections: [
              { label: 'intro', startSecs: 0, durationSecs: 15, description: 'instrumental' },
              { label: 'verse 1', startSecs: 15, durationSecs: 30, description: 'vocals enter' },
            ],
            energyNotes: 'high energy throughout',
            hookMoment: 'chorus at ~0:45',
          })
        }],
        stop_reason: 'end_turn',
      })
    }
  }))
}))

describe('analyzeMusicUrl — Spotify path', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    process.env.SPOTIFY_CLIENT_ID = 'test-id'
    process.env.SPOTIFY_CLIENT_SECRET = 'test-secret'
  })

  it('extracts Spotify track ID from URL', async () => {
    // Mock global fetch for Spotify API calls
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ json: async () => ({ access_token: 'sp-token' }) })
      .mockResolvedValueOnce({ json: async () => ({ tempo: 128.4, duration_ms: 213000, key: 7, mode: 1, time_signature: 4, energy: 0.8, valence: 0.6, danceability: 0.7 }) })
      .mockResolvedValueOnce({ json: async () => ({ sections: [{ start: 0, duration: 15, loudness: -5.2, tempo: 128 }] }) })
    vi.stubGlobal('fetch', fetchMock)

    const { analyzeMusicUrl } = await import('../lib/musicAnalyzer.js')
    const result = await analyzeMusicUrl(
      'https://open.spotify.com/track/4iV5W9uYEdYUVa79Axb7Rh',
      'google-token',
      'anthropic-key',
    )

    expect(result.source).toBe('spotify')
    expect(result.bpm).toBe(128)
    expect(result.key).toBe('G major')
    expect(result.timeSignature).toBe('4/4')
    expect(result.durationSecs).toBe(213)
    expect(result.sections).toHaveLength(1)
    expect(result.energyNotes).toContain('80%')
  })
})

describe('analyzeMusicUrl — Drive path', () => {
  beforeEach(() => { vi.clearAllMocks() })

  it('returns SongAnalysis with sections from Claude inference', async () => {
    const { analyzeMusicUrl } = await import('../lib/musicAnalyzer.js')
    const result = await analyzeMusicUrl(
      'https://drive.google.com/file/d/FILEID123/view',
      'google-token',
      'anthropic-key',
      '## Verse 1\nthink about us',
    )

    expect(result.source).toBe('drive')
    expect(result.bpm).toBe(128)
    expect(result.durationSecs).toBe(214) // Math.round(213.5)
    expect(result.sections).toHaveLength(2)
    expect(result.sections[0]?.label).toBe('intro')
    expect(result.hookMoment).toBe('chorus at ~0:45')
  })

  it('returns empty sections gracefully if Claude returns malformed JSON', async () => {
    const Anthropic = (await import('@anthropic-ai/sdk')).default as any
    const instance = new Anthropic()
    instance.messages.create.mockResolvedValueOnce({
      content: [{ type: 'text', text: 'not valid json at all' }],
      stop_reason: 'end_turn',
    })

    const { analyzeMusicUrl } = await import('../lib/musicAnalyzer.js')
    const result = await analyzeMusicUrl(
      'https://drive.google.com/file/d/FILEID999/view',
      'google-token',
      'anthropic-key',
    )
    expect(result.sections).toEqual([])
  })
})
```

- [ ] **Step 2: Run tests to confirm they fail**

```bash
cd backend && npx vitest run src/tests/musicAnalyzer.test.ts
```

Expected: tests fail because `musicAnalyzer.ts` does not exist.

- [ ] **Step 3: Install `music-metadata`**

```bash
cd backend && npm install music-metadata
```

Expected: `music-metadata` added to `backend/package.json` dependencies.

- [ ] **Step 4: Create `backend/src/lib/musicAnalyzer.ts`**

```typescript
import Anthropic from '@anthropic-ai/sdk'
import * as mm from 'music-metadata'
import { getDriveClient, extractFileId } from './driveClient.js'

export interface SongSection {
  label: string
  startSecs: number | null
  durationSecs: number | null
  description: string
}

export interface SongAnalysis {
  bpm: number | null
  durationSecs: number | null
  key: string | null
  timeSignature: string | null
  sections: SongSection[]
  energyNotes: string
  hookMoment: string
  source: 'spotify' | 'drive'
}

function extractSpotifyTrackId(url: string): string | null {
  const match = url.match(/track\/([A-Za-z0-9]+)/)
  return match ? match[1] : null
}

async function getSpotifyToken(clientId: string, clientSecret: string): Promise<string> {
  const creds = Buffer.from(`${clientId}:${clientSecret}`).toString('base64')
  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: { Authorization: `Basic ${creds}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=client_credentials',
  })
  const data = await res.json() as { access_token: string }
  return data.access_token
}

export async function analyzeMusicUrl(
  musicUrl: string,
  accessToken: string,
  anthropicApiKey: string,
  lyricsMarkdown?: string | null,
): Promise<SongAnalysis> {
  if (musicUrl.includes('spotify.com')) {
    return analyzeSpotify(musicUrl, anthropicApiKey)
  }
  return analyzeDriveFile(musicUrl, accessToken, anthropicApiKey, lyricsMarkdown)
}

async function analyzeSpotify(spotifyUrl: string, anthropicApiKey: string): Promise<SongAnalysis> {
  const trackId = extractSpotifyTrackId(spotifyUrl)
  if (!trackId) throw new Error('Cannot extract Spotify track ID from URL')

  const clientId = process.env.SPOTIFY_CLIENT_ID
  const clientSecret = process.env.SPOTIFY_CLIENT_SECRET
  if (!clientId || !clientSecret) throw new Error('SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET required in env')

  const spotifyToken = await getSpotifyToken(clientId, clientSecret)

  const [featuresRes, analysisRes] = await Promise.all([
    fetch(`https://api.spotify.com/v1/audio-features/${trackId}`, {
      headers: { Authorization: `Bearer ${spotifyToken}` },
    }),
    fetch(`https://api.spotify.com/v1/audio-analysis/${trackId}`, {
      headers: { Authorization: `Bearer ${spotifyToken}` },
    }),
  ])

  const features = await featuresRes.json() as {
    tempo: number; duration_ms: number; key: number; mode: number;
    time_signature: number; energy: number; valence: number; danceability: number
  }
  const analysis = await analysisRes.json() as {
    sections: Array<{ start: number; duration: number; loudness: number; tempo: number }>
  }

  const sections: SongSection[] = (analysis.sections ?? []).map((s, i) => ({
    label: `section ${i + 1}`,
    startSecs: Math.round(s.start),
    durationSecs: Math.round(s.duration),
    description: `loudness ${s.loudness.toFixed(1)}dB, tempo ${Math.round(s.tempo)}bpm`,
  }))

  const KEY_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
  const keyName = KEY_NAMES[features.key] ?? null
  const mode = features.mode === 1 ? 'major' : 'minor'

  return {
    bpm: Math.round(features.tempo),
    durationSecs: Math.round(features.duration_ms / 1000),
    key: keyName ? `${keyName} ${mode}` : null,
    timeSignature: features.time_signature ? `${features.time_signature}/4` : null,
    sections,
    energyNotes: `energy ${(features.energy * 100).toFixed(0)}%, valence ${(features.valence * 100).toFixed(0)}%, danceability ${(features.danceability * 100).toFixed(0)}%`,
    hookMoment: sections.length > 1 ? `section 2 at ${sections[1]?.startSecs}s (typically chorus)` : 'see sections',
    source: 'spotify',
  }
}

async function analyzeDriveFile(
  driveUrl: string,
  googleAccessToken: string,
  anthropicApiKey: string,
  lyricsMarkdown?: string | null,
): Promise<SongAnalysis> {
  const fileId = extractFileId(driveUrl)
  const drive = getDriveClient(googleAccessToken)

  const fileRes = await drive.files.get({ fileId, alt: 'media' }, { responseType: 'stream' })
  const metadata = await mm.parseStream(fileRes.data as any, { duration: true })

  const bpm = metadata.common.bpm ?? null
  const durationSecs = metadata.format.duration ? Math.round(metadata.format.duration) : null

  const durationLabel = durationSecs
    ? `${Math.floor(durationSecs / 60)}:${String(Math.round(durationSecs % 60)).padStart(2, '0')} song`
    : 'song'

  const client = new Anthropic({ apiKey: anthropicApiKey })
  const inferPrompt = `Given these song lyrics, infer the likely song structure with estimated timestamps for a ${durationLabel}.

${lyricsMarkdown ? `Lyrics:\n${lyricsMarkdown.slice(0, 2000)}` : 'No lyrics available.'}

Return a JSON object matching this shape exactly:
{
  "sections": [{"label": "intro", "startSecs": 0, "durationSecs": 15, "description": "instrumental opening"}],
  "energyNotes": "brief qualitative energy description",
  "hookMoment": "description of the main hook moment, e.g. 'chorus at ~0:45'"
}`

  const aiRes = await client.messages.create({
    model: 'claude-opus-4-8',
    max_tokens: 1024,
    messages: [{ role: 'user', content: inferPrompt }],
  })

  let aiData: { sections: SongSection[]; energyNotes: string; hookMoment: string } = {
    sections: [],
    energyNotes: 'unknown',
    hookMoment: 'unknown',
  }
  try {
    const text = aiRes.content.find(c => c.type === 'text')?.text ?? ''
    const jsonMatch = text.match(/\{[\s\S]+\}/)
    if (jsonMatch) aiData = JSON.parse(jsonMatch[0]) as typeof aiData
  } catch {
    // use defaults
  }

  return {
    bpm,
    durationSecs,
    key: null,
    timeSignature: null,
    sections: aiData.sections,
    energyNotes: aiData.energyNotes,
    hookMoment: aiData.hookMoment,
    source: 'drive',
  }
}
```

- [ ] **Step 5: Run tests to confirm they pass**

```bash
cd backend && npx vitest run src/tests/musicAnalyzer.test.ts
```

Expected: all 3 tests pass.

- [ ] **Step 6: Add `songAnalysis Json?` to Prisma schema**

Open `backend/prisma/schema.prisma`. In the `Campaign` model, add after `assetsFolderUrl String?`:

```prisma
  songAnalysis     Json?
```

The relevant lines now read:
```prisma
  assetsFolderUrl  String?
  songAnalysis     Json?
```

- [ ] **Step 7: Create the migration SQL file**

Create directory `backend/prisma/migrations/20260713000002_song_analysis/` and file `migration.sql`:

```sql
-- AlterTable: Campaign — add songAnalysis JSONB column
ALTER TABLE "Campaign" ADD COLUMN "songAnalysis" JSONB;
```

- [ ] **Step 8: Run prisma generate**

```bash
cd backend && npx prisma generate
```

Expected: Prisma Client regenerated with no errors.

- [ ] **Step 9: Add `POST /:id/analyze-music` route to `campaigns.ts`**

Open `backend/src/routes/campaigns.ts`. Add the import at the top:

```typescript
import { analyzeMusicUrl } from '../lib/musicAnalyzer.js'
```

Add the route after `GET /:id/assets` (at the end of the file):

```typescript
campaignsRouter.post('/:id/analyze-music', async (req, res) => {
  const [campaign, user] = await Promise.all([
    prisma.campaign.findFirst({ where: { id: req.params.id, userId: req.session.userId! } }),
    prisma.user.findUnique({ where: { id: req.session.userId! } }),
  ])
  if (!campaign) { res.status(404).json({ error: 'Not found' }); return }
  if (!campaign.musicUrl) { res.status(400).json({ error: 'No music URL — add one in campaign settings' }); return }
  if (!user?.accessToken) { res.status(401).json({ error: 'No Drive token — sign out and sign in again' }); return }

  let anthropicApiKey: string | undefined
  try {
    anthropicApiKey = user.anthropicApiKey ? decrypt(user.anthropicApiKey) : process.env.ANTHROPIC_API_KEY
  } catch {
    res.status(500).json({ error: 'Anthropic API key unreadable — re-save in Settings' }); return
  }
  if (!anthropicApiKey) { res.status(400).json({ error: 'Anthropic API key not configured — add it in Settings' }); return }

  try {
    const analysis = await analyzeMusicUrl(campaign.musicUrl, user.accessToken, anthropicApiKey, campaign.lyricsMarkdown)
    await prisma.campaign.update({ where: { id: req.params.id }, data: { songAnalysis: analysis as any } })
    res.json(analysis)
  } catch (err: any) {
    res.status(500).json({ error: 'Music analysis failed', message: err.message })
  }
})
```

- [ ] **Step 10: Add `analyzeMusic`, `SongAnalysis`, and `SongSection` to `api.ts`**

Open `frontend/src/lib/api.ts`. Add the interfaces above the `api` object (alongside `SettingsResponse` and `DriveFile`):

```typescript
export interface SongSection {
  label: string
  startSecs: number | null
  durationSecs: number | null
  description: string
}

export interface SongAnalysis {
  bpm: number | null
  durationSecs: number | null
  key: string | null
  timeSignature: string | null
  sections: SongSection[]
  energyNotes: string
  hookMoment: string
  source: 'spotify' | 'drive'
}
```

Add to the `api` object, after `getAssets`:

```typescript
  analyzeMusic: (id: string) => req<SongAnalysis>(`/campaigns/${id}/analyze-music`, { method: 'POST' }),
```

- [ ] **Step 11: Run full test suite**

```bash
cd backend && npx vitest run
```

Expected: all tests pass.

- [ ] **Step 12: Commit**

```bash
git add backend/src/lib/musicAnalyzer.ts \
        backend/src/tests/musicAnalyzer.test.ts \
        backend/prisma/schema.prisma \
        backend/prisma/migrations/20260713000002_song_analysis/migration.sql \
        backend/src/routes/campaigns.ts \
        frontend/src/lib/api.ts \
        backend/package.json \
        backend/package-lock.json
git commit -m "feat: music analyzer — Spotify + Drive audio analysis, schema, route, api.ts"
```

---

### Task 6: Music analysis UI on campaign detail

**Files:**
- Modify: `frontend/src/pages/Campaign/index.tsx` — add music analysis panel with Analyze button and section display

**Interfaces:**
- Consumes: `api.analyzeMusic(id: string): Promise<SongAnalysis>` (Task 5)
- Consumes: `SongAnalysis`, `SongSection` interfaces from `api.ts` (Task 5)
- Produces: Music Analysis panel below Creative Brief (only shown when `campaign.musicUrl` is set); "Analyze Music →" button triggers `POST /analyze-music`; results displayed as BPM / duration / key chips and section timeline

---

- [ ] **Step 1: Add `SongAnalysis` to the import**

Open `frontend/src/pages/Campaign/index.tsx`. Update the `api` import:

```typescript
import { api, type DriveFile, type SongAnalysis } from '../../lib/api.js'
```

- [ ] **Step 2: Add `analyzeMusicMutation`**

Inside `CampaignDetail`, after `saveFolderMutation`, add:

```typescript
  const analyzeMusicMutation = useMutation({
    mutationFn: () => api.analyzeMusic(id!),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['campaign', id] }),
    onError: (e: Error) => alert(`Music analysis failed: ${e.message}`),
  })
```

- [ ] **Step 3: Add the Music Analysis JSX panel**

In the JSX, place the Music Analysis panel immediately after the Assets Folder panel (before the tab bar `<div className="flex gap-1 border-b...">`):

```tsx
        {campaign.musicUrl && (
          <div className="mb-6 border border-charcoal-100 rounded-lg p-5">
            <div className="flex items-center justify-between mb-3">
              <label className="font-display text-xs tracking-widest uppercase text-charcoal-500">Music Analysis</label>
              <button
                onClick={() => analyzeMusicMutation.mutate()}
                disabled={analyzeMusicMutation.isPending}
                className="text-xs font-display uppercase tracking-wide text-brand hover:text-brand/70 transition-colors disabled:opacity-40"
              >
                {analyzeMusicMutation.isPending ? 'Analyzing...' : '♪ Analyze Music →'}
              </button>
            </div>
            {campaign.songAnalysis && (() => {
              const sa = campaign.songAnalysis as SongAnalysis
              return (
                <div className="space-y-2 text-sm">
                  <div className="flex gap-4 text-charcoal-600">
                    {sa.bpm != null && (
                      <span><span className="font-mono font-bold">{sa.bpm}</span> BPM</span>
                    )}
                    {sa.durationSecs != null && (
                      <span>
                        <span className="font-mono font-bold">
                          {Math.floor(sa.durationSecs / 60)}:{String(sa.durationSecs % 60).padStart(2, '0')}
                        </span>
                      </span>
                    )}
                    {sa.key && <span className="font-mono">{sa.key}</span>}
                  </div>
                  {sa.hookMoment && (
                    <p className="text-charcoal-500 text-xs">Hook: {sa.hookMoment}</p>
                  )}
                  {sa.sections.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 mt-2">
                      {sa.sections.map((s, i) => (
                        <span
                          key={i}
                          className="px-2 py-0.5 bg-charcoal-50 border border-charcoal-100 rounded text-xs text-charcoal-600"
                        >
                          {s.startSecs != null
                            ? `${Math.floor(s.startSecs / 60)}:${String(s.startSecs % 60).padStart(2, '0')} `
                            : ''}
                          {s.label}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )
            })()}
          </div>
        )}
```

- [ ] **Step 4: Verify frontend build**

```bash
cd frontend && npm run build
```

Expected: exits 0, no TypeScript errors.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/pages/Campaign/index.tsx
git commit -m "feat: music analysis UI — analyze button, BPM/key/sections display"
```

---

### Task 7: Wire music analysis into generate pipeline

**Files:**
- Modify: `backend/src/agents/arcAgent.ts` — add `songAnalysis?: SongAnalysis` param + prompt injection
- Modify: `backend/src/agents/contentAgent.ts` — add `songAnalysis?: SongAnalysis` param + prompt injection + updated `assetNote` description
- Modify: `backend/src/commands/generate.ts` — read `campaign.songAnalysis`, pass to both agents

**Interfaces:**
- Consumes: `SongAnalysis` from `musicAnalyzer.ts` (Task 5)
- Produces: updated `runArcAgent` signature: `(campaign, lyrics, apiKey?, creativeBrief?, format?, assets?, songAnalysis?)`
- Produces: updated `runContentAgent` signature: `(campaign, arc, lyrics, slots, dayOffset, apiKey?, format?, assets?, songAnalysis?)`

---

- [ ] **Step 1: Write the failing tests**

Add a new `describe` block at the end of `backend/src/tests/viralContent.test.ts`:

```typescript
describe('songAnalysis wired into prompts', () => {
  it('arc agent injects BPM and hookMoment into system prompt', async () => {
    const { runArcAgent } = await import('../agents/arcAgent.js')
    const Anthropic = (await import('@anthropic-ai/sdk')).default as any
    const mockCampaign = {
      id: 'c1', title: 'T', artist: 'A', label: 'L', brandTone: 'warm', brandIdentity: 'indie',
      releaseDate: new Date('2026-09-01'), creativeBrief: null,
    } as any
    const mockLyrics = { allLines: ['think about us'], sections: [] }
    const mockSongAnalysis = {
      bpm: 128, durationSecs: 213, key: 'G major', timeSignature: '4/4',
      sections: [
        { label: 'intro', startSecs: 0, durationSecs: 15, description: 'instrumental' },
        { label: 'chorus', startSecs: 45, durationSecs: 20, description: 'hook' },
      ],
      energyNotes: 'high energy', hookMoment: 'chorus at 45s', source: 'spotify' as const,
    }
    await runArcAgent(mockCampaign, mockLyrics, 'test-key', null, undefined, undefined, mockSongAnalysis)
    const instance = Anthropic.mock.results[Anthropic.mock.results.length - 1]?.value
    const callArgs = instance?.messages?.create?.mock?.calls?.[0]?.[0]
    expect(callArgs?.system).toContain('MUSIC ANALYSIS')
    expect(callArgs?.system).toContain('128')
    expect(callArgs?.system).toContain('chorus at 45s')
    expect(callArgs?.system).toContain('intro @0s')
  })

  it('content agent injects bpm and hookMoment into user prompt', async () => {
    const { runContentAgent } = await import('../agents/contentAgent.js')
    const Anthropic = (await import('@anthropic-ai/sdk')).default as any
    const mockCampaign = {
      id: 'c1', title: 'T', artist: 'A', label: 'L', brandTone: 'warm', brandIdentity: 'indie',
      releaseDate: new Date('2026-09-01'),
    } as any
    const mockArc = { preTheme: 'longing', dropDayTheme: 'arrival', postTheme: 'remembrance', motifs: ['test'], rawJson: '{}' }
    const mockLyrics = { allLines: ['test'], sections: [] }
    const mockSlots = [{ dayOffset: -1, platform: 'TIKTOK', scheduledAt: new Date() }]
    const mockSongAnalysis = {
      bpm: 95, durationSecs: 190, key: 'C minor', timeSignature: '4/4',
      sections: [], energyNotes: 'moderate', hookMoment: 'bridge at ~2:10', source: 'drive' as const,
    }
    await runContentAgent(mockCampaign, mockArc, mockLyrics, mockSlots, -1, 'test-key', undefined, undefined, mockSongAnalysis)
    const instance = Anthropic.mock.results[Anthropic.mock.results.length - 1]?.value
    const callArgs = instance?.messages?.create?.mock?.calls?.[0]?.[0]
    const userMsg = callArgs?.messages?.[0]?.content as string
    expect(userMsg).toContain('95')
    expect(userMsg).toContain('bridge at ~2:10')
  })
})
```

- [ ] **Step 2: Run tests to confirm they fail**

```bash
cd backend && npx vitest run src/tests/viralContent.test.ts
```

Expected: the 2 new tests fail because `songAnalysis` param doesn't exist yet.

- [ ] **Step 3: Update `arcAgent.ts` — import `SongAnalysis`, update signature and `buildSystemPrompt`**

Open `backend/src/agents/arcAgent.ts`. Add import:

```typescript
import type { SongAnalysis } from '../lib/musicAnalyzer.js'
```

Update `buildSystemPrompt` signature:

```typescript
function buildSystemPrompt(creativeBrief?: string | null, format?: ContentFormat, assets?: DriveFile[], songAnalysis?: SongAnalysis): string {
```

After the `assets` injection block (the `if (assets && assets.length > 0)` block), add:

```typescript
  if (songAnalysis) {
    let musicCtx = `\n\nMUSIC ANALYSIS (use this to time content to the song):`
    if (songAnalysis.bpm) musicCtx += `\nBPM: ${songAnalysis.bpm}`
    if (songAnalysis.key) musicCtx += ` | Key: ${songAnalysis.key}`
    if (songAnalysis.hookMoment) musicCtx += `\nHook moment: ${songAnalysis.hookMoment}`
    if (songAnalysis.sections.length > 0) {
      musicCtx += `\nSections: ${songAnalysis.sections.map(s => `${s.label}${s.startSecs != null ? ` @${s.startSecs}s` : ''}`).join(' → ')}`
    }
    system += musicCtx
  }
```

Update `runArcAgent` signature:

```typescript
export async function runArcAgent(
  campaign: Campaign,
  lyrics: ParsedLyrics,
  apiKey?: string,
  creativeBrief?: string | null,
  format?: ContentFormat,
  assets?: DriveFile[],
  songAnalysis?: SongAnalysis,
): Promise<ArcResult> {
```

Update the `buildSystemPrompt` call inside `runArcAgent`:

```typescript
    system: buildSystemPrompt(creativeBrief, format, assets, songAnalysis),
```

- [ ] **Step 4: Update `contentAgent.ts` — import `SongAnalysis`, update signature, inject into prompt**

Open `backend/src/agents/contentAgent.ts`. Add import:

```typescript
import type { SongAnalysis } from '../lib/musicAnalyzer.js'
```

Update `runContentAgent` signature:

```typescript
export async function runContentAgent(
  campaign: Campaign,
  arc: ArcResult,
  lyrics: ParsedLyrics,
  slots: PostSlot[],
  dayOffset: number,
  apiKey?: string,
  format?: ContentFormat,
  assets?: DriveFile[],
  songAnalysis?: SongAnalysis,
): Promise<PostDraft[]> {
```

Update the `assetNote` description in `SUBMIT_POSTS_TOOL` (inside the tool schema `properties` block):

```typescript
            assetNote: { type: 'string', description: 'Specific filename from available assets OR a concrete visual description. If music analysis shows a hook moment, reference it for editing timing.' }
```

After the `assetsLine` const, add a `musicLine` const, and include it in the prompt:

```typescript
  const musicLine = songAnalysis
    ? `\nMusic: ${songAnalysis.bpm ?? '?'}bpm, hook at ${songAnalysis.hookMoment}`
    : ''

  const prompt = `Campaign: "${campaign.title}" by ${campaign.artist}
Day: ${dayOffset} (${phase})
Platforms today: ${platforms.join(', ')}
Phase theme: ${theme}
Key motifs: ${arc.motifs.join(' | ')}
Brand tone: ${campaign.brandTone}
${formatGuidance ? `\nFormat: ${formatGuidance}` : ''}${assetsLine}${musicLine}

Lyrics:
${lyricSample}

Write one post per platform. Each post MUST include an exact lyric quote in lyricSource. No paraphrasing.`
```

- [ ] **Step 5: Update `generate.ts` — read `songAnalysis` and pass to both agents**

Open `backend/src/commands/generate.ts`. Add import:

```typescript
import type { SongAnalysis } from '../lib/musicAnalyzer.js'
```

After the `assets` fetch block, add:

```typescript
    const songAnalysis = (campaign.songAnalysis as SongAnalysis | null) ?? undefined
```

Update the `runArcAgent` call:

```typescript
    const arc = await runArcAgent(campaign, parsedLyrics, anthropicApiKey, campaign.creativeBrief, format, assets, songAnalysis)
```

Update the `runContentAgent` call inside the `for` loop:

```typescript
      const drafts = await runContentAgent(campaign, arc, parsedLyrics, slots, dayOffset, anthropicApiKey, format, assets, songAnalysis)
```

- [ ] **Step 6: Run tests to confirm they pass**

```bash
cd backend && npx vitest run src/tests/viralContent.test.ts
```

Expected: all 7 tests pass (3 from Task 1 + 2 from Task 4 + 2 new).

- [ ] **Step 7: Run full test suite**

```bash
cd backend && npx vitest run
```

Expected: all tests pass.

- [ ] **Step 8: Verify frontend build**

```bash
cd frontend && npm run build
```

Expected: exits 0, no TypeScript errors.

- [ ] **Step 9: Commit**

```bash
git add backend/src/agents/arcAgent.ts \
        backend/src/agents/contentAgent.ts \
        backend/src/commands/generate.ts \
        backend/src/tests/viralContent.test.ts
git commit -m "feat: wire song analysis into generate pipeline (arc + content agents)"
```

---

## Env Setup Checklist (operator must do before Task 5)

These are not code changes — they are environment configuration steps:

1. Add to `backend/.env`:
   ```
   SPOTIFY_CLIENT_ID=<your Spotify app client ID>
   SPOTIFY_CLIENT_SECRET=<your Spotify app client secret>
   ```
   Create the Spotify app at https://developer.spotify.com/dashboard — enable "Web API". No redirect URI needed (client credentials flow).

2. The Drive path in Task 5 (`analyzeDriveFile`) requires the campaign to have a music file stored in Google Drive and accessible via the user's OAuth `accessToken`. No additional Drive scope is needed — the existing `drive.readonly` scope (granted at login) covers this.
