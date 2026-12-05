// Supabase connection for sync + sign-in. Leave both empty to run in local mode (localStorage only, no login).
//
// These two values are PUBLIC BY DESIGN: the anon (publishable) key ships to every browser that loads the site.
// Your data is protected by Row Level Security on the `dm_records` table (supabase/migrations/0001_init.sql):
// a signed-in user can only read and write rows where owner = auth.uid(), and public sign-ups are disabled.
// Never put the service_role / secret key here.
//
// How to fill them (see supabase/README.md):
//   Supabase dashboard -> project "saltmarsh-dm" -> Project Settings -> API (or "Connect"):
//   SUPABASE_URL      = the Project URL, e.g. 'https://abcdefghijklmnop.supabase.co'
//   SUPABASE_ANON_KEY = the anon / publishable key ('eyJ...' or 'sb_publishable_...')
export const SUPABASE_URL = 'https://llklidggcigojjvqupoh.supabase.co';
export const SUPABASE_ANON_KEY = 'sb_publishable_HfrqTIgfu50fLywF91IoMw_glIveh0m';
