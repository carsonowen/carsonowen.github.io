/**
 * Manage who can sign in to the web version and read your drops feed.
 *
 *   npm run feed:members -- add friend@example.com      create their login + let them read the feed
 *   npm run feed:members -- reset friend@example.com    give them a new temporary password
 *   npm run feed:members -- remove friend@example.com   delete their login and access
 *   npm run feed:members -- list
 *
 * Uses VITE_SUPABASE_URL and SUPABASE_SECRET_KEY from .env. Prints the
 * temporary password here, in your terminal; send it to them yourself.
 * Nothing is emailed.
 */

import { randomInt } from 'node:crypto';
import { existsSync } from 'node:fs';

if (existsSync('.env')) process.loadEnvFile('.env');

const URL_ = process.env.VITE_SUPABASE_URL?.trim().replace(/\/+$/, '');
const KEY = process.env.SUPABASE_SECRET_KEY?.trim();

async function api(path: string, init: RequestInit = {}): Promise<unknown> {
  const res = await fetch(`${URL_}${path}`, {
    ...init,
    headers: { apikey: KEY!, 'Content-Type': 'application/json', ...(init.headers as Record<string, string> | undefined) },
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const msg = (data as { msg?: string; message?: string; error_description?: string } | null);
    const err = new Error(`${res.status}: ${msg?.msg ?? msg?.message ?? msg?.error_description ?? text.slice(0, 200)}`) as Error & { status: number; code?: string };
    err.status = res.status;
    err.code = (data as { error_code?: string; code?: string } | null)?.error_code ?? (data as { code?: string } | null)?.code;
    throw err;
  }
  return data;
}

/** 16 characters, no look-alikes (0/O, 1/l/I), in groups of four. */
function tempPassword(): string {
  const chars = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const s = Array.from({ length: 16 }, () => chars[randomInt(chars.length)]).join('');
  return s.match(/.{4}/g)!.join('-');
}

interface AuthUser { id: string; email?: string; last_sign_in_at?: string | null; created_at?: string }

async function findUser(email: string): Promise<AuthUser | null> {
  for (let page = 1; page < 50; page++) {
    const data = (await api(`/auth/v1/admin/users?page=${page}&per_page=200`)) as { users: AuthUser[] };
    const hit = data.users.find((u) => u.email?.toLowerCase() === email);
    if (hit) return hit;
    if (data.users.length < 200) return null;
  }
  return null;
}

async function addMember(email: string): Promise<void> {
  await api('/rest/v1/feed_members?on_conflict=email', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify([{ email }]),
  });
}

async function main(): Promise<void> {
  const [cmd, rawEmail] = process.argv.slice(2);
  if (!URL_ || !KEY) {
    console.error('Set VITE_SUPABASE_URL and SUPABASE_SECRET_KEY in apps/flipscore-beta/.env first.');
    process.exit(1);
  }
  const email = rawEmail?.trim().toLowerCase();
  const needEmail = () => {
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      console.error(`Usage: npm run feed:members -- ${cmd} someone@example.com`);
      process.exit(1);
    }
  };

  switch (cmd) {
    case 'add': {
      needEmail();
      const password = tempPassword();
      let created = true;
      try {
        await api('/auth/v1/admin/users', { method: 'POST', body: JSON.stringify({ email, password, email_confirm: true }) });
      } catch (e) {
        if ((e as { status?: number }).status !== 422) throw e;
        created = false; // already has a login
      }
      await addMember(email!);
      console.log(created
        ? `\nAdded ${email}.\n\n  Sign-in email:      ${email}\n  Temporary password: ${password}\n\nSend them the password yourself (it isn't emailed). They can change it on the Setup page.\n`
        : `\n${email} already had a login; they now have feed access. Use "reset" if they need a new password.\n`);
      return;
    }
    case 'reset': {
      needEmail();
      const user = await findUser(email!);
      if (!user) throw new Error(`No login for ${email}. Use "add".`);
      const password = tempPassword();
      await api(`/auth/v1/admin/users/${user.id}`, { method: 'PUT', body: JSON.stringify({ password }) });
      console.log(`\nNew temporary password for ${email}: ${password}\n`);
      return;
    }
    case 'remove': {
      needEmail();
      await api(`/rest/v1/feed_members?email=eq.${encodeURIComponent(email!)}`, { method: 'DELETE' });
      const user = await findUser(email!);
      if (user) await api(`/auth/v1/admin/users/${user.id}`, { method: 'DELETE' });
      console.log(`\nRemoved ${email}: ${user ? 'login deleted and ' : ''}feed access revoked.\n`);
      return;
    }
    case 'list': {
      const members = (await api('/rest/v1/feed_members?select=email,added_at&order=added_at')) as { email: string; added_at: string }[];
      const users = new Map<string, AuthUser>();
      for (const m of members) {
        const u = await findUser(m.email);
        if (u) users.set(m.email, u);
      }
      if (!members.length) console.log('\nNo members yet. Add one with: npm run feed:members -- add someone@example.com\n');
      for (const m of members) {
        const u = users.get(m.email);
        console.log(`${m.email.padEnd(36)} added ${m.added_at.slice(0, 10)}  ${u ? `last sign-in ${u.last_sign_in_at?.slice(0, 16).replace('T', ' ') ?? 'never'}` : 'NO LOGIN (run add again)'}`);
      }
      return;
    }
    default:
      console.log('Usage: npm run feed:members -- add|reset|remove <email>   or   npm run feed:members -- list');
  }
}

main().catch((e: unknown) => {
  const msg = e instanceof Error ? e.message : String(e);
  console.error(`\nFailed: ${msg}${/feed_members/.test(msg) || /404/.test(msg) ? '\nHas supabase/schema.sql been run in the Supabase SQL editor?' : ''}\n`);
  process.exit(1);
});
