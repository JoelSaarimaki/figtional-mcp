# Changelog

All notable changes to Figtional MCP. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/): every release raises the patch version; minor and major versions are raised only when decided explicitly. See [CONTRIBUTING.md](CONTRIBUTING.md#versions-and-releases).

New entries go under **[Unreleased]** on the `development` branch, in the groups Added, Changed, Fixed and Removed. `npm run release` turns them into the next version's section.

## [Unreleased]

### Fixed

- A filled vector whose network has no fill regions was drawn without its fill once its stored outline was dropped (for example after the vector was resized). Figma fills such a network along the paths that close on themselves; screenshots and the viewer now do the same, following the paths in any stored segment order and direction. Open paths stay unfilled, and an empty stored fill outline is kept as empty.
- Layers inside an auto-layout instance that an enclosing instance gives another size (for example a link whose text an enclosing component makes longer) could be drawn where the component has them: Figma stores only their sizes there and lays out their positions when it draws, so a layer after a hidden one (such as a hidden icon) still sat after it and overlapped the next layer. Such content is now placed by auto layout, as in Figma.
- `detachInstance()` refitted the boolean operations and groups it copied out of the instance, so a boolean operation (for example a gauge arc cut from two circles) lost its stored outline and took the size of all its operands, and was drawn wrong or not at all. The copied content now keeps its stored sizes and outlines.
- `vectorNetwork` gave a vector's network as the file stores it, at the size the vector was drawn at, so the vertices of a vector resized since then did not match the drawing (`vectorPaths` was right). It now gives the network at the node's size, as Figma does. `setVectorNetworkAsync` now fits the node to the new network's bounds and keeps the drawing in place when a vertex lies above or left of the node's corner.
- A group in a resized frame or instance kept its own size when its children use constraints such as SCALE, so its content did not follow the resize (for example a shape drawn in a narrow component and stretched by an instance). As in Figma, a group has no constraints of its own: its children follow theirs, relative to the frame around the group, and the group fits around them.
- Setting `strokes`, `strokeWeight`, `strokeAlign`, `strokeJoin` or a few other stroke and corner properties on a layer inside an instance failed with "The node with id … does not exist". They are now stored as overrides, like fills.
- Switching a nested instance to another variant kept the outer instance's stored layout for the old variant's layers. Figma could then alternate between that stored layout and the one it computes. The stored layout of the swapped content is now dropped, so Figma lays it out again.
- Setting the text of a layer bound to a text component property stored the instance's new property value without the field newer Figma files read it from. Figma showed the value at first, but fell back to the component's default text once the instance was copied and pasted. The value is now stored in both fields.

## [0.4.4]

### Fixed

- A hugging text in auto layout lost its min width (or other min/max size) when its text was changed and measured again: it shrank to its text, so a sibling set to fill grew and the content inside that moved. Measured text now keeps its min and max sizes, as in Figma.
- A frame stroked on some sides only (weights per side, where Figma stores no weight for a side without a stroke) was read as stroked on every side: `strokeTopWeight` and the other side weights returned the frame's stroke weight, and once the frame was resized (its stored outline dropped) screenshots drew a stroke on every side instead of only the stroked ones. A side without a stored weight is now 0.
- An auto-layout instance resized by its parent's auto layout (for example set to fill a frame that was made wider) kept the old layout inside it: a child set to fill the instance kept its old width. The instance's content is now laid out again for its new size.
- Library components (copies kept on a file's internal page) could be changed by `use_figma`, though they are read-only in Figma, which takes their content from the library. A call that changes one now fails, as in Figma, and saves nothing; making and changing instances of them still works. Components and component sets now have `remote`.
- Renaming a variant, or adding a copy of a variant to its component set, changed only its name: the variant kept the stored property values of the one it was copied from, so Figma could show it under the wrong values and the set did not list the new values. Each variant's stored values and the set's value lists now follow the variant names, and a property named only in a variant name becomes a variant property of the set.
- A straight line drawn with `vectorPaths` or `setVectorNetworkAsync` was stored 0.01 px across instead of 0, which made Figma measure distances to it in fractions. It is now 0 across, as Figma stores lines.
- An instance resized by its parent's constraints or by auto layout (for example a fixed-size background with SCALE constraints in a frame made taller) kept its old size in Figma: its own size override, which Figma lays it out with, now follows the new size.

## [0.4.3]

### Added

- Extra tool `figtional_copy_nodes`: copies layers from one file into another (Figma's copy and paste between files, which Figma MCP has no tool for). The copies go into a chosen page, frame, section, group or component, at an optional x/y and position among its children. Components (with their component sets), styles, variables (with their collections), images and slot content come along; library assets the target already has in the same version are reused. Main components local to the source file are placed on the target page. Off by default, like the other extra tools. The copies get node ids in a session above every id either file uses, as copied variable modes and other ids share the numbering with nodes.

### Changed

- Viewer: the file switcher lists files by their path in the folder (for example `Backups/Plan (old).fig`) instead of the name stored in them, which copies of a file share. The stored name is shown beside it. The page selector, **Prototype** and **Present** moved to a second row under the top bar, which had run out of room.

### Fixed

- Viewer: zooming with a touchpad or with Ctrl + mouse wheel jumped in large steps (about 2.7× per wheel step; many touchpads send wheel-sized steps). Each step is now capped and the zoom glides to its target, keeping the point under the cursor in place. Pinch on a precision touchpad still follows the fingers.
- `use_figma`: auto-height text inside an instance that layout made wider or narrower (for example a fill-width value whose neighbours were hidden) kept the height measured at its old width, so short text could wrap onto two lines. Its height is measured again at the new width, as for text outside instances.
- `use_figma`: text inside instances changed in a call got its stored glyph layout for the size it had before that call's layout, so centred or right-aligned text was drawn shifted (seen after `detachInstance` and in file thumbnails).
- A layer inside an instance resized with `resize()` kept its component's outline, so its content was clipped to the old size when drawn (for example an icon made larger). The old outline is dropped unless Figma stored one for the new size.

## [0.4.2]

### Changed

- Viewer: the canvas names components, component sets and instances in lilac, as the outline does, so design assets stand out from plain frames.
- Viewer: frames, components and instances inside a section are named on the canvas, as in Figma. Layers inside a frame still aren't.

### Fixed

- Viewer: the items of the file, page and flow dropdowns were dark on the dark list, and readable only when highlighted. They are now white on the bar's dark grey.

## [0.4.1]

### Added

- `create_new_file`, as in Figma MCP: creates an empty design file in a writable folder of the session and returns its file key, ready for `use_figma` and the other tools. Get `planKey` from `whoami`; with several writable folders, `projectId` names the folder. FigJam and Slides files aren't supported. New files, and pages made with `figma.createPage()`, have Figma's current default canvas colour, #1E1E1E.
- Text created or changed by `use_figma` is stored with its laid-out glyphs, as Figma stores text. Figma lays text out again in the editor, but draws file browser thumbnails from the stored glyphs, so this text was missing from thumbnails after an import.
- Files saved by `use_figma` get a new thumbnail when the first page changed, drawn as Figma draws export thumbnails, so an imported file no longer shows its old preview until Figma updates it.

### Fixed

- `use_figma`: an instance's change to hug or fixed sizing (`layoutSizingHorizontal`/`Vertical`, `primaryAxisSizingMode`, `counterAxisSizingMode`, and the fixed height `resize()` gives) is recorded as an override, as Figma records it. Only the instance's own value changed, and Figma went back to the component's sizing when it laid the instance out again, for example shrinking a fixed-width instance to hug its content once it was selected. Sizing written by versions before 0.4.0 isn't repaired when a file is opened; setting it again with this version records it.
- Screenshots, the viewer and thumbnails no longer crash the server on some frames whose content reaches far outside them. The PNG renderer aborted the whole process there; Figtional now draws such content so that it doesn't.
- Groups that Figma stored without a valid size got no bounds, so pages containing them couldn't be rendered. Their size is now taken from their children, as in Figma.
- `use_figma`: after a text change inside a nested instance (an instance inside an instance), the hugging layers around it kept their old size. Every layer inside an edited instance is now laid out again.
- `use_figma`: setting `layoutSizingHorizontal`/`layoutSizingVertical` on a layer inside an instance failed with "The node with id … does not exist". Fill, hug and fixed sizing are stored as overrides, as Figma does.

## [0.4.0]

### Added

- `use_figma`: the rest of Figma's text API.
  - **Ranges:** `getRange*`/`setRange*` for line height, letter spacing, text case, decoration (style, offset, thickness, colour, skip ink), hyperlinks, fills, text and fill styles (`setRange*StyleIdAsync`), list options, indentation, and paragraph and list spacing.
  - **Reading:** `getRangeAllFontNames`, `getRangeFontWeight` and `getRangeOpenTypeFeatures`.
  - **Text properties:** `fontWeight`, `hyperlink`, `textDecorationStyle`/`Offset`/`Thickness`/`Color`/`SkipInk`, `paragraphSpacing`, `paragraphIndent`, `listSpacing`, `leadingTrim`, `textWrapStyle`, `hangingPunctuation`, `hangingList` and `openTypeFeatures`.
  - **Mixed values:** whole-text getters return `figma.mixed` when ranges differ, as in Figma.
- Text with mixed styles is measured and drawn per range: a line takes the height and baseline of its largest characters. Paragraph spacing and indent, list spacing, numbered and bulleted list items, cap-height leading trim, balanced wrapping, justified alignment and decoration styles affect size and screenshots.

### Changed

- `use_figma`: `getStyledTextSegments` splits text where one of the requested fields changes, as in Figma, instead of at every style change. It accepts every Figma field and an optional `start`/`end`.
- `use_figma`: `insertCharacters` (with `useStyle`) and `deleteCharacters` keep the styles of the other characters and the paragraphs' list settings. Setting `characters` gives the new text the old first character's style, and whole-text setters such as `fontSize` replace the values set on ranges.

### Fixed

- `use_figma`: text layers inside instances accept every text change Figma allows: alignment, case, decoration, truncation, `maxLines`, lists, hyperlinks and `setRange*` (stored as overrides or as the text's component property). Before, alignment and styled ranges inside instances were refused.
- Text whose alignment, case, decoration, paragraph settings or character styles changed (on the layer or through an instance override) is drawn with the new values, not with the glyph positions Figma stored for the old ones.
- `use_figma`: `'toString' in node` (and other members every object has) threw instead of answering.
- New text is written with the text layout version current Figma uses. Without it, Figma laid out imported text as an older version and ignored cap-height leading trim until the text was edited.

## [0.3.4]

### Changed

- Viewer: the top bar's "View only" label is replaced by a **Show UI** checkbox. Unchecked, it hides the layer and inspect panels so the canvas fills the window (also in links: `&ui=0`).
- Viewer: when the open file changes on disk, the canvas keeps its zoom and position instead of zooming to fit again. A **Fit all** button next to the zoom controls zooms to everything on the page.

### Fixed

- `use_figma`: `clone()` of an instance whose slot is filled gives the copy its own copy of the slot content, as Figma does. Before, the copies shared the original's content, so editing it in one changed them all.
- `use_figma`: an instance's own resize (and other root overrides) of a component copied from a library is keyed by the component's library id, as Figma stores it. It was keyed by the component's id in the file, which Figma doesn't match.
- A nested instance that an enclosing instance gives another size lays out its content again, instead of keeping the layout stored for its old size.
- Text changed from an enclosing instance is drawn with the new text, not with the layout a nested instance stored for its old text.

## [0.3.3]

### Fixed

- `use_figma`: wrapping text could get a height of one word per line. Text set and then switched to `textAutoResize = 'HEIGHT'` before anything read its size was measured at its old, empty width, and `resize()` on auto-height text didn't measure it again. Both now size the text as Figma does.
- `use_figma`: `x`, `y`, `relativeTransform` and `rotation` of layers inside groups and boolean operations were relative to the group, not to the group's frame as in Figma. Scripts that moved such layers put them in the wrong place, and moving a layer into a group shifted it.
- Swapping a nested instance (instance-swap property or variant) gave it the new component's size even when the layer had been resized, so icons drawn at 1000×1000 and used at 24×24 grew to full size and disappeared from view. A resized layer now keeps its size, as in Figma; `swapComponent` and variant switches on resized instances do the same.
- `use_figma`: `setProperties` with the variant an instance already has threw away the instance's stored layout as if it had switched variant.
- Layers inside instances whose override sets only a fill, stroke or effect style (no values, as Figma often stores it) were drawn with the component's own colour instead of the style's.
- `use_figma`: `'prop' in node` was true for every Plugin API member, so guards such as `'children' in node` passed and the property then threw. It is now false for members the node's type doesn't have, as in Figma.
- `use_figma`: `setFillStyleIdAsync` and the other style setters failed on layers inside instances ("node … does not exist"). The style reference is now stored as an override, as in Figma's files.

## [0.3.2]

### Added

- `use_figma`: `resize()` moves and resizes children by their constraints (`MIN`, `MAX`, `CENTER`, `STRETCH`, `SCALE`; group and boolean children scale), down the tree, as Figma does. `resizeWithoutConstraints()` leaves them in place. An instance's content follows its constraints too, and constraints act on the bounding box of rotated layers.
- `use_figma`: `rescale()`, Figma's scale tool: sizes and positions, text sizes, line heights and letter spacing, stroke weights, corner radii, effects, auto-layout spacing and padding, dashes and min/max sizes all scale, also inside instances.
- `use_figma`: layers inside instances can be resized (`resize`, `rescale`): the new size is stored as a size override, as in Figma's files, and the layer's content follows its constraints. Stroke weights, corner radii, effects, sizing modes, spacing and padding can also be overridden inside instances now.
- `use_figma`: `strokeJoin` (`MITER`, `BEVEL`, `ROUND`).
- Screenshots, the viewer and exports draw `cornerRadius` on vector paths (rounded corners between straight segments).

### Fixed

- Figma couldn't open files ("Something went wrong") where `use_figma` had bound paints to library colour variables: the references lacked the variable's version, which Figma requires. Number fields bound to library variables (`setBoundVariable`) referred to them by internal id instead of by key and version; they now use Figma's form too.
- Overrides on layers two or more instances deep were stored at a path relative to the nearest instance instead of the outermost one, so they didn't show up after saving.
- An auto-layout instance that its parent resized afterwards (for example an absolutely positioned instance whose auto-layout parent grew) lost its laid-out content and was drawn from the component again.
- Vectors that only have stored outlines (no vector network), such as icons inside instances, are stretched with their layer when it is resized, instead of keeping their old size.

## [0.3.1]

### Fixed

- Component slots: an instance whose slot is filled with other content now shows that content, in screenshots, the viewer and the Plugin API, instead of the component's default content.
- Component property values that newer Figma files store only in `varValue` (for example a boolean that hides a layer) were ignored, so the layer kept the component's default. They are now applied, and `componentProperties` reports them.
- Icons inside nested instances (for example an icon component drawn at 1000×1000 and used at 12×12 inside another component) were drawn at full size and clipped away: derived layout data from the outer instance replaced the nested instance's own instead of being merged with it.

## [0.3.0]

### Added

- `use_figma`: `figma.group()` and `figma.ungroup()`. Layers keep their place on the canvas, and groups stay fitted to their children when those move or resize, as in Figma.
- `use_figma`: boolean operations (`figma.union`, `subtract`, `intersect`, `exclude`) and `figma.flatten`, plus `booleanOperation` on boolean nodes. Screenshots and the viewer draw the results; Figma recomputes their exact outlines on import.
- `use_figma`: `node.exportAsync()` as PNG (with `SCALE`, `WIDTH` or `HEIGHT` constraints), `SVG` or `SVG_STRING`, and `node.getCSSAsync()` with the same CSS rules as `get_design_context`. JPG and PDF export are refused as Figtional limitations.
- `use_figma`: `strokeCap`, `cornerSmoothing`, `layoutGrids` on frames and grid styles, `textTruncation` and `maxLines` (measured and drawn with an ellipsis), plugin data (`setPluginData`, `setSharedPluginData` and their getters and key lists), instance `overrides` and `resetOverrides()`, and setting `mainComponent`.
- `use_figma`: `figma.createPolygon()` and `figma.createStar()` with `pointCount` and `innerRadius`, and `arcData` on ellipses (arcs, pie slices, rings), drawn by the viewer and screenshots.

### Changed

- `use_figma`: `appendChild` and `insertChild` keep the child's `x`/`y` relative to its new parent, as Figma does (its own skills: "Reparenting preserves relative x/y values"). Figtional used to keep the canvas position instead.

### Fixed

- Rendering a frame that clips its content, when all of that content lay outside the frame, crashed the process (a panic in the PNG renderer), taking down the MCP server or viewer. Such content is now left out before rendering.
- `figma.group`, boolean operations and `flatten` now apply pending auto layout before reading positions.

## [0.2.1]

### Changed

- `use_figma` keeps the decoded document between calls while the file is unchanged on disk, so calls after the first are faster on large files (270 MB Futurice.com UI: about 2.0 s → 1.5 s per edit; read-only calls nearly instant). A failed call still leaves nothing behind.
- Docs brought up to date with 0.2.0: README's editing features and limitations, the tool reference's implementation state, PLAN's status (M9 done: releases, multi-OS tests, Futurice.com UI loads in about 1.2 s).

### Fixed

- `use_figma`: setting only one of `minWidth`/`minHeight` (or `maxWidth`/`maxHeight`) made the save fail ("missing required field Vector.y"). Unset dimensions are now stored as Figma does (0 for a minimum, Infinity for a maximum).
- `use_figma`: `LAYER_BLUR` effects made the save fail; the file format calls them `FOREGROUND_BLUR`. Screenshots, the viewer and `get_design_context` now also show layer blurs from Figma's own files, which they ignored before.
- `use_figma`: setting `characters` renamed a text layer even after its `name` was set explicitly. Setting `name` now turns `autoRename` off, as in Figma, and `autoRename` can be read and set.
- `use_figma`: components and component sets had no `key`, so `importComponentByKeyAsync` couldn't find local components and instance-swap `preferredValues` lost their keys.
- `use_figma`: an object returned twice in a result (e.g. `{ x: o, y: o }`) was shown as `[Circular]`; only real cycles are now.
- `use_figma`: binding a single corner radius (`topLeftRadius` etc.) to a variable left the corner at 0, and other bound numbers took the default mode's value. Bound values are now applied in the mode in effect at the layer.
- `use_figma`: STRING and BOOLEAN variables (e.g. bound text and visibility) didn't follow explicit mode changes; only colours did. All bound values now follow the mode.
- Instances didn't follow root changes of their main component (fills, padding, corner radius…), and `swapComponent` or an instance-swap property kept the old component's root fills. Instances now take their component's root values except where they override them, recorded the way Figma stores instance overrides.
- Fonts installed as one variable font file (e.g. Inter 4) were used at their default weight only, so Semi Bold or Bold text was measured and drawn as Regular. Their named weights are now used.
- Screenshots and the viewer now draw new and edited text with its styled ranges (fills, fonts, sizes, underline and strikethrough) and its text case (e.g. `UPPER`, also when measuring), and draw dashed strokes; `get_design_context` outputs dashed borders.

## [0.2.0]

### Added

- `use_figma`: `figma.createNodeFromSvg()` for icons and simple drawings (paths and basic shapes with solid fills and strokes; SVG features Figtional can't reproduce faithfully, such as text, images and gradients, are refused with a Figtional limitation), and `figma.createVector()` with `vectorPaths`, `vectorNetwork` and `setVectorNetworkAsync`. The viewer and screenshots draw these vectors.
- `use_figma`: new images with `figma.createImage(bytes)` and `figma.createImageAsync()` for `data:` URLs (Figtional makes no network requests), `getImageByHash`, `image.getSizeAsync()` / `getBytesAsync()`, and `figma.base64Encode` / `base64Decode`. New images are saved into the `.fig` file and shown in screenshots and the viewer.
- `use_figma`: paint, text, effect and grid styles: `figma.createPaintStyle()` and friends, `getLocal*StylesAsync`, `getStyleByIdAsync`, `importStyleByKeyAsync` for styles embedded in the file, and applying them with `setFillStyleIdAsync`, `setStrokeStyleIdAsync`, `setEffectStyleIdAsync`, `setGridStyleIdAsync` and `setTextStyleIdAsync`. Layers using a style follow changes to it; setting a value directly detaches the style, as in Figma.
- `use_figma`: explicit variable modes (`setExplicitVariableModeForCollection`, `clearExplicitVariableModeForCollection`, `explicitVariableModes`, `resolvedVariableModes`) on frames, components, component sets, instances and sections, e.g. for light and dark themes. The colours stored with bound layers are updated to the new mode.

### Changed

- Rendering (viewer and screenshots) draws colours bound to variables in the mode in effect at each layer, as Figma does, instead of the colour stored with the layer. Frames with an explicit mode (e.g. Dark) now look right, and Futurice's landing page matches Figma's export more closely.

## [0.1.4]

### Added

- When a font isn't installed and its replacement affects a result, the tool says so in a separate "Figtional limitation" note: `use_figma` when it measured text with a replacement font (sizes and auto layout may differ in Figma), and `get_screenshot` / `node.screenshot()` when edited text is drawn with one. Results are otherwise unchanged.

### Fixed

- `use_figma`: property values set on instances of a variant (`setProperties`, also after switching variant) were stored against the component set's property instead of the variant's, so Figma showed the default text and visibility after import. They are now stored the way Figma stores them.
- `use_figma`: text copied with `clone()` in the same call it was created or edited in kept its unmeasured size (0×0 for new text), so auto layout around the copy, and a component set fitted to it, came out too small; in Figma the copy then overflowed the set. Copies are now measured like the original.

## [0.1.3]

### Changed

- `figtional setup` ends with a ready-to-run viewer command with full paths (on Windows in PowerShell and Command Prompt forms), instead of `figtional serve`, which only works where `figtional` is installed as a command.
- README and the download's README.txt: start the viewer from a terminal opened in the Figtional folder, with the designs folder as the argument. On Windows the launcher is written `.\figtional.cmd`, which PowerShell needs.

## [0.1.2]

### Fixed

- Windows: edits (`use_figma`) failed with `EPERM` while the viewer had the same file open, because the viewer kept the file open between reads. Files are now opened only for each read, a reader notices when the file was replaced, and saving retries briefly if another program is reading the file at that moment.

### Changed

- README: the install instructions point to the web viewer, and step 5 explains that the viewer and the MCP server (or Claude Desktop extension) run side by side and that the viewer reloads changed files within about 2 seconds.

## [0.1.1]

### Added

- `figtional setup`: guided setup that asks which folders the AI may read and adds Figtional to Claude Code (`claude mcp add`), Claude Desktop, Cursor and VS Code (merging their JSON config, with a `.bak` backup). `--yes`, `--client`, `--print` for scripted use.
- `figtional serve --open` opens the viewer in the browser.
- `FIGTIONAL_WRITABLE` and `FIGTIONAL_RECURSIVE` environment variables for `figtional mcp`.
- A clear error when Node.js is older than 22.15, instead of a module-loading error.
- **Downloads for each release:** `figtional-<version>.zip` (one folder for Windows, macOS and Linux, with double-click setup scripts; needs only Node.js) and `figtional-<version>.mcpb` (Claude Desktop extension with a folder picker). Built by `npm run package`, smoke-tested on all three systems and published by a GitHub Actions release workflow when a version tag is pushed.

### Changed

- README: the Quick start offers the download, the Claude Desktop extension and `figtional setup` before manual configuration; Git is only needed to install from source.
- README: Limitations now lists what a `.fig` export leaves out (comments, history, sharing, live library links, Code Connect, fonts) and what it keeps.

### Fixed

- `get_design_context`: corner radius came out as broken Tailwind (`border-r-[20px] border-undefined border-[]`) instead of `rounded-[20px]`, on every rounded frame, rectangle and ellipse. HTML/CSS output was not affected.
- macOS and Linux: `figtional serve` without sources (and `figtional setup`) refused every folder below `/var` and `/opt`, including macOS's temporary folders. Now only `/var`, `/tmp`, `/opt` and similar folders themselves are refused; system trees like `/usr` and `/System` still are.

## [0.1.0]

First release.

### Added

- **File format:** reading and writing Figma `.fig` exports, re-encoding byte for byte with the schema embedded in each file (`fig-kiwi` versions 101 and 106 seen). Files written by Figtional import cleanly into Figma.
- **Document model:** pages, layers, groups, components and instances (overrides, nested instances, library copies, component properties), styles, variables and modes, and prototype flows in both of Figma's formats.
- **Auto layout engine:** reproduces Figma's stored layouts for 98–100% of auto-layout children in the reference files.
- **Rendering:** SVG and PNG from Figma's stored geometry and glyph outlines, within 2% of Figma's own exports for most frames.
- **MCP server** with Figma MCP's tools: `whoami`, `get_metadata`, `get_design_context` (React + Tailwind or HTML/CSS, with a local asset server), `get_screenshot`, `get_variable_defs`, `search_design_system`, `get_libraries`, `get_code_connect_map`, `create_design_system_rules` and `use_figma`. Optional Figtional-only tools behind `--extra-tools`.
- **Access control:** one file, a list of files or a folder; read-only unless `--writable`; edits can go to `--out` copies.
- **`use_figma`:** a Plugin API subset covering frames, auto layout, shapes, text with font loading rules, fills, strokes, effects, pages, variables, components with properties and variants, instances, `detachInstance`, `query()`, `set()` and `screenshot()`. Calls are all-or-nothing and saved immediately; text is measured with installed fonts.
- **Web viewer** (`figtional serve`): page selector, layer tree, pan/zoom canvas, inspect panel, file info, prototype arrows and a basic Present mode. It reloads on file changes and only listens on `127.0.0.1`.
- **CLI:** `mcp`, `serve`, `dump`, `inspect`, `validate` and per-command help.

[Unreleased]: https://github.com/JoelSaarimaki/figtional-mcp/compare/v0.4.4...development
[0.4.4]: https://github.com/JoelSaarimaki/figtional-mcp/compare/v0.4.3...v0.4.4
[0.4.3]: https://github.com/JoelSaarimaki/figtional-mcp/compare/v0.4.2...v0.4.3
[0.4.2]: https://github.com/JoelSaarimaki/figtional-mcp/compare/v0.4.1...v0.4.2
[0.4.1]: https://github.com/JoelSaarimaki/figtional-mcp/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/JoelSaarimaki/figtional-mcp/compare/v0.3.4...v0.4.0
[0.3.4]: https://github.com/JoelSaarimaki/figtional-mcp/compare/v0.3.3...v0.3.4
[0.3.3]: https://github.com/JoelSaarimaki/figtional-mcp/compare/v0.3.2...v0.3.3
[0.3.2]: https://github.com/JoelSaarimaki/figtional-mcp/compare/v0.3.1...v0.3.2
[0.3.1]: https://github.com/JoelSaarimaki/figtional-mcp/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/JoelSaarimaki/figtional-mcp/compare/v0.2.1...v0.3.0
[0.2.1]: https://github.com/JoelSaarimaki/figtional-mcp/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/JoelSaarimaki/figtional-mcp/compare/v0.1.4...v0.2.0
[0.1.4]: https://github.com/JoelSaarimaki/figtional-mcp/compare/v0.1.3...v0.1.4
[0.1.3]: https://github.com/JoelSaarimaki/figtional-mcp/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/JoelSaarimaki/figtional-mcp/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/JoelSaarimaki/figtional-mcp/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/JoelSaarimaki/figtional-mcp/releases/tag/v0.1.0
