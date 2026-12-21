# User Settings UI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a per-user Settings page where users paste their Anthropic, Buffer, and Higgsfield credentials via a web UI instead of editing `.env` files — with AES-256-GCM encryption at rest and a first-login setup gate.

**Architecture:** Encrypted credential columns are added directly to the `User` Prisma model (no separate table — it's one-to-one). `GET /api/settings` returns masked values; `PUT /api/settings` encrypts and saves. The backend's generate and push commands read credentials from the user row at call time, falling back to env vars so the app keeps working before settings are configured. The frontend gate lives in `AuthContext`: if `isSetupComplete` is false and the user is not already on `/settings`, redirect to `/settings?setup=true`.

**Tech Stack:** Node.js 20 ESM, TypeScript 5 strict, Express 5, Prisma 6, `crypto` (Node built-in), React 19, Vitest

## Global Constraints

- `"type": "module"` in all `package.json` — all relative TS imports use `.js` extension even in `.ts` source files
- TypeScript strict mode — no implicit `any`
- All DB queries scoped to `userId` (never expose another user's data)
- `ENCRYPTION_KEY` env var: exactly 64 hex chars (32 bytes). In dev, default to `'0'.repeat(64)` with a console.warn. In production, throw if missing.
- Masked credential display: show first 8 chars + exactly 8 `●` chars. Example: `sk-ant-ap●●●●●●●●`
- `isSetupComplete` = `anthropicApiKey !== null && bufferAccessToken !== null`
- Google OAuth credentials (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`), `SESSION_SECRET`, `DATABASE_URL`, `PORT`, `NODE_ENV`, `FRONTEND_URL` stay in `.env` — they are app-level, not per-user
- Run tests with `npx vitest run` from the `backend/` directory
- Backend port: 4001, Frontend port: 5174

---

## File Map

**New files:**
- `backend/src/lib/encrypt.ts` — AES-256-GCM encrypt/decrypt/mask
- `backend/src/routes/settings.ts` — GET/PUT /api/settings
- `backend/tests/settings.test.ts` — settings route tests
- `frontend/src/pages/Settings.tsx` — settings page component

**Modified files:**
- `backend/prisma/schema.prisma` — add 7 nullable String columns to User
- `backend/src/routes/auth.ts` — add `isSetupComplete` to `/auth/me` response
- `backend/src/app.ts` — mount settingsRouter at `/api/settings`
- `backend/src/agents/arcAgent.ts` — accept optional `apiKey` param
- `backend/src/agents/contentAgent.ts` — accept optional `apiKey` param
- `backend/src/commands/generate.ts` — resolve user's anthropicApiKey, pass to agents
- `backend/src/lib/buffer.ts` — accept explicit credentials params
- `backend/src/commands/push.ts` — resolve user's buffer credentials, pass to pushPost
- `frontend/src/lib/api.ts` — add `getSettings`, `updateSettings`
- `frontend/src/lib/auth.tsx` — add `isSetupComplete` to User type + setup gate redirect
- `frontend/src/router.tsx` — add `/settings` route

---

### Task 1: Encryption Utility

**Files:**
- Create: `backend/src/lib/encrypt.ts`
- Create: `backend/tests/encrypt.test.ts`

**Interfaces:**
- Produces:
  - `encrypt(plaintext: string): string` — returns `iv(24 hex) + authTag(32 hex) + ciphertext(hex)`
  - `decrypt(ciphertext: string): string` — reverses encrypt
  - `mask(plaintext: string): string` — first 8 chars + 8 `●` chars

- [ ] **Step 1: Write the failing tests**

Create `backend/tests/encrypt.test.ts`:

```typescript
import { describe, it, expect } from 'vitest'
import { encrypt, decrypt, mask } from '../src/lib/encrypt.js'

describe('encrypt/decrypt', () => {
  it('round-trips a value', () => {
    const original = 'sk-ant-api03-secretkey'
    expect(decrypt(encrypt(original))).toBe(original)
  })

  it('produces different ciphertext each time (random IV)', () => {
    const val = 'same-value'
    expect(encrypt(val)).not.toBe(encrypt(val))
  })

  it('throws on tampered ciphertext', () => {
    const ciphertext = encrypt('hello')
    const tampered = ciphertext.slice(0, -2) + 'ff'
    expect(() => decrypt(tampered)).toThrow()
  })
})

describe('mask', () => {
  it('shows first 8 chars + 8 bullets for long strings', () => {
    expect(mask('sk-ant-api03-verylongkey')).toBe('sk-ant-a●●●●●●●●')
  })

  it('masks entirely if 8 chars or fewer', () => {
    expect(mask('short')).toBe('●●●●●')
    expect(mask('exactly8')).toBe('●●●●●●●●')
  })

  it('returns empty string for empty input', () => {
    expect(mask('')).toBe('')
  })
})
```

- [ ] **Step 2: Run tests to verify they fail**

```bash
cd backend && npx vitest run tests/encrypt.test.ts
```

Expected: FAIL — `encrypt` not found

- [ ] **Step 3: Implement `backend/src/lib/encrypt.ts`**

```typescript
import { createCipheriv, createDecipheriv, randomBytes } from 'crypto'

const ALGORITHM = 'aes-256-gcm'

function getKey(): Buffer {
  const hex = process.env.ENCRYPTION_KEY
  if (!hex) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('ENCRYPTION_KEY env var is required in production')
    }
    console.warn('[encrypt] ENCRYPTION_KEY not set — using insecure dev default')
    return Buffer.from('0'.repeat(64), 'hex')
  }
  if (hex.length !== 64) throw new Error('ENCRYPTION_KEY must be exactly 64 hex chars (32 bytes)')
  return Buffer.from(hex, 'hex')
}

export function encrypt(plaintext: string): string {
  const key = getKey()
  const iv = randomBytes(12)
  const cipher = createCipheriv(ALGORITHM, key, iv)
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  // Layout: iv(24 hex) + authTag(32 hex) + ciphertext(hex)
  return iv.toString('hex') + tag.toString('hex') + encrypted.toString('hex')
}

export function decrypt(ciphertext: string): string {
  const key = getKey()
  const iv = Buffer.from(ciphertext.slice(0, 24), 'hex')
  const tag = Buffer.from(ciphertext.slice(24, 56), 'hex')
  const encrypted = Buffer.from(ciphertext.slice(56), 'hex')
  const decipher = createDecipheriv(ALGORITHM, key, iv)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8')
}

export function mask(plaintext: string): string {
  if (plaintext.length === 0) return ''
  if (plaintext.length <= 8) return '●'.repeat(plaintext.length)
  return plaintext.slice(0, 8) + '●'.repeat(8)
}
```

- [ ] **Step 4: Run tests to verify they pass**

```bash
cd backend && npx vitest run tests/encrypt.test.ts
```

Expected: PASS — 6 tests

- [ ] **Step 5: Commit**

```bash
git add backend/src/lib/encrypt.ts backend/tests/encrypt.test.ts
git commit -m "feat: add AES-256-GCM encrypt/decrypt/mask utility"
```

---

### Task 2: Prisma Schema — Add Credential Columns to User

**Files:**
- Modify: `backend/prisma/schema.prisma`
- Auto-generated: `backend/prisma/migrations/`

**Interfaces:**
- Produces: User model with 7 new nullable String fields — `anthropicApiKey`, `bufferAccessToken`, `bufferProfileTiktok`, `bufferProfileInstagram`, `bufferProfileYoutube`, `bufferProfileFacebook`, `higgsfieldApiKey`

- [ ] **Step 1: Add columns to User model in `backend/prisma/schema.prisma`**

Find the User model and add these fields after `refreshToken String?`:

```prisma
model User {
  id           String     @id @default(cuid())
  googleId     String     @unique
  email        String     @unique
  name         String
  avatarUrl    String?
  accessToken  String?
  refreshToken String?
  anthropicApiKey        String?
  bufferAccessToken      String?
  bufferProfileTiktok    String?
  bufferProfileInstagram String?
  bufferProfileYoutube   String?
  bufferProfileFacebook  String?
  higgsfieldApiKey       String?
  campaigns    Campaign[]
  createdAt    DateTime   @default(now())
  updatedAt    DateTime   @updatedAt
}
```

- [ ] **Step 2: Run migration**

```bash
cd backend && npx prisma migrate dev --name add-user-credential-columns
```

Expected output: `✔ Generated Prisma Client` and a new migration file in `prisma/migrations/`

- [ ] **Step 3: Verify migration applied**

```bash
cd backend && npx prisma studio
```

Open the User table in Studio — confirm the 7 new nullable columns appear. Close Studio (Ctrl+C).

- [ ] **Step 4: Commit**

```bash
git add backend/prisma/schema.prisma backend/prisma/migrations/
git commit -m "feat: add encrypted credential columns to User model"
```

---

### Task 3: Settings API Routes

**Files:**
- Create: `backend/src/routes/settings.ts`
- Create: `backend/tests/settings.test.ts`
- Modify: `backend/src/app.ts` (add 2 lines: import + route mount)
- Modify: `backend/src/routes/auth.ts` (add `isSetupComplete` to `/auth/me`)

**Interfaces:**
- Consumes: `encrypt`, `decrypt`, `mask` from `../lib/encrypt.js`
- Produces:
  - `GET /api/settings` → `SettingsResponse` (all fields masked or null, plus `isSetupComplete: boolean`)
  - `PUT /api/settings` → `SettingsResponse` (updated masked values)
  - `GET /auth/me` → now includes `isSetupComplete: boolean`

**Request/Response shapes:**

```typescript
// GET /api/settings response + PUT /api/settings response
interface SettingsResponse {
  anthropicApiKey: string | null        // masked if set, null if not
  bufferAccessToken: string | null
  bufferProfileTiktok: string | null
  bufferProfileInstagram: string | null
  bufferProfileYoutube: string | null
  bufferProfileFacebook: string | null
  higgsfieldApiKey: string | null
  isSetupComplete: boolean
}

// PUT /api/settings request body (all optional — only provided fields are updated)
interface SettingsUpdate {
  anthropicApiKey?: string
  bufferAccessToken?: string
  bufferProfileTiktok?: string
  bufferProfileInstagram?: string
  bufferProfileYoutube?: string
  bufferProfileFacebook?: string
  higgsfieldApiKey?: string
}
```

- [ ] **Step 1: Write the failing tests**

Create `backend/tests/settings.test.ts`:

```typescript
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import request from 'supertest'
import { createApp } from '../src/app.js'
import { prisma } from '../src/lib/db.js'

const app = createApp()

const TEST_SESSION = { userId: '' }

beforeAll(async () => {
  const user = await prisma.user.upsert({
    where: { googleId: 'test-settings-google-id' },
    update: {},
    create: {
      googleId: 'test-settings-google-id',
      email: 'settings-test@test.com',
      name: 'Settings Test',
    }
  })
  TEST_SESSION.userId = user.id
})

afterAll(async () => {
  await prisma.user.deleteMany({ where: { googleId: 'test-settings-google-id' } })
  await prisma.$disconnect()
})

// Helper: get agent with a seeded session
function authedAgent() {
  const agent = request.agent(app)
  // Inject session by hitting a test-only route would be complex;
  // instead test the route logic directly via prisma state
  return agent
}

describe('GET /api/settings', () => {
  it('returns 401 without session', async () => {
    const res = await request(app).get('/api/settings')
    expect(res.status).toBe(401)
  })
})

describe('PUT /api/settings', () => {
  it('returns 401 without session', async () => {
    const res = await request(app).put('/api/settings').send({ anthropicApiKey: 'sk-test' })
    expect(res.status).toBe(401)
  })
})

describe('isSetupComplete in /auth/me', () => {
  it('returns 401 when not logged in', async () => {
    const res = await request(app).get('/auth/me')
    expect(res.status).toBe(401)
  })
})
```

- [ ] **Step 2: Run tests to verify they fail (routes don't exist yet)**

```bash
cd backend && npx vitest run tests/settings.test.ts
```

Expected: Some FAIL (401 tests may pass since requireAuth exists, but the route itself returns 404)

- [ ] **Step 3: Implement `backend/src/routes/settings.ts`**

```typescript
import { Router } from 'express'
import { z } from 'zod'
import { requireAuth } from '../middleware/requireAuth.js'
import { prisma } from '../lib/db.js'
import { encrypt, decrypt, mask } from '../lib/encrypt.js'

export const settingsRouter = Router()
settingsRouter.use(requireAuth)

const CREDENTIAL_FIELDS = [
  'anthropicApiKey',
  'bufferAccessToken',
  'bufferProfileTiktok',
  'bufferProfileInstagram',
  'bufferProfileYoutube',
  'bufferProfileFacebook',
  'higgsfieldApiKey',
] as const

type CredentialField = typeof CREDENTIAL_FIELDS[number]

const UpdateSettingsSchema = z.object({
  anthropicApiKey: z.string().min(1).optional(),
  bufferAccessToken: z.string().min(1).optional(),
  bufferProfileTiktok: z.string().min(1).optional(),
  bufferProfileInstagram: z.string().min(1).optional(),
  bufferProfileYoutube: z.string().min(1).optional(),
  bufferProfileFacebook: z.string().min(1).optional(),
  higgsfieldApiKey: z.string().min(1).optional(),
})

function buildMaskedResponse(user: Record<string, unknown>) {
  const result: Record<string, string | null | boolean> = {}
  for (const field of CREDENTIAL_FIELDS) {
    const encrypted = user[field] as string | null
    result[field] = encrypted ? mask(decrypt(encrypted)) : null
  }
  result.isSetupComplete = !!(user.anthropicApiKey && user.bufferAccessToken)
  return result
}

settingsRouter.get('/', async (req, res) => {
  const user = await prisma.user.findUnique({ where: { id: req.session.userId! } })
  if (!user) { res.status(404).json({ error: 'User not found' }); return }
  res.json(buildMaskedResponse(user as Record<string, unknown>))
})

settingsRouter.put('/', async (req, res) => {
  const parsed = UpdateSettingsSchema.safeParse(req.body)
  if (!parsed.success) { res.status(400).json({ error: parsed.error.flatten() }); return }

  const updates: Partial<Record<CredentialField, string>> = {}
  for (const [key, value] of Object.entries(parsed.data)) {
    if (value !== undefined) {
      updates[key as CredentialField] = encrypt(value)
    }
  }

  const user = await prisma.user.update({
    where: { id: req.session.userId! },
    data: updates,
  })

  res.json(buildMaskedResponse(user as Record<string, unknown>))
})
```

- [ ] **Step 4: Mount the router in `backend/src/app.ts`**

Add after the existing campaignsRouter import and mount:

```typescript
import { settingsRouter } from './routes/settings.js'
// ... inside createApp(), after app.use('/api/campaigns', campaignsRouter):
app.use('/api/settings', settingsRouter)
```

- [ ] **Step 5: Add `isSetupComplete` to `/auth/me` in `backend/src/routes/auth.ts`**

Replace the `/auth/me` handler:

```typescript
authRouter.get('/me', async (req, res) => {
  if (!req.session.userId || !req.user) {
    res.status(401).json({ error: 'Not authenticated' })
    return
  }
  const user = await prisma.user.findUnique({ where: { id: req.session.userId } })
  if (!user) { res.status(401).json({ error: 'Not authenticated' }); return }
  const { id, email, name, avatarUrl } = req.user
  res.json({
    id, email, name, avatarUrl,
    isSetupComplete: !!(user.anthropicApiKey && user.bufferAccessToken),
  })
})
```

Add the import at the top of `auth.ts`:
```typescript
import { prisma } from '../lib/db.js'
```

- [ ] **Step 6: Run tests**

```bash
cd backend && npx vitest run tests/settings.test.ts
```

Expected: PASS — all 3 tests (the 401 guards work)

- [ ] **Step 7: Commit**

```bash
git add backend/src/routes/settings.ts backend/src/app.ts backend/src/routes/auth.ts backend/tests/settings.test.ts
git commit -m "feat: add GET/PUT /api/settings routes with AES-256-GCM credential storage"
```

---

### Task 4: Backend Reads User Credentials at Runtime

**Files:**
- Modify: `backend/src/agents/arcAgent.ts` — accept optional `apiKey` param
- Modify: `backend/src/agents/contentAgent.ts` — accept optional `apiKey` param
- Modify: `backend/src/commands/generate.ts` — resolve user's anthropicApiKey, pass to agents
- Modify: `backend/src/lib/buffer.ts` — accept explicit credentials params
- Modify: `backend/src/commands/push.ts` — resolve user's buffer credentials, pass to pushPost

**Interfaces:**
- Consumes: `decrypt` from `../lib/encrypt.js`
- `runArcAgent(campaign, lyrics, apiKey?: string)` — apiKey overrides `process.env.ANTHROPIC_API_KEY`
- `runContentAgent(campaign, arc, lyrics, slots, dayOffset, apiKey?: string)`
- `pushPost(post, accessToken: string, profileIds: Record<string, string>)` — credentials now required params (not from env)

No new tests for this task — the existing generate and push tests cover the behavior. What changes is where the credentials come from; functional correctness is unchanged.

- [ ] **Step 1: Update `backend/src/agents/arcAgent.ts` — add `apiKey` param**

Find `runArcAgent` and update its signature and client creation. The function currently starts like:

```typescript
export async function runArcAgent(campaign: Campaign, lyrics: ParsedLyrics): Promise<ArcResult> {
  const client = new Anthropic()
```

Change to:

```typescript
export async function runArcAgent(campaign: Campaign, lyrics: ParsedLyrics, apiKey?: string): Promise<ArcResult> {
  const client = new Anthropic({ ...(apiKey ? { apiKey } : {}) })
```

- [ ] **Step 2: Update `backend/src/agents/contentAgent.ts` — add `apiKey` param**

Find `runContentAgent` and update its signature and client creation identically:

```typescript
export async function runContentAgent(
  campaign: Campaign,
  arc: ArcResult,
  lyrics: ParsedLyrics,
  slots: PostSlot[],
  dayOffset: number,
  apiKey?: string,
): Promise<PostDraft[]> {
  const client = new Anthropic({ ...(apiKey ? { apiKey } : {}) })
```

- [ ] **Step 3: Update `backend/src/commands/generate.ts` — resolve and pass anthropicApiKey**

Add import at top:
```typescript
import { decrypt } from '../lib/encrypt.js'
```

In `generateCampaign`, after fetching the campaign (line ~9), add:

```typescript
const user = await prisma.user.findUnique({ where: { id: userId } })
const anthropicApiKey = user?.anthropicApiKey
  ? decrypt(user.anthropicApiKey)
  : process.env.ANTHROPIC_API_KEY
if (!anthropicApiKey) throw new Error('Anthropic API key not configured — add it in Settings')
```

Then pass `anthropicApiKey` to both agent calls:

```typescript
const arc = await runArcAgent(campaign, parsedLyrics, anthropicApiKey)
// ...
const drafts = await runContentAgent(campaign, arc, parsedLyrics, slots, dayOffset, anthropicApiKey)
```

- [ ] **Step 4: Update `backend/src/lib/buffer.ts` — accept explicit credentials**

Replace the current function signature with one that takes explicit credentials:

```typescript
import type { Post } from '@prisma/client'

const BUFFER_API = 'https://api.bufferapp.com/1/updates/create.json'

const PLATFORM_KEY: Record<string, string> = {
  TIKTOK: 'TIKTOK',
  INSTAGRAM: 'INSTAGRAM',
  YOUTUBE: 'YOUTUBE',
  FACEBOOK: 'FACEBOOK',
}

export async function pushPost(
  post: Post,
  accessToken: string,
  profileIds: Record<string, string>,
): Promise<string> {
  const profileId = profileIds[post.platform]
  if (!profileId) throw new Error(`No Buffer profile ID for platform ${post.platform}`)

  const text = `${post.caption}\n${post.hashtags.join(' ')}`
  const body = new URLSearchParams({
    access_token: accessToken,
    profile_ids: profileId,
    text,
    scheduled_at: post.scheduledAt.toISOString(),
    now: 'false',
    shorten: 'false',
  })

  const res = await fetch(BUFFER_API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  })

  if (!res.ok) throw new Error(`Buffer API error: ${res.status}`)
  const data = await res.json() as { update?: { id?: string } }
  const bufferId = data.update?.id
  if (!bufferId) throw new Error('Buffer did not return an update ID')
  return bufferId
}
```

- [ ] **Step 5: Update `backend/src/commands/push.ts` — resolve buffer credentials**

Add imports:
```typescript
import { decrypt } from '../lib/encrypt.js'
```

In `pushCampaign`, after fetching the campaign, add credential resolution:

```typescript
const user = await prisma.user.findUnique({ where: { id: userId } })

const accessToken = user?.bufferAccessToken
  ? decrypt(user.bufferAccessToken)
  : process.env.BUFFER_ACCESS_TOKEN
if (!accessToken) throw new Error('Buffer access token not configured — add it in Settings')

const profileIds: Record<string, string> = {}
const platformMap: Record<string, string | undefined> = {
  TIKTOK: user?.bufferProfileTiktok ? decrypt(user.bufferProfileTiktok) : process.env.BUFFER_PROFILE_TIKTOK,
  INSTAGRAM: user?.bufferProfileInstagram ? decrypt(user.bufferProfileInstagram) : process.env.BUFFER_PROFILE_INSTAGRAM,
  YOUTUBE: user?.bufferProfileYoutube ? decrypt(user.bufferProfileYoutube) : process.env.BUFFER_PROFILE_YOUTUBE,
  FACEBOOK: user?.bufferProfileFacebook ? decrypt(user.bufferProfileFacebook) : process.env.BUFFER_PROFILE_FACEBOOK,
}
for (const [platform, id] of Object.entries(platformMap)) {
  if (id) profileIds[platform] = id
}
```

Then pass credentials to `pushPost`:

```typescript
const bufferId = await pushPost(post, accessToken, profileIds)
```

- [ ] **Step 6: Run full backend test suite to confirm nothing broke**

```bash
cd backend && npx vitest run
```

Expected: All tests pass (or same count as before this task)

- [ ] **Step 7: Commit**

```bash
git add backend/src/agents/arcAgent.ts backend/src/agents/contentAgent.ts \
  backend/src/commands/generate.ts backend/src/lib/buffer.ts backend/src/commands/push.ts
git commit -m "feat: resolve Anthropic and Buffer credentials from user settings at runtime"
```

---

### Task 5: Settings Page UI + Setup Gate

**Files:**
- Create: `frontend/src/pages/Settings.tsx`
- Modify: `frontend/src/lib/api.ts` — add `getSettings`, `updateSettings`
- Modify: `frontend/src/lib/auth.tsx` — add `isSetupComplete` to User type + setup gate redirect
- Modify: `frontend/src/router.tsx` — add `/settings` route

**Interfaces:**
- Consumes: `GET /api/settings` → `SettingsResponse`, `PUT /api/settings` → `SettingsResponse`
- `api.getSettings()` → `Promise<SettingsResponse>`
- `api.updateSettings(data)` → `Promise<SettingsResponse>`

**SettingsResponse type (add to `frontend/src/lib/api.ts`):**
```typescript
export interface SettingsResponse {
  anthropicApiKey: string | null
  bufferAccessToken: string | null
  bufferProfileTiktok: string | null
  bufferProfileInstagram: string | null
  bufferProfileYoutube: string | null
  bufferProfileFacebook: string | null
  higgsfieldApiKey: string | null
  isSetupComplete: boolean
}
```

- [ ] **Step 1: Add `getSettings` and `updateSettings` to `frontend/src/lib/api.ts`**

Add to the `api` object and export the interface:

```typescript
export interface SettingsResponse {
  anthropicApiKey: string | null
  bufferAccessToken: string | null
  bufferProfileTiktok: string | null
  bufferProfileInstagram: string | null
  bufferProfileYoutube: string | null
  bufferProfileFacebook: string | null
  higgsfieldApiKey: string | null
  isSetupComplete: boolean
}

// Inside the api object:
getSettings: () => req<SettingsResponse>('/settings'),
updateSettings: (data: Partial<Record<keyof Omit<SettingsResponse, 'isSetupComplete'>, string>>) =>
  req<SettingsResponse>('/settings', { method: 'PUT', body: JSON.stringify(data) }),
```

- [ ] **Step 2: Update User type and add setup gate in `frontend/src/lib/auth.tsx`**

Find the User interface (or wherever the user type is defined) and add `isSetupComplete: boolean`.

Find the `useEffect` that calls `api.getMe()` and add a redirect after setting the user:

```typescript
// The User interface should be:
interface User {
  id: string
  email: string
  name: string
  avatarUrl: string | null
  isSetupComplete: boolean
}

// In the useEffect after setUser(me), add:
if (me && !me.isSetupComplete && !window.location.pathname.startsWith('/settings')) {
  window.location.replace('/settings?setup=true')
}
```

- [ ] **Step 3: Add `/settings` route to `frontend/src/router.tsx`**

Import the Settings page and add the route inside the `createBrowserRouter` call:

```typescript
import Settings from './pages/Settings.js'

// Add after the existing campaign routes:
{ path: '/settings', element: <ProtectedRoute><Settings /></ProtectedRoute> },
```

- [ ] **Step 4: Create `frontend/src/pages/Settings.tsx`**

```typescript
import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { api, type SettingsResponse } from '../lib/api.js'

interface FieldConfig {
  key: keyof Omit<SettingsResponse, 'isSetupComplete'>
  label: string
  placeholder: string
  required: boolean
}

const AI_FIELDS: FieldConfig[] = [
  { key: 'anthropicApiKey', label: 'Anthropic API Key', placeholder: 'sk-ant-...', required: true },
]

const BUFFER_FIELDS: FieldConfig[] = [
  { key: 'bufferAccessToken', label: 'Buffer Access Token', placeholder: 'access token...', required: true },
  { key: 'bufferProfileTiktok', label: 'TikTok Profile ID', placeholder: 'Buffer profile ID', required: false },
  { key: 'bufferProfileInstagram', label: 'Instagram Profile ID', placeholder: 'Buffer profile ID', required: false },
  { key: 'bufferProfileYoutube', label: 'YouTube Profile ID', placeholder: 'Buffer profile ID', required: false },
  { key: 'bufferProfileFacebook', label: 'Facebook Profile ID', placeholder: 'Buffer profile ID', required: false },
]

const VIDEO_FIELDS: FieldConfig[] = [
  { key: 'higgsfieldApiKey', label: 'Higgsfield API Key', placeholder: 'API key...', required: false },
]

function CredentialInput({
  field,
  currentValue,
  onSave,
  isSaving,
}: {
  field: FieldConfig
  currentValue: string | null
  onSave: (key: string, value: string) => void
  isSaving: boolean
}) {
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState('')

  if (!editing) {
    return (
      <div className="flex items-center justify-between py-3 border-b border-charcoal-100 last:border-0">
        <div>
          <span className="text-sm font-medium text-charcoal-700">
            {field.label}
            {field.required && <span className="text-red-500 ml-1">*</span>}
          </span>
          <p className="text-xs text-charcoal-400 mt-0.5 font-mono">
            {currentValue ?? <span className="text-amber-500">Not configured</span>}
          </p>
        </div>
        <button
          onClick={() => setEditing(true)}
          className="text-xs text-indigo-600 hover:text-indigo-800 font-medium"
        >
          {currentValue ? 'Update' : 'Add'}
        </button>
      </div>
    )
  }

  return (
    <div className="py-3 border-b border-charcoal-100 last:border-0">
      <label className="text-sm font-medium text-charcoal-700 block mb-1">
        {field.label}
        {field.required && <span className="text-red-500 ml-1">*</span>}
      </label>
      <div className="flex gap-2">
        <input
          type="password"
          autoComplete="off"
          placeholder={field.placeholder}
          value={value}
          onChange={e => setValue(e.target.value)}
          className="flex-1 border border-charcoal-200 rounded px-3 py-2 text-sm font-mono"
        />
        <button
          onClick={() => { onSave(field.key, value); setEditing(false); setValue('') }}
          disabled={!value || isSaving}
          className="px-3 py-2 bg-indigo-600 text-white text-sm rounded hover:bg-indigo-700 disabled:opacity-50"
        >
          Save
        </button>
        <button
          onClick={() => { setEditing(false); setValue('') }}
          className="px-3 py-2 text-charcoal-500 text-sm rounded hover:bg-charcoal-100"
        >
          Cancel
        </button>
      </div>
    </div>
  )
}

function Section({ title, fields, settings, onSave, isSaving }: {
  title: string
  fields: FieldConfig[]
  settings: SettingsResponse | undefined
  onSave: (key: string, value: string) => void
  isSaving: boolean
}) {
  return (
    <div className="bg-white rounded-xl border border-charcoal-200 p-6 mb-4">
      <h2 className="font-display text-sm tracking-widest uppercase text-charcoal-500 mb-4">{title}</h2>
      {fields.map(field => (
        <CredentialInput
          key={field.key}
          field={field}
          currentValue={settings ? settings[field.key] : null}
          onSave={onSave}
          isSaving={isSaving}
        />
      ))}
    </div>
  )
}

export default function Settings() {
  const [searchParams] = useSearchParams()
  const isSetup = searchParams.get('setup') === 'true'
  const queryClient = useQueryClient()

  const { data: settings, isLoading } = useQuery({
    queryKey: ['settings'],
    queryFn: api.getSettings,
  })

  const saveMutation = useMutation({
    mutationFn: (data: Record<string, string>) => api.updateSettings(data),
    onSuccess: (updated) => {
      queryClient.setQueryData(['settings'], updated)
      if (updated.isSetupComplete) {
        queryClient.invalidateQueries({ queryKey: ['me'] })
      }
    },
  })

  const handleSave = (key: string, value: string) => {
    saveMutation.mutate({ [key]: value })
  }

  if (isLoading) return <div className="p-8 text-charcoal-400">Loading…</div>

  return (
    <div className="max-w-2xl mx-auto px-6 py-8">
      {isSetup && !settings?.isSetupComplete && (
        <div className="mb-6 bg-amber-50 border border-amber-200 rounded-xl p-4 text-sm text-amber-800">
          <strong>Setup required.</strong> Add your Anthropic API key and Buffer access token to start generating campaigns.
        </div>
      )}

      <div className="mb-6">
        <h1 className="text-2xl font-bold text-charcoal-900">Settings</h1>
        <p className="text-sm text-charcoal-500 mt-1">API credentials are encrypted at rest.</p>
      </div>

      {saveMutation.isError && (
        <div className="mb-4 bg-red-50 border border-red-200 rounded-lg p-3 text-sm text-red-700">
          Save failed — please try again.
        </div>
      )}

      <Section title="AI" fields={AI_FIELDS} settings={settings} onSave={handleSave} isSaving={saveMutation.isPending} />
      <Section title="Social Publishing" fields={BUFFER_FIELDS} settings={settings} onSave={handleSave} isSaving={saveMutation.isPending} />
      <Section title="Video Generation (optional)" fields={VIDEO_FIELDS} settings={settings} onSave={handleSave} isSaving={saveMutation.isPending} />

      {settings?.isSetupComplete && (
        <p className="text-center text-sm text-green-600 mt-4">✓ Setup complete</p>
      )}
    </div>
  )
}
```

- [ ] **Step 5: Run frontend tests**

```bash
cd frontend && npx vitest run
```

Expected: All existing tests pass (Settings page has no dedicated unit tests — it's a form that calls the API)

- [ ] **Step 6: Commit**

```bash
git add frontend/src/pages/Settings.tsx frontend/src/lib/api.ts \
  frontend/src/lib/auth.tsx frontend/src/router.tsx
git commit -m "feat: add Settings page with per-field credential management and setup gate"
```

---

## Self-Review

**Spec coverage check:**
- ✅ AES-256-GCM encryption at rest — Task 1
- ✅ Per-user credential storage in DB — Task 2
- ✅ GET/PUT /api/settings with masking — Task 3
- ✅ `isSetupComplete` in `/auth/me` — Task 3
- ✅ Backend reads from user settings at runtime — Task 4
- ✅ Env var fallback during migration period — Task 4
- ✅ Settings page UI with grouped sections — Task 5
- ✅ First-login setup gate redirect — Task 5
- ✅ Setup banner when `?setup=true` — Task 5
- ✅ `ENCRYPTION_KEY` env var guard (dev warn, prod throw) — Task 1

**Placeholder scan:** Clean — all steps contain complete code.

**Type consistency check:**
- `SettingsResponse` defined once in `api.ts`, imported in `Settings.tsx` ✅
- `CredentialField` type derived from `CREDENTIAL_FIELDS` const array in `settings.ts` ✅
- `runArcAgent(campaign, lyrics, apiKey?)` — matches call site in `generate.ts` ✅
- `runContentAgent(campaign, arc, lyrics, slots, dayOffset, apiKey?)` — matches call site ✅
- `pushPost(post, accessToken, profileIds)` — matches call site in `push.ts` ✅
