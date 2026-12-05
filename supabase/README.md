# Supabase setup (sync + sign-in)

Without Supabase the app runs in **local mode**: everything (NPCs, private spells, notes, presets) is kept in this
browser's localStorage only, and there is no login. Configuring Supabase adds a DM-only login and syncs the same
data between devices (laptop for prep, phone at the table).

Non-SRD spell text that you paste on the Import screen is stored **only** in your Supabase project (protected by
Row Level Security) and cached in your browser. It is never committed to this repository.

## 1. Create the project

1. Go to <https://supabase.com/dashboard> and create a new project named **saltmarsh-dm** (free tier is fine).
   Pick a region close to you and save the database password somewhere safe (you will rarely need it).
2. Wait for the project to finish provisioning.

## 2. Create the table and security policies

Either:

- **SQL editor** (easiest): Dashboard -> SQL Editor -> New query -> paste the contents of
  [`migrations/0001_init.sql`](migrations/0001_init.sql) -> Run. It is safe to run more than once.
- **CLI**: `supabase link --project-ref <your-project-ref>` then `supabase db push` from the repo root.

This creates `public.dm_records` (one generic table), enables RLS with policies that only let a signed-in user
read/write rows where `owner = auth.uid()`, adds an index, an `updated_at` trigger, and adds the table to the
`supabase_realtime` publication for live updates between devices.

Check: Dashboard -> Table Editor -> `dm_records` shows "RLS enabled".

## 3. Lock down sign-ups (DM-only)

Dashboard -> Authentication -> Sign In / Providers (older dashboards: Authentication -> Settings):

- Turn **off** "Allow new users to sign up".
- Keep the **Email** provider enabled. "Confirm email" can stay on.

## 4. Create Jesse's user

Dashboard -> Authentication -> Users -> **Add user**:

- "Create new user" with his email and a password (tick "Auto Confirm User"), **or**
- "Send invitation" to his email (he sets a password from the email link).

This is the only account. Sign-ups are off, so nobody else can create one.

## 5. URLs for magic links and invites

Dashboard -> Authentication -> URL Configuration:

- **Site URL**: `https://niphm.github.io/saltmarsh-dm/`
- **Redirect URLs**: add `https://niphm.github.io/saltmarsh-dm/` (and, for local testing, e.g. `http://localhost:8000/`).

Optional, recommended for iPhone home-screen use: Authentication -> Emails -> **Magic Link** template, add the
one-time code so it can be typed into the app (a link in an email opens Safari, not the home-screen app, which
has its own storage):

```html
<p>Your code: <strong>{{ .Token }}</strong></p>
```

The login screen has a "code from the email" box for this. Password sign-in works everywhere and is the simplest
option for the home-screen app.

## 6. Fill in `js/config.js`

Dashboard -> Project Settings -> API (or the **Connect** button):

```js
export const SUPABASE_URL = 'https://<project-ref>.supabase.co';
export const SUPABASE_ANON_KEY = '<anon / publishable key>';
```

Both values are public by design (they ship to every browser); RLS is what protects the data. **Never** use the
`service_role` / secret key in the app.

Commit and push; GitHub Pages redeploys. Open the site, sign in, and anything you created in local mode on that
browser is uploaded to your account on first sign-in.

## How sync works (for reference)

- Collections: `npcs`, `privateSpells`, `presets` (one row per object, `id` = object id) and `notes`, `prefs`
  (one row with `id = 'all'`).
- Every change is saved to localStorage first, then pushed about 0.8 s later. If the push fails (offline), the
  pending changes are kept and retried when the browser comes back online or on the next change.
- On sign-in the app pulls all rows, merges with the local cache per record (newest wins), and uploads
  local-only records. Deleting an object marks its row `deleted = true` so other devices remove it too.
- Signing out keeps the local cache unless you choose "Sign out and clear this device" in the account menu.

## Backups

The Import screen has **Export JSON** / **Import JSON** buttons for private spells. For everything else, use
Dashboard -> Table Editor -> `dm_records` -> Export to CSV, or the daily backups included with the project.
