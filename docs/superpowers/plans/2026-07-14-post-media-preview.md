# Post Media Preview Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show real media inside the post preview drawer — Higgsfield videos play automatically; Drive folder images/videos can be selected per-post and appear in the platform preview mockup.

**Architecture:** Four layers in sequence — (1) DB adds `assetFileId`+`assetMimeType` to Post; (2) a backend proxy route `GET /api/drive/asset/:fileId` fetches Drive files using the user's OAuth token and streams them to the browser; (3) `PlatformPreview` gains a `mediaUrl`+`assetMimeType` prop pair and renders a `<video>` or `<img>` inside each platform chrome; (4) `PostEditor` auto-detects Higgsfield video (`post.videoUrl` → highest priority), lists Drive assets for manual selection, saves the choice, and passes the right `mediaUrl` to `PlatformPreview`.

**Tech Stack:** Prisma 6, Express 5, Google Drive API v3 (googleapis), React 19, TanStack Query v5, Tailwind CSS v4.

## Global Constraints

- ESM throughout — all TypeScript relative imports use `.js` extension even in `.ts` source files.
- Backend port 4001, frontend port 5174, Postgres port 5433.
- No new npm packages — use existing `googleapis`, `@tanstack/react-query`, `lucide-react`.
- Tailwind v4 — configured via `@theme` in `frontend/src/index.css`, no `tailwind.config.*`.
- `pool: 'forks'` is already set in `frontend/vitest.config.ts` — keep it.
- All DB queries scoped to `userId` via `req.session.userId!`.
- `getDriveClient(accessToken)` is exported from `backend/src/lib/driveClient.ts` — use it.
- `DriveFile` interface (in `frontend/src/lib/api.ts`): `{ id, name, mimeType, webViewLink, size? }`.

---

### Task 1: DB — `assetFileId` + `assetMimeType` on Post

**Files:**
- Modify: `backend/prisma/schema.prisma` — add two optional String fields to Post
- Create: `backend/prisma/migrations/20260714000001_post_asset/migration.sql`
- Modify: `backend/src/routes/campaigns.ts` — add fields to `UpdatePostSchema`

**Interfaces:**
- Produces: `post.assetFileId: string | null`, `post.assetMimeType: string | null` available on all Post queries

- [ ] **Step 1: Add fields to schema.prisma**

Open `backend/prisma/schema.prisma`. In the `Post` model, add these two lines after `approved Boolean @default(false)`:

```prisma
  assetFileId   String?
  assetMimeType String?
```

The Post model block should now look like:

```prisma
model Post {
  id          String       @id @default(cuid())
  campaignId  String
  campaign    Campaign     @relation(fields: [campaignId], references: [id], onDelete: Cascade)
  platform    Platform
  caption     String
  hashtags    String[]
  lyricSource String
  assetNote   String
  scheduledAt DateTime
  dayOffset   Int
  approved    Boolean      @default(false)
  assetFileId   String?
  assetMimeType String?
  bufferId    String?
  videoJobId  String?
  videoStatus VideoStatus?
  videoUrl    String?
  createdAt   DateTime     @default(now())
  updatedAt   DateTime     @updatedAt

  @@index([campaignId, dayOffset])
}
```

- [ ] **Step 2: Create the migration SQL**

Create `backend/prisma/migrations/20260714000001_post_asset/migration.sql`:

```sql
ALTER TABLE "Post" ADD COLUMN "assetFileId" TEXT;
ALTER TABLE "Post" ADD COLUMN "assetMimeType" TEXT;
```

- [ ] **Step 3: Apply the migration**

```bash
cd backend
npx prisma migrate resolve --applied 20260714000001_post_asset
npx prisma generate
```

Expected: `Prisma schema loaded` and `Generated Prisma Client`.

If `migrate resolve` says the migration is already in the journal, run `npx prisma db push` instead.

- [ ] **Step 4: Add fields to UpdatePostSchema in campaigns.ts**

Open `backend/src/routes/campaigns.ts`. Find `UpdatePostSchema` definition (search for `const UpdatePostSchema`). It currently reads:

```typescript
const UpdatePostSchema = z.object({
  caption: z.string().min(1).max(2200).optional(),
  hashtags: z.array(z.string()).optional(),
  approved: z.boolean().optional(),
})
```

Replace it with:

```typescript
const UpdatePostSchema = z.object({
  caption: z.string().min(1).max(2200).optional(),
  hashtags: z.array(z.string()).optional(),
  approved: z.boolean().optional(),
  assetFileId: z.string().nullable().optional(),
  assetMimeType: z.string().nullable().optional(),
})
```

- [ ] **Step 5: Verify the server starts cleanly**

```bash
cd backend
npm run dev
```

Expected: `BSF Platform backend :4001` — no TypeScript errors.

- [ ] **Step 6: Commit**

```bash
cd backend
git add prisma/schema.prisma prisma/migrations/20260714000001_post_asset/migration.sql src/routes/campaigns.ts
git commit -m "feat: add assetFileId and assetMimeType to Post model"
```

---

### Task 2: Backend — Drive asset proxy route

**Files:**
- Modify: `backend/src/routes/drive.ts` — add `GET /api/drive/asset/:fileId`

**Interfaces:**
- Consumes: `getDriveClient(accessToken)` from `../lib/driveClient.js`; `prisma` from `../lib/db.js`; `req.session.userId!` (session-guarded by existing `driveRouter.use(requireAuth)`)
- Produces: `GET /api/drive/asset/:fileId` — streams the file bytes with correct `Content-Type` and `Cache-Control: private, max-age=300`. Returns 401 if no Drive token, 502 on Drive error.

- [ ] **Step 1: Write a failing test**

Create `backend/src/tests/drive.asset.test.ts`:

```typescript
import { describe, it, expect, vi, beforeEach } from 'vitest'

// Mock prisma and driveClient before imports
vi.mock('../lib/db.js', () => ({
  prisma: {
    user: {
      findUnique: vi.fn(),
    },
  },
}))

vi.mock('../lib/driveClient.js', () => ({
  getDriveClient: vi.fn(),
  fetchDocAsText: vi.fn(),
  getFileMetadata: vi.fn(),
  listFolderFiles: vi.fn(),
  extractFileId: vi.fn(),
}))

import request from 'supertest'
import { createApp } from '../app.js'
import { prisma } from '../lib/db.js'
import { getDriveClient } from '../lib/driveClient.js'

const mockGetDriveClient = vi.mocked(getDriveClient)
const mockUserFindUnique = vi.mocked(prisma.user.findUnique)

function makeApp() {
  const app = createApp()
  // inject userId into session for tests
  app.use((req: any, _res: any, next: any) => {
    req.session = { userId: 'user-1' }
    next()
  })
  return app
}

describe('GET /api/drive/asset/:fileId', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('returns 401 when no Drive token', async () => {
    mockUserFindUnique.mockResolvedValue({ id: 'user-1', accessToken: null } as any)
    const app = makeApp()
    const res = await request(app).get('/api/drive/asset/abc123')
    expect(res.status).toBe(401)
  })

  it('streams file with correct content-type', async () => {
    mockUserFindUnique.mockResolvedValue({ id: 'user-1', accessToken: 'tok' } as any)

    const { Readable } = await import('stream')
    const fakeStream = Readable.from([Buffer.from('fake-image-bytes')])

    const mockDrive = {
      files: {
        get: vi.fn()
          .mockResolvedValueOnce({ data: { mimeType: 'image/jpeg' } })
          .mockResolvedValueOnce({ data: fakeStream }),
      },
    }
    mockGetDriveClient.mockReturnValue(mockDrive as any)

    const app = makeApp()
    const res = await request(app).get('/api/drive/asset/abc123')
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toMatch(/image\/jpeg/)
  })
})
```

- [ ] **Step 2: Run the test — verify it fails**

```bash
cd backend
npx vitest run src/tests/drive.asset.test.ts
```

Expected: test fails because the route does not exist yet.

- [ ] **Step 3: Add the proxy route to drive.ts**

Open `backend/src/routes/drive.ts`. Add this import at the top (after existing imports):

```typescript
import { getDriveClient } from '../lib/driveClient.js'
```

(It may already be imported — if so, skip.)

Then add this route at the end of the file, before the closing line:

```typescript
// GET /api/drive/asset/:fileId — proxy Drive file to browser with auth
driveRouter.get('/asset/:fileId', async (req, res) => {
  const { fileId } = req.params
  const user = await prisma.user.findUnique({ where: { id: req.session.userId! } })
  if (!user?.accessToken) {
    res.status(401).json({ error: 'No Drive token — re-authenticate' })
    return
  }
  try {
    const drive = getDriveClient(user.accessToken)
    const meta = await drive.files.get({ fileId, fields: 'mimeType' })
    const mimeType = meta.data.mimeType ?? 'application/octet-stream'
    res.setHeader('Content-Type', mimeType)
    res.setHeader('Cache-Control', 'private, max-age=300')
    res.setHeader('Accept-Ranges', 'bytes')
    const fileRes = await drive.files.get(
      { fileId, alt: 'media' },
      { responseType: 'stream' },
    )
    fileRes.data.pipe(res)
  } catch (err: any) {
    if (!res.headersSent) {
      res.status(502).json({ error: 'Drive fetch error', message: err.message })
    }
  }
})
```

- [ ] **Step 4: Run the test — verify it passes**

```bash
cd backend
npx vitest run src/tests/drive.asset.test.ts
```

Expected: 2/2 passing.

- [ ] **Step 5: Run the full backend test suite**

```bash
cd backend
npx vitest run
```

Expected: all tests pass. No regressions.

- [ ] **Step 6: Commit**

```bash
cd backend
git add src/routes/drive.ts src/tests/drive.asset.test.ts
git commit -m "feat: add Drive asset proxy route GET /api/drive/asset/:fileId"
```

---

### Task 3: PlatformPreview — media slot

**Files:**
- Modify: `frontend/src/components/posts/PlatformPreview.tsx`

**Interfaces:**
- Consumes (new props added to `PlatformPreviewProps`):
  - `videoUrl?: string | null` — Higgsfield CDN URL; renders `<video>` when set (highest priority)
  - `assetFileId?: string | null` — Drive file ID; when set and no videoUrl, renders `/api/drive/asset/{assetFileId}`
  - `assetMimeType?: string | null` — MIME type of the Drive asset; determines `<video>` vs `<img>` tag
- Produces: updated `PlatformPreview` component; all existing props (`platform`, `caption`, `hashtags`, `scheduledAt`) unchanged

**Behaviour:**
- Priority: `videoUrl` beats `assetFileId`. If `videoUrl` is set → always render `<video autoPlay muted loop playsInline>`.
- If `assetFileId` and `assetMimeType` starts with `video/` → render `<video>` pointing at `/api/drive/asset/{assetFileId}`.
- If `assetFileId` and `assetMimeType` starts with `image/` → render `<img>` pointing at `/api/drive/asset/{assetFileId}`.
- If neither → keep the existing gradient placeholder unchanged.
- Each platform sub-component receives a `mediaSlot: React.ReactNode` prop and renders it where the gradient was.

- [ ] **Step 1: Write a failing test**

Create `frontend/src/components/posts/PlatformPreview.test.tsx`:

```tsx
import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { PlatformPreview } from './PlatformPreview.js'

const base = {
  platform: 'INSTAGRAM' as const,
  caption: 'Test caption',
  hashtags: ['music'],
  scheduledAt: new Date().toISOString(),
}

describe('PlatformPreview media slot', () => {
  it('renders video element when videoUrl is set', () => {
    render(<PlatformPreview {...base} videoUrl="https://cdn.example.com/video.mp4" />)
    expect(document.querySelector('video')).toBeTruthy()
  })

  it('renders img when assetFileId + image mimeType', () => {
    render(<PlatformPreview {...base} assetFileId="file-123" assetMimeType="image/jpeg" />)
    const img = document.querySelector('img') as HTMLImageElement
    expect(img).toBeTruthy()
    expect(img.src).toContain('/api/drive/asset/file-123')
  })

  it('renders video for drive video asset', () => {
    render(<PlatformPreview {...base} assetFileId="vid-456" assetMimeType="video/mp4" />)
    const video = document.querySelector('video') as HTMLVideoElement
    expect(video).toBeTruthy()
    expect(video.src).toContain('/api/drive/asset/vid-456')
  })

  it('shows gradient placeholder when no media', () => {
    const { container } = render(<PlatformPreview {...base} />)
    // gradient placeholder has no video or img
    expect(container.querySelector('video')).toBeNull()
    expect(container.querySelector('img')).toBeNull()
  })
})
```

- [ ] **Step 2: Run the test — verify it fails**

```bash
cd frontend
npx vitest run src/components/posts/PlatformPreview.test.tsx
```

Expected: fails because `PlatformPreview` doesn't accept `videoUrl` prop yet.

- [ ] **Step 3: Rewrite PlatformPreview.tsx**

Replace the entire file with:

```tsx
import React from 'react'

interface PlatformPreviewProps {
  platform: 'TIKTOK' | 'INSTAGRAM' | 'YOUTUBE' | 'FACEBOOK'
  caption: string
  hashtags: string[]
  scheduledAt: string
  videoUrl?: string | null
  assetFileId?: string | null
  assetMimeType?: string | null
}

const CHAR_LIMIT = 150

function truncate(text: string, limit = CHAR_LIMIT) {
  return text.length > limit ? text.slice(0, limit) + '…' : text
}

function formatHashtags(tags: string[]) {
  return tags.map(h => (h.startsWith('#') ? h : `#${h}`)).join(' ')
}

function MediaSlot({
  videoUrl,
  assetFileId,
  assetMimeType,
  className,
  placeholderClassName,
}: {
  videoUrl?: string | null
  assetFileId?: string | null
  assetMimeType?: string | null
  className: string
  placeholderClassName: string
}) {
  const src = videoUrl ?? (assetFileId ? `/api/drive/asset/${assetFileId}` : null)
  const isVideo = videoUrl != null || (assetMimeType?.startsWith('video/') ?? false)

  if (src && isVideo) {
    return (
      <video
        src={src}
        className={className}
        autoPlay
        muted
        loop
        playsInline
        style={{ objectFit: 'cover' }}
      />
    )
  }
  if (src && !isVideo) {
    return (
      <img
        src={src}
        className={className}
        style={{ objectFit: 'cover' }}
        alt="post asset"
      />
    )
  }
  return (
    <div className={placeholderClassName}>
      <span className="opacity-20 text-4xl">🎵</span>
    </div>
  )
}

function PhoneFrame({ children, dark = false }: { children: React.ReactNode; dark?: boolean }) {
  return (
    <div
      className={`relative w-[272px] rounded-[2rem] border-4 shadow-xl overflow-hidden flex flex-col ${
        dark ? 'border-charcoal-900 bg-black' : 'border-charcoal-200 bg-white'
      }`}
      style={{ height: '482px' }}
    >
      <div className={`h-6 flex items-center justify-center shrink-0 ${dark ? 'bg-black' : 'bg-white'}`}>
        <div className="w-14 h-3 bg-charcoal-900 rounded-full opacity-70" />
      </div>
      <div className="flex-1 overflow-hidden relative">{children}</div>
    </div>
  )
}

function InstagramPreview({
  caption, hashtags, videoUrl, assetFileId, assetMimeType,
}: { caption: string; hashtags: string[]; videoUrl?: string | null; assetFileId?: string | null; assetMimeType?: string | null }) {
  const hashtagStr = formatHashtags(hashtags)
  return (
    <PhoneFrame>
      <div className="flex items-center justify-between px-3 py-2 border-b border-charcoal-100 bg-white">
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-full bg-gradient-to-br from-[#f09433] via-[#e6683c] to-[#bc1888]" />
          <span className="text-[11px] font-semibold text-charcoal-900">blueskyfable</span>
        </div>
        <span className="text-charcoal-400 text-sm tracking-widest">···</span>
      </div>
      <MediaSlot
        videoUrl={videoUrl}
        assetFileId={assetFileId}
        assetMimeType={assetMimeType}
        className="w-full object-cover"
        placeholderClassName="w-full bg-gradient-to-br from-indigo-400 via-purple-400 to-pink-400 flex items-center justify-center"
        style={{ height: '272px' }}
      />
      <div className="px-3 py-1.5 flex gap-3 text-base bg-white">
        <span>♥</span><span>💬</span><span>✈</span>
        <span className="ml-auto">🔖</span>
      </div>
      <div className="px-3 pb-2 text-[11px] text-charcoal-700 bg-white overflow-hidden">
        <span className="font-semibold">blueskyfable </span>
        <span>{truncate(caption, 80)}</span>
        {caption.length > 80 && <span className="text-charcoal-400"> …more</span>}
        {hashtagStr && (
          <div className="text-[#00376b] mt-0.5 text-[10px]">{truncate(hashtagStr, 60)}</div>
        )}
      </div>
    </PhoneFrame>
  )
}

function TikTokPreview({
  caption, hashtags, videoUrl, assetFileId, assetMimeType,
}: { caption: string; hashtags: string[]; videoUrl?: string | null; assetFileId?: string | null; assetMimeType?: string | null }) {
  const hashtagStr = formatHashtags(hashtags)
  return (
    <PhoneFrame dark>
      <div className="absolute inset-0">
        <MediaSlot
          videoUrl={videoUrl}
          assetFileId={assetFileId}
          assetMimeType={assetMimeType}
          className="w-full h-full object-cover"
          placeholderClassName="w-full h-full bg-gradient-to-b from-charcoal-800 via-charcoal-900 to-black flex items-center justify-center"
        />
      </div>
      <div className="absolute right-2 bottom-20 flex flex-col gap-4 items-center text-white text-[10px]">
        <div className="flex flex-col items-center gap-0.5">
          <div className="w-8 h-8 rounded-full bg-gradient-to-br from-indigo-400 to-purple-400 border-2 border-white" />
          <span className="text-[9px] bg-[#fe2c55] rounded-full w-4 h-4 flex items-center justify-center font-bold">+</span>
        </div>
        <div className="flex flex-col items-center"><span className="text-xl">♥</span><span>12.4k</span></div>
        <div className="flex flex-col items-center"><span className="text-xl">💬</span><span>345</span></div>
        <div className="flex flex-col items-center"><span className="text-xl">↗</span><span>1.2k</span></div>
      </div>
      <div className="absolute bottom-3 left-3 right-12 text-white">
        <div className="text-[11px] font-bold mb-0.5">@blueskyfable</div>
        <div className="text-[10px] leading-snug">{truncate(caption, 90)}</div>
        {hashtagStr && (
          <div className="text-[9px] text-blue-300 mt-0.5">{truncate(hashtagStr, 55)}</div>
        )}
        <div className="text-[9px] mt-1 opacity-60">♫ Original Sound · Blue Sky Fable</div>
      </div>
    </PhoneFrame>
  )
}

function FacebookPreview({
  caption, hashtags, videoUrl, assetFileId, assetMimeType,
}: { caption: string; hashtags: string[]; videoUrl?: string | null; assetFileId?: string | null; assetMimeType?: string | null }) {
  const hashtagStr = formatHashtags(hashtags)
  return (
    <div className="w-[272px] bg-white border border-charcoal-200 rounded-lg shadow-md overflow-hidden">
      <div className="px-3 py-2 flex items-center gap-2">
        <div className="w-8 h-8 rounded-full bg-gradient-to-br from-indigo-400 to-purple-400 shrink-0" />
        <div>
          <div className="text-[11px] font-semibold text-charcoal-900">Blue Sky Fable</div>
          <div className="text-[9px] text-charcoal-400">Just now · 🌐</div>
        </div>
      </div>
      <div className="px-3 pb-2 text-[11px] text-charcoal-800">
        {truncate(caption, 180)}
        {hashtagStr && (
          <span className="text-[#1877f2] ml-1 text-[10px]">{truncate(hashtagStr, 50)}</span>
        )}
      </div>
      <MediaSlot
        videoUrl={videoUrl}
        assetFileId={assetFileId}
        assetMimeType={assetMimeType}
        className="w-full object-cover"
        placeholderClassName="w-full h-32 bg-gradient-to-br from-indigo-400 via-purple-400 to-pink-400 flex items-center justify-center"
      />
      <div className="px-3 py-2 flex gap-4 border-t border-charcoal-100 text-[11px] text-charcoal-500">
        <span>👍 Like</span><span>💬 Comment</span><span>↗ Share</span>
      </div>
    </div>
  )
}

function YouTubePreview({
  caption, videoUrl, assetFileId, assetMimeType,
}: { caption: string; videoUrl?: string | null; assetFileId?: string | null; assetMimeType?: string | null }) {
  const hasVideo = videoUrl != null || (assetMimeType?.startsWith('video/') && assetFileId != null)
  const src = videoUrl ?? (assetFileId ? `/api/drive/asset/${assetFileId}` : null)
  return (
    <div className="w-[272px] bg-white rounded-lg shadow-md overflow-hidden">
      <div className="relative w-full aspect-video overflow-hidden">
        {hasVideo && src ? (
          <video
            src={src}
            className="w-full h-full object-cover"
            autoPlay
            muted
            loop
            playsInline
          />
        ) : assetFileId && assetMimeType?.startsWith('image/') ? (
          <img
            src={`/api/drive/asset/${assetFileId}`}
            className="w-full h-full object-cover"
            alt="thumbnail"
          />
        ) : (
          <div className="w-full h-full bg-gradient-to-br from-charcoal-700 to-charcoal-900 flex items-center justify-center">
            <span className="text-4xl opacity-10">🎵</span>
          </div>
        )}
        {!hasVideo && (
          <div className="absolute inset-0 flex items-center justify-center">
            <div className="w-10 h-10 bg-red-600 rounded-full flex items-center justify-center shadow-lg opacity-90">
              <span className="text-white text-base ml-0.5">▶</span>
            </div>
          </div>
        )}
      </div>
      <div className="p-2 flex gap-2">
        <div className="w-7 h-7 rounded-full bg-gradient-to-br from-indigo-400 to-purple-400 shrink-0 mt-0.5" />
        <div className="min-w-0">
          <div className="text-[11px] font-semibold text-charcoal-900 leading-snug line-clamp-2">
            {truncate(caption, 70)}
          </div>
          <div className="text-[10px] text-charcoal-400 mt-0.5">Blue Sky Fable · Just now</div>
        </div>
      </div>
    </div>
  )
}

export function PlatformPreview({
  platform, caption, hashtags, scheduledAt, videoUrl, assetFileId, assetMimeType,
}: PlatformPreviewProps) {
  const dateStr = new Date(scheduledAt).toLocaleDateString('en-US', {
    weekday: 'short', month: 'short', day: 'numeric',
  })
  const mediaProps = { videoUrl, assetFileId, assetMimeType }
  return (
    <div className="flex flex-col items-center gap-3">
      <div className="font-display text-xs tracking-widest uppercase text-charcoal-400">
        {platform} Preview
      </div>
      {platform === 'INSTAGRAM' && <InstagramPreview caption={caption} hashtags={hashtags} {...mediaProps} />}
      {platform === 'TIKTOK' && <TikTokPreview caption={caption} hashtags={hashtags} {...mediaProps} />}
      {platform === 'FACEBOOK' && <FacebookPreview caption={caption} hashtags={hashtags} {...mediaProps} />}
      {platform === 'YOUTUBE' && <YouTubePreview caption={caption} {...mediaProps} />}
      <div className="text-[10px] text-charcoal-400 font-mono">Sched: {dateStr}</div>
    </div>
  )
}
```

Note: the `MediaSlot` component is passed inline to each platform sub-component. Instagram and Facebook use a fixed-height slot — pass a `style={{ height: '272px' }}` prop on the InstagramPreview's `MediaSlot`. The `MediaSlot` interface must accept an optional `style` prop:

```tsx
function MediaSlot({
  videoUrl, assetFileId, assetMimeType, className, placeholderClassName, style,
}: {
  videoUrl?: string | null
  assetFileId?: string | null
  assetMimeType?: string | null
  className: string
  placeholderClassName: string
  style?: React.CSSProperties
}) {
  const src = videoUrl ?? (assetFileId ? `/api/drive/asset/${assetFileId}` : null)
  const isVideo = videoUrl != null || (assetMimeType?.startsWith('video/') ?? false)

  if (src && isVideo) {
    return (
      <video src={src} className={className} style={{ objectFit: 'cover', ...style }}
        autoPlay muted loop playsInline />
    )
  }
  if (src && !isVideo) {
    return (
      <img src={src} className={className} style={{ objectFit: 'cover', ...style }} alt="post asset" />
    )
  }
  return (
    <div className={placeholderClassName} style={style}>
      <span className="opacity-20 text-4xl">🎵</span>
    </div>
  )
}
```

Use this updated `MediaSlot` for all sub-components. For Instagram: `<MediaSlot ... style={{ height: '272px' }} />`.

- [ ] **Step 4: Run the test — verify it passes**

```bash
cd frontend
npx vitest run src/components/posts/PlatformPreview.test.tsx
```

Expected: 4/4 passing.

- [ ] **Step 5: Run the full frontend test suite**

```bash
cd frontend
npx vitest run
```

Expected: all tests pass.

- [ ] **Step 6: Commit**

```bash
cd frontend
git add src/components/posts/PlatformPreview.tsx src/components/posts/PlatformPreview.test.tsx
git commit -m "feat: add media slot to PlatformPreview (video + Drive image support)"
```

---

### Task 4: PostEditor — asset picker + media wiring

**Files:**
- Modify: `frontend/src/components/posts/PostEditor.tsx`

**Interfaces:**
- Consumes:
  - `api.getAssets(campaignId): Promise<DriveFile[]>` (existing — imported from `../../lib/api.js`)
  - `api.updatePost(campaignId, post.id, { assetFileId, assetMimeType })` (existing PATCH — now accepts new fields from Task 1)
  - `PlatformPreview` now accepts `videoUrl`, `assetFileId`, `assetMimeType` props (from Task 3)
  - `post.videoUrl: string | null` — Higgsfield CDN URL (existing field on post)
  - `post.assetFileId: string | null` — persisted Drive selection (new from Task 1)
  - `post.assetMimeType: string | null` — persisted MIME type (new from Task 1)
  - `DriveFile` interface: `{ id: string; name: string; mimeType: string; webViewLink: string; size?: string }` (from `../../lib/api.js`)
- Produces: updated `PostEditor` with asset picker and live media preview

**Behaviour:**
- Left panel: PlatformPreview at top; asset picker grid below (only if `campaignId` has assets in the Drive folder)
- Asset picker shows file name + icon (🎬 video, 🖼 image, 📄 other); selected file has indigo ring
- Selecting a Drive file: update local state + PATCH `{ assetFileId, assetMimeType }` to backend immediately (separate from Save Changes)
- If `post.videoUrl` is set: show the Higgsfield video in preview (always — regardless of asset selection); show "● Video ready" badge in the asset area instead of the picker
- `videoUrl` always wins over selected asset in the preview

- [ ] **Step 1: Write failing tests**

Create `frontend/src/components/posts/PostEditor.assetPicker.test.tsx`:

```tsx
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { PostEditor } from './PostEditor.js'

vi.mock('../../lib/api.js', () => ({
  api: {
    updatePost: vi.fn().mockResolvedValue({}),
    approvePost: vi.fn().mockResolvedValue({}),
    pushPost: vi.fn().mockResolvedValue({}),
    getAssets: vi.fn().mockResolvedValue([
      { id: 'file-1', name: 'cover.jpg', mimeType: 'image/jpeg', webViewLink: 'https://drive.google.com/file/d/file-1' },
      { id: 'vid-2', name: 'promo.mp4', mimeType: 'video/mp4', webViewLink: 'https://drive.google.com/file/d/vid-2' },
    ]),
  },
}))

vi.mock('../../lib/auth.js', () => ({
  useAuth: () => ({ user: { id: 'u1' } }),
}))

const basePost = {
  id: 'post-1',
  platform: 'INSTAGRAM',
  caption: 'test',
  hashtags: ['music'],
  lyricSource: 'some lyric',
  assetNote: 'use cover art',
  scheduledAt: new Date().toISOString(),
  dayOffset: 0,
  approved: false,
  bufferId: null,
  videoUrl: null,
  assetFileId: null,
  assetMimeType: null,
}

function wrap(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>)
}

describe('PostEditor asset picker', () => {
  beforeEach(() => vi.clearAllMocks())

  it('shows asset picker when assets exist', async () => {
    wrap(<PostEditor post={basePost} campaignId="campaign-1" onClose={() => {}} />)
    await waitFor(() => expect(screen.getByText('cover.jpg')).toBeTruthy())
    expect(screen.getByText('promo.mp4')).toBeTruthy()
  })

  it('calls updatePost with assetFileId when asset is selected', async () => {
    const { api } = await import('../../lib/api.js')
    wrap(<PostEditor post={basePost} campaignId="campaign-1" onClose={() => {}} />)
    await waitFor(() => screen.getByText('cover.jpg'))
    fireEvent.click(screen.getByText('cover.jpg'))
    await waitFor(() =>
      expect(api.updatePost).toHaveBeenCalledWith('campaign-1', 'post-1', {
        assetFileId: 'file-1',
        assetMimeType: 'image/jpeg',
      })
    )
  })

  it('shows video badge when post.videoUrl is set', async () => {
    const postWithVideo = { ...basePost, videoUrl: 'https://cdn.higgsfield.com/v.mp4' }
    wrap(<PostEditor post={postWithVideo} campaignId="campaign-1" onClose={() => {}} />)
    expect(screen.getByText(/Video ready/i)).toBeTruthy()
  })
})
```

- [ ] **Step 2: Run the test — verify it fails**

```bash
cd frontend
npx vitest run src/components/posts/PostEditor.assetPicker.test.tsx
```

Expected: fails (asset picker not yet rendered).

- [ ] **Step 3: Rewrite PostEditor.tsx**

Replace the entire file with:

```tsx
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { Button } from '../ui/Button.js'
import { PlatformPreview } from './PlatformPreview.js'
import { api, type DriveFile } from '../../lib/api.js'

interface Props {
  post: any
  campaignId: string
  onClose: () => void
}

const MIME_ICONS: Record<string, string> = {
  'image/': '🖼',
  'video/': '🎬',
}
function mimeIcon(mimeType: string) {
  for (const [prefix, icon] of Object.entries(MIME_ICONS)) {
    if (mimeType.startsWith(prefix)) return icon
  }
  return '📄'
}

export function PostEditor({ post, campaignId, onClose }: Props) {
  const qc = useQueryClient()
  const [caption, setCaption] = useState<string>(post.caption)
  const [hashtags, setHashtags] = useState<string>(post.hashtags.join(', '))
  const [assetFileId, setAssetFileId] = useState<string | null>(post.assetFileId ?? null)
  const [assetMimeType, setAssetMimeType] = useState<string | null>(post.assetMimeType ?? null)

  const { data: assets = [] } = useQuery<DriveFile[]>({
    queryKey: ['assets', campaignId],
    queryFn: () => api.getAssets(campaignId),
  })

  const saveMutation = useMutation({
    mutationFn: () =>
      api.updatePost(campaignId, post.id, {
        caption,
        hashtags: hashtags.split(',').map((h: string) => h.trim()).filter(Boolean),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['posts', campaignId] })
      onClose()
    },
  })

  const selectAssetMutation = useMutation({
    mutationFn: (file: DriveFile) =>
      api.updatePost(campaignId, post.id, {
        assetFileId: file.id,
        assetMimeType: file.mimeType,
      }),
    onSuccess: (_data, file) => {
      setAssetFileId(file.id)
      setAssetMimeType(file.mimeType)
      qc.invalidateQueries({ queryKey: ['posts', campaignId] })
    },
  })

  const approveMutation = useMutation({
    mutationFn: () => api.approvePost(campaignId, post.id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['posts', campaignId] }),
    onError: (e: Error) => alert(`Approval failed: ${e.message}`),
  })

  const pushMutation = useMutation({
    mutationFn: () => api.pushPost(campaignId, post.id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['posts', campaignId] })
      onClose()
    },
  })

  const isApproved = approveMutation.isSuccess || post.approved

  const previewHashtags = hashtags
    .split(',')
    .map((h: string) => h.trim())
    .filter(Boolean)

  // Higgsfield video always wins for preview
  const previewVideoUrl = post.videoUrl ?? null
  const previewAssetFileId = previewVideoUrl ? null : assetFileId
  const previewAssetMimeType = previewVideoUrl ? null : assetMimeType

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div className="relative bg-white w-full max-w-3xl flex flex-col shadow-xl">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-charcoal-100 shrink-0">
          <div>
            <div className="font-display text-xs tracking-widest uppercase text-charcoal-400">
              {post.platform} · Day {post.dayOffset > 0 ? `+${post.dayOffset}` : post.dayOffset}
            </div>
            <h3 className="font-display font-medium text-lg uppercase text-charcoal-900">
              {post.platform} Post
            </h3>
          </div>
          <button onClick={onClose} className="text-charcoal-400 hover:text-charcoal-900 transition-colors">
            <X size={20} />
          </button>
        </div>

        {/* Two-column body */}
        <div className="flex flex-1 overflow-hidden">
          {/* Left: preview + asset picker */}
          <div className="w-80 border-r border-charcoal-100 flex flex-col overflow-y-auto bg-charcoal-050 shrink-0">
            <div className="flex items-start justify-center py-6 px-4">
              <PlatformPreview
                platform={post.platform}
                caption={caption}
                hashtags={previewHashtags}
                scheduledAt={post.scheduledAt}
                videoUrl={previewVideoUrl}
                assetFileId={previewAssetFileId}
                assetMimeType={previewAssetMimeType}
              />
            </div>

            {/* Asset picker */}
            <div className="px-4 pb-6">
              <div className="font-display text-xs tracking-widest uppercase text-charcoal-400 mb-2">
                Media
              </div>

              {post.videoUrl ? (
                <div className="flex items-center gap-2 text-xs text-success font-medium p-2 bg-white rounded border border-charcoal-100">
                  <span className="w-2 h-2 rounded-full bg-success shrink-0" />
                  Video ready
                </div>
              ) : assets.length > 0 ? (
                <div className="flex flex-col gap-1">
                  {assets.map((file: DriveFile) => {
                    const isSelected = file.id === assetFileId
                    return (
                      <button
                        key={file.id}
                        onClick={() => selectAssetMutation.mutate(file)}
                        disabled={selectAssetMutation.isPending}
                        className={`flex items-center gap-2 px-2 py-1.5 rounded text-xs text-left w-full transition-colors ${
                          isSelected
                            ? 'bg-indigo-50 border border-indigo-300 text-indigo-800'
                            : 'bg-white border border-charcoal-100 text-charcoal-700 hover:border-charcoal-300'
                        }`}
                      >
                        <span className="text-sm shrink-0">{mimeIcon(file.mimeType)}</span>
                        <span className="truncate">{file.name}</span>
                        {isSelected && <span className="ml-auto shrink-0 text-indigo-500">✓</span>}
                      </button>
                    )
                  })}
                </div>
              ) : (
                <p className="text-xs text-charcoal-400">
                  No assets folder — add a Google Drive folder URL in campaign settings.
                </p>
              )}
            </div>
          </div>

          {/* Right: editor + actions */}
          <div className="flex-1 flex flex-col overflow-hidden">
            <div className="p-6 flex flex-col gap-5 flex-1 overflow-y-auto">
              <div>
                <div className="font-display text-xs tracking-widest uppercase text-charcoal-400 mb-2">
                  Lyric Source
                </div>
                <div className="font-mono text-sm bg-charcoal-050 border border-charcoal-100 rounded p-3 text-charcoal-700 italic">
                  "{post.lyricSource}"
                </div>
              </div>

              <div>
                <label
                  className="font-display text-xs tracking-widest uppercase text-charcoal-400 block mb-1"
                  htmlFor="caption"
                >
                  Caption
                </label>
                <textarea
                  id="caption"
                  value={caption}
                  onChange={e => setCaption(e.target.value)}
                  rows={6}
                  maxLength={2200}
                  className="w-full border border-charcoal-200 rounded px-3 py-2.5 text-sm text-charcoal-900 resize-none focus:outline-none focus:border-brand"
                />
                <div className="text-right text-xs text-charcoal-400 mt-1">{caption.length}/2200</div>
              </div>

              <div>
                <label
                  className="font-display text-xs tracking-widest uppercase text-charcoal-400 block mb-1"
                  htmlFor="hashtags"
                >
                  Hashtags
                </label>
                <input
                  id="hashtags"
                  value={hashtags}
                  onChange={e => setHashtags(e.target.value)}
                  className="w-full border border-charcoal-200 rounded px-3 py-2.5 text-sm"
                  placeholder="#indiemusic, #newrelease"
                />
              </div>

              <div>
                <div className="font-display text-xs tracking-widest uppercase text-charcoal-400 mb-1">
                  Asset Note
                </div>
                <div className="text-sm text-charcoal-600 bg-charcoal-050 rounded p-3">{post.assetNote}</div>
              </div>

              <div className="font-mono text-xs text-charcoal-400">
                Scheduled: {new Date(post.scheduledAt).toLocaleString()}
              </div>

              {post.bufferId && (
                <div className="flex items-center gap-2 text-sm text-success font-medium">
                  <span className="w-2 h-2 rounded-full bg-success" />
                  Pushed · Buffer ID:{' '}
                  <span className="font-mono text-xs">{post.bufferId}</span>
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="px-6 py-4 border-t border-charcoal-100 flex items-center gap-3 shrink-0">
              <Button variant="ghost" onClick={onClose} size="sm">Cancel</Button>
              <Button
                variant="secondary"
                onClick={() => saveMutation.mutate()}
                disabled={saveMutation.isPending}
                size="sm"
              >
                Save Changes
              </Button>

              <div className="ml-auto flex items-center gap-3">
                {isApproved ? (
                  <span className="text-sm font-medium text-success flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-success" />
                    Approved ✓
                  </span>
                ) : (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => approveMutation.mutate()}
                    disabled={approveMutation.isPending}
                  >
                    {approveMutation.isPending ? 'Approving...' : 'Approve'}
                  </Button>
                )}

                {!post.bufferId && (
                  <Button
                    onClick={() => pushMutation.mutate()}
                    disabled={pushMutation.isPending || !isApproved}
                    size="sm"
                  >
                    {pushMutation.isPending ? 'Pushing...' : 'Push →'}
                  </Button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
```

- [ ] **Step 4: Run the new tests — verify they pass**

```bash
cd frontend
npx vitest run src/components/posts/PostEditor.assetPicker.test.tsx
```

Expected: 3/3 passing.

- [ ] **Step 5: Run the full frontend test suite**

```bash
cd frontend
npx vitest run
```

Expected: all tests pass.

- [ ] **Step 6: Commit**

```bash
cd frontend
git add src/components/posts/PostEditor.tsx src/components/posts/PostEditor.assetPicker.test.tsx
git commit -m "feat: asset picker + Higgsfield video wiring in PostEditor"
```

---

## Integration Smoke Test

After all tasks are complete and Docker containers are rebuilt:

1. Open a campaign that has an assets folder configured and posts generated.
2. Click a post → PostEditor opens.
3. **Left panel bottom**: asset list appears with 🖼/🎬 icons and file names.
4. Click an image file → indigo ring appears; the PlatformPreview above updates to show the image.
5. Close and reopen the post → the selected asset is still shown (persisted to DB).
6. If the post has `videoUrl` (Higgsfield): the video plays automatically in the preview; asset picker shows "● Video ready" instead of the file list.
7. The calendar view post cards open the same PostEditor — same behaviour.
