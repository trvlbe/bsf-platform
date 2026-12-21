# Post Preview & Approval Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a human-in-the-loop approval step before any post goes to Buffer, with platform-specific visual previews so the reviewer sees exactly how each post will appear on Instagram, TikTok, Facebook, and YouTube.

**Architecture:** Add `approved Boolean @default(false)` to the `Post` model and gate all push paths (single-post and bulk) on `approved: true`. A new `PlatformPreview` React component renders CSS mockups of each platform's post UI. The existing PostEditor drawer is expanded from single-column (448px) to two-column (768px): platform preview on the left (live-updating as caption is typed), editor + approval controls on the right.

**Tech Stack:** TypeScript 5 strict, Prisma 6, Zod 3, React 19, Tailwind v4, TanStack Query v5, Vitest, @testing-library/react

## Global Constraints

- Node.js 20 ESM: all imports use `.js` extension even in `.ts` source files
- Tailwind v4: no `tailwind.config.js` — tokens defined via `@theme` in `frontend/src/index.css`; use existing tokens (`charcoal-050`, `charcoal-100`, `charcoal-200`, `charcoal-400`, `charcoal-500`, `charcoal-700`, `charcoal-900`, `brand`, `danger`, `success`)
- Prisma 6: run `npx prisma generate` after schema changes; apply migrations with host DATABASE_URL `postgresql://bsf:bsf_dev@localhost:5433/bsf_platform` (not the Docker-internal URL)
- React 19 + TanStack Query v5: use `useMutation` / `useQuery` hooks; invalidate `['posts', campaignId]` on mutation success
- All DB queries scoped to `userId` — do not remove auth scope from any existing query
- TypeScript strict: no new `any` types in new code (pre-existing `any`s in PostEditor `post: any` prop are acceptable)
- Push button must be disabled when `approved === false` — this is the core UX requirement
- Bulk push via `pushCampaign` command must also only push approved posts

---

## File Map

| File | Action | Purpose |
|------|--------|---------|
| `backend/prisma/schema.prisma` | Modify | Add `approved Boolean @default(false)` to Post model |
| `backend/prisma/migrations/20260713000003_post_approved/migration.sql` | Create | ALTER TABLE SQL for the new column |
| `backend/src/routes/campaigns.ts` | Modify | Add `approved: z.boolean().optional()` to UpdatePostSchema |
| `backend/src/commands/push.ts` | Modify | Add `approved: true` to the `findMany` WHERE clause |
| `frontend/src/components/posts/PlatformPreview.tsx` | Create | CSS mockups for Instagram, TikTok, Facebook, YouTube |
| `frontend/src/components/posts/PostEditor.tsx` | Modify | Two-column layout: preview left, editor + approval right |
| `frontend/src/components/posts/PostEditor.test.tsx` | Create | Tests for approve button, push gate, approved state |
| `frontend/src/lib/api.ts` | Modify | Add `approvePost` convenience method |
| `frontend/src/pages/Campaign/PostsView.tsx` | Modify | Replace StatusBadge with three-state ApprovalBadge |
| `frontend/src/pages/Campaign/PostsView.test.tsx` | Create | Tests for Needs Review / Approved / Pushed badges |

---

## Task 1: Backend — `approved` field, schema, route update, push guard

**Files:**
- Modify: `backend/prisma/schema.prisma`
- Create: `backend/prisma/migrations/20260713000003_post_approved/migration.sql`
- Modify: `backend/src/routes/campaigns.ts`
- Modify: `backend/src/commands/push.ts`

**Interfaces:**
- Produces: `Post.approved: boolean` present in all post query results (defaults `false` for all existing posts)
- Produces: `PATCH /campaigns/:id/posts/:postId` accepts `{ approved: boolean }` body field

- [ ] **Step 1: Write failing test**

  Locate the existing campaign route test file:
  ```powershell
  Get-ChildItem backend/src -Recurse -Filter "*.test.ts" | Select-Object FullName
  ```
  Add this test to whatever test file covers the post PATCH route (or create `backend/src/routes/campaigns.post-approve.test.ts` if no test covers it):

  ```typescript
  it('PATCH /api/campaigns/:id/posts/:postId accepts approved field', async () => {
    // Uses whatever test setup/seeding exists in the file
    const res = await request(app)
      .patch(`/api/campaigns/${testCampaignId}/posts/${testPostId}`)
      .set('Cookie', authCookie)
      .send({ approved: true })
    expect(res.status).toBe(200)
    expect(res.body.approved).toBe(true)
  })
  ```

  If the existing test file uses mocks instead of a real DB, adapt the test to match the existing pattern.

- [ ] **Step 2: Run test to verify it fails**

  ```powershell
  cd backend
  npx vitest run --reporter verbose 2>&1 | Select-String -Pattern "approved|FAIL|PASS" | Select-Object -First 20
  ```

  Expected: FAIL — `approved` field not in response body (Zod strips unknown fields)

- [ ] **Step 3: Add `approved` to Prisma schema**

  In `backend/prisma/schema.prisma`, find the `Post` model. Add `approved` after `dayOffset`:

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
    bufferId    String?
    videoJobId  String?
    videoStatus VideoStatus?
    videoUrl    String?
    createdAt   DateTime     @default(now())
    updatedAt   DateTime     @updatedAt

    @@index([campaignId, dayOffset])
  }
  ```

- [ ] **Step 4: Create migration SQL file**

  Create the directory and file `backend/prisma/migrations/20260713000003_post_approved/migration.sql`:

  ```sql
  -- AlterTable
  ALTER TABLE "Post" ADD COLUMN "approved" BOOLEAN NOT NULL DEFAULT false;
  ```

- [ ] **Step 5: Apply migration and regenerate client**

  ```powershell
  cd backend
  $env:DATABASE_URL = "postgresql://bsf:bsf_dev@localhost:5433/bsf_platform"
  npx prisma migrate dev --name post_approved
  npx prisma generate
  ```

  Expected output includes: `Your database is now in sync with your schema.`

  If Prisma says the migration already exists with different content, run:
  ```powershell
  npx prisma migrate resolve --applied 20260713000003_post_approved
  npx prisma db push
  ```

- [ ] **Step 6: Add `approved` to UpdatePostSchema in `backend/src/routes/campaigns.ts`**

  Find (around line 150 — search for `UpdatePostSchema`):
  ```typescript
  const UpdatePostSchema = z.object({
    caption: z.string().min(1).max(2200).optional(),
    hashtags: z.array(z.string()).optional(),
  })
  ```

  Replace with:
  ```typescript
  const UpdatePostSchema = z.object({
    caption: z.string().min(1).max(2200).optional(),
    hashtags: z.array(z.string()).optional(),
    approved: z.boolean().optional(),
  })
  ```

- [ ] **Step 7: Gate bulk push on `approved: true` in `backend/src/commands/push.ts`**

  Find line 40:
  ```typescript
  const posts = await prisma.post.findMany({ where: { campaignId, bufferId: null } })
  ```

  Replace with:
  ```typescript
  const posts = await prisma.post.findMany({ where: { campaignId, bufferId: null, approved: true } })
  ```

  This ensures the "Push to Buffer →" campaign-level action never publishes unapproved posts.

- [ ] **Step 8: Run the backend test to verify it passes**

  ```powershell
  cd backend
  npx vitest run --reporter verbose 2>&1 | Select-String -Pattern "approved|FAIL|PASS" | Select-Object -First 20
  ```

  Expected: PASS — `res.body.approved === true`

- [ ] **Step 9: Run full backend test suite**

  ```powershell
  cd backend
  npx vitest run
  ```

  Expected: All tests pass (no regressions).

- [ ] **Step 10: Commit**

  ```powershell
  git add backend/prisma/schema.prisma backend/prisma/migrations/20260713000003_post_approved/migration.sql backend/src/routes/campaigns.ts backend/src/commands/push.ts
  git commit -m "feat: add approved field to Post, gate push on approval"
  ```

---

## Task 2: PlatformPreview component

**Files:**
- Create: `frontend/src/components/posts/PlatformPreview.tsx`

**Interfaces:**
- Produces: `<PlatformPreview platform="TIKTOK" caption="..." hashtags={[...]} scheduledAt="..." />`
- Consumes: nothing from prior tasks — pure presentational component
- Note: preview updates live as `caption` and `hashtags` props change (Task 3 passes local state, not saved values)

- [ ] **Step 1: Create `frontend/src/components/posts/PlatformPreview.tsx`**

  ```tsx
  interface PlatformPreviewProps {
    platform: 'TIKTOK' | 'INSTAGRAM' | 'YOUTUBE' | 'FACEBOOK'
    caption: string
    hashtags: string[]
    scheduledAt: string
  }

  const CHAR_LIMIT = 150

  function truncate(text: string, limit = CHAR_LIMIT) {
    return text.length > limit ? text.slice(0, limit) + '…' : text
  }

  function formatHashtags(tags: string[]) {
    return tags.map(h => (h.startsWith('#') ? h : `#${h}`)).join(' ')
  }

  function PhoneFrame({ children, dark = false }: { children: React.ReactNode; dark?: boolean }) {
    return (
      <div
        className={`relative w-[272px] rounded-[2rem] border-4 shadow-xl overflow-hidden flex flex-col ${
          dark ? 'border-charcoal-900 bg-black' : 'border-charcoal-200 bg-white'
        }`}
        style={{ height: '482px' }}
      >
        {/* Notch */}
        <div className={`h-6 flex items-center justify-center shrink-0 ${dark ? 'bg-black' : 'bg-white'}`}>
          <div className="w-14 h-3 bg-charcoal-900 rounded-full opacity-70" />
        </div>
        <div className="flex-1 overflow-hidden relative">{children}</div>
      </div>
    )
  }

  function InstagramPreview({ caption, hashtags }: { caption: string; hashtags: string[] }) {
    const hashtagStr = formatHashtags(hashtags)
    return (
      <PhoneFrame>
        {/* Top bar */}
        <div className="flex items-center justify-between px-3 py-2 border-b border-charcoal-100 bg-white">
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 rounded-full bg-gradient-to-br from-[#f09433] via-[#e6683c] to-[#bc1888]" />
            <span className="text-[11px] font-semibold text-charcoal-900">blueskyfable</span>
          </div>
          <span className="text-charcoal-400 text-sm tracking-widest">···</span>
        </div>
        {/* Square image placeholder */}
        <div className="w-full bg-gradient-to-br from-indigo-400 via-purple-400 to-pink-400 flex items-center justify-center" style={{ height: '272px' }}>
          <span className="text-4xl opacity-30">🎵</span>
        </div>
        {/* Actions row */}
        <div className="px-3 py-1.5 flex gap-3 text-base bg-white">
          <span>♥</span><span>💬</span><span>✈</span>
          <span className="ml-auto">🔖</span>
        </div>
        {/* Caption */}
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

  function TikTokPreview({ caption, hashtags }: { caption: string; hashtags: string[] }) {
    const hashtagStr = formatHashtags(hashtags)
    return (
      <PhoneFrame dark>
        {/* Full-screen video bg */}
        <div className="absolute inset-0 bg-gradient-to-b from-charcoal-800 via-charcoal-900 to-black flex items-center justify-center">
          <span className="text-5xl opacity-10">🎵</span>
        </div>
        {/* Right sidebar */}
        <div className="absolute right-2 bottom-20 flex flex-col gap-4 items-center text-white text-[10px]">
          <div className="flex flex-col items-center gap-0.5">
            <div className="w-8 h-8 rounded-full bg-gradient-to-br from-indigo-400 to-purple-400 border-2 border-white" />
            <span className="text-[9px] bg-[#fe2c55] rounded-full w-4 h-4 flex items-center justify-center font-bold">+</span>
          </div>
          <div className="flex flex-col items-center"><span className="text-xl">♥</span><span>12.4k</span></div>
          <div className="flex flex-col items-center"><span className="text-xl">💬</span><span>345</span></div>
          <div className="flex flex-col items-center"><span className="text-xl">↗</span><span>1.2k</span></div>
        </div>
        {/* Bottom caption */}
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

  function FacebookPreview({ caption, hashtags }: { caption: string; hashtags: string[] }) {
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
        <div className="w-full h-32 bg-gradient-to-br from-indigo-400 via-purple-400 to-pink-400 flex items-center justify-center">
          <span className="text-3xl opacity-30">🎵</span>
        </div>
        <div className="px-3 py-2 flex gap-4 border-t border-charcoal-100 text-[11px] text-charcoal-500">
          <span>👍 Like</span><span>💬 Comment</span><span>↗ Share</span>
        </div>
      </div>
    )
  }

  function YouTubePreview({ caption }: { caption: string }) {
    return (
      <div className="w-[272px] bg-white rounded-lg shadow-md overflow-hidden">
        {/* 16:9 thumbnail */}
        <div className="relative w-full aspect-video bg-gradient-to-br from-charcoal-700 to-charcoal-900 flex items-center justify-center">
          <span className="text-4xl opacity-10">🎵</span>
          <div className="absolute inset-0 flex items-center justify-center">
            <div className="w-10 h-10 bg-red-600 rounded-full flex items-center justify-center shadow-lg opacity-90">
              <span className="text-white text-base ml-0.5">▶</span>
            </div>
          </div>
        </div>
        {/* Metadata */}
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

  export function PlatformPreview({ platform, caption, hashtags, scheduledAt }: PlatformPreviewProps) {
    const dateStr = new Date(scheduledAt).toLocaleDateString('en-US', {
      weekday: 'short', month: 'short', day: 'numeric',
    })
    return (
      <div className="flex flex-col items-center gap-3">
        <div className="font-display text-xs tracking-widest uppercase text-charcoal-400">
          {platform} Preview
        </div>
        {platform === 'INSTAGRAM' && <InstagramPreview caption={caption} hashtags={hashtags} />}
        {platform === 'TIKTOK' && <TikTokPreview caption={caption} hashtags={hashtags} />}
        {platform === 'FACEBOOK' && <FacebookPreview caption={caption} hashtags={hashtags} />}
        {platform === 'YOUTUBE' && <YouTubePreview caption={caption} />}
        <div className="text-[10px] text-charcoal-400 font-mono">Sched: {dateStr}</div>
      </div>
    )
  }
  ```

- [ ] **Step 2: No automated tests** — pure presentational component, verified visually in Task 3.

- [ ] **Step 3: Commit**

  ```powershell
  git add frontend/src/components/posts/PlatformPreview.tsx
  git commit -m "feat: PlatformPreview CSS mockups (Instagram, TikTok, Facebook, YouTube)"
  ```

---

## Task 3: PostEditor — two-column layout, live preview, approval gate

**Files:**
- Modify: `frontend/src/components/posts/PostEditor.tsx`
- Create: `frontend/src/components/posts/PostEditor.test.tsx`
- Modify: `frontend/src/lib/api.ts`

**Interfaces:**
- Consumes: `PlatformPreview` from Task 2 — `import { PlatformPreview } from './PlatformPreview.js'`
- Consumes: `post.approved: boolean` from Task 1 — now present on every post object from the API
- Produces: `api.approvePost(campaignId, postId)` method on the `api` object

- [ ] **Step 1: Add `approvePost` to `frontend/src/lib/api.ts`**

  Find the `api` object in `frontend/src/lib/api.ts`. After the `updatePost` line, add:

  ```typescript
  approvePost: (campaignId: string, postId: string) =>
    req<any>(`/campaigns/${campaignId}/posts/${postId}`, { method: 'PATCH', body: JSON.stringify({ approved: true }) }),
  ```

- [ ] **Step 2: Write failing tests**

  Create `frontend/src/components/posts/PostEditor.test.tsx`:

  ```tsx
  import { describe, it, expect, vi, beforeEach } from 'vitest'
  import { render, screen, fireEvent, waitFor } from '@testing-library/react'
  import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
  import { PostEditor } from './PostEditor.js'
  import { api } from '../../lib/api.js'

  vi.mock('../../lib/api.js', () => ({
    api: {
      updatePost: vi.fn().mockResolvedValue({}),
      approvePost: vi.fn().mockResolvedValue({ approved: true }),
      pushPost: vi.fn().mockResolvedValue({}),
    },
  }))

  const BASE_POST = {
    id: 'post-1',
    campaignId: 'camp-1',
    platform: 'INSTAGRAM' as const,
    caption: 'Test caption for the post',
    hashtags: ['#music', '#newrelease'],
    lyricSource: 'Test lyric quote',
    assetNote: 'Use hero image',
    scheduledAt: new Date('2026-07-20').toISOString(),
    dayOffset: 1,
    approved: false,
    bufferId: null,
  }

  function wrap(ui: React.ReactNode) {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    return <QueryClientProvider client={qc}>{ui}</QueryClientProvider>
  }

  beforeEach(() => vi.clearAllMocks())

  describe('PostEditor — approval gate', () => {
    it('shows Approve button when post is not approved', () => {
      render(wrap(<PostEditor post={BASE_POST} campaignId="camp-1" onClose={() => {}} />))
      expect(screen.getByText('Approve')).toBeInTheDocument()
    })

    it('Push button is disabled when post is not approved', () => {
      render(wrap(<PostEditor post={BASE_POST} campaignId="camp-1" onClose={() => {}} />))
      expect(screen.getByText('Push →')).toBeDisabled()
    })

    it('calls approvePost when Approve clicked', async () => {
      render(wrap(<PostEditor post={BASE_POST} campaignId="camp-1" onClose={() => {}} />))
      fireEvent.click(screen.getByText('Approve'))
      await waitFor(() => expect(api.approvePost).toHaveBeenCalledWith('camp-1', 'post-1'))
    })

    it('shows "Approved ✓" badge when post.approved is true', () => {
      render(wrap(<PostEditor post={{ ...BASE_POST, approved: true }} campaignId="camp-1" onClose={() => {}} />))
      expect(screen.getByText('Approved ✓')).toBeInTheDocument()
    })

    it('Push button is enabled when post.approved is true', () => {
      render(wrap(<PostEditor post={{ ...BASE_POST, approved: true }} campaignId="camp-1" onClose={() => {}} />))
      expect(screen.getByText('Push →')).not.toBeDisabled()
    })

    it('does not show Push button when post already has a bufferId', () => {
      render(wrap(<PostEditor post={{ ...BASE_POST, approved: true, bufferId: 'buf-123' }} campaignId="camp-1" onClose={() => {}} />))
      expect(screen.queryByText('Push →')).not.toBeInTheDocument()
    })
  })
  ```

- [ ] **Step 3: Run tests to verify they fail**

  ```powershell
  cd frontend
  npx vitest run src/components/posts/PostEditor.test.tsx --reporter verbose
  ```

  Expected: FAIL — `Approve` not found, Push not disabled (current PostEditor has neither)

  If `@testing-library/react` is not installed:
  ```powershell
  npm install --save-dev @testing-library/react @testing-library/jest-dom
  ```

- [ ] **Step 4: Replace `frontend/src/components/posts/PostEditor.tsx`**

  ```tsx
  import { useState } from 'react'
  import { useMutation, useQueryClient } from '@tanstack/react-query'
  import { X } from 'lucide-react'
  import { Button } from '../ui/Button.js'
  import { PlatformPreview } from './PlatformPreview.js'
  import { api } from '../../lib/api.js'

  interface Props {
    post: any
    campaignId: string
    onClose: () => void
  }

  export function PostEditor({ post, campaignId, onClose }: Props) {
    const qc = useQueryClient()
    const [caption, setCaption] = useState<string>(post.caption)
    const [hashtags, setHashtags] = useState<string>(post.hashtags.join(', '))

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
            {/* Left: Live platform preview */}
            <div className="w-80 border-r border-charcoal-100 flex items-start justify-center py-8 px-4 overflow-y-auto bg-charcoal-050 shrink-0">
              <PlatformPreview
                platform={post.platform}
                caption={caption}
                hashtags={previewHashtags}
                scheduledAt={post.scheduledAt}
              />
            </div>

            {/* Right: Editor + actions */}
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

- [ ] **Step 5: Run tests**

  ```powershell
  cd frontend
  npx vitest run src/components/posts/PostEditor.test.tsx --reporter verbose
  ```

  Expected: All 6 tests PASS

- [ ] **Step 6: Commit**

  ```powershell
  git add frontend/src/components/posts/PostEditor.tsx frontend/src/components/posts/PostEditor.test.tsx frontend/src/lib/api.ts
  git commit -m "feat: PostEditor two-column preview + approval gate"
  ```

---

## Task 4: PostsView — three-state approval column

**Files:**
- Modify: `frontend/src/pages/Campaign/PostsView.tsx`
- Create: `frontend/src/pages/Campaign/PostsView.test.tsx`

**Interfaces:**
- Consumes: `post.approved: boolean` from Task 1
- No new exports — PostsView is already a named export `{ PostsView }`

- [ ] **Step 1: Write failing tests**

  Create `frontend/src/pages/Campaign/PostsView.test.tsx`:

  ```tsx
  import { describe, it, expect, vi } from 'vitest'
  import { render, screen } from '@testing-library/react'
  import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
  import { PostsView } from './PostsView.js'
  import { api } from '../../lib/api.js'

  vi.mock('../../lib/api.js', () => ({
    api: {
      getPosts: vi.fn().mockResolvedValue([
        {
          id: 'p1', platform: 'INSTAGRAM', caption: 'Caption A', hashtags: [],
          lyricSource: 'lyric a', dayOffset: 0, approved: false, bufferId: null,
          scheduledAt: new Date().toISOString(), assetNote: '',
        },
        {
          id: 'p2', platform: 'TIKTOK', caption: 'Caption B', hashtags: [],
          lyricSource: 'lyric b', dayOffset: 1, approved: true, bufferId: null,
          scheduledAt: new Date().toISOString(), assetNote: '',
        },
        {
          id: 'p3', platform: 'FACEBOOK', caption: 'Caption C', hashtags: [],
          lyricSource: 'lyric c', dayOffset: 2, approved: true, bufferId: 'buf-123',
          scheduledAt: new Date().toISOString(), assetNote: '',
        },
      ]),
    },
  }))

  function wrap(ui: React.ReactNode) {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    return <QueryClientProvider client={qc}>{ui}</QueryClientProvider>
  }

  describe('PostsView — approval badges', () => {
    it('shows "Needs Review" for unapproved posts', async () => {
      render(wrap(<PostsView campaignId="camp-1" />))
      expect(await screen.findByText('Needs Review')).toBeInTheDocument()
    })

    it('shows "Approved" for approved-but-unpushed posts', async () => {
      render(wrap(<PostsView campaignId="camp-1" />))
      expect(await screen.findByText('Approved')).toBeInTheDocument()
    })

    it('shows "Pushed" for posts with a bufferId', async () => {
      render(wrap(<PostsView campaignId="camp-1" />))
      expect(await screen.findByText('Pushed')).toBeInTheDocument()
    })

    it('shows "Review →" action link in last column', async () => {
      render(wrap(<PostsView campaignId="camp-1" />))
      const links = await screen.findAllByText('Review →')
      expect(links.length).toBe(3)
    })
  })
  ```

- [ ] **Step 2: Run tests to verify they fail**

  ```powershell
  cd frontend
  npx vitest run src/pages/Campaign/PostsView.test.tsx --reporter verbose
  ```

  Expected: FAIL — "Needs Review", "Approved", "Pushed", "Review →" not in DOM

- [ ] **Step 3: Replace `frontend/src/pages/Campaign/PostsView.tsx`**

  ```tsx
  import { useState } from 'react'
  import { useQuery } from '@tanstack/react-query'
  import { PostEditor } from '../../components/posts/PostEditor.js'
  import { api } from '../../lib/api.js'

  const PLATFORM_COLORS: Record<string, string> = {
    TIKTOK: 'text-charcoal-900',
    INSTAGRAM: 'text-brand',
    YOUTUBE: 'text-danger',
    FACEBOOK: 'text-charcoal-700',
  }

  function ApprovalBadge({ approved, bufferId }: { approved: boolean; bufferId: string | null }) {
    if (bufferId) {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-success">
          <span className="w-1.5 h-1.5 rounded-full bg-success" />
          Pushed
        </span>
      )
    }
    if (approved) {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-600">
          <span className="w-1.5 h-1.5 rounded-full bg-indigo-400" />
          Approved
        </span>
      )
    }
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-600">
        <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
        Needs Review
      </span>
    )
  }

  export function PostsView({ campaignId }: { campaignId: string }) {
    const [selected, setSelected] = useState<any>(null)

    const { data: posts = [] } = useQuery({
      queryKey: ['posts', campaignId],
      queryFn: () => api.getPosts(campaignId),
    })

    if (!posts.length) {
      return <div className="py-12 text-center text-charcoal-400">No posts yet</div>
    }

    return (
      <>
        <div className="bg-white border border-charcoal-100 rounded-md overflow-hidden">
          <table className="w-full">
            <thead>
              <tr className="border-b border-charcoal-100">
                {['Day', 'Platform', 'Caption', 'Lyric Source', 'Status', ''].map(h => (
                  <th
                    key={h}
                    className="px-4 py-3 text-left font-display text-xs tracking-widest uppercase text-charcoal-400"
                  >
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {posts.map((post: any) => (
                <tr
                  key={post.id}
                  onClick={() => setSelected(post)}
                  className="border-b border-charcoal-100 hover:bg-charcoal-050 cursor-pointer transition-colors"
                >
                  <td className="px-4 py-3 font-mono text-xs text-charcoal-500">
                    {post.dayOffset > 0 ? `+${post.dayOffset}` : post.dayOffset}
                  </td>
                  <td
                    className={`px-4 py-3 font-display text-xs font-bold uppercase tracking-wide ${PLATFORM_COLORS[post.platform]}`}
                  >
                    {post.platform}
                  </td>
                  <td className="px-4 py-3 text-sm text-charcoal-700 max-w-xs truncate">
                    {post.caption}
                  </td>
                  <td className="px-4 py-3 font-mono text-xs text-charcoal-400 max-w-xs truncate italic">
                    "{post.lyricSource}"
                  </td>
                  <td className="px-4 py-3">
                    <ApprovalBadge approved={post.approved} bufferId={post.bufferId} />
                  </td>
                  <td className="px-4 py-3 text-charcoal-400 text-xs">Review →</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {selected && (
          <PostEditor
            post={selected}
            campaignId={campaignId}
            onClose={() => setSelected(null)}
          />
        )}
      </>
    )
  }
  ```

- [ ] **Step 4: Run tests**

  ```powershell
  cd frontend
  npx vitest run src/pages/Campaign/PostsView.test.tsx --reporter verbose
  ```

  Expected: All 4 tests PASS

- [ ] **Step 5: Run full frontend test suite**

  ```powershell
  cd frontend
  npx vitest run
  ```

  Expected: All tests pass

- [ ] **Step 6: Commit**

  ```powershell
  git add frontend/src/pages/Campaign/PostsView.tsx frontend/src/pages/Campaign/PostsView.test.tsx
  git commit -m "feat: PostsView three-state approval badge (Needs Review / Approved / Pushed)"
  ```

---

## Rebuild and verify

After all 4 tasks are committed:

```powershell
# Rebuild frontend container to pick up all changes
cd C:\Users\TJTravelbee\bsf-platform
docker compose build frontend
docker compose up -d

# Verify containers are running
docker ps --format "table {{.Names}}\t{{.Status}}"
```

Then open the app at http://localhost:5174, navigate to any campaign with generated posts, click the **Posts** tab, and verify:
1. Posts table shows "Needs Review" / "Approved" / "Pushed" badges
2. Clicking a post opens the wide drawer with the platform preview on the left
3. The preview updates live as you type in the caption field
4. The Approve button appears for unapproved posts; Push is disabled
5. After clicking Approve, the badge turns green and Push becomes enabled
6. Pushing updates the Buffer ID and closes the drawer
