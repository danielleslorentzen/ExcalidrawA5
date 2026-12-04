import { useEffect, useState, type ReactNode } from "react";
import type { Notebook } from "../types";
import { SAME_ORIGIN, describeError, savedServerUrl, share, shareInfo, type Account, type ShareInfo } from "./account";
import type { SyncStatus } from "./engine";

function Modal({ title, close, children }: { title: string; close(): void; children: ReactNode }) {
  return (
    <div className="a5-dialog-scrim" onClick={close}>
      <div
        className="a5-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="a5-dialog-title"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.key === "Escape" && close()}
      >
        <h2 id="a5-dialog-title">{title}</h2>
        {children}
      </div>
    </div>
  );
}

export function describeStatus(status: SyncStatus): string {
  switch (status.state) {
    case "off":
      return "Not syncing";
    case "syncing":
      return "Syncing…";
    case "synced":
      return `Up to date (${new Date(status.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })})`;
    case "offline":
      return "Offline: changes are kept here and sync when you're back";
    case "error":
      return status.message;
  }
}

export function AccountDialog({
  account,
  status,
  signIn,
  signOut,
  syncNow,
  close,
}: {
  account: Account | null;
  status: SyncStatus;
  signIn(url: string, email: string, password: string): Promise<void>;
  signOut(): void;
  syncNow(): void;
  close(): void;
}) {
  const [url, setUrl] = useState(savedServerUrl());
  const [email, setEmail] = useState(account?.email ?? "");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  if (account) {
    return (
      <Modal title="Sync account" close={close}>
        <p>
          Signed in as <strong>{account.name || account.email}</strong>
          {account.name ? ` (${account.email})` : ""}
          {!SAME_ORIGIN && (
            <>
              {" "}
              on <strong>{new URL(savedServerUrl()).host}</strong>
            </>
          )}
          .
        </p>
        <p className={status.state === "error" ? "a5-form-error" : undefined}>{describeStatus(status)}</p>
        <p>Notebooks you upload sync to this account. Notebooks marked “on this device” stay here only.</p>
        <div className="a5-dialog-actions">
          <button className="a5-dialog-btn" onClick={signOut}>
            Sign out…
          </button>
          <button className="a5-dialog-btn" onClick={syncNow} disabled={status.state === "syncing"}>
            Sync now
          </button>
          <button className="a5-dialog-btn is-primary" onClick={close} autoFocus>
            Done
          </button>
        </div>
      </Modal>
    );
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await signIn(url, email, password);
    } catch (err) {
      setError(describeError(err, "Couldn't sign in."));
      setBusy(false);
    }
  };
  return (
    <Modal title="Sign in to sync" close={close}>
      <p>Sync notebooks between your devices and share them with others, through your notebook server. Without signing in, everything stays on this device.</p>
      <form className="a5-form" onSubmit={submit}>
        {!SAME_ORIGIN && (
          <label>
            Server address
            <input
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://notebooks.example.ts.net"
              autoComplete="url"
              inputMode="url"
              required
            />
          </label>
        )}
        <label>
          Email
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required autoFocus />
        </label>
        <label>
          Password
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
        </label>
        {error && <p className="a5-form-error">{error}</p>}
        <div className="a5-dialog-actions">
          <button type="button" className="a5-dialog-btn" onClick={close}>
            Cancel
          </button>
          <button type="submit" className="a5-dialog-btn is-primary" disabled={busy}>
            {busy ? "Signing in…" : "Sign in"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

type Role = "editor" | "viewer";

export function ShareDialog({ notebook, close }: { notebook: Notebook; close(): void }) {
  const [info, setInfo] = useState<ShareInfo | null>(null);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("editor");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    shareInfo(notebook.id)
      .then(setInfo)
      .catch((err) => setError(describeError(err, "Couldn't load who has access.")));
  }, [notebook.id]);

  const owner = info?.role === "owner";
  const change = async (who: string, to: Role | "none") => {
    setBusy(true);
    setError("");
    try {
      setInfo(await share(notebook.id, who, to));
      return true;
    } catch (err) {
      setError(describeError(err, "That didn't work."));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (await change(email.trim(), role)) setEmail("");
  };

  const people = info
    ? [...info.editors.map((p) => ({ ...p, role: "editor" as Role })), ...info.viewers.map((p) => ({ ...p, role: "viewer" as Role }))]
    : [];
  return (
    <Modal title={`Share “${notebook.title}”`} close={close}>
      {!info && !error && <p>Loading…</p>}
      {info && (
        <>
          <ul className="a5-people">
            <li>
              <span className="a5-person">
                {info.owner.name || info.owner.email}
                <small>{info.owner.email}</small>
              </span>
              Owner
            </li>
            {people.map((p) => (
              <li key={p.id}>
                <span className="a5-person">
                  {p.name || p.email}
                  <small>{p.email}</small>
                </span>
                {owner ? (
                  <select
                    value={p.role}
                    disabled={busy}
                    aria-label={`Access for ${p.email}`}
                    onChange={(e) => void change(p.email, e.target.value as Role | "none")}
                  >
                    <option value="editor">Can edit</option>
                    <option value="viewer">Can view</option>
                    <option value="none">Remove</option>
                  </select>
                ) : p.role === "editor" ? (
                  "Can edit"
                ) : (
                  "Can view"
                )}
              </li>
            ))}
          </ul>
          {owner ? (
            <form className="a5-form" onSubmit={add}>
              <div className="a5-form-row">
                <label>
                  Add someone by their account email
                  <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.com" required />
                </label>
                <select value={role} onChange={(e) => setRole(e.target.value as Role)} aria-label="Access">
                  <option value="editor">Can edit</option>
                  <option value="viewer">Can view</option>
                </select>
              </div>
              <div className="a5-dialog-actions">
                <button type="submit" className="a5-dialog-btn" disabled={busy || !email.trim()}>
                  Share
                </button>
              </div>
            </form>
          ) : (
            <p>{info.role === "viewer" ? "You can view this notebook." : "You can edit this notebook."} Only its owner can change who has access.</p>
          )}
        </>
      )}
      {error && <p className="a5-form-error">{error}</p>}
      <div className="a5-dialog-actions">
        <button className="a5-dialog-btn is-primary" onClick={close}>
          Done
        </button>
      </div>
    </Modal>
  );
}
