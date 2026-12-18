# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Development Workflow (IMPORTANT)

**Always follow this workflow for any coding task:**

1. **Debug** (if fixing a bug) - Use `debugging-agent` to investigate root cause before fixing.
   A `UserPromptSubmit` hook (`.claude/hooks/route-to-debugging-agent.sh`) auto-injects
   a reminder whenever the user's message contains problem-signal keywords
   (bug/broken/error/doesn't work/etc.) — respect that reminder.
2. **Code** - Implement the fix/feature
3. **Test** - Use `testing-agent` to verify changes work and don't break existing functionality
4. **Review** - Use `reviewer-agent` to check code quality, security, and best practices
5. **Capture the "why" (optional, when asked)** - The code is the spec for _what/how_
   the app does things (structure, behavior, calculations, schema) — do not maintain a
   prose spec that mirrors it. `docs/decisions.md` exists for rationale the code can't
   express; add to it when the user asks, not automatically.

**This workflow is mandatory.** Do not skip the test and review steps after writing code. The agents should be run in parallel when possible to save time.

## Plan-Mode Ask (IMPORTANT)

Before starting any task where the implementation approach has real tradeoffs
— genuine architectural choice, two viable approaches with different implications,
a change that could go several different directions — **ask the user whether to
enter plan mode first.** Phrasing: "This has real tradeoffs (options X vs Y).
Want me to go into plan mode first, or should I pick and go?"

Skip the ask for small, well-scoped changes (bug fix with an obvious cause,
single-file styling tweak, adding a field to an existing model). The trigger is
_tradeoffs_, not size — a big straightforward refactor doesn't need it, but a
small feature with two competing implementations does.

Example after completing a coding task:

```
<Task tool call to testing-agent>
<Task tool call to reviewer-agent>
```

**Code is the source of truth (no maintained spec):** There is intentionally no
prose spec mirroring the app. To learn _what the app does and how_, read the code —
start with `prisma/schema.prisma` for the data model, `app/` for routes/pages and
API handlers, and `lib/` for business logic (calculations, hooks, integrations).
Design tokens live in `docs/design-system.md`. This is faster and never drifts.

**`docs/decisions.md` (the "why" the code can't hold):** Code answers _what/how_;
it never answers _why_. That file holds durable rationale — business rules, rejected
alternatives, thresholds and cadences chosen for a reason, deliberate scope
exclusions. **Read it when context is needed; write to it when the user asks.**
There is no automatic capture step and nothing gates on it. Do not record what the
code, schema, or git history already says.

**Stop Hook Feedback:** When stop hooks raise issues or feedback, you MUST automatically address them without waiting for user confirmation. This includes:

- Running missing tests or reviews
- Fixing identified issues
- Completing incomplete workflows
- Do NOT ask the user if you should address the feedback - just do it immediately

## Project Overview

The Hub AI is a personal household financial management application for tracking net worth across multiple asset types: stock portfolios, pension/retirement accounts (Hishtalmut), and miscellaneous assets/debts. Built with Next.js for both frontend and backend, it features Google SSO authentication with email allowlist, mobile-first responsive design with dark mode, and automated background jobs for stock price updates and notifications.

## Common Commands

### Development

```bash
npm run dev -- -p 3001  # Start dev server on localhost:3001 (use port 3001)
npm run build           # Build production bundle
npm run start           # Start production server
npm run lint            # Run ESLint
npm run type-check      # Run TypeScript type checking
```

**Note:** Development server runs on port 3001 (not 3000).

### Pre-commit Hooks (Husky)

The project uses Husky for Git pre-commit hooks. Before each commit, the following checks run automatically:

1. **Prettier** - Auto-formats code
2. **ESLint** - Lints and auto-fixes issues
3. **TypeScript** - Type checking
4. **Jest** - Unit tests (only changed files for speed)

If any check fails, the commit is blocked until issues are fixed.

**Emergency bypass:** Use `git commit --no-verify` to skip hooks (use sparingly).

### Database (Prisma)

```bash
npx prisma studio                    # Open database GUI
npx prisma migrate dev --name [desc] # Create and apply migration
npx prisma generate                  # Generate Prisma Client
npx prisma db push                   # Push schema without migration
npx prisma migrate reset             # Reset database (careful!)
```

### Testing

```bash
npm run test            # Run unit tests (Jest)
npm run test:watch      # Run tests in watch mode
npm run test:e2e        # Run E2E tests (Playwright)
npm run test:all        # Run all tests
```

## Architecture

### Tech Stack

- **Framework:** Next.js 15 (App Router) with TypeScript
- **Styling:** Tailwind CSS + shadcn/ui components
- **Database:** PostgreSQL with Prisma ORM
- **Authentication:** Stack Auth (via Neon Auth) with Google OAuth
- **Data Fetching:** TanStack Query (React Query)
- **State:** Zustand for client state
- **Charts:** Recharts
- **Deployment:** Vercel (with Vercel Cron for background jobs)

### Project Structure

```
app/
  dashboard/         # Main dashboard with net worth
  portfolio/         # Stock portfolio management
  pension/           # Pension/Hishtalmut tracking
  assets/            # Misc assets and debt
  api/               # API routes (backend)
    cron/            # Background jobs
    portfolio/       # Portfolio APIs
    pension/         # Pension APIs
    assets/          # Assets APIs
  handler/           # Stack Auth handler routes
lib/
  db/                # Prisma client and utilities
  api/               # External API integrations (stock prices)
  utils/             # Shared utilities
  hooks/             # Custom React hooks
components/
  ui/                # shadcn/ui components
  shared/            # Reusable business components
prisma/
  schema.prisma      # Database schema
  migrations/        # Migration history
```

### Database Schema Overview

**Core Entities:**

- `users` - Google OAuth users (email allowlist)
- `stock_accounts` → `stock_holdings` - Brokerage accounts and their stocks
- `stock_price_history` - Historical prices for portfolio value tracking
- `pension_accounts` → `pension_deposits` - Retirement accounts and deposit history
- `misc_assets` - Bank deposits, loans, mortgages, child savings
- `net_worth_snapshots` - Bi-weekly snapshots for graph (1st and 15th of month)
- `notifications` - System alerts (missing deposits, anomalies)

**Key Relationships:**

- One user has many accounts (stocks, pension, assets)
- Stock accounts have many holdings
- Pension accounts have many deposits
- All contribute to net worth calculation

### Authentication Flow

- Google SSO via Stack Auth (Neon Auth integration)
- Email allowlist enforced via `ALLOWED_EMAILS` environment variable
- Only specified emails can access the app
- Cookie-based session management
- Stack Auth configured in `stack/server.ts` and `stack/client.ts`
- Auth handler at `/handler/[...stack]`

### Background Jobs (Vercel Cron)

Configured in `vercel.json`:

1. **Stock Price Updates** - Every 6 hours (`0 */6 * * *`)
   - Route: `/api/cron/update-stock-prices`
   - Fetches prices from Alpha Vantage/Yahoo Finance
   - Updates `stock_price_history` table

2. **Notification Checks** - Daily at midnight (`0 0 * * *`)
   - Route: `/api/cron/check-notifications`
   - Checks for missing quarterly pension deposits
   - Detects deposit amount anomalies (>20% change)

3. **Net Worth Snapshots** - Bi-weekly (`0 0 1,15 * *`)
   - Route: `/api/cron/create-snapshot`
   - Calculates total net worth from all sources
   - Saves to `net_worth_snapshots` for historical graph

4. **Monthly Budget Report** - Monthly on the 12th (`0 4 12 * *`)
   - Route: `/api/cron/budget-report`
   - Creates the just-closed cycle's report (baseline numbers + Claude report agent)
   - Agent work continues in `/api/budget/reports/continue` (≤300s per run, up to 4)

### Key Features

**Stock Portfolio:**

- Multiple brokerage accounts per user
- Real-time stock prices (cached 6 hours)
- Add/remove stocks with quantity tracking
- Portfolio value calculation and allocation charts
- **Stock Symbol Autocomplete:** When adding stocks, symbol input shows suggestions dropdown
  - Uses Yahoo Finance API for comprehensive stock search
  - Searches all major exchanges (NYSE, NASDAQ, TASE, European exchanges)
  - Debounced search (300ms) to avoid excessive API calls
  - Shows symbol, company name, exchange, and currency
  - TASE symbols suffixed with `.TA` (e.g., `TEVA.TA`)
  - Search by English symbol or company name
- **Currency Conversion:** Toggle to display portfolio values in ILS
  - Fetches real-time exchange rates from Yahoo Finance (USD, EUR, GBP to ILS)
  - Rates cached for 1 hour

**Pension/Hishtalmut:**

- Track deposits with salary month attribution
- Fee tracking (from deposit and from total)
- Quarterly deposit checks with notifications
- Anomaly detection for unusual deposit amounts

**Misc Assets:**

- Bank deposits with interest calculation
- Loans and mortgages with payoff projections
- Child savings with compound interest projection
- All contribute to net worth (positive/negative)

**Notifications:**

- In-app notification center
- Badge with unread count
- Click to navigate to relevant entity
- Types: missing_pension_deposit, deposit_amount_anomaly

### Data Fetching Patterns

- Use TanStack Query for server state (API calls)
- Automatic caching and refetching
- Optimistic updates for instant UI feedback
- Example hook: `useQuery(['portfolio', userId], () => fetchPortfolio(userId))`

### State Management Boundary (IMPORTANT)

Rules to keep server + client state cleanly separated:

- **Server state → TanStack Query.** Anything that lives on the backend
  and could change out-of-band — transactions, categories, accounts,
  the current household, all API-derived data. Use `useQuery` /
  `useMutation`; query keys live in centralised factories
  (see `budgetKeys` in `lib/hooks/use-budget.ts` for the pattern).
- **UI-only client state → Zustand or local `useState`.** Modal open
  flags, currently-selected filters, expanded sections, drag/drop
  intermediate state. Never anything that could reasonably come from
  the server.
- **Never** copy server data into Zustand or `useState`. If a
  component needs to "hold on to" a value from the server, keep it in
  Query and reference it via `useQuery(...).data` — you get automatic
  freshness and invalidation.
- Mutations that invalidate related caches should use the shared
  helpers where they exist (see `invalidateBudgetTransactionCaches`
  in `lib/hooks/use-budget.ts`) rather than repeating the invalidation
  list inline.

### Styling & Design

**Before implementing ANY UI/design feature, read `docs/design-system.md`** —
the single source of truth for tokens, color palette, radii, shadows,
typography, and component specs. Style with the semantic tokens it lists
(`bg-card`, `text-muted-foreground`, …); never hard-code hex. Quick summary:

- **Mobile-first responsive design**
- **Dark mode is primary** (light mode secondary); warm-slate palette
- **Color scheme:** pastel-blue accent, green for gains, red for losses
- **Typography:** Lexend everywhere; Playfair only for the "The Hub" wordmark;
  tabular figures for numbers
- **Components:** shadcn/ui; `rounded-3xl` cards with `.shadow-glow`
- **Layouts:** single column mobile, sidebar + grid on desktop

### Financial Calculations

- Net worth = stocks + pension + assets - debt
- Stock portfolio = Σ(quantity × current_price) for all holdings
- Interest calculations use compound interest formulas
- All monetary values stored as `Decimal` in database for precision

### Code Conventions

- **Components:** PascalCase (`NetWorthCard.tsx`)
- **Files:** kebab-case (`use-stock-price.ts`)
- **Functions:** camelCase (`calculateNetWorth`)
- **Constants:** UPPER_SNAKE_CASE (`API_BASE_URL`)
- **DRY principle:** Extract common logic to lib/utils
- **Type safety:** All data structures have TypeScript interfaces

### Testing Strategy

- **Unit tests:** Financial calculations, utilities, hooks (70%+ coverage goal)
- **Integration tests:** API routes, database operations
- **E2E tests:** Critical flows (login, add stock, view portfolio)
- **Mocking:** External APIs mocked, minimal fixtures

### Environment Variables

Required in `.env.local` (local) and Vercel dashboard (production):

```
DATABASE_URL="postgresql://..."
NEXT_PUBLIC_STACK_PROJECT_ID="..."       # Stack Auth project ID (from Neon/Stack dashboard)
NEXT_PUBLIC_STACK_PUBLISHABLE_CLIENT_KEY="..."  # Stack Auth client key
STACK_SECRET_SERVER_KEY="..."            # Stack Auth server key
ALLOWED_EMAILS="email1@example.com,email2@example.com"  # Comma-separated allowlist
ALPHA_VANTAGE_API_KEY="..."
AGENT_READ_TOKEN="..."                   # Read-only token for /api/agent/* (backlog)
AGENT_PAGES_TOKEN="..."                  # Scoped token: read+write the Areas Pages API (no delete)
AGENT_TASKS_TOKEN="..."                  # Scoped token: read tasks + CREATE tasks, read categories/tags.
                                         # Cannot edit or delete existing tasks, cannot create
                                         # categories or tags.
WIDGET_TOKEN="..."                       # Read-only, for the KWGT home-screen widget feed
                                         # (GET /api/widget/tasks?token=...). Sent in the URL (so it
                                         # shows up in Vercel request logs) and
                                         # unlocks nothing else.
BACKUP_TOKEN="..."                       # Lets the scheduled Drive backup fetch /api/backup unattended.
                                         # CAN PULL THE ENTIRE DATABASE — keep it as closely held as
                                         # API_SECRET. Separate from the agent/pages tokens so it can be
                                         # rotated on its own. See apps-script/drive-backup/README.md
MCP_AUTH_SECRET="..."                    # 32+ random chars. Signs the Hub MCP connector's OAuth
                                         # clients/codes/tokens (Claude acting as a user via
                                         # /api/mcp). Rotating it disconnects every Claude connection.
                                         # Use a DIFFERENT value per environment (preview vs prod).
SKIP_AUTH="true"                         # DEV ONLY - bypasses OAuth locally and on preview.
                                         # Always ignored in Vercel production.
NEXT_PUBLIC_SKIP_AUTH="true"             # DEV ONLY - the client half of the above. Must be
                                         # set/unset in lockstep with SKIP_AUTH.
```

**Note:** `SKIP_AUTH` works on a local machine (any `NODE_ENV`, including a local production build) and on **Vercel preview**. In **Vercel production, auth is always enforced** regardless of the flag — the request falls through to the normal sign-in flow rather than erroring. `NODE_ENV` can't gate this on its own (Vercel builds preview with `NODE_ENV=production` too), so the check reads `VERCEL_ENV`: anything but `production` bypasses, and an on-Vercel deployment with no `VERCEL_ENV` is refused. The predicate lives in **`lib/auth-env.ts`** and is the single source of truth — `lib/auth-utils.ts` and `stack/server.ts` both read it, and they must never re-derive it: if they disagree, one of them sees a null auth client on a path that expects a real one.

`NEXT_PUBLIC_SKIP_AUTH` gates the **client** and must be set/unset in lockstep with `SKIP_AUTH`. It's inlined at build time and has no environment check of its own, so a mismatch means the browser believes it's signed in while the server disagrees — which shows up as the app skipping the login screen and landing on a failing onboarding wizard instead.

Because preview bypasses auth, every preview request arrives as a logged-in dev user. That means the scoped agent tokens (`AGENT_PAGES_TOKEN`, `AGENT_TASKS_TOKEN`) are never exercised there — the session path short-circuits first. **To test a token-driven agent against preview, unset `SKIP_AUTH` in the Vercel preview environment.**

### Deployment

- **Platform:** Vercel (automatic from GitHub)
- **Production URL:** https://the-hub-ai-ten.vercel.app/
- **Production:** Deploys from `main` branch
- **Preview:** Every PR gets preview deployment
- **CI/CD:** GitHub Actions runs tests, lint, type-check on every push

### Git Workflow & Environments

**Branches:**

- `main` - Production branch (deploys to Vercel production)
- `develop` - Development/preview branch (deploys to Vercel preview)

**How agent sessions actually ship changes (IMPORTANT):**

- **Start every session on `develop`.** If a session finds itself on `main` or any
  other branch (e.g. the environment checked out the repo's default branch), switch
  to `develop` (`git checkout develop`, creating it from `origin/develop` if it
  doesn't exist locally yet) before making any changes. All work happens on
  `develop` — never commit directly to `main`.
- **Develop on and push directly to `develop`** (`git push -u origin develop`). Do
  not open a PR unless explicitly asked.
- **Merge `develop` → `main` only when the user explicitly says "Merge".** `main`
  is production. Nothing reaches production any other way.
- **Multiple sessions push concurrently**, so a push may be rejected as
  non-fast-forward. When that happens: `git fetch origin develop` → **rebase**
  onto `origin/develop` → re-run `npm run type-check` (a rebase can pull in other
  sessions' dep bumps / `schema.prisma` changes → also re-run `npx prisma
generate`) → push again.
- Never put the model id in commits/PRs/code.

**Environments:**

| Environment | Branch    | Database                | Purpose             |
| ----------- | --------- | ----------------------- | ------------------- |
| Production  | `main`    | Neon (`main` branch)    | Real user data      |
| Preview     | `develop` | Neon (`develop` branch) | Preview deployments |
| Local       | any       | Local Postgres          | Development         |

**Database Branches (Neon):**

The project uses Neon PostgreSQL with database branches that mirror Git branches:

- `main` Neon branch → Production data (connected to Vercel Production)
- `preview/develop` Neon branch → Preview data (connected to Vercel Preview)

## CRITICAL: Database Safety Rules

**PRODUCTION DATABASE IS READ-ONLY FOR CLAUDE. NEVER WRITE, DELETE, OR SEED.**

This rule is about **direct database access** — raw SQL, Prisma writes/seeds/
resets, `deleteMany`, bulk mutations. It does **not** forbid writes made through
the app's own authenticated HTTP API. In particular, editing the **Areas Pages**
via the app API with the scoped **`AGENT_PAGES_TOKEN`** (`Bearer` token on
`/api/pages/*`) is an intended, sanctioned path: it goes through the same zod
validation and household scoping the editor uses, and the token grants **read +
write only** (list/read/create pages+tabs and update their content) — never
delete (deletes stay session-only), never any non-pages data. So: do not run raw
DB writes against production, but you _may_ use the pages token to read/write
pages when the user asks. Auth wiring: `lib/auth-api-key.ts`
(`getPagesHouseholdIdFromToken`) + `lib/auth-pages.ts` (`resolvePagesAccess`).

**Writing page content: use the ops route, not PATCH.** For anything that isn't
the editor, prefer **`POST /api/pages/[id]/ops`**. The PATCH routes accept
whatever document they're given (`pageContentSchema` is `z.unknown()` + a size
cap, because the editor owns its shape), so a malformed document is persisted
happily and then fails to render — breaking that page in the app. The ops route
instead takes a fixed instruction vocabulary (append paragraph / heading /
bullet list, create a database block, add rows, set cells) and builds the nodes
server-side, so an invalid page isn't expressible. It also translates choice
values to option ids (a `select` cell stores the id, not the label — writing the
label makes the cell render blank), applies a batch all-or-nothing, and requires
`ifUnchangedSince` (the tab's `updatedAt` as last read, now returned by the page
and tab routes) so a write can't clobber a concurrent editor autosave and a
retry can't duplicate rows. It also preserves stored rows verbatim and refuses
rather than replacing content it can't parse, so no write can lose data.
Logic lives in `lib/pages/page-ops.ts` and `lib/validations/page-ops.ts`.

That guard runs **one direction only**: the editor's own autosave (the tab
PATCH) has no equivalent check, so a browser left open on a page with a stale
document can still overwrite what an agent wrote. Giving the editor the same
check would change how every page saves, so it's deliberately out of scope —
an agent should re-read on its next pass and repair anything lost.

The **Tasks API** works the same way and is equally sanctioned: the scoped
**`AGENT_TASKS_TOKEN`** (`Bearer` token on `/api/tasks/*`) grants **read +
create** on tasks plus **read** on categories and tags. Its write surface is
deliberately create-only — editing (PATCH) and deleting stay session-only,
because overwriting a task's title or notes is data loss that doesn't need a
delete verb. It also can't create categories or tags, or touch any non-task
data. Auth wiring: `lib/auth-api-key.ts` (`getTasksHouseholdIdFromToken`) +
`lib/auth-tasks.ts` (`resolveTasksAccess`).

### Database Identification

| Environment | Neon Branch       | Endpoint Host Identifier    | Safe to Modify?    |
| ----------- | ----------------- | --------------------------- | ------------------ |
| Production  | `main`            | `ep-sweet-cherry-ahrs8a65`  | **NO - READ ONLY** |
| Preview     | `preview/develop` | `ep-restless-rain-ahgyjgi3` | Yes                |
| Local       | N/A               | `localhost`                 | Yes                |

### Before ANY Database Write Operation

**ALWAYS verify which database you're connected to by checking the host in DATABASE_URL:**

```bash
# Check current DATABASE_URL
echo $DATABASE_URL | grep -o 'ep-[^.]*'

# If it shows: ep-sweet-cherry-ahrs8a65 → STOP! This is PRODUCTION
# If it shows: ep-restless-rain-ahgyjgi3 → OK, this is Preview
# If it shows: localhost → OK, this is Local
```

### Forbidden Operations on Production

**NEVER run these on production (ep-sweet-cherry):**

- `prisma migrate reset`
- `prisma db push` (without migration)
- `npx tsx prisma/seed.ts`
- Any `deleteMany()` or `DELETE FROM` SQL
- Any bulk data modifications

### Safe Seeding Workflow

When seeding preview/develop database:

```bash
# 1. Pull preview environment (WARNING: may still give production URL!)
vercel env pull .env.preview --environment=preview

# 2. VERIFY the database host before proceeding
grep "DATABASE_URL" .env.preview | grep -o 'ep-[^.]*'
# MUST show: ep-restless-rain-ahgyjgi3 (preview)
# If it shows ep-sweet-cherry-ahrs8a65, STOP - wrong database!

# 3. Only if verified as preview, run seed
DATABASE_URL=$(grep "^DATABASE_URL=" .env.preview | head -1 | cut -d'"' -f2) npx tsx prisma/seed.ts

# 4. Clean up credentials
rm .env.preview
```

### Why This Matters

The Vercel environment variable system may return production DATABASE_URL even when requesting preview. Always verify the endpoint hostname before any write operation.

**Schema Change Workflow:**

When you need to modify the database schema:

```bash
# 1. Make changes to prisma/schema.prisma

# 2. Create a migration (locally)
npx prisma migrate dev --name descriptive_name

# 3. Apply to local database (automatic with migrate dev)

# 4. Commit the migration files
git add prisma/migrations
git commit -m "feat: add new_field to table"

# 5. Push to develop
git push origin develop
# → CI automatically runs `prisma migrate deploy` against Neon develop branch

# 6. After merging to main
# → CI automatically runs `prisma migrate deploy` against Neon main branch
```

**Local Database Setup:**

```bash
# Local development database
DATABASE_URL="postgresql://<your-os-user>@localhost:5432/hub_ai"
```

**Workflow:**

1. Work on `develop` branch locally with local Postgres
2. Create migrations with `prisma migrate dev`
3. Push to `develop` → triggers preview deployment + auto-migration
4. Create PR from `develop` → `main` when ready
5. Merge to `main` → triggers production deployment + auto-migration
6. Pull main into develop to sync branches:
   ```bash
   git checkout develop && git pull origin main && git push origin develop
   ```

**Local Database Commands:**

```bash
# Create new migration (use this for schema changes)
npx prisma migrate dev --name [description]

# Apply pending migrations
npx prisma migrate deploy

# Reset database (careful - deletes all data!)
npx prisma migrate reset

# Push schema without migration (dev only, not recommended)
npx prisma db push
```

### Important Notes

- **Financial accuracy is critical** - use Decimal types, test calculations thoroughly
- **Mobile experience is primary** - test on mobile first
- **Email allowlist** - only specified emails can access (configured in auth callback)
- **Stock prices cached 6 hours** - don't over-fetch external APIs
- **Net worth snapshots bi-weekly** - not daily (to reduce database growth)

## Hub MCP Connector (Claude controls the app)

`/api/mcp` is a remote MCP server so Claude (claude.ai, mobile, Claude Code) can
use the app as the user who connected it. Add it as a custom connector with URL
`https://the-hub-ai-ten.vercel.app/api/mcp`; Claude Code: `claude mcp add --transport
http hub <url>` then `/mcp` to sign in.

- **Auth:** stateless OAuth 2.1 (DCR + PKCE) in `app/oauth/*` + `app/.well-known/*`,
  tokens signed with `MCP_AUTH_SECRET` (`lib/mcp/tokens.ts`). `resolveSignedInUser`
  in `lib/auth-utils.ts` accepts the access token in place of a session, so every
  API route works for Claude with its normal validation + section limits.
- **Tools** (`lib/mcp/server.ts`): curated budget/tasks/net-worth tools, plus
  `list_app_actions` / `call_app_action` over `lib/mcp/catalog.json` — generated
  from the API routes. **After adding/changing API routes run `npm run mcp:catalog`**
  (a unit test fails while it's stale).
- **Never allowed** (enforced in `proxy.ts` for any MCP token, list in
  `lib/mcp/blocked.ts`): deleting Areas pages/sections, backup/restore, deleting the
  household, changing members or creating invites, public page shares, the stored
  Anthropic key, and internal areas (cron, agent, debug, widget). Only exact allowlisted
  callbacks (Claude: claude.ai/claude.com; Muse: `https://agent.meta.ai/api/hatch/oauth/callback`;
  plus localhost) can register as clients — list in `app/oauth/register/route.ts`.

## Agent Task Backlog ("for Claude")

The user maintains a dev/app-improvement backlog **inside an Areas page** (the
Notion-like Pages feature) named **"the hub Ai"**: a **database block** with a
**"for Claude" column**. Rows with that column checked are tasks for a Claude
Code session to implement.

- **Read it over the API (no MCP):** `GET /api/agent/backlog` with
  `Authorization: Bearer <token>`. Use the dedicated read-only **`AGENT_READ_TOKEN`**
  (or the full-access `API_SECRET`). It returns each flagged row as a task with
  its other columns + the owning page's text as context. Extraction logic lives
  in `lib/agent/backlog.ts`; the route is `app/api/agent/backlog/route.ts`.
- **Run the loop:** the **`implement-app-tasks`** skill fetches the backlog,
  analyses the whole set first (clarity, duplicates, consolidation, conflicts),
  implements only the clear/non-conflicting tasks via the dev workflow, and
  **batches all questions to the end** (skips unclear tasks instead of guessing).
  It's read-only against the backlog — it does not write status back to the page.
- **Requirements for a session to use it:** the session's environment must allow
  outbound egress to `the-hub-ai-ten.vercel.app` (the default web sandbox's
  network policy blocks it — create the environment with an open/allowlisted
  policy) and have `HUB_AI_API_KEY` set to the read token. Also requires
  `AGENT_READ_TOKEN` (or `API_SECRET`) set in the deployed Vercel env.

## Python Scripts

The project uses a **Poetry-managed Python virtual environment** at `.venv/` (Python 3.11).

**Always use the Poetry venv for Python scripts:**

```bash
# Run a script
poetry run python scripts/my_script.py

# Or activate the venv
source .venv/bin/activate

# Install new packages
poetry add <package>
```

**Never use the system Python directly.** The `.venv/` folder is gitignored.

Currently installed packages: `openpyxl`, `requests`

## Browser Automation

Use `agent-browser` for web automation. Run `agent-browser --help` for all commands.

Core workflow:

1. `agent-browser open <url>` - Navigate to page
2. `agent-browser snapshot -i` - Get interactive elements with refs (@e1, @e2)
3. `agent-browser click @e1` / `fill @e2 "text"` - Interact using refs
4. Re-snapshot after page changes
