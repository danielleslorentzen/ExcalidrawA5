# A5 Excalidraw

Excalidraw locked to A5 pages, built to work alongside an A5 discbound paper
notebook: scan paper pages in, draw on them, and print digital pages back out at
exactly A5.

It embeds the official [`@excalidraw/excalidraw`](https://www.npmjs.com/package/@excalidraw/excalidraw)
component, so the drawing tools, pen and touch support and keyboard shortcuts are
stock Excalidraw. Upgrading is a version bump.

## What's different from excalidraw.com

- **Every page is an A5 sheet.** The page is 148 × 210 mm (portrait or landscape) and you
  can't pan it out of view. Anything drawn past the edge is cropped on export.
- **Notebooks.** Keep several notebooks, each with its own colour and its own settings
  for new pages (orientation, disc side, paper). Switch, create, rename or delete them
  from the notebook name at the top of the Notebook sidebar. Pages and whole sections can
  move to another notebook from their ⋯ menus.
- **Notebook organisation.** Sections work like tab dividers, each with its own colour.
  Pages show as thumbnails and you can search, rename, duplicate or move them between
  sections. Drag thumbnails to reorder pages or drop them into another section, and drag
  a section's grip (⠿) to reorder sections. On touch screens, press and hold before
  dragging. Use ‹ › or Alt+PageUp / Alt+PageDown to flip pages.
- **Paper-sized pens and text.**
  - The three stroke widths are finer than Excalidraw's defaults, scaled for an A5
    page: roughly a fine liner, a 0.5 mm gel pen, and a marker. The values are in
    `src/strokeWidths.json` and are applied to the Excalidraw package at install time
    by `scripts/patch-excalidraw.mjs`.
  - On ruled, dot and grid pages, text you write or move snaps to the ruling. Line
    spacing becomes exactly one ruling step (two for large text), and baselines sit on
    the lines or dot rows. Text that's already on a page isn't moved until you edit
    it. Turn it off with **Menu → Snap text to ruling**.
  - Text you type wraps at the right margin instead of running off the page. To set
    a different wrap width, drag the left or right edge of a selected text box (on
    touch screens, drag the handles on its sides).
- **Paper guides.** You can show dot, lined or grid ruling, plus a shaded strip on the
  side where the discs go. The disc strip is never printed. The ruling is printed only
  when **Menu → Print paper ruling** is on, for example when printing onto blank paper.
- **Scan in.** Import photos, scanner images or multi-page PDFs. Each image becomes a
  locked background on its own page. Scans that are already A5-shaped are stretched to
  fit the page edges exactly, so a re-print lines up with the original. On a phone the
  picker can open the camera.
- **Print out.** Export an A5 PDF at 300 DPI, either one page or a whole section, or a
  300 DPI PNG. On phones and tablets the file goes to the share sheet. When printing,
  choose **Actual size / 100%**.
- **More room for the page.**
  - **Focus mode** (⛶ next to the page counter, or Alt+F) hides every toolbar and menu.
    A small toolbar stays with select, pen, eraser, undo/redo, page flipping, fit, and
    exit. It sits along the bottom when the screen is upright and down the right edge
    when it's sideways. On phones and tablets, focus mode also goes full screen.
  - **Full screen:** the installed app opens full screen, hiding Android's status and
    navigation bars (swipe in from an edge to reveal them). In a browser tab, use
    **Menu → Full screen**. iPhones don't support this.
  - **Fit page to width** (in the menu or the focus toolbar) fills the screen width
    and you scroll down the page, which is handy in landscape.
  - On phones, the page navigator sits inside Excalidraw's bottom bar instead of
    adding its own row.
- **Offline PWA.** Fonts are self-hosted and everything is cached by a service worker,
  so you can install it to your home screen or desktop and it works without a network.

## Storage and backups

Notebooks are stored in the browser's IndexedDB, and the app asks the browser for persistent
storage. Each browser and device keeps its own separate copy. Use **Menu → Back up this
notebook** (or **Back up all notebooks**) now and then. **Restore from backup** brings a
backup back, and can move notebooks to another device. Notebooks, sections and pages that
are already there are replaced by the backup copy; everything else is kept. Each image is
stored once, however many pages use it.

Backups from before notebooks existed still restore: you choose whether their pages go
into the open notebook or a new one. The first start after the upgrade moves the old
single notebook into "My notebook" and keeps a safety copy of the old data for 30 days.

Once the app is installed you can also restore without opening the menu. On Android,
share a backup `.json` file (from Files, Drive, email…) and pick **A5 Notes** in the share
sheet. On desktop Chrome or Edge, right-click the file and choose **Open with → A5 Notes**.

On iPhone/iPad, install the app to the home screen (Share → Add to Home Screen).
Safari can clear storage for sites that aren't installed.

## Sync and sharing (optional)

With a notebook server (see [`server/`](server/README.md)), notebooks can sync between
devices and be shared with other people. Without signing in, nothing changes: everything
stays on the device.

- **Menu → Sign in to sync…** asks for the server address (not needed when the app is
  served by the server itself), your email and password. Accounts are made on the server.
- A notebook syncs once you choose **Upload to account** in its ⋯ menu. Notebooks
  marked "On this device" never leave it. Synced and shared notebooks from other
  devices appear on their own after signing in.
- The device keeps working offline. Changes are kept and sync when the server is back;
  the badge next to the notebook name says where things stand.
- **Share…** (owner only) adds people by their account email, who can edit or only
  view. Viewers get the pages read-only.
- If a page was changed on two devices before they synced, the app asks which to keep:
  this device's, the other device's, or both (this device's becomes a new page after it).
- **Sign out** asks whether to keep this device's copies of synced notebooks.

## Development

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # production build in dist/
npm test           # unit tests (Vitest)
npm run preview    # serve the build at http://localhost:4173/ExcalidrawA5/
```

### Notebook server (for sync and sharing)

The PocketBase backend lives in [`server/`](server/README.md), ready to copy to a
home server. To run it locally:

```bash
npm run server        # PocketBase on http://127.0.0.1:8090 (admin UI at /_/)
npm run seed-users    # once: a superuser and two test users (server/.env.local)
npm run test:server   # checks its access rules and hooks
npm run build:server  # builds the app into server/pb_public, served at the server's root
npm run deploy:server # builds and deploys it to the home server (deploy key; see server/README.md)
```

## Deploying to GitHub Pages

1. Push this repo to GitHub.
2. In the repo, open **Settings → Pages** and set **Source** to **GitHub Actions**.
3. Push to `main`. `.github/workflows/deploy.yml` builds and publishes to
   `https://<username>.github.io/<repo-name>/`.

The build's base path comes from the repository name. To serve from a custom domain
root later, set `BASE_PATH: /` in the workflow and add a `public/CNAME` file.

## Code map

| File | What it does |
| --- | --- |
| `src/App.tsx` | Hosts Excalidraw; handles page switching, autosave, menus, import/export, backups |
| `src/PageBackdrop.tsx` | Draws the A5 sheet, ruling and disc margin behind the transparent canvas, and keeps the page in view |
| `src/PagesPanel.tsx` | The Notebook sidebar (sections, thumbnails, search, page settings) |
| `src/exporting.ts` | Renders exactly the page area, then PDF / PNG / thumbnails |
| `src/scans.ts` | Turns images and PDFs into page-sized background images |
| `src/types.ts` | Data model: notebooks, sections, pages, backups (v1 and v2) |
| `src/catalog.ts` | Pure helpers for the notebook/section/page records, and the change diff that drives saving |
| `src/positions.ts` | Ordering keys (fractional indexes), so a move changes only the moved record |
| `src/storage.ts` | IndexedDB persistence, one key per record; images in a shared file store |
| `src/migrate.ts` | Opens storage and moves data from before notebooks to the v2 layout |
| `src/backup.ts` | Builds and reads backup files (v1 and v2) |
| `src/Dialog.tsx` | Small choice dialog |
| `src/sync/` | Sync account (`account.ts`), the sync engine (`engine.ts`), merging server data (`merge.ts`), and the sign-in and share dialogs |
| `src/incoming.ts`, `public/share-target.js` | Backups shared to the app (Android share sheet) or opened with it (desktop) |
| `server/` | PocketBase schema, hooks and Docker files for the sync server ([details](server/README.md)) |
| `src/page.ts` | A5 geometry (scene units are 96 DPI CSS px; exports are 300 DPI) |
