# Anchorworks

An Adobe Illustrator-style vector graphics editor with built-in **AI assistance** (Claude with vision), **MCP / Skill** extensibility, plotter (G-code / HP-GL via Web Serial), and printer output. Built as an **installable PWA** that runs in any modern browser and gets a native-app feel via Chrome/Edge "Install" (window-controls-overlay, file associations, offline-first).

## Quick start

```bash
npm install
npm run dev            # web — open http://127.0.0.1:5173
npm run build          # static site in dist/
npx vite preview       # serve the production build at 127.0.0.1:4173

# Tauri native shell (T0-T5 all landed)
npm run tauri:dev      # run the native shell against the Vite dev server
npm run tauri:build    # produce a signed installer (Linux AppImage / macOS DMG / Windows NSIS)
```

Deploy: `dist/` is a static site. Drop it on any host (Vercel, Netlify, Cloudflare Pages, Nginx, GitHub Pages…). HTTPS required for Web Serial + Service Worker (localhost is exempt).

**Install as desktop client**: open in Chrome/Edge → ⋮ menu → "Install Anchorworks". App becomes a standalone window, registers `.svg` / `.vstudio.json` file associations, opens via `web+vector://` protocol, works offline after first visit.

## Installing the native bundles

Pre-built installers for every release are on the [Releases page](https://github.com/YFsama/AnchorWorks/releases). Pick the one matching your OS:

| OS | File | First-launch note |
|---|---|---|
| **macOS (universal)** | `Anchorworks_0.23.0_universal.dmg` | The build is **not Apple-signed yet** — Gatekeeper will refuse to open it on double-click and show "cannot be opened because Apple cannot verify the developer". **Workaround**: right-click the `.app` → **Open** → confirm in the dialog. macOS remembers your choice and stops asking. We'll ship a notarized build once we have an Apple Developer cert. |
| **Windows x64** | `Anchorworks_0.23.0_x64-setup.exe` (NSIS) or `.msi` | The `.exe` is **not Authenticode-signed yet** — SmartScreen will show "Windows protected your PC". **Workaround**: click **More info** → **Run anyway**. Future builds with an OV/EV code-signing cert will skip this entirely. |
| **Linux (Debian / Ubuntu)** | `Anchorworks_0.23.0_amd64.deb` | `sudo apt install ./Anchorworks_0.23.0_amd64.deb` (apt resolves the WebKitGTK + GTK deps automatically). |
| **Linux (Fedora / RHEL)** | `Anchorworks-0.23.0-1.x86_64.rpm` | `sudo dnf install ./Anchorworks-0.23.0-1.x86_64.rpm` |
| **Linux (any)** | `Anchorworks_0.23.0_amd64.AppImage` | `chmod +x` and run directly. Self-contained — no install needed. |

> **Don't want to install?** The PWA path above is fully offline-capable after first visit and gets every Tauri feature *except* native file dialogs / serial port direct access. For most users the PWA install is the better path.

Both native shells remember your window size, position, and maximised state across launches (falls back to the 1440×900 default if the saved position is no longer on a connected display). The optional Electron build (`npm run electron:build`) produces its own NSIS installer with the same `.awk.json` / `.vstudio.json` Windows file associations as the Tauri bundle.

## Features

**Editor**
- Tools: Select, Rect, Ellipse, Line, Polygon, Pen, Pencil (pressure-aware), Eraser, Knife (freehand drag-to-cut, `K`), Shape Builder (drag-to-merge / Alt-drag-to-erase regions, `Shift+M`), Width (drag station handles for variable-width strokes, `Shift+W`), Text, Hand, Zoom, Measure, Eyedropper (all visible in the left toolbar, with desktop scrolling for short windows)
- Direct-select path editing (drag individual anchor points)
- Transform HUD: live W×H / angle readout while scaling/rotating; Shift+drag locks movement to the dominant axis; Shift+wheel pans horizontally; mouse-wheel behaviour switchable between Figma-style scroll and Illustrator-style zoom (Preferences → Editor)
- Boolean ops: union / subtract / intersect / exclude (web-worker, won't freeze UI)
- Clip masks + compound paths, stroke alignment (inside / outside / center), live keyboard-browsable preset-driven Margin Guides with Cancel/Apply action review status plus live keyboard-browsable Simplify Path tolerance, Offset Path, and Round Corners presets with screen-reader review status, Simplify Path, Offset Path, and Round Corners Cancel/Apply action review status, live-preview Roughen / Zig Zag / Pucker & Bloat / Twist effects, and keyboard-browsable Cancel/Apply actions plus recipe presets across cleanup, edit-colors, distort, blend, warp, and multi-outline dialogs with screen-reader review status, including Multi-outline Cancel/Apply action review, plus keyboard-browsable Blend 3/5/10/20 step presets and Cancel/Reset/Apply actions with screen-reader review status, with Reset restoring the default 5 blend steps, live keyboard-browsable Arc Warp bend presets and Cancel/Reset/Apply actions with screen-reader review status, with Reset restoring Arc style and 40% bend, live keyboard-browsable Roughen and Zig Zag recipes plus Roughen Cancel/Reset/Apply and Zig Zag Cancel/Apply actions with screen-reader review status, with Roughen Reset restoring the default 1 mm Size and 3 mm Detail, live Pucker/Bloat amount and Twist angle presets plus Pucker/Bloat and Twist Cancel/Reset/Apply actions with screen-reader review status, with Pucker/Bloat Reset restoring 0% neutral distortion and Twist Reset restoring 0° neutral twist
- Repeat transforms (Grid / Radial / Mirror) with keyboard-browsable 2×2 / 3×3 / 5-across / 5-down grid presets and 6-around / 8-around / 12-badge radial presets, and keyboard-browsable mirror-axis presets with screen-reader review status plus a Reset footer action that restores 3×3 grid, selection-sized steps, 8-around radial defaults, and horizontal mirror, keyboard-switchable Transform/Resize/Shear/Repeat dialog Cancel/Apply actions, keyboard-switchable Transform units and XY/Polar move modes plus keyboard-browsable 1/5/10/25-unit move, 50/100/150/200% scale, and -90°/-45°/0°/+45°/+90°/180° rotation presets with screen-reader review status plus a Reset footer action that restores zero move, 100% linked scale, 0° rotate, XY mode, and no copy/each options, keyboard-browsable Resize Sticker label / Name badge / Yard sign / Banner panel size recipes plus half/original/double scale presets with screen-reader review status plus a Reset footer action that restores the opened selection size and locked aspect ratio, and Shear -30°/-15°/0°/+15°/+30° angle presets plus keyboard-switchable horizontal/vertical shear axis with screen-reader review status and a Reset footer action that restores 0° horizontal shear, keyboard-switchable Properties Transform units, scale, live Fit/Center, and rotation presets with screen-reader review status, Align panel Center on Artboard shortcut plus keyboard-switchable exact-spacing presets with active one-click horizontal/vertical apply, rebindable Alt+Shift align/distribute shortcuts, Outline View (wireframe preview)
- Snap to grid, smart guides between objects, anchor-point snap (corners / centers / midpoints), keyboard-browsable status-bar Grid/Snap/Guides/Anchor toggles, and Margin Guides Trim edge / Sticker safe / Office print / Banner hem recipes plus live keyboard-browsable safe-area presets with screen-reader review status and keyboard-browsable Cancel/Reset/Apply actions, with Reset restoring Sticker safe
- Searchable multi-artboard layout with keyboard-browsable Target First / Clear search actions with screen-reader action review status, empty-result Clear search recovery, Enter-to-target, ArrowDown-to-first-artboard focus, Up/Down/Home/End artboard-list browsing with active-row highlighting and screen-reader review status announcing artboard name, position, and pixel size, keyboardable artboard rows (Enter target, Ctrl/Cmd+D duplicate, Delete remove, R swap), row-level live keyboard-browsable A4 / Letter / 24×12 in size presets, keyboard-browsable Swap W/H orientation, and Fit Selection / Fit Artwork controls with screen-reader action review status, searchable document preset sizes with keyboard-browsable Use First / Clear search actions with screen-reader action review status, empty-result Clear search recovery, Enter-to-use, and ArrowDown-to-preset-list flow plus keyboard-switchable Document Settings orientation and keyboard-browsable Cancel/Reset/Apply actions with screen-reader action review status, with Reset restoring the opened document size, DPI, background, orientation, and cleared preset search, built-in templates with auto-focused search, Business / Social / Logo / Print / Stickers category filters with counts, category-aware search summaries, empty-result Clear search / Show all categories / Reset filters recovery actions, and screen-reader review status, keyboard-browsable Use First / Clear search actions with screen-reader action review status, Enter-to-use, ArrowDown-to-first-template keyboard flow, and arrow-key template-grid review with active-tile highlighting and screen-reader review status, searchable reusable Symbols and Asset libraries with keyboard-browsable Asset Import / Trace actions and screen-reader action review status, keyboard-browsable Insert First / Clear search actions with screen-reader action review status, empty-result Clear search recovery, Enter-to-insert, ArrowDown-to-first-library-item focus, arrow-key Asset/Symbol tile review with active-tile highlighting and screen-reader review status, keyboard-browsable symbol naming Save/Cancel with screen-reader action review status, keyboard tile cleanup with toast feedback (F2 rename symbols, Delete remove assets/symbols), and drag-drop import; **artboard size presets** (2026-11): the Add Artboards picker offers the document sizes and 12 sign / large-format sizes (yard signs, banners, posters, roll-up banner, sticker label, name badge, bumper sticker, door hanger) with search, count and placement, and each artboard row resizes to a preset while keeping the artwork outside it
- Layers panel with live thumbnails, keyboard-browsable quick actions with screen-reader action review status, search by name/type/id with match counts, empty-result Clear search recovery, Select First / Enter-to-select, ArrowDown-to-first-layer focus / active-row screen-reader review status / keyboard-browsable Select Matches and Solo Matches for filtered review plus Rename Matches, Duplicate Matches, and Delete Matches cleanup with action review status and destructive confirmation, double-click rename plus keyboard F2, row-level duplicate/delete that stay visible on selected/focused rows with Ctrl/Cmd+D, V/L visibility-lock toggles, and Delete/Backspace support, drag-to-reorder, and quick select/show/unlock batch actions
- Undo / redo (snapshot-based)
- 35+ keyboard shortcuts, fully rebindable via Help → Customize Shortcuts, with a responsive searchable Keyboard Shortcuts dialog reading the live keymap and covering visible tools/tool-hint-sync plus new-document/template-start/import-image/project-open-save-as/output-hint-sync/cut-contour-hint-sync/view-help-hint-sync/view-zoom-topbar-hint-sync/edit-clipboard-delete-hint-sync/arrange-select-hint-sync, paste, select, mask/compound path, transform, path-edit, type-hint-sync/type-size/tracking/leading, align/distribute, appearance no-fill/no-stroke, lock/unlock, hide/show, zoom, cut-contour, and output shortcuts with live keyboard-browsable Text / Output / View / Edit search recipes with screen-reader review status, Output now filtering print / cut / plotter / export together, Edit First / Clear search actions with screen-reader action review status, Enter-to-edit, ArrowDown-to-first-shortcut and Up/Down/Home/End shortcut review with active-card highlighting and screen-reader review status, plus an auto-focused searchable Customize Shortcuts editor with match counts, keyboard-browsable Edit First / Clear search actions with screen-reader action review status, Enter-to-edit, ArrowDown-to-first-shortcut focus, Up/Down/Home/End keymap-row review with active-row highlighting and screen-reader review status, Esc/one-click clear, and one-click handoff

**Fonts**
- Built-in system fonts with searchable picker, live match counts, keyboard-browsable Apply First / Clear search actions with screen-reader action review status and Enter-to-apply, direct empty-result Clear search recovery, ArrowDown-to-first-font focus, live arrow-key font-preview browsing with current-font row highlighting and screen-reader review status, recent fonts, one-click/Esc search clearing, rebindable Create Outlines (`Ctrl+Shift+O`), Break Text into Letters/Lines (`Ctrl+Alt+L` / `Ctrl+Alt+Shift+L`), Text on Arc (`Ctrl+Alt+A` / `Ctrl+Alt+Shift+A`), UPPER/lower/Title/Sentence case (`Ctrl+Alt+U` / `Ctrl+Alt+Shift+U` / `Ctrl+Alt+Shift+T` / `Ctrl+Alt+Shift+S`), Smart Punctuation (`Ctrl+Alt+Q`), Tracking/Leading nudges (`Alt+ArrowLeft/Right/Up/Down`), Find & Replace (`Ctrl+Alt+F`), and shortcut-opened Single-line Text (`Ctrl+Alt+T`) dialog actions whose hints stay synchronized across the Type menu, command palette, and right-click Type, plus Character panel keyboard-switchable sign-size, tracking, leading, and H/V scale presets
- 15+ Google Fonts (Roboto, Inter, Bebas Neue, Noto Sans/Serif SC, ZCOOL XiaoWei, etc.) lazy-loaded
- Upload custom `.ttf / .otf / .woff / .woff2`

**AI Assistant (Claude API)**
- Vision: sends a snapshot of your canvas so the model can *see* and improve it
- SVG context: pastes the underlying SVG markup as additional context
- Tool calling: model can `replace_svg`, `add_svg`, `set_background`, plus any local skill you register
- Configurable model (Opus 4.7 / Sonnet 4.6 / Haiku 4.5)
- Keyboard-browsable AI header, quick prompts, Vision/SVG context toggles, Send, settings, and MCP discovery/test/remove/save actions
- API key kept locally in `localStorage`

**MCP & Skills**
- Local skills registered in code via `registerSkill()` (see `src/lib/mcp.ts`)
- Sample skill: `align_selection` (left / right / top / bottom / centerH / centerV)
- MCP server URLs configurable in the UI (HTTP/SSE), probed with `tools/list`

**Format I/O**
- Import: SVG (smart importer — preserves gradients, inlines `<style>`, warns on `<filter>`/`<mask>` drops), JSON, PNG/JPG/WebP/GIF raster drag-drop (drop anywhere in the window — files land at the cursor on the canvas, or at the centre of the view when released over a panel; unsupported or unreadable files raise a toast naming the file; a drop that lands before the import module has loaded is held and imported once it is), PDF (vector paths via a lazily-loaded pdf.js chunk; text runs skipped with a counted warning). A project file (`.vstudio.json`) that is dropped on the window or picked by *Open SVG / JSON…* opens as a project — artboards, symbols and document settings included — and asks first when the canvas already holds work; dropped together with other files, the project opens first so they land inside it
- **Trace to Vector Art** (`Production → Trace to Vector Art…`): bitmaps → filled, layer-editable vector art. k-means colour clusters (2–8) each become one path whose rings render holes automatically via `evenodd`; detail/min-size/output-width controls, per-colour worker progress, live preview, one-undo insertion as a named group — the Kittl Vectorizer / Illustrator Image Trace capability, offline
- Export: SVG, PNG, JPG, PDF (vector via jsPDF), DXF, JSON
- **Cut-layer exports**: SVG / PDF "with cut layer" variants append the cut paths as a magenta hairline layer named `CutContour` / `PerfCutContour` (`data-cut-kind` per path) — the spot-colour convention Roland VersaWorks and Mimaki RasterLink use for RIP-driven print & cut; the PDF variant additionally tags the layer as ISO 19593-1 processing steps (`Structural`/`Cutting`/`PartialCutting` OCGs, viewer-hidden by default) for next-gen prepress and open-graphtec-server consumption
- Native project files (`.vstudio.json`) with Save / Save As / Open via File System Access API + Recent Files submenu (and open by dropping the file on the window)
- Print Prep (also under the topbar's More… menu): searchable page sizes with keyboard-browsable Use First / Clear search actions with screen-reader action review status, Enter-to-use, and page-size screen-reader review status, active orientation/scaling buttons, keyboard-switchable print job presets with screen-reader preset review status, keyboard-switchable margin presets with screen-reader preset review status, Proof / Press / Sticker / None prep presets with review status, keyboard-switchable bleed presets with preset review status, plus crop marks, registration marks, bleed indicator, page info strip, Tile Print orientation buttons plus Proof / Poster / Banner job presets, an Auto / fixed grid preset toolbar, overlap presets, and a final Ready to tile print summary, and live keyboard-browsable Split Into Grid Sticker sheet / Yard sign / Banner panels / Tile proof recipes plus grid presets/actions with screen-reader review status and a Reset footer action that restores the Sticker sheet recipe, and Banner Grommets preset browsing that immediately applies Small / Standard / Large banner measurements

**Plotter / Cutter**
- SVG paths flattened into polylines (curves tessellated by tolerance)
- Cut Contour dialog with live cutter-outline preview, keyboard-switchable contour / Trace Bitmap / Reg Marks tabs, live keyboard-browsable contour job presets with screen-reader preset review status, replace/append contour retry mode, live Trace Bitmap presets with preset review status and replace/append retry mode (B&W logo / line-art / photo-cut recipes, plus multi-colour mode: seeded k-means quantization, 2–8 colours, per-colour progress through the trace worker), live registration-mark presets with preset review status, final-job preview with replace/append action summary, mark position preview, keyboard-browsable cleanup buttons for Clear contour / trace / regmarks / all, and keyboard-browsable Close / Send to Plotter output actions
- The topbar keeps **Plotter** and **Print** one click away and folds the rest into a grouped **More…** dropdown (Cut Contour, one-click positioning marks, weed border, one-click standard bridge, Clear bridges, Banner Grommets, Save Test Cut File, Auto-arrange, Rhinestone Template, Variable Data, Print Prep, Tile Print, Export SVG, Document Settings); below 1400px wide the bar steps down to a compact form (icon-only toolbar and dot-only save state, mark-only logo under 1100px) so every menu and button stays reachable by mouse down to the 960px window minimum. Weed-grid presets live under Production ▸ Cut-prep and in the command palette (Rows / Columns / 2×2 / 3×2), Light / Standard / Heavy bridge presets plus Clear bridges cleanup, Banner Grommets with keyboard-browsable and menu/search Small / Standard / Large banner presets plus screen-reader review status and a Reset footer action that restores the Standard banner recipe, Rhinestone Template with live keyboard-browsable Fine / Standard / Bold job presets plus screen-reader review status, SS stone-size / Dense-Standard-Loose spacing presets with review status, a Reset footer action that restores Standard stones, plus menu/search Fine / Standard / Bold stone presets, Variable Data (`Ctrl+Alt+V`) for badge/ticket/serial personalization — including RFC-4180 CSV sources with `{{column}}` token bindings to named text objects for per-record name/date merge, Save Test Cut File, and Auto-arrange (Nest) / rotation-aware Nest (skyline packer, 90° turns) before print/plotter output, plus keyboard-switchable active **G-code** (CNC pen plotters, lasers) / **HP-GL** (vinyl cutters) buttons plus active Bare / Roland / Graphtec HP-GL dialect buttons, with keyboard-browsable Banner Grommets and Rhinestone Template commit actions
- Configurable feed/travel rates with keyboard-switchable quick presets and screen-reader review status, keyboard-switchable curve-tolerance and overcut presets with review status, **blade-offset compensation** (drag-knife corner loops — overshoot + bowed return at ≥15° turns, 0 / 0.25 / 0.5 mm presets — plus overcut), pen-up/down Z, paper height, and keyboard-switchable active unit buttons (mm / in) plus active origin buttons
- **ARMS registration emit (Graphtec)**: in the Graphtec dialect the job can be wrapped in the hardware-validated `TB` registration block (arm 4–20 mm, type 1/2 marks, mark rectangle auto-filled from the job bbox) so FC/CE-class cutters optically locate the printed marks before cutting; kiss-cut and perf-border cut kinds order themselves through → kiss → perf so sheets stay intact until the last pass
- Material preset cards show blade angle / passes and apply per-material overcut defaults (glitter HTV 170 gf · 2 passes · 60° blade, Oracal 651, printable vinyl, HTV 85 gf, sticker paper 0.5 mm overcut)
- **User materials library** (LightBurn-style): save the current feed/force/speed/overcut/mirror as a named material card, manage your cards next to the built-ins, and share them — export/import the whole library as a versioned JSON file (community/backup), with lenient import (bad rows skipped and counted)
- **Weedability preflight** (Code tab, "Weed check"): lints the active cut paths against per-material thresholds — thin features (erosion-bisected width), narrow inter-path gaps, small islands (letter counters) — a check no cutter tool ships; the cut-time estimate now includes overcut retrace and drag-knife corner-loop swing
- **Segmented drift compensation**: the #1 print&cut failure (cuts true at the top of the page, drifting toward the bottom) — measure a test cut at the top and bottom, enter the offsets, and every cut point shifts by the y-interpolated opposite; registration marks stay fixed. No consumer cutting tool ships per-region drift correction
- **Layered-vinyl job export**: with ≥2 cut-path colours the Layers section sends/saves one job per colour in stacking order (largest = bottom), each automatically carrying the shared registration marks, with a vinyl-swap confirmation between sends
- **True-shape nesting**: "Nest cut paths (vinyl)" packs cut contours by convex hull + skyline with 90° rotation and 2 mm gap onto the document width (vinyl/decals where the cut shape is the product), reporting material utilization
- **Gang Sheet Builder** (Production menu): batch-drop PNG/JPEG/WebP files onto a fixed-width DTF roll — per-file quantities, alpha-hull true-shape nesting (or plain rects), roll presets (13/22/24 in · A4/A3 · custom), gap/DPI/rotation controls, live preview with utilization, and one exact-mm production PNG out — the DTF gang-sheet order workflow as a built-in
- Graphical cut preview with keyboard-switchable Outline/Code modes, searchable material preset cards with match counts, visible feed/force/speed/overcut hints, keyboard-browsable Use First / Clear search actions, empty-result Clear search recovery, Enter-to-use, ArrowDown-to-material-list focus, arrow-key material browsing with screen-reader review status, overcut preset buttons, live keyboard-switchable active cut-strategy buttons for Mirror / Optimize / Reverse / Inner-first with screen-reader review status, keyboard-browsable active preview buttons for print overlay and cut-order badges with review status, an animated cut simulation that replays the optimized order at the configured feed rate (crosshair head, pen-up hops, 0.5×–4× speed, progress + elapsed readout), keyboard-browsable cut-by-colour quick toggles with screen-reader review status, Next Color solo cycling, and empty-output blocking, status-bar cut-count output shortcut with Shift/Alt opening Cut Contour and Ctrl/Cmd clearing cut paths, output-surface auto-arrange/nesting, one-click add/clear registration marks, keyboard-switchable weed border/grid presets with screen-reader preset review status, keyboard-switchable bridge presets with preset review status, disabled None no-op, and in-dialog Clear bridges restore, in-dialog Reset output settings, in-dialog and output-surface Clear cut paths plus Clear contour / trace / regmarks / bridges cleanup, and banner grommet prep with Small / Standard / Large preset chips plus direct Production ▸ Cut-prep and command-palette preset actions for common banner jobs, final Ready to output summary with material, speed, overcut, machine, mirror, and origin settings, keyboard-browsable output action buttons for cancel/test-cut/save/send with screen-reader review status, save-to-file, direct test-cut calibration file export, or send-over-USB via Web Serial API (Chrome / Edge over HTTPS or localhost), plus a built-in debug console: persistent serial connection with selectable baud rate (most vinyl cutters speak 9600) and flow control, paced streaming with live progress and a working Stop button, TX/RX traffic log with HEX view, one-click machine commands (initialize, pen up, blade tap, OE error / OH page / OA position / OS status queries, grbl status/homing/pause), a jog pad with set-origin, raw-command input with automatic reply decoding, and machine settings that persist between sessions, brand machine profiles (Roland CAMM-1, Graphtec CE/FC/CE7000, Roland-compatible Chinese clones, Mimaki, Summa, GCC) that load dialect / baud / flow / force defaults and field notes per cutter, diagnostics (connection self-test with latency, automatic baud detection, transfer-time estimate), and configuration records (named saved machines with full setup snapshots + a 50-entry job history)
- **Send to Plotter, reworked around the job** (2026-12 → 2027-01, 0.22 → 0.23): the dialog opens on a main line — *Cutting* — with the **machine bar on top of every tab** answering "is my cutter connected?" in three honest states: not connected / *port open, machine not confirmed* (amber — the normal state of a Chinese HP-GL clone, which never answers a query) / *connected* (green, only once the machine answered or **the head was seen moving**: *Nudge the head* returns the carriage to the origin and moves it 3 mm out and back, and *Yes, it moved* verifies the link). *Connect cutter* picks the port by itself (the one that worked last time, else the one behind a cutter USB adapter such as CH340, else the only USB port), opens HP-GL cutters at 9600 and grbl at 115200, sends nothing that could change the machine, and a troubleshoot panel walks the four real causes (driver port, port busy, wrong baud — try another and the head nudges each time, power / ONLINE / panel mode). *Auto-connect* reconnects to the last machine whenever the dialog opens; *Start cut* connects by itself. The **placement picture** shows the material from the machine's side — start point ⊕, the job as the blade travels it, copies in a row: by default the job is *at the blade* (its corner nearest the origin is the machine origin, wherever the art sat on the page: park the blade, press Origin on the panel, start), or *at its page position* for print-and-cut; mirror for HTV, copies and gap, material width / length (the length follows the document; a known width flags a job that runs off the roll, copies included, and *Start cut* asks first). The everyday settings live on the same page — material, speed, blade force (0 = machine panel), *Test cut* (needs no artwork; cut at the blade like a job, never resetting the machine or feeding the sheet) — with the former four pages one tab to the right (*Job & output*, *Cut settings*, *Calibrate & test*, *Machine & debug*). *Show on canvas* now outlives the dialog and the canvas carries its own badge to hide it. The job card counts down the estimated cut time for a machine that reports nothing and takes *It finished*; *Cut again* re-sends the last job; *Stop* says plainly that the machine may finish what is in its buffer and the panel is the instant halt; the preflight confirm is the app's own dialog, not `window.confirm`. Chinese UI: the cutter is always 刻字机, blade offset 刀偏, blade force 刀压, dialect 机器指令类型 (guarded by a test). Domestic brands, adapter by adapter: profiles for Jinka JK / PixMax / GoldCut, Liyu TC/TMC (19200), Vicsign (38400) and Creation PCut / KingCut; the whole WCH chip family and the HL-340 clone cable recognised, with the driver trouble each is known for; a port that will not open explained by its Windows error number (in use / gone / driver refused); every travel `PU;PAx,y;` (a Creation CT630 lifts but never travels on `PUx,y`); the nudge goes to the origin and back in absolute coordinates — sources in `docs/research-cutters-china-aidcut-2026-12.md`. **DM-PL** is a fourth machine command type for the DM/PL boards (Refine RH360, Vevor KH-870, any board set to DM/PL): `;:H A L0 ECN`, one `U x,y` / `D x,y` per point, `@`, read back by the same annotated view, replay, lint, dry run and virtual plotter — built from InkCut, EAGLE and board captures and labelled *not run on a real board yet*. **0.23** takes the rest of the vendor software's operator screen: *Cut records* (the last twenty sends kept with their bytes — cut again without the document, resume, delete, clear), *Resume from path k* after a stop (the header loses `IN;` and the DM-PL `H`, so the origin survives; *k* counted from the bytes sent, the machine's buffer may have gone a path or two further), *path k of n sent* for a machine that reports nothing, *Fill the material* (the copies × rows a told width and length take), the page's right / bottom edge distances in the placement picture, and the marks' stand-off from the artwork.
- **Send to Plotter, reworked around connecting and setting up a machine** (2026-11): four tabs — *Output* (job and preview), *Cut settings* (feed / force / speed, overcut, blade offset, material), *Calibrate & test* (a workbench for dialling in a blade: blade-offset and overcut test patterns with a blade-offset calculator, a stepped force test, distance calibration that cuts a 50 / 100 / 200 mm box and turns the measured error into grbl `$100` / `$101` step suggestions, a dry run with the tool up, a mark-origin bracket, positioning corner marks, a ruler and a drift test), and *Machine* (connection card, position & test card). Opening *Machine* scans the ports by itself — already-authorized serial ports on the web, the native port list in the desktop app, once per port list per session — and offers what it finds: the *Connect* beside a detection applies its profile, language and baud rate. Once connected the machine is identified without asking (`OI;` / `?` / `$I`), with the model and page size shown in the connection card and a brand profile offered when one matches. The **Position & test** card jogs the carriage from a pad, the keyboard (arrows 10 mm, Shift + arrows 1 mm) or typed X / Y coordinates with a live position read-out, Set origin / Home / Go, pen-up / blade-tap / feed / eject, and one-click Test cut / Force test / Corner tour. A built-in **virtual plotter** (rehearsal mode) needs no machine: connect it to try the jog pad, the test cuts and the calibration patterns with the blade up, and watch the position read-out, travel limits and page size behave like a real cutter. Jobs report progress and completion in the dialog and in the status-bar chip, and **Show on canvas** draws the job over the artwork with its start points, the origin marker and axes, the material band, the job's bounding box with its X / Y distance from the origin, and anything outside the material in red.

**Print**
- Searchable A4 / A3 / Letter / Legal page-size picker with dimensions, live match counts, live keyboard-browsable Proof / Office / Photo fill / True size print job presets with screen-reader review status for page, orientation, scaling, and margin, Use First / Clear search actions with screen-reader action review status, empty-result Clear search recovery, and Enter-to-use, ArrowDown-to-first-page-size focus, arrow-key page-size browsing with screen-reader review status, and Clear/Esc clearing, keyboard-switchable Portrait / Landscape plus Fit / Actual / Fill segmented buttons, final Ready to print summary plus keyboard-browsable Cancel / Reset / PDF / Print output actions, Margin in mm
- **Vendor registration marks for print & cut**: the Print Prep section styles the marks per cutter family — Generic press targets, **Graphtec ARMS** Type-2 squares (20 mm arms / 0.7 mm stroke), **Silhouette** Ls (10 mm / 0.25 mm), **Roland** Ls (25 mm / 0.5 mm) — with arm/stroke overrides, a printable **50 × 9 mm scale-check block** (catch the #1 print&cut failure: accidental page scaling) and a print-at-100% warning; the page margin and preview grow to fit the mark geometry
- Opens hidden iframe with @page CSS sized to selected paper
- **Printer manager** (Production ▸ Printer manager…, the top bar's More… menu, the command palette): one saved card per physical printer — its print queue (the desktop app lists the system queues with their status), unprintable margins with class presets, sheet or roll media with one-click roll widths and custom page sizes that join the Print dialog's picker, the page / scaling / prep the dialog starts from for that printer, the registration-mark style its cutter reads and the cutter its printed sheets go to. The Print dialog follows the picked card and warns (with a red band in the preview) when content or a mark would fall inside the printer's unprintable band. A **Print queue** tab logs every print with its settings and, for print-then-cut, the marks and cut paths the sheet was printed with
- **Print then cut**: one switch in the Print dialog turns the registration marks on in the printer's style (Graphtec ARMS by default) plus the scale-check block, queues the canvas's cut paths with the sheet, and reports the Graphtec ARMS rules (marks ≥ 50 mm from the sheet edge, mark rectangle ≥ 60 × 60 mm) with a one-click margin fix. After printing, the toast hands the sheet to *Send to Plotter*, which lines up on that sheet's marks — origin at the lower-left mark, the ARMS block carrying the printed rectangle — and marks it as cut once the job is sent (the ARMS origin convention is unit-tested, not yet validated on a Graphtec)
- **Printer status** (Production ▸ Printer status…, the top bar's More… menu, the command palette; mirrored by a status-bar chip): the printer's own dashboard. *Status* reads the Epson status block over the existing protocol layer — ink per tank, maintenance box, page counters, model / serial / firmware — plus the Windows queue state for any printer. *Errors & fixes* turns what the printer reports into a live diagnosis (cause, step-by-step handling, a button that jumps to the matching tool) and looks up any code by what the panel shows — `0x97`, `E-01`, `000031`, a Windows error number or a light pattern — against a sourced knowledge base (Epson manuals, repair community, Windows SDK), so the lookup works even when the printer answers nothing. *Reset tools* exposes the waste-ink counters (read, temporary reset, factory reset), EEPROM backup / restore, statistics, head cleaning and nozzle check with double confirmation. *Print debug* lists the print environment, runs a self-test (queue list and flags, bidirectional support, raw-channel round-trip with latency, status query, queue), prints test pages (nozzle check, head alignment, colour bars, true-size ruler, registration marks) through the same pipeline as the Print dialog, manages the Windows queue and offers a raw hex console with a diagnostics export. A built-in **virtual printer** with switchable scenarios (ink low, waste ink pad overflow, paper jam, offline, stuck job…) demonstrates every diagnosis in the browser and Electron builds, where the protocol layer is unavailable. **Several printers**: a strip under the picker and the chip's popover carry a card per installed queue (health, status, alerts, ink so far) and a click moves the whole tool to that printer; the chip's dot is the worst health of every queue and its badge the alerts summed across them
- Tile Print (N×M sheets, `Ctrl+Alt+P`, also on the top output toolbar) for large artwork with the same searchable page-size picker, dimensions, match counts, keyboard-browsable Use First / Clear search actions, empty-result Clear search recovery, and Enter-to-use, ArrowDown-to-first-page-size focus, arrow-key page-size browsing with screen-reader review status, keyboard-switchable source buttons for Auto / Selected / Visible / Canvas artwork with unavailable-source fallback, keyboard-switchable orientation, Proof / Poster / Banner job presets with screen-reader review status that apply grid, overlap, and margin together, an Auto Grid / 1×1 proof / fixed-grid preset toolbar with Left / Right / Home / End browsing and review status, grid presets plus overlap/margin presets with screen-reader review status, source/page/margin/printable/assembled-size summary, printable-area preview guides with overlap/printable legend, final Ready to tile print confirmation, keyboard-browsable Cancel / Reset / Print output actions, Reset restoring A4 portrait 1×1 proof tiling with 0 mm overlap, 5 mm margin, Auto source, and cleared search, and Clear/Esc clearing

**Productivity surfaces**
- Command Palette (`Cmd+K`) with 85+ fuzzy-searchable commands across all categories, live result counts, keyboard-browsable Run First / Clear search actions with screen-reader action review status, active-command screen-reader review status, visible ↑/↓ / Home/End / PgUp/PgDn / Enter / Esc keyboard hints, empty-result Clear search recovery, one-click/Esc search clearing, including clipboard, clipping/compound-path shortcuts, and state-aware theme, outline-view, grid/snap/guides toggles
- In-app Help Center (`F1`) — 91 searchable topics, live match counts, keyboard-browsable Open First / Clear search actions with screen-reader action review status, Enter-to-open, ArrowDown-to-first-topic keyboard flow plus Up/Down/Home/End topic-list review with active-topic screen-reader status, empty-result Clear search recovery, one-click/Esc search clearing, ~7000 words documenting every feature
- Keyboard Shortcuts and Customize Shortcuts now show direct Clear search recovery buttons in no-match states, plus keyboard-browsable Keyboard Shortcuts Close / Customize Shortcuts footer actions with screen-reader action review status, keeping shortcut discovery, closing, and rebinding workflows from getting trapped by over-specific searches
Preferences (`Cmd+,`) — searchable settings for AI key, autosave interval, default canvas, theme, snapping, and workspace options with live keyboard-browsable Design focus / Production prep / Presentation workspace recipes with screen-reader review status, auto-focused search, active recipe chips, Go First / Clear search actions with screen-reader action review status, empty-result Clear search recovery, Enter-to-go, ArrowDown-to-section jumps, and keyboard-browsable Cancel / Reset / Apply / Save actions with screen-reader action review status, with Reset restoring the draft captured when Preferences opened and clearing stale search / recipe review state
- Toast notifications with keyboard-browsable action/dismiss buttons + styled confirm dialogs with keyboard-browsable Cancel/OK actions + tooltip system + session recovery that stays out of the way (nothing is shown when the last session ended with everything saved or the canvas already has content; a dialog with keyboard-browsable Discard/Restore actions and screen-reader action review status only after a crash left unsaved work; a quiet toast after a normal exit that left unsaved work; never while another window of the app is still open on the same browser profile), plus File ▸ Restore Last Session… + onboarding slide/action keyboard browsing with screen-reader review status
- Right-click canvas context menu, regrouped in 2026-11 into 22 rows (was 67 rows and about 1800 px): Paste special ▸, Arrange ▸, Lock & Hide ▸, Path ▸, Select ▸ and Appearance ▸ (with nested Fill / Stroke, stroke alignment / width / style, blend mode, opacity, pattern fill, drop shadow, edit colors) plus Image ▸; everything that moved stays one hover away (object-context core: clipboard, z-order, group/mask/compound, Pathfinder / Align / Transform / Type / Fill-Stroke / Appearance submenus) plus Object → Type/Image/Align/Appearance and Effects menus — the 2026-11 IA reorg moved the old Document-menu content into Object/Effects/Production and cut the context menu's duplicated File/Export/Cut-prep/Select submenus (everything remains reachable via the command palette, `Ctrl+K`) — with undo/redo with visible alternate redo shortcut, clipboard/system-clipboard import, print/output with nesting and active cut-by-color controls, help/settings/command-palette/update-check/debug-panel with keyboard-browsable diagnostics actions and screen-reader action review status, document/template/artboard shortcuts, export-selection, view/guides with visible zoom/guides shortcuts, status-bar grid/snap/guide/anchor toggles, insert/layout/symbol save with Split Into Grid Cancel/Apply action review status, type/find-replace with Character size/tracking/leading/H-scale/V-scale preset screen-reader review status and Enter-to-replace, ArrowUp/ArrowDown field switching, live keyboard-browsable Double spaces / Dash cleanup / Number token / Brand mark recipes with screen-reader recipe review status, clear/swap helpers with screen-reader action review status, keyboard-browsable Cancel / Reset / Replace All actions with screen-reader action review status, with Reset clearing Find/Replace text, Match case, stale recipe review, and returning focus to Find, single-line text and visible paste/type/fill-stroke/no-fill/no-stroke shortcuts, image filters with panel preset/readout sync, keyboard-switchable active strength preset buttons with screen-reader review status, and clear/reset, fill/stroke toggles, live keyboard-browsable suggested palette swatches, live keyboard-browsable visual blend-mode quick buttons, keyboard-browsable Recolor mapping/actions plus live keyboard-browsable Vinyl primary / Monochrome sign / Safety decal / Team colors palette recipes with screen-reader review status and live keyboard-browsable Hue/Saturate/Brightness amount presets with screen-reader review status, with Hue Reset restoring 0° neutral shift, Saturate Reset restoring 0% neutral saturation, and Adjust Brightness Reset restoring 0% neutral brightness, Rename Selection prompts from the menu, command palette, and right-click prefill the current single-object name, plus keyboard-switchable Properties object-name Apply name / Clear name actions with screen-reader action review status, keyboard-switchable Properties stroke-width, opacity, and gradient-angle preset buttons with screen-reader review status, live keyboard-browsable visual pattern-fill and pattern-size presets with screen-reader review status, live keyboard-browsable Properties drop-shadow preset buttons, live keyboard-browsable visual stroke dash/cap/join buttons with screen-reader review status, keyboard-switchable miter-limit presets with screen-reader review status, keyboard-switchable Properties stroke-width preset buttons and Transform / Resize / Shear / Repeat Cancel/Apply action review status, live keyboard-browsable stroke alignment plus width/style presets/constant stroke with screen-reader review status, align/distribute with keyboard-switchable exact-spacing presets, rasterize, cut-prep/banner-grommet shortcuts with Production ▸ Cut prep / command-palette Clear contour / trace / regmarks / all cleanup plus Banner Grommets Cancel/Apply action review status and Rhinestone Cancel/Apply action review status, grouping, visible Z-order, lock/unlock (`Ctrl+2` / `Ctrl+Alt+2`), and hide/show shortcuts, lock/hide focus editing, state-aware layer-search Select/Hide/Lock/Show/Unlock Matches cleanup, select-inverse shortcut, and batch selection helpers (visible/unlocked/object type/same, including text font/size, blend mode, and stroke dash/cap/join)
- Path editing polish: Shift-click multi-anchor selection, Average Anchor Points (`Ctrl+Alt+J`), right-click Clean Up / average anchors plus Effects-menu / right-click Path Effects and Blend entry points, live distort previews with Free Distort perspective/taper/wave presets that apply while browsing with arrow keys and announce the focused recipe, **Envelope Distort — Make with Top Object** (targets deform into the top shape via scanline chord mapping), Illustrator-style Eyedropper sampling (`I`, Alt/Option reverse), and group Isolation Mode
- Single-line engraving text (`Ctrl+Alt+T`) with Engraving / Badge / Serial / Pen plot presets that load while browsing with arrow keys and announce recipe, sample text, size, and tracking, keyboard-browsable Reset fields / Clear text helpers plus Cancel / Create actions with screen-reader action review status, keyboard-shortcut Variable Data (`Ctrl+Alt+V`) serial/list generation with live keyboard-browsable badge/ticket presets, column-count presets, and gap presets with screen-reader review status, auto/linked gap controls, row/column fill order, grid-size preview, list cleanup/reverse tools and Cancel / Generate actions with screen-reader action review status, and generation preview chips with screen-reader status announcing source mode, value count, grid size, and sample values, live keyboard-browsable Star/Polygon/Spiral insertion presets and Cancel/Reset/Insert actions with screen-reader review status, with Reset restoring the default 5-point star, and Effects-menu/command-palette Freeform Gradient generation for cutter/engraving-friendly artwork with Poster glow / Neon sign / Metal plate / Heat map presets that load while browsing with arrow keys, announce size/stop details, and keyboard-browsable footer actions with screen-reader action review status
- WCAG contrast checker on text objects (AA / AAA / Large badges)
- **Make Sticker (`Ctrl+Alt+K`)**: one-command die-cut sticker — welds the selection, round-join offset border (2.54 mm default; Sticker-Mule / minimum / wide / full-bleed / black presets), white/custom underlay inserted behind the art, contour added as a die-cut / kiss-cut / perf-border cut path (kiss & perf render in their own colours, persist, and order themselves through→kiss→perf at the plotter); optional **auto-bleed** (Cricut-style edge-pixel ring smear, 0–5 mm) rasterized beneath the underlay for print-then-cut
- **Production Preview (Production → Production Preview…)**: live imposed-sheet preview — true-shape nesting of the selection's copies onto A4/A3/Letter/roll/custom sheets with gap + copies controls, bleed baked into the raster (Ring fast / Nearest-colour HQ), magenta cut-contour overlay and corner registration marks; multi-object selections impose as per-item mixed sheets; **Save PNG / Print** output the composed sheet directly at exact size. Apply inserts the sheet at 1:1 and swaps in the per-copy cut paths (kinds/colours preserved) in one undoable step
- **Surface Wrap generator** (Effects → Distort & Transform → Surface Wrap…): flat patterns for curved-surface decals — cylinder (π·D × H), cone/frustum annular sector, sphere gores — from container dimensions with starter presets (bottle / 30 oz tumbler / wedding cup / ornament), insertable as canvas guide and/or cut path
- **Color separations** (`Production → Separations…`): spot/process plate inventory with object counts, non-destructive live plate isolation on the canvas, and per-plate SVG / 2× PNG export — a print/cut workflow web vector tools don't usually ship
- Inspector panel: live document stats + palette extraction (click to copy hex)

**Themes & accessibility**
- Dark theme (default), Light theme (WCAG AA verified — semantic color tokens have light-theme overrides), High-contrast theme
- `prefers-color-scheme` auto-detected on first run; theme-aware splash screen
- i18n: English + 简体中文 (**598+ keys**, full UI coverage including aria-labels, error toasts, and announce calls). The top-bar language switcher supports ArrowUp/ArrowDown/Home/End browsing; CJK-aware typography uses language-scoped `letter-spacing` / `uppercase` via `:root[data-lang="en"]` so Chinese never gets letter-spacing-induced rendering breakage
- WAI-ARIA patterns: combobox, tabs (with arrow nav), alertdialog, menu/menubar (keyboard openable via `focus-within`), listbox, toolbar (roving tabindex, `aria-orientation`, including top-bar history/canvas-helper/output action groups), disclosure (`aria-expanded`), toggle (`aria-pressed`)
- `<header>` / `<main>` / `<aside>` landmark trio + skip-link to canvas
- Global focus halo via box-shadow ring (light/dark adaptive, WCAG 1.4.11 ≥ 3:1)
- All 12 dialogs: `<h2>` titles + Escape to close + focus restored to invoking element
- All icon-only buttons have accessible names; all decorative icons `aria-hidden`
- Touch + pen pressure (canvas pinch zoom, two-finger pan)
- Reduced-motion respected (animations disabled when OS pref set)
- Installable PWA with full offline support; OfflineBanner on disconnect

**Desktop / PWA integration**
- `display_override: window-controls-overlay` — installed PWA can reclaim the title-bar area
- `file_handlers` — OS associates `.svg` and `.json/.vstudio.json` to open in the app
- `launch_handler: navigate-existing` — file-open events reuse an existing window
- `protocol_handlers: web+vector://` — custom deep-link protocol for external automation
- Service Worker `registerType: autoUpdate` — silent updates on next reload
- Runtime cache for Inter font (`rsms.me`), Google Fonts, Anthropic API (NetworkFirst with offline fallback)

**Debug**
- Toggle the bottom drawer for live log entries (info / warn / error)
- View canvas state JSON (objects, viewport, background)
- Performance: JS heap, object count, Web Serial availability

## Architecture

```
src/
  lib/
    canvasEngine.ts   Fabric.js wrapper, tools, transforms, undo/redo
    history.ts        snapshot-based history stack
    io.ts             SVG / PNG import + export, download helpers
    io2.ts            JPG, PDF (via print), DXF, JSON
    plotter.ts        SVG -> polylines -> G-code or HP-GL, Web Serial sender
    printer.ts        Hidden iframe + window.print
    fonts.ts          Google Fonts + custom font loader
    ai.ts             Claude API client, vision, tool dispatch
    mcp.ts            Skill registry + MCP server probe
    debug.ts          In-app log buffer + perf timers
  components/
    MenuBar / Toolbar / CanvasView
    PropertiesPanel / LayersPanel / FontPicker
    AIPanel / PlotterDialog / PrintDialog / DocSettingsDialog / DebugPanel
  store/
    editor.ts         Zustand store: tool, doc, selection, history flags, modals
  App.tsx             layout, keyboard shortcuts, sample skill registration
```

## Adding a skill

```ts
import { registerSkill } from './lib/mcp';
import { getCanvas } from './lib/canvasEngine';

registerSkill({
  name: 'rotate_selection',
  description: 'Rotate the current selection by N degrees.',
  input_schema: { type: 'object', properties: { degrees: { type: 'number' } }, required: ['degrees'] },
  handler: ({ degrees }) => {
    const c = getCanvas();
    const o = c?.getActiveObject();
    if (o) { o.rotate((o.angle ?? 0) + Number(degrees)); c?.requestRenderAll(); }
    return 'rotated';
  },
});
```

The AI assistant can then call your skill as a tool.

## Browser support notes

- **Web Serial** (plotter USB): Chrome / Edge / Opera (Chromium-based) over HTTPS or `localhost`. Not Firefox / Safari.
- **PWA file_handlers + protocol_handlers**: Chromium-based browsers (Chrome 102+, Edge 102+). Safari / Firefox install the PWA but skip these features silently.
- **Custom fonts** require the **FontFace** API (all current browsers).
- **WebGL filter backend** for image effects (blur / brightness / contrast / hue): all current browsers with WebGL1/2; silent CPU fallback if absent.
- The Anthropic API call uses the `anthropic-dangerous-direct-browser-access` header. Your API key never leaves your machine, but consider running through a proxy for production.

## Native shell — Tauri 2

The web/PWA build remains the default target; Tauri 2 wraps the same `dist/` in a native shell. All five phases are landed:

- **T0** — `src-tauri/` scaffold (Cargo.toml, build.rs, src/main.rs+lib.rs, tauri.conf.json, capabilities).
- **T1** — native commands: `platform_info`, `fs_save_project`, `fs_open_project`, `fs_read_path`, `serial_list_ports`, `serial_send`, plus the persistent plotter link (`serial_open` / `serial_write` / `serial_read` / `serial_close`, with RTS/CTS and XON/XOFF flow control), and `print_native`. Frontend routes through `runtime.ts#callNative` and falls back to Web Serial / `window.print` / `showSaveFilePicker` under the PWA.
- **T2** — `build_app_menu()` mirrors the DOM MenuBar (File/Edit/Object/View/Help). `on_menu_event` emits `menu-action`; `src/lib/tauriMenu.ts` maps id → handler. DOM MenuBar stays visible for brand chrome; both surfaces dispatch through one action table.
- **T3** — `tauri.conf.json#bundle.fileAssociations`: `.vstudio.json` (Owner) + `.svg` (Alternate). `tauri-plugin-single-instance` forwards argv → `file-open` event → `fs_read_path` → project apply. `tauri-plugin-deep-link` recognises `anchorworks://open?path=…` / `command/<id>` / `tool/<id>`.
- **T4** — `tauri-plugin-updater` configured with real pubkey + endpoint. `.github/workflows/release.yml` signs per-OS bundles on `v*` tags via `tauri-apps/tauri-action@v0`. The in-app prompt offers Install / **Skip this version** (`vs:updater-skipped` — the boot poll stays quiet for exactly that version; Help → Check for updates always prompts).
- **T5** — `package.json` scripts `build:web` / `build:native` / `build:all`; `.github/workflows/build.yml` runs the PWA on every push plus a native matrix on macos/ubuntu/windows-latest.
- **Window state** — `tauri-plugin-window-state` persists size / position / maximised per window label in the app-data dir and restores them on launch, replacing the hardcoded 1440×900 reopen.
- **File drag-and-drop** — `tauri.conf.json#app.windows[0].dragDropEnabled` is `false`. JSON takes no comments, so the reason lives here: with the default (`true`) Tauri swaps out WebView2's drag-drop handler on Windows, which strips the `File` entries from the page's HTML5 drop events, so dropping a file into the desktop app did nothing. Disabling it hands file drags back to the web view, where the window-level drop handler in `src/lib/io3.ts` receives them exactly as in the browser.

## Building native bundles locally (Docker)

The repo ships a reproducible Docker pipeline so you don't have to install WebKitGTK / GTK3 / AppIndicator on your host:

```bash
# One-time: image is ~1.6 GB (Ubuntu 22.04 + Rust 1.95 + Node 20 + WebKitGTK 4.1)
docker build -f docker/build-linux.Dockerfile -t anchorworks-builder .

# Then per-bundle:
mkdir -p out
docker run --rm \
  -v "$PWD":/work \
  -v "$PWD/out":/out \
  -e TAURI_SIGNING_PRIVATE_KEY="$(cat .tauri/anchorworks.key)" \
  -e TAURI_SIGNING_PRIVATE_KEY_PASSWORD="" \
  -e HOST_UID="$(id -u)" -e HOST_GID="$(id -g)" \
  anchorworks-builder
```

Output (`out/`):
- `Anchorworks_0.23.0_amd64.deb` (8.9 MB) + `.sig` — Debian / Ubuntu
- `Anchorworks-0.23.0-1.x86_64.rpm` (8.9 MB) + `.sig` — Fedora / RHEL / openSUSE
- `Anchorworks_0.23.0_amd64.AppImage` (88.0 MB) + `.sig` — distro-agnostic
- `latest.json` — updater manifest the in-app plugin polls

Signing keys live in `.tauri/` (gitignored; only `.pub` is committed). Generate yours via:

```bash
cargo tauri signer generate -w .tauri/anchorworks.key --password ""
# then paste the .pub contents into tauri.conf.json#plugins.updater.pubkey
```

### Windows cross-compile from Linux

The same docker pattern produces a Windows installer + portable .exe via
`cargo-xwin` (auto-fetches Microsoft's MSVC SDK + CRT, accepts the
distribution license inline):

```bash
docker build -f docker/build-windows.Dockerfile -t anchorworks-builder-win .
mkdir -p out-win
docker run --rm \
  -v "$PWD":/work \
  -v "$PWD/out-win":/out \
  -e TAURI_SIGNING_PRIVATE_KEY="$(cat .tauri/anchorworks.key)" \
  -e TAURI_SIGNING_PRIVATE_KEY_PASSWORD="" \
  -e HOST_UID="$(id -u)" -e HOST_GID="$(id -g)" \
  anchorworks-builder-win
```

Output (`out-win/`):
- `Anchorworks_0.23.0_x64-setup.exe` (~5.7 MB) — NSIS installer
- `Anchorworks_0.23.0_x64-setup.exe.sig` — updater-side minisign
- `anchorworks.exe` (~17 MB) — portable PE32+ binary
- `latest-windows.json` — updater manifest for Windows

Two caveats vs. the Windows runner in `release.yml`:
- **Authenticode code-signing** is skipped here (it needs `signtool.exe`
  or `osslsigncode` + your codesign cert). The minisign updater signature
  still works; users just see the SmartScreen prompt on first run.
- **MSI bundle** is not produced — WiX needs Windows. NSIS (.exe) is the
  cross-platform output. The CI matrix produces both.

macOS `.dmg` still needs a macOS host (no cross-compile path exists today
because Apple's signing tooling is macOS-only). The `release.yml`
workflow handles all three OSes in a matrix on every `v*` tag.

## What this is *not*

- The web/PWA build does **not** call Windows COM automation, native printer drivers, or any OS-specific APIs.
- Plotter integration on the web path uses **Web Serial API** (browser-managed USB ports), cross-platform.
- Printer integration on the web path uses **`window.print()`** which delegates to the OS print dialog, cross-platform.
- The Tauri build (T1+) additionally supports native printer queues and native serial ports — but the codebase keeps the web path working so the PWA install stays viable.

## License

MIT for this scaffold. Lucide icons under ISC. Fabric.js under MIT.
