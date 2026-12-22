# CLAUDE.md

Guidance for Claude Code when working in this repository.

## Project

**Figtional MCP**: an open-source (Windows/macOS/Linux) local MCP server that mimics the official Figma MCP server, backed by local `.fig` export files, plus a read-only web viewer. The point is **security**: the agent can only reach the files that were passed in explicitly.

Main use: **practising Figma MCP safely**. People will judge Figma MCP's capabilities from Figtional's behaviour, so faithfulness to Figma beats nicer custom tools. Secondary use: real local editing, with the result imported back into Figma by hand (a destructive import is accepted). Reading takes priority over editing.

Read [PLAN.md](PLAN.md) before starting any milestone, and keep it up to date (tick off milestones, record decisions, resolve open questions).

## Layout

```
packages/fig-format   # .fig zip + fig-kiwi + kiwi decode/encode, blob codecs (pure, no policy)
packages/fig-model    # document tree, instances, variables, auto layout (layout.ts), constraints and scaling (constraints.ts, rescale.ts), editing (edit.ts), components (components.ts), copying layers between files (copy-between.ts), fonts, SVG paths/import (vector-path.ts, svg-import.ts), shape outlines (outline.ts), instance-overridable fields (instance-fields.ts)
packages/fig-render   # node → SVG / PNG (resvg); render-diff tests against Figma exports
packages/mcp-server   # MCP tools (Figma-compatible names + figtional_* extras), Workspace (source scoping), use_figma + Plugin API subset (plugin-api.ts builds `figma`; node members in node-*.ts, styles, variables, queries and helpers in plugin-*.ts), asset server
packages/viewer       # read-only web viewer: src/server.ts (API) + static/ (plain JS client, no build step)
packages/cli          # `figtional` CLI: setup | mcp | serve | dump | inspect | validate
test/                 # shared test helpers: synthetic .fig builder, references/ paths
references/           # real Figma exports + screenshots + PNG/SVG exports (local only, git-ignored; free to read)
docs/                 # fig-format.md (format notes), figma-mcp-tools.md (official tool reference), compat-log.md (Figma import checks), images/ (README screenshot)
```

## Commands

```bash
npm install
npm run build           # tsc -b (all packages)
npm test                # vitest, runs against sources; reference-file tests skip if references/ is missing
npm run lint            # eslint
npm run format          # prettier (code only; Markdown is not reformatted)
node packages/cli/dist/bin.js dump "references/Playground/Playground.fig"
node packages/cli/dist/bin.js mcp --recursive references     # MCP over stdio (logs go to stderr)
npm run package         # release/figtional-<v>.zip + .mcpb (esbuild bundle + resvg binaries for every platform)
node scripts/smoke-release.mjs <unpacked folder> references/Playground/Playground.fig
```
The release bundle (`lib/figtional.mjs`) finds `../package.json` (version) and `../static/` (viewer) relative to itself, and everything except `@resvg/resvg-js` is bundled: a dependency that reads files next to its own module needs handling in `scripts/package.mjs`. Run the smoke test after adding dependencies.
Set `FIGTIONAL_BIG_TESTS=1` for tests that use the 270 MB file. For one-off format investigations, a throwaway `*.test.ts` that decodes a reference file and `console.log`s is the quickest route (`npx vitest run <file> --reporter=verbose`); delete it afterwards.

Cross-platform: the code must work on Windows, macOS and Linux. Use `node:path`/`node:fs` and no shell-specific npm scripts. Remember that file systems differ in case sensitivity. The development machine is Windows (PowerShell / Git Bash), and its paths contain non-ASCII characters (`ä`) and spaces, so always quote them.

## The .fig format (verified against references/)

**Full notes: [docs/fig-format.md](docs/fig-format.md).** Read it before touching format, model or render code, and **update it** whenever you find out something new about the format (mark each claim as verified or assumed). The summary below covers the essentials.

- A ZIP archive: `canvas.fig`, `meta.json`, `thumbnail.png`, `images/<sha1>` (no extension).
- `canvas.fig`: `"fig-kiwi"` (8 bytes) + uint32 LE version (101 and 106 seen) + chunks of `[uint32 LE length][bytes]`.
  - chunk 0 = kiwi **binary schema**, raw-deflate compressed
  - chunk 1 = **message**, zstd compressed (magic `28 b5 2f fd`); detect the compression by its magic bytes and never assume it
- The message has `type: "NODE_CHANGES"`, plus `nodeChanges[]` (a flat list of nodes) and `blobs[]` (geometry/glyph binaries referenced by index).
- Tree: `parentIndex.guid` = parent, `parentIndex.position` = fractional-index string (sort lexicographically by code unit).
- Node id = `${guid.sessionID}:${guid.localID}`. In Figma URLs it is written `1-4`.
- Root `DOCUMENT` → `CANVAS` (pages). `Internal Only Canvas` is an internal page and is hidden in user-facing lists.
- Node types seen: FRAME, TEXT, ROUNDED_RECTANGLE, ELLIPSE, LINE, VECTOR, REGULAR_POLYGON, STAR, BOOLEAN_OPERATION, SECTION, SYMBOL (component), INSTANCE, BRUSH, VARIABLE_SET, VARIABLE.
- TEXT: `textData` is the source of truth. `derivedTextData` (layout + glyph blobs) is Figma's stored layout; Figma's file browser thumbnails are drawn from it. Figtional writes its own for text it creates or changes (fig-model `text-glyphs.ts`).
- Message fields must be re-encoded **in each object's own key order** (`OrderedEncoder`): that is what makes round-trips byte-identical. Don't rebuild node objects with a different key order; add new fields at the end.
- Instance content = component subtree + `symbolOverrides` + `derivedSymbolData`. Derived entries from enclosing instances can be partial: merge them per field. Property assignments may hold their value only in `varValue` (use `assignmentValue()`); Figma reads `varValue`, so write both `value` and `varValue`, and slots are filled by `SLOT_CONTENT_ID` assignments pointing at `isSlotContent` frames on the internal page.
- Library assets the file uses (components, styles, variables) are **embedded** on the internal page and found by `key` (`assetRef.key`). Paints also store their resolved values inline. A component that is truly missing gets a placeholder, with no attempt to approximate it.

## Rules

1. **Never hardcode the kiwi schema.** Always decode and encode with the schema stored in the file being processed. Keep the original schema chunk and write it back unchanged. The only exception is a new file (`create_new_file`), which has no schema yet: it gets the schema of a Figma export, embedded in `fig-format/src/figma-schema.ts`.
2. **Preserve unknown data.** Fields and node types we don't understand must survive a round-trip untouched. The model wraps raw node changes and does not convert them into a lossy DTO.
3. **Access control is the core feature.** Sources are one file, several files, or a folder (`*.fig`, non-recursive unless `recursive`). Never add a tool, endpoint or option that lists, searches or opens anything outside the configured sources. Resolve folder contents with `realpath` and reject symlink/`..` escapes. Files are read-only unless marked writable. The viewer binds to `127.0.0.1` only. Do not add network calls. See PLAN.md §4. Source scoping is the **only** privacy feature: don't add others (image toggles, redaction, …) unless asked.
4. **Mirror Figma MCP** for Figma-named tools (names, params, output formats, and limits where practical), using `docs/figma-mcp-tools.md` as the reference. Anything else goes under the `figtional_` prefix and is **off by default** (`--extra-tools`). Errors for unsupported features must say they are *Figtional* limitations. `use_figma` saves after every successful call (no save step), as Figma applies changes live. No textual change reports: the viewer is how changes are reviewed.
5. **Writes are atomic** (temp file + rename) and keep a `.bak` copy. Never modify files in `references/`. Write test outputs to a temp dir.
6. **When Figma has an older and a newer form of the same data, copy what Figma does.** Write the newer form, keep the older fields that are already present in sync, and never strip or migrate them on our own. When unsure, run an edit-and-export experiment in Figma before writing the code (see fig-format.md §11.4 for prototypes).
7. **Validate compatibility with the references**: every format change needs a round-trip test, and rendering changes should be checked against the PNG/SVG exports and screenshots in `references/`. Changes to the encoder need a manual Figma import check, logged in `docs/compat-log.md`.
8. `references/` is harmless (a public website's design files, personal projects and Figma demo files). **You may read and decode its contents freely**, without asking. It is **never committed to git**: the useful outputs are the format knowledge in `docs/fig-format.md` and test results. Never modify the originals. Tests that use reference files must skip cleanly when they are missing (for example in CI or a fresh clone).
9. `Futurice.com UI.fig` is about 270 MB / 17k nodes. Avoid O(n²) tree operations, and don't load all images eagerly.
10. **The repository is public; users' design files are not.** Files outside `references/` that a user works on (any `.fig` the MCP server is pointed at) are private. Never name them or describe their content anywhere in the repository: docs, CHANGELOG, PLAN, compat log, code comments, test names and data, commit messages or pull request descriptions. That includes their file names, page/layer/component names, style, variable and token names, brands, products, colours and what the designs show. Describe a problem in Figma and Figtional terms only: what Figtional did wrong and why (the format detail or API behaviour behind it), not the case where it was found. Write "a layer inside an instance was drawn with the component's colour instead of the override's style", not a description of the user's case (such as which buttons on which page turned which colour). Credit evidence generically ("verified: a private 2026 export, 234 overrides"). Before committing, check the diff and the commit message for such details.

## Branches, versions and changelog

- Work on `development` (or a `feature/…` / `fix/…` branch off it). **Never commit to `main` directly**: `main` only receives release merges from `development`.
- Add every user-visible change to `[Unreleased]` in CHANGELOG.md (Added / Changed / Fixed / Removed) in the same commit.
- **Don't bump versions** while working: `npm run release` raises the patch version when a release is prepared. Raise minor or major only when the user explicitly says so. A release is **one** `development` → `main` pull request that already contains the `Release X.Y.Z` commit (the Release workflow checks this); never open a separate pull request just for the version or tag. If one was merged without it, use the recovery in CONTRIBUTING.md (fast-forward `main` to the release commit and tag it). The full procedure is in CONTRIBUTING.md "Versions and releases".
- In docs, refer to versions ("verified in 0.1.0"), not dates. Log Figma import checks in `docs/compat-log.md` with the Figtional version (plus commit for unreleased builds).

## Conventions

- TypeScript strict, ESM, Node ≥ 22.15 (zstd in `node:zlib`). Tests in vitest next to the source (`*.test.ts`).
- Use `Playground.fig` (33 nodes) for fast unit tests, and `Responsive example.fig` (534 nodes, modern prototype flow, exports of every frame) and `Prototyping in Figma.fig` (921 nodes, legacy-format prototype with overlays, scroll and device, 14 frame exports) for prototype and first render-diff tests. Use the larger files only for integration and perf tests.
- Editing goes through `EditSession` (`fig-model/src/edit.ts`): never push to `message.nodeChanges` or change `parentIndex` by hand. Call `commit()` to measure text and re-run auto layout. In the Plugin API layer, mirror Figma's error strings (docs/figma-mcp-tools.md §5.4) and throw `FigtionalUnsupported` for anything not implemented.
- Fonts: use only installed system fonts, with no bundled fonts. Fall back to a basic sans/serif/mono font when one is missing. Never rewrite a node's `fontName` to the fallback.
- MIT licence. npm publishing (`figtional`) is planned but not soon. Users install from the release downloads (zip + `figtional setup`, or the `.mcpb` Claude Desktop extension) or a clone; MCP clients run `node <folder>/lib/figtional.mjs mcp …` (download) or `node <repo>/packages/cli/dist/bin.js mcp …` (clone).
- Ports: the asset server for `get_design_context` uses 3845 (like Figma's desktop server, falling back to a free port); the viewer defaults to 3846.
- When behaviour or setup changes, update README.md (quick start, client configs, limitations) and PLAN.md's status table in the same commit. The README screenshot (`docs/images/viewer.png`) is the viewer showing `references/Responsive example` at 1440×860.
- Rendering changes: run `npx vitest run packages/fig-render` (with `FIGTIONAL_RENDER_OUT=<dir>` to get renders + diff images, and `FIGTIONAL_BIG_TESTS=1` for Futurice). Don't loosen thresholds to make a regression pass.
- Keep `fig-format` free of MCP and viewer concerns. Keep `fig-render` free of I/O so the server and viewer can share it.
