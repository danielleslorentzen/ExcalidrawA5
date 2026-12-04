import PocketBase, { ClientResponseError } from "pocketbase";

/**
 * The sync account: which server, and who is signed in. Signing in is
 * optional; without it the app keeps everything on this device.
 *
 * A build served by the notebook server itself (npm run build:server) talks
 * to its own address. Elsewhere (GitHub Pages, the dev server) you enter the
 * server's address when signing in.
 */
export const SAME_ORIGIN = import.meta.env.VITE_SAME_ORIGIN_SERVER === "1";
const URL_KEY = "a5x-sync-server";

export interface Account {
  id: string;
  email: string;
  name: string;
}

export interface SharePerson {
  id: string;
  name: string;
  email: string;
}
export interface ShareInfo {
  role: "owner" | "editor" | "viewer";
  owner: SharePerson;
  editors: SharePerson[];
  viewers: SharePerson[];
}

let pb: PocketBase | null = null;

export const savedServerUrl = () => (SAME_ORIGIN ? location.origin : (localStorage.getItem(URL_KEY) ?? ""));

/** The signed-in client, or null. */
export function client(): PocketBase | null {
  if (pb) return pb.authStore.isValid ? pb : null;
  const url = savedServerUrl();
  if (!url) return null;
  pb = new PocketBase(url);
  pb.autoCancellation(false);
  return pb.authStore.isValid ? pb : null;
}

export function account(): Account | null {
  const c = client();
  const r = c?.authStore.record;
  if (!r) return null;
  return { id: r.id, email: String(r.email ?? ""), name: String(r.name ?? "") };
}

/** Normalises what was typed: "notebooks.example.ts.net" → "https://notebooks.example.ts.net". */
export function normaliseUrl(input: string) {
  let url = input.trim().replace(/\/+$/, "");
  if (url && !/^https?:\/\//i.test(url)) url = `https://${url}`;
  return url;
}

export async function signIn(serverUrl: string, email: string, password: string): Promise<Account> {
  const url = SAME_ORIGIN ? location.origin : normaliseUrl(serverUrl);
  const next = new PocketBase(url);
  next.autoCancellation(false);
  try {
    await next.collection("users").authWithPassword(email.trim(), password);
  } catch (err) {
    throw new Error(describeError(err, "Couldn't sign in."));
  }
  if (!SAME_ORIGIN) localStorage.setItem(URL_KEY, url);
  pb = next;
  return account()!;
}

export function signOut() {
  pb?.authStore.clear();
  pb?.realtime.unsubscribe().catch(() => {});
}

/** Renews the session; signs out if the server no longer accepts it. */
export async function refresh(): Promise<Account | null> {
  const c = client();
  if (!c) return null;
  try {
    await c.collection("users").authRefresh();
  } catch (err) {
    if (err instanceof ClientResponseError && (err.status === 401 || err.status === 403 || err.status === 404)) {
      signOut();
      return null;
    }
    // offline: keep the session
  }
  return account();
}

export const shareInfo = (notebookId: string) => client()!.send<ShareInfo>(`/api/a5/share/${notebookId}`, { method: "GET" });

export const share = (notebookId: string, email: string, role: "editor" | "viewer" | "none") =>
  client()!.send<ShareInfo>("/api/a5/share", { method: "POST", body: { notebook: notebookId, email, role } });

/** A readable message for a failed request. */
export function describeError(err: unknown, fallback: string) {
  if (err instanceof ClientResponseError) {
    if (err.status === 0) return "Can't reach the server. Check the address and your connection.";
    if (err.status === 400 && err.url.includes("auth-with-password")) return "Wrong email or password.";
    return err.response?.message || fallback;
  }
  return err instanceof Error ? err.message : fallback;
}
