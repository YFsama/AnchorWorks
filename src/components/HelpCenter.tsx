import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  X, Search, Sparkles, Compass, MousePointer2, PenTool, Layers as LayersIcon,
  Palette, Type, Wand2, Image as ImageIcon, FileText, Send, Printer, Save,
  Keyboard, Accessibility, BookOpen, Settings, Eye, Cloud, Sticker,
  type LucideIcon,
} from 'lucide-react';
import { useEditor } from '../store/editor';
import { useT } from '../lib/i18n';
import { useEscapeClose } from '../lib/hooks/useEscapeClose';
import { useFocusRestore } from '../lib/hooks/useFocusRestore';

/**
 * Help Center
 * ---------------------------------------------------------------
 * The in-app reference for every visible feature in Anchorworks.
 * Opens via Help menu → Help Center…, the Command Palette, or F1.
 *
 * Structure: left rail = category-grouped topic list with a fuzzy
 * search input. Right pane = a long-form body for the selected
 * topic with inline <kbd> chips for shortcut references.
 *
 * Topics are deliberately co-located in this file as plain React
 * fragments — they're prose, not data, and embedding the markup
 * lets us mix <kbd>, <strong>, and <ul> naturally without a
 * markdown renderer dependency.
 */

interface Topic {
  id: string;
  category: string;
  title: string;
  /** Plain-text keywords that the fuzzy search also scans. Wrapped in t()
   *  with the whole space-separated group as a single key: the zh entry is
   *  a space-separated list of Chinese search terms, so the substring
   *  matcher hits in either language with no splitting logic here (and the
   *  static dead-key guard sees one plain literal per topic). */
  keywords?: string;
  body: () => React.ReactNode;
}

/**
 * A keyboard chip — mirrors the look of the Kbd component in
 * MenuBar / CommandPalette but renders a single key fragment so
 * topic bodies can drop them inline.
 */
function Kbd({ children }: { children: React.ReactNode }) {
  return (
    <kbd
      className="inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 mx-0.5 rounded bg-panel3 border border-border text-[10px] font-medium font-mono text-ink leading-none tabular-nums align-middle"
    >
      {children}
    </kbd>
  );
}

function P({ children }: { children: React.ReactNode }) {
  return <p className="text-sm text-ink/90 leading-relaxed">{children}</p>;
}

function H({ children }: { children: React.ReactNode }) {
  // h3 — follows the dialog's h2 title without skipping a level (axe
  // heading-order); styled as a small field label regardless of level.
  return (
    <h3 className="field-label text-[11px] font-semibold mt-5 mb-2">
      {children}
    </h3>
  );
}

function UL({ children }: { children: React.ReactNode }) {
  return (
    <ul className="list-disc pl-5 space-y-1 text-sm text-ink/85 leading-relaxed">
      {children}
    </ul>
  );
}

function Note({ children }: { children: React.ReactNode }) {
  return (
    <div className="mt-3 px-3 py-2 rounded bg-panel2 border border-border text-xs text-muted leading-relaxed">
      {children}
    </div>
  );
}

/**
 * Build the topic list. Category labels, titles and the keyword groups are
 * translated via the provided `t` so the rail and the search follow the
 * user's language; the body prose stays in English (translation is out of
 * scope for the help text itself).
 */
function buildTopics(t: (k: string) => string): Topic[] {
  return [
    // ------------- Getting started -------------
    {
      id: 'welcome',
      category: t('Getting started'),
      title: t('Welcome'),
      keywords: t('intro overview start'),
      body: () => (
        <>
          <P>
            Anchorworks is a browser-native vector editor for designers, illustrators,
            and makers. It pairs a Fabric.js canvas with an AI assistant that can see what
            you're drawing and help shape it — laying out icons, recolouring palettes,
            running boolean operations, or producing G-code for a pen plotter sitting on
            your desk. Everything happens locally in the browser: your work stays in your
            tab unless you explicitly export or send it.
          </P>
          <H>What's in the box</H>
          <UL>
            <li>A modern shape, pen, pencil and text toolset with snap, smart guides and rulers</li>
            <li>Boolean path operations, compound paths, anchor editing and clipping masks</li>
            <li>Gradients, shadows, SVG filters, pattern fills and a quick contrast checker</li>
            <li>Layers, artboards, symbols and a built-in asset library</li>
            <li>Import / export for SVG, PNG, JPG, PDF (vector or raster), DXF and JSON</li>
            <li>Direct output to pen plotters and cutters via G-code, HP-GL and Web Serial</li>
            <li>An AI assistant with vision, custom skills, and optional MCP servers</li>
          </UL>
          <H>Where to go next</H>
          <P>
            Read <strong>Workspace tour</strong> if you've never used a vector editor like this
            before — it walks you through the menu bar, the left toolbar, the right inspector
            stack, and the canvas itself. Then jump to <strong>First drawing</strong> for a
            five-minute hands-on. The rest of this Help Center is organised topic-by-topic
            so you can dip in when you need a specific feature.
          </P>
          <Note>
            You can reopen this Help Center at any time with <Kbd>F1</Kbd>, from the
            <strong> Help</strong> menu, or via the Command Palette (<Kbd>Ctrl</Kbd><Kbd>K</Kbd>).
          </Note>
        </>
      ),
    },
    {
      id: 'workspace',
      category: t('Getting started'),
      title: t('Workspace tour'),
      keywords: t('ui layout panels menu'),
      body: () => (
        <>
          <P>
            The workspace has four regions. Across the top is the <strong>menu bar</strong>:
            File, Edit, View, Document and Help drop-downs on the left, then your
            grid / snap / guides / <strong>anchor</strong> cluster (the segmented control
            with the four toggles), and on the right the save indicator, zoom readout,
            Plotter / Print / Export / AI buttons and the language switcher. The fourth
            toggle — Anchor — turns on anchor snap, which snaps a drag to neighbouring
            objects' corners, edge midpoints, and path anchors.
          </P>
          <P>
            Down the left edge sits the <strong>toolbar</strong>. Each tool has a single-letter
            shortcut shown in its tooltip — <Kbd>V</Kbd> for Select, <Kbd>R</Kbd> for
            Rectangle, <Kbd>P</Kbd> for Pen, and so on. Tools that have variants (the
            shape group, for example) reveal additional options on the right when active.
          </P>
          <P>
            The <strong>canvas</strong> dominates the middle. Rulers run along the top and left;
            a status bar runs along the bottom showing cursor position, zoom level,
            active tool, and the grid / snap / guides state. Drop SVGs, PNGs or JPEGs
            anywhere on the canvas to import them.
          </P>
          <P>
            The right-hand <strong>inspector stack</strong> holds every contextual panel:
            Properties, Align &amp; Distribute, Artboards, Symbols, Layers,
            <strong> Inspect</strong>, and Assets. Each is collapsible — only what you
            need stays expanded. The <em>Inspect</em> panel (new since Wave 9) reports
            live document stats: object counts by type, total path length, area, an
            estimated SVG size, the union bounding box, and the dominant palette.
            On a narrow screen (under 900 px wide) the inspector slides off and a
            floating <em>Tools</em> button surfaces it as a sheet.
          </P>
          <H>Modal surfaces</H>
          <P>
            Dialogs like Document Settings, Print, Plotter, Templates, Shortcuts and
            this Help Center open above the canvas at <Kbd>z-50</Kbd> with a dim
            backdrop. Press <Kbd>Esc</Kbd> to close them — except when you have a
            canvas selection, in which case <Kbd>Esc</Kbd> deselects first.
          </P>
        </>
      ),
    },
    {
      id: 'first-drawing',
      category: t('Getting started'),
      title: t('First drawing'),
      keywords: t('tutorial hello'),
      body: () => (
        <>
          <P>
            Let's make something in five minutes. Press <Kbd>R</Kbd> to grab the rectangle
            tool, then drag on the canvas to draw a box. Hold <Kbd>Shift</Kbd> while
            dragging to constrain to a square. Release, then press <Kbd>V</Kbd> to switch
            back to Select.
          </P>
          <P>
            Click the box. The Properties panel on the right lights up with its fill,
            stroke, opacity, transform fields and arrange buttons. Click the fill swatch
            to open the color picker; pick something bright. Notice the stroke can be set
            independently — and there's an Advanced color picker if you need precise HSL,
            HEX or eyedropper picks.
          </P>
          <P>
            Press <Kbd>E</Kbd> for the ellipse tool and draw a circle that overlaps the
            box. Select both (drag a marquee, or click one and Shift-click the other),
            then open <strong>Align &amp; Distribute</strong> in the right rail and hit
            <em> Pathfinder → Union</em>. The two shapes merge into one path.
          </P>
          <P>
            Try a quick polish: open the <strong>Drop shadow</strong> section in the
            Properties panel, enable it, and dial in 8 px blur with a 4 px offset.
            Then press <Kbd>Ctrl</Kbd><Kbd>S</Kbd> to export the result as an SVG.
          </P>
          <P>
            That's the loop — pick a tool, draw, refine in the inspector, combine and
            export. The rest of this Help Center fills in the details.
          </P>
        </>
      ),
    },

    // ------------- Tools -------------
    {
      id: 'tool-select',
      category: t('Tools'),
      title: t('Select tool'),
      keywords: t('pointer arrow move resize'),
      body: () => (
        <>
          <P>
            The <strong>Select</strong> tool (<Kbd>V</Kbd>) is your default pointer.
            Click any object to select it, or drag an empty area of the canvas to
            marquee-select multiple objects. Shift-click toggles individual objects
            into and out of the selection.
          </P>
          <H>Moving and resizing</H>
          <P>
            Drag a selected object to move it. The corner and edge handles resize;
            hold <Kbd>Shift</Kbd> on a corner handle to preserve aspect ratio. The
            rotation handle sits just above the top-center handle — drag it to rotate,
            holding <Kbd>Shift</Kbd> to snap to 15° increments. Arrow keys nudge by
            1 px; <Kbd>Shift</Kbd>+arrow nudges by 10 px.
          </P>
          <H>Marquee &amp; multi-select</H>
          <P>
            A drag that starts in empty space draws a marquee. When you have two or
            more objects selected, the Align &amp; Distribute panel becomes active and
            the Pathfinder buttons (Union, Subtract, Intersect, Exclude) light up.
          </P>
          <H>Context menu</H>
          <P>
            Right-click any object to bring up the canvas context menu — quick access
            to Cut / Copy / Paste, Duplicate, Bring Forward / Send Backward, Group /
            Ungroup, and Delete. The same actions are reachable from the keyboard
            (<Kbd>Ctrl</Kbd><Kbd>C</Kbd>, <Kbd>Ctrl</Kbd><Kbd>D</Kbd>, <Kbd>Delete</Kbd>).
          </P>
        </>
      ),
    },
    {
      id: 'tool-shapes',
      category: t('Tools'),
      title: t('Shape tools'),
      keywords: t('rectangle ellipse line polygon star'),
      body: () => (
        <>
          <P>
            Anchorworks ships four primitive shape tools:
            <strong> Rectangle</strong> (<Kbd>R</Kbd>),
            <strong> Ellipse</strong> (<Kbd>E</Kbd>),
            <strong> Line</strong> (<Kbd>L</Kbd>), and
            <strong> Polygon</strong> (<Kbd>G</Kbd>).
            Each works the same way — pick the tool, drag from one corner of the
            shape's bounding box to the opposite corner, then release.
          </P>
          <H>Modifiers</H>
          <UL>
            <li><Kbd>Shift</Kbd> while dragging — constrain to a square / circle / 45° line</li>
            <li><Kbd>Alt</Kbd> while dragging — draw from center outwards</li>
            <li>For Polygon, drag radius then release; sides default to 6 and can be edited in Properties afterwards</li>
          </UL>
          <H>After the draw</H>
          <P>
            The current fill and stroke (set in the Properties panel before drawing)
            are applied automatically. Switch to the Select tool (<Kbd>V</Kbd>) to fine-tune
            position, size, fill, stroke width, opacity, blend mode, drop shadow, and
            corner rounding (for rectangles).
          </P>
          <H>Converting to a path</H>
          <P>
            Run a boolean op (Pathfinder → Union with itself, for example) or pick
            <em> Convert to Path </em>from the context menu to turn a primitive into an
            editable path. After that, the <strong>Anchor edit</strong> mode unlocks
            full bezier control over every node.
          </P>
        </>
      ),
    },
    {
      id: 'tool-pen',
      category: t('Tools'),
      title: t('Pen tool'),
      keywords: t('bezier path nodes anchors'),
      body: () => (
        <>
          <P>
            The <strong>Pen</strong> (<Kbd>P</Kbd>) is the precise way to build paths.
            Click to place a corner anchor; click-and-drag to place a smooth anchor
            with bezier handles. The handles set the slope of the curve into and out
            of that anchor.
          </P>
          <H>Workflow</H>
          <UL>
            <li>Click once to start the path</li>
            <li>Click successive points; drag to curve through them</li>
            <li>Click the original anchor to close the path</li>
            <li>Press <Kbd>Enter</Kbd> or switch tools to finish an open path</li>
            <li>Press <Kbd>Esc</Kbd> to discard the current path mid-draw</li>
          </UL>
          <H>Hold modifiers</H>
          <P>
            <Kbd>Shift</Kbd> snaps the new segment to 45° angles. <Kbd>Alt</Kbd> on an
            existing handle breaks the smooth tangent so the in-handle and out-handle
            can move independently.
          </P>
          <Note>
            Once a pen path exists, switch to <strong>Anchor edit</strong> (in the
            Properties panel of the selected path) to move individual nodes, drag
            their handles, insert new anchors on a segment, or delete anchors. This
            is the same surface used for shapes converted to paths.
          </Note>
        </>
      ),
    },
    {
      id: 'tool-pencil',
      category: t('Tools'),
      title: t('Pencil tool'),
      keywords: t('freehand brush draw'),
      body: () => (
        <>
          <P>
            The <strong>Pencil</strong> (<Kbd>B</Kbd>) is a freehand drawing tool that
            samples your pointer's position and emits a smoothed path. It's great for
            sketching, hand-lettering, signatures, or stroking on top of a traced
            image.
          </P>
          <H>Pressure sensitivity</H>
          <P>
            On a pressure-aware stylus (Apple Pencil, Wacom, Surface Pen) the
            pencil widens and tapers based on stylus pressure — see
            <em> Pressure brush </em>under Drawing &amp; paths. The current fill
            color is used as the stroke color; stroke width is set by your
            Properties panel before you start drawing.
          </P>
          <H>Smoothing</H>
          <P>
            Anchorworks applies adaptive smoothing as you draw, so a shaky line
            still produces a clean bezier path with a reasonable anchor count. After
            you release, switch to <strong>Anchor edit</strong> if you want to clean
            up individual nodes by hand.
          </P>
        </>
      ),
    },
    {
      id: 'tool-eraser',
      category: t('Tools'),
      title: t('Eraser tool'),
      keywords: t('remove rub delete'),
      body: () => (
        <>
          <P>
            The <strong>Eraser</strong> (<Kbd>X</Kbd>) removes whatever you drag over.
            Unlike a destructive raster eraser, it works at the object level: paths,
            shapes, and groups touching the eraser's brush are deleted in one
            operation, then pushed to history so <Kbd>Ctrl</Kbd><Kbd>Z</Kbd> brings
            them back.
          </P>
          <H>Brush size</H>
          <P>
            Use <Kbd>+</Kbd> and <Kbd>-</Kbd> while the eraser is active to grow or
            shrink the brush. The current size is shown in the eraser HUD that floats
            near the cursor. The AI can also set it via the <code>set_eraser_size</code>
            skill, e.g. "set my eraser to 40 px".
          </P>
          <Note>
            The eraser is non-destructive in the sense that it never modifies path
            geometry — it removes whole objects. For sub-object erasing, convert your
            shape to a path, then use <strong>Subtract</strong> from the Pathfinder.
          </Note>
        </>
      ),
    },
    {
      id: 'tool-text',
      category: t('Tools'),
      title: t('Text tool'),
      keywords: t('type font label heading'),
      body: () => (
        <>
          <P>
            The <strong>Text</strong> tool (<Kbd>T</Kbd>) drops a text object at the
            click point. Double-click any text object to enter edit mode and retype.
            Press <Kbd>Esc</Kbd> or click elsewhere to commit.
          </P>
          <H>Styling text</H>
          <P>
            With a text object selected, the Properties panel reveals a <strong>Font</strong>
            section: family, weight, size, line height, alignment, and letter spacing.
            See <em>Fonts &amp; uploads</em> and the <em>Character panel</em> topic
            for the full set.
          </P>
          <H>Text on a path</H>
          <P>
            Select a text object and a path together, then look for the
            <em> Text on path </em>option in Properties. The text flows along the path's
            stroke direction. Edit the path afterwards and the text re-flows.
          </P>
        </>
      ),
    },
    {
      id: 'tool-hand',
      category: t('Tools'),
      title: t('Hand tool'),
      keywords: t('pan move viewport'),
      body: () => (
        <>
          <P>
            The <strong>Hand</strong> tool (<Kbd>H</Kbd>) pans the canvas. More usefully,
            hold <Kbd>Space</Kbd> from any other tool to temporarily switch to Hand —
            release to snap back to your prior tool. This is the Photoshop / Illustrator
            / Figma convention.
          </P>
          <P>
            On laptop trackpads, a two-finger drag also pans regardless of the active
            tool. On touch devices, a one-finger drag (when starting in empty canvas)
            pans; pinch zooms.
          </P>
        </>
      ),
    },
    {
      id: 'tool-zoom',
      category: t('Tools'),
      title: t('Zoom tool'),
      keywords: t('magnify scale view'),
      body: () => (
        <>
          <P>
            The <strong>Zoom</strong> tool (<Kbd>Z</Kbd>) magnifies on click — hold
            <Kbd>Alt</Kbd> to zoom out instead. Drag a marquee to zoom to a specific
            region. The menu bar's zoom readout is also clickable and triggers
            <em> Fit to page </em>(<Kbd>Ctrl</Kbd><Kbd>0</Kbd>).
          </P>
          <H>Keyboard shortcuts (work from any tool)</H>
          <UL>
            <li><Kbd>Ctrl</Kbd><Kbd>=</Kbd> — zoom in</li>
            <li><Kbd>Ctrl</Kbd><Kbd>-</Kbd> — zoom out</li>
            <li><Kbd>Ctrl</Kbd><Kbd>0</Kbd> — fit page to viewport</li>
          </UL>
          <P>
            Mouse-wheel scrolling zooms by default; hold <Kbd>Shift</Kbd> to scroll
            horizontally instead. Pinch on a trackpad always zooms.
          </P>
        </>
      ),
    },

    // ------------- Drawing & paths -------------
    {
      id: 'bezier',
      category: t('Drawing & paths'),
      title: t('Bezier handles'),
      keywords: t('curves smooth tangent control'),
      body: () => (
        <>
          <P>
            Every smooth anchor on a path has two <strong>bezier handles</strong> — one
            governing how the curve arrives, one governing how it leaves. Anchorworks
            shows them as a pair of round handles tethered to the anchor by a guide line.
          </P>
          <H>Editing</H>
          <P>
            Enter <strong>Anchor edit</strong> mode on a path. Drag a handle to change the
            curve's slope and depth. By default the two handles of a smooth anchor are
            mirrored (a true tangent). Hold <Kbd>Alt</Kbd> while dragging to break the
            mirror — you can then move each handle independently, producing a corner
            with curved approach and departure on either side.
          </P>
          <H>Corner vs. smooth</H>
          <P>
            Click an anchor to toggle between corner and smooth. A corner anchor has
            no handles (or zero-length handles); a smooth anchor has paired handles.
            Toggling preserves the path's overall shape as best it can.
          </P>
          <Note>
            Handles only show when the path is in anchor-edit mode. If you don't see
            them, double-click the path or click <em>Edit anchors</em> in the
            Properties panel.
          </Note>
        </>
      ),
    },
    {
      id: 'anchor-edit',
      category: t('Drawing & paths'),
      title: t('Anchor edit'),
      keywords: t('nodes path editing'),
      body: () => (
        <>
          <P>
            <strong>Anchor edit</strong> is how you reshape an existing path node-by-node.
            Select any path or converted shape, then click <em>Edit anchors</em> in the
            Properties panel (or double-click the path).
          </P>
          <H>Operations</H>
          <UL>
            <li>Click an anchor to select it; Shift-click to add to selection</li>
            <li>Drag selected anchors to move them</li>
            <li>Click on an empty segment to insert a new anchor at that point</li>
            <li>Select an anchor and press <Kbd>Delete</Kbd> to remove it (the path re-curves around the gap)</li>
            <li>Drag the handles to change curvature; <Kbd>Alt</Kbd>-drag to break the tangent</li>
          </UL>
          <H>Exiting</H>
          <P>
            Press <Kbd>Esc</Kbd>, switch tools, or click outside the path to leave anchor
            mode. Every change is pushed to history as a single step.
          </P>
        </>
      ),
    },
    {
      id: 'boolean',
      category: t('Drawing & paths'),
      title: t('Boolean operations'),
      keywords: t('union subtract intersect exclude pathfinder'),
      body: () => (
        <>
          <P>
            The <strong>Pathfinder</strong> section in the Align &amp; Distribute panel
            offers four boolean operations on two or more selected paths:
          </P>
          <UL>
            <li><strong>Union</strong> — merge into a single outline (the silhouette of the combined shapes)</li>
            <li><strong>Subtract</strong> — remove the top shape from the bottom</li>
            <li><strong>Intersect</strong> — keep only the overlapping area</li>
            <li><strong>Exclude</strong> — keep everything except the overlapping area</li>
          </UL>
          <H>Stacking order matters</H>
          <P>
            <strong>Subtract</strong> uses the top object as the "cutter" and the bottom
            as the "base". Use <em>Bring Forward</em> / <em>Send Backward</em> (or
            <Kbd>Ctrl</Kbd><Kbd>]</Kbd> / <Kbd>Ctrl</Kbd><Kbd>[</Kbd>) to fix the order
            before running the op.
          </P>
          <H>What you get back</H>
          <P>
            All four operations return a single new path that inherits the bottom-most
            object's fill and stroke. The originals are removed. Undo
            (<Kbd>Ctrl</Kbd><Kbd>Z</Kbd>) restores them.
          </P>
          <Note>
            Booleans only work on closed paths. If the op silently does nothing,
            check that both inputs are paths (not text or images), and that they
            actually overlap.
          </Note>
        </>
      ),
    },
    {
      id: 'compound',
      category: t('Drawing & paths'),
      title: t('Compound paths'),
      keywords: t('holes subpath donut'),
      body: () => (
        <>
          <P>
            A <strong>compound path</strong> is one path made of multiple sub-paths,
            most often used to punch holes — think of the letter "O" or a donut shape.
            Inner sub-paths run counter-clockwise relative to the outer's clockwise
            direction, and the renderer treats them as voids.
          </P>
          <H>Making one</H>
          <P>
            Select two stacked closed paths and run <strong>Subtract</strong> from the
            Pathfinder. The result is a compound path that retains the cut-out as a
            true hole rather than a fill on top.
          </P>
          <H>Editing</H>
          <P>
            Enter <strong>Anchor edit</strong> on the compound — every sub-path's nodes
            are visible together. You can reshape any of them; the hole topology stays
            valid as long as you don't make sub-paths cross.
          </P>
        </>
      ),
    },
    {
      id: 'clip',
      category: t('Drawing & paths'),
      title: t('Clip masks'),
      keywords: t('mask crop hide'),
      body: () => (
        <>
          <P>
            A <strong>clip mask</strong> hides the parts of an object that fall outside a
            mask shape. Anchorworks supports clip-paths on any object, including
            imported images.
          </P>
          <H>Applying</H>
          <P>
            Select the object you want to clip and the shape you want to use as a mask
            (the mask shape on top). From the right-click context menu choose
            <em> Make Clipping Mask</em>. The mask shape becomes invisible and the lower
            object is clipped to its silhouette.
          </P>
          <H>Releasing</H>
          <P>
            Select the clipped object and choose <em>Release Clipping Mask</em>. The
            original mask shape returns to the canvas as an editable path.
          </P>
          <Note>
            Clip masks export cleanly to SVG via <code>&lt;clipPath&gt;</code>. PDF
            export also preserves them. DXF and G-code outputs flatten the clip first.
          </Note>
        </>
      ),
    },

    // ------------- Styling -------------
    {
      id: 'fill-stroke',
      category: t('Styling'),
      title: t('Fill & stroke'),
      keywords: t('color paint outline width'),
      body: () => (
        <>
          <P>
            The <strong>Appearance</strong> section of the Properties panel sets the
            fill and stroke for the current selection — or, when nothing is selected,
            the defaults for the next shape you draw. The two large swatches at the top
            are click-to-pick.
          </P>
          <H>Swatches palette</H>
          <P>
            Below the pickers, the <em>Swatches</em> row shows recent and pinned colors.
            Click to apply as fill; <Kbd>Alt</Kbd>-click to apply as stroke. Right-click
            a swatch to remove it. Use <em>Add current fill</em> to pin the active fill
            color into the palette.
          </P>
          <H>Stroke width &amp; opacity</H>
          <P>
            Adjust <strong>Stroke W</strong> for stroke thickness and <strong>Opacity</strong>
            for the whole object (both fill and stroke). For per-channel alpha, use the
            color picker — it supports RGBA and HSLA.
          </P>
          <H>Advanced stroke</H>
          <P>
            The Advanced stroke section adds dash style (solid / dashed / dotted),
            line cap (butt / round / square), and line join (miter / round / bevel).
            These map directly to SVG stroke attributes on export.
          </P>
        </>
      ),
    },
    {
      id: 'gradients',
      category: t('Styling'),
      title: t('Gradients'),
      keywords: t('linear radial stops'),
      body: () => (
        <>
          <P>
            The <strong>Gradient</strong> section converts the fill of the current
            selection from a solid color into a multi-stop gradient. Pick a
            <em> Mode </em>(Linear or Radial), add stops as needed, and adjust the
            angle for linear gradients.
          </P>
          <H>Adding stops</H>
          <P>
            Each stop is a color + offset (0–1). Click <em>Add stop</em> to insert one
            at the current cursor position in the gradient strip. Click
            <em> Remove stop </em>to delete the active stop. A minimum of two stops is
            required.
          </P>
          <H>AI-generated gradients</H>
          <P>
            Ask the AI assistant for "a warm sunset gradient on the selected shape"
            and it will call the <code>apply_gradient</code> skill with appropriate
            stops. You can keep iterating ("more orange", "less yellow") and the
            gradient is updated in place.
          </P>
        </>
      ),
    },
    {
      id: 'shadows',
      category: t('Styling'),
      title: t('Drop shadows'),
      keywords: t('shadow-sm elevation depth'),
      body: () => (
        <>
          <P>
            The <strong>Drop shadow</strong> section adds a soft shadow under the current
            selection. Toggle the section on, then tune <em>Color</em>, <em>Blur</em>,
            <em> Offset X</em> and <em>Offset Y</em>. Negative offsets cast the shadow
            up and to the left.
          </P>
          <P>
            Shadows export to SVG as <code>&lt;feGaussianBlur&gt;</code> filters wrapped
            in <code>&lt;filter&gt;</code>. They render in PDF as well. For
            plotter / cutter output the shadow is dropped (it's not strokable).
          </P>
        </>
      ),
    },
    {
      id: 'filters',
      category: t('Styling'),
      title: t('SVG filters'),
      keywords: t('blur glow effects'),
      body: () => (
        <>
          <P>
            Beyond drop shadows, Anchorworks supports a small set of SVG filter
            effects — Gaussian blur, brightness / contrast, hue rotate, and saturate.
            Access them from the Properties panel when an object is selected; the
            filter parameters are sliders.
          </P>
          <P>
            Filters are layered: applying brightness on top of a blur composes both
            into the SVG <code>&lt;filter&gt;</code> chain. Toggle each filter off
            without losing its parameters; the values are preserved.
          </P>
          <Note>
            Heavy filters on large objects may show a tiny render lag — the canvas
            re-rasterizes the filtered region on every change. Apply once you're
            close to the final position.
          </Note>
        </>
      ),
    },
    {
      id: 'patterns',
      category: t('Styling'),
      title: t('Pattern fills'),
      keywords: t('tile pattern repeat texture'),
      body: () => (
        <>
          <P>
            Any image asset can be used as a repeating <strong>pattern fill</strong>.
            Drop an image into the Assets panel, then with a shape selected pick
            <em> Use as pattern fill </em>from the Properties panel.
          </P>
          <P>
            Patterns are anchored to the object's origin and tile in both directions.
            They scale with the object by default — flip to <em>Fixed</em> in
            Properties if you want the pattern to stay aligned to the canvas regardless
            of the host shape's size.
          </P>
        </>
      ),
    },
    {
      id: 'color-picker',
      category: t('Styling'),
      title: t('Color picker'),
      keywords: t('eyedropper hex hsl rgb'),
      body: () => (
        <>
          <P>
            Anchorworks ships a fast color picker and a more thorough
            <em> Advanced color picker </em>(reachable via the <em>Adv</em> button
            next to the swatch).
          </P>
          <H>Eyedropper</H>
          <P>
            On Chromium browsers the picker includes an eyedropper — click the
            crosshair icon, then click anywhere on the screen to sample that pixel.
            The sampled color is added to <em>Recent</em>. Firefox and Safari fall back
            to manual entry.
          </P>
          <H>Recent colors</H>
          <P>
            Each color you commit (via the picker or a swatch) is added to a recent-colors
            ring of 24. The ring is persistent across sessions.
          </P>
          <H>Suggest palette</H>
          <P>
            Press <em>Suggest palette</em> to generate a five-color set harmonious with
            your current fill — useful when you're picking an accent for an existing
            scheme.
          </P>
        </>
      ),
    },

    // ------------- Text -------------
    {
      id: 'fonts',
      category: t('Text'),
      title: t('Fonts & uploads'),
      keywords: t('font family upload otf ttf'),
      body: () => (
        <>
          <P>
            The font picker lists web-safe fonts plus any fonts you've uploaded for
            this session. Click <em>Upload</em> in the picker to add a <code>.woff</code>,
            <code>.woff2</code>, <code>.otf</code> or <code>.ttf</code> file. The font is
            loaded as a FontFace, registered globally, and immediately available.
          </P>
          <Note>
            Uploaded fonts live in the page only — they're not persisted across
            reloads. When you export to SVG, the text is preserved as
            <code> &lt;text&gt; </code>with the font-family name; the consumer needs
            access to the same font to render it correctly. To guarantee fidelity,
            outline the text first (right-click → <em>Convert to Paths</em>).
          </Note>
          <H>Searching</H>
          <P>
            The picker has a search box — type to filter the family list. The current
            font is shown at the top with a sample.
          </P>
        </>
      ),
    },
    {
      id: 'character',
      category: t('Text'),
      title: t('Character panel'),
      keywords: t('kerning leading tracking size'),
      body: () => (
        <>
          <P>
            The <strong>Character panel</strong> exposes fine-grained typographic
            controls beyond family and size: weight, line-height (leading), letter
            spacing (tracking), word spacing, font-style (italic), and decoration
            (underline / strikethrough).
          </P>
          <H>Per-character vs per-object</H>
          <P>
            By default these apply to the whole text object. Double-click into the
            text and select a range to apply attributes to just that range — useful
            for highlighting a single word.
          </P>
          <H>Vertical alignment</H>
          <P>
            For multi-line text objects, the panel includes top / center / bottom
            vertical alignment within the bounding box.
          </P>
        </>
      ),
    },
    {
      id: 'text-on-path',
      category: t('Text'),
      title: t('Text on path'),
      keywords: t('curve flow follow'),
      body: () => (
        <>
          <P>
            Place text along an arbitrary path (a circle, a wave, a custom curve).
            Select your text object and a path, right-click, and choose
            <em> Text on path</em>. The text re-flows along the path's direction.
          </P>
          <H>Adjusting</H>
          <UL>
            <li>Edit the path to re-flow the text automatically</li>
            <li>Adjust letter spacing in the Character panel to fit the curve length</li>
            <li>Right-click → <em>Release Text from Path</em> to undo</li>
          </UL>
          <P>
            On export the relationship is encoded as SVG's
            <code> &lt;textPath xlink:href&gt; </code>so it round-trips losslessly.
          </P>
        </>
      ),
    },
    {
      id: 'contrast',
      category: t('Text'),
      title: t('Contrast check'),
      keywords: t('wcag accessibility a11y'),
      body: () => (
        <>
          <P>
            The <strong>Contrast checker</strong> (in the right rail or via the
            Properties panel for a selected text object) reports the WCAG contrast
            ratio between two colors — typically your text color and the underlying
            background.
          </P>
          <H>Reading the result</H>
          <P>
            Ratios are reported on the 1:1 to 21:1 scale. The checker labels each
            against the four WCAG tiers: <strong>AA</strong>, <strong>AAA</strong>,
            <strong> AA Large</strong>, and <strong>AAA Large</strong>. A pass means
            your text would clear that tier for the body-text or large-text rules.
          </P>
          <H>Verdict band</H>
          <P>
            Below the numeric ratio, a coloured verdict band summarises:
            <em> Excellent</em>, <em>Good</em>, <em>Fair</em>, or <em>Fail</em>. Use it
            as a quick read before clicking through for the exact tier breakdown.
          </P>
        </>
      ),
    },

    // ------------- Layers & layout -------------
    {
      id: 'layers',
      category: t('Layers & layout'),
      title: t('Layers panel'),
      keywords: t('order visibility lock'),
      body: () => (
        <>
          <P>
            The <strong>Layers</strong> panel (right rail) lists every object on the
            canvas in stacking order, top-most first. Click a row to select that object;
            shift-click to add to the selection.
          </P>
          <H>Visibility &amp; lock</H>
          <P>
            Each row has a visibility eye and a lock icon. <em>Hide</em> removes the
            object from the canvas without deleting it; <em>Lock</em> keeps it visible
            but un-selectable. Both states are preserved in project files.
          </P>
          <H>Reordering</H>
          <P>
            Drag rows to reorder, or select an object and use
            <Kbd>Ctrl</Kbd><Kbd>]</Kbd> /
            <Kbd>Ctrl</Kbd><Kbd>[</Kbd> to move it forward / backward by one. Add
            <Kbd>Shift</Kbd> to jump all the way to front or back.
          </P>
          <H>Grouping</H>
          <P>
            Groups are shown as collapsible rows. Their child objects can still be
            selected individually with a double-click into the group.
          </P>
        </>
      ),
    },
    {
      id: 'artboards',
      category: t('Layers & layout'),
      title: t('Artboards'),
      keywords: t('pages multi page'),
      body: () => (
        <>
          <P>
            <strong>Artboards</strong> are multiple page regions on a single canvas.
            Use them to lay out a small icon set, a slide deck, or paired
            phone / desktop mocks side by side.
          </P>
          <H>Creating</H>
          <P>
            Open the <em>Artboards</em> panel and click <em>+ New</em>. Set the name,
            position (x / y) and size (width / height). Drag the artboard in the panel
            to reorder it; the on-canvas frame moves accordingly.
          </P>
          <H>Exporting</H>
          <P>
            The SVG / PNG / PDF exports include all artboards by default. To export
            just one, use the artboard row's <em>Export</em> shortcut. Each artboard
            becomes a top-level <code>&lt;g&gt;</code> in the SVG.
          </P>
        </>
      ),
    },
    {
      id: 'symbols',
      category: t('Layers & layout'),
      title: t('Symbols'),
      keywords: t('reusable component instance'),
      body: () => (
        <>
          <P>
            A <strong>symbol</strong> is a reusable component — like a button or an icon
            — that can be placed multiple times on the canvas. Edits to the symbol's
            master propagate to every instance.
          </P>
          <H>Creating one</H>
          <P>
            Select a group, then in the Symbols panel click <em>+ Create symbol</em>.
            Give it a name. The selection becomes the master and stays in place as the
            first instance.
          </P>
          <H>Placing instances</H>
          <P>
            Drag a symbol from the panel onto the canvas to drop an instance. Each
            instance can be scaled or rotated independently — but its internal geometry
            is shared. To break the link, right-click the instance and choose
            <em> Detach symbol</em>.
          </P>
        </>
      ),
    },
    {
      id: 'align',
      category: t('Layers & layout'),
      title: t('Align & distribute'),
      keywords: t('arrangement spacing equal'),
      body: () => (
        <>
          <P>
            Select two or more objects and the <strong>Align &amp; Distribute</strong>
            panel becomes active. Six align buttons cover the standard L / C / R and
            T / C / B alignments; two distribute buttons spread three-or-more objects
            with equal spacing horizontally or vertically.
          </P>
          <H>Anchor</H>
          <P>
            Alignment is computed against the union bounding box of the selection.
            Use the lock icon to switch the anchor to the canvas or to the active
            artboard instead.
          </P>
          <H>AI alignment</H>
          <P>
            Ask the AI assistant "Tidy up the alignment" and it calls the
            <code> align_objects </code>and <code>distribute_objects</code> skills in
            sequence — useful when you're cleaning up something dropped from
            elsewhere.
          </P>
        </>
      ),
    },
    {
      id: 'smart-guides',
      category: t('Layers & layout'),
      title: t('Smart guides'),
      keywords: t('snap alignment guide'),
      body: () => (
        <>
          <P>
            <strong>Smart guides</strong> are the pink lines that appear while dragging,
            showing alignment with other objects' edges and centers. Toggle them via
            the <em>Guides</em> pip in the menu bar, or in View settings.
          </P>
          <H>Snap-to-grid</H>
          <P>
            Independent of smart guides, <em>Snap</em> (also in the menu bar segmented
            control) snaps moves and resizes to the current grid. Adjust grid size in
            Document Settings.
          </P>
          <H>Smart guides vs snap</H>
          <P>
            They compose. With both enabled, a drag prefers a strong grid-snap when in
            range and falls back to smart-guide alignment with neighbouring objects
            otherwise.
          </P>
        </>
      ),
    },

    // ------------- Assets -------------
    {
      id: 'drag-drop',
      category: t('Assets'),
      title: t('Drag-drop import'),
      keywords: t('drop file svg png import'),
      body: () => (
        <>
          <P>
            Drop SVG, PNG, JPG, GIF or WEBP files anywhere on the canvas to import
            them. SVGs are imported as native vector groups (each path remains
            editable). Raster images are added as image objects you can resize and
            mask.
          </P>
          <H>Programmatic import</H>
          <P>
            Use <em>File → Open SVG / JSON…</em> for vector files, or
            <em> File → Import Image…</em> for rasters. JSON files are project state
            (see <em>Project files</em>).
          </P>
        </>
      ),
    },
    {
      id: 'image-trace',
      category: t('Assets'),
      title: t('Image trace'),
      keywords: t('vectorize raster convert'),
      body: () => (
        <>
          <P>
            Select an imported raster image and click <em>Trace</em> in the Assets
            panel. Anchorworks runs a marching-squares trace on the image's
            silhouette and adds the resulting polygon to the canvas.
          </P>
          <H>Tuning</H>
          <P>
            The default threshold is 50% luminance — pixels above it become path
            interior. Use the threshold slider in the dialog to tune. Heavier images
            may take a second or two to trace; the polygon is added once the worker
            finishes.
          </P>
          <Note>
            Image trace gives you one outline per contiguous region. For multi-color
            artwork, ask the AI assistant to "vectorize this image" — it can split
            the image into color regions and trace each one.
          </Note>
        </>
      ),
    },
    {
      id: 'trace-to-art',
      category: t('Assets'),
      title: t('Trace to Vector Art'),
      keywords: t('vectorize raster trace bitmap artwork colour layers'),
      body: () => (
        <>
          <P>
            <strong>Trace to Vector Art…</strong> (Document menu) converts a bitmap into
            editable vector art: the image is quantized into 2–8 colour clusters, every
            cluster becomes one filled path (holes knocked out automatically via the
            even-odd fill rule), and the whole set lands on the canvas as a single
            group named <em>Traced Art</em> — one undo step, members named by their hex
            colour in the Layers panel.
          </P>
          <H>Sources &amp; parameters</H>
          <P>
            The source is either the selected canvas image (the artwork is inserted
            at the same place and size, original untouched — a rotated source
            needs manual alignment afterwards) or an uploaded PNG / JPEG / WebP.
            Set the colour count, a detail preset (coarse / medium / fine), the
            smallest region to keep (1–10 mm), and optionally a final output width —
            empty keeps the source size.
          </P>
          <Note>
            <strong>Trace</strong> previews the colour layers before anything touches
            the document; <strong>Insert as artwork</strong> places them. The bitmap
            cut-line tracer in <em>Cut Contour</em> remains the tool for blade paths —
            this one is for art.
          </Note>
        </>
      ),
    },
    {
      id: 'assets-library',
      category: t('Assets'),
      title: t('Asset library'),
      keywords: t('pinned reuse images'),
      body: () => (
        <>
          <P>
            The <strong>Assets</strong> panel keeps thumbnails of every image you've
            imported. Click a thumbnail to drop a fresh instance onto the canvas at
            its native size. Right-click a thumbnail to remove it from the library.
          </P>
          <P>
            Assets are stored in the project file and survive autosave / restore. Use
            them for things you'll reuse across artboards — logos, icons, photo
            placeholders.
          </P>
        </>
      ),
    },

    // ------------- Templates -------------
    {
      id: 'templates',
      category: t('Templates'),
      title: t('Built-in templates'),
      keywords: t('starter preset new from'),
      body: () => (
        <>
          <P>
            Templates jump-start a new document with sensible defaults. From the
            <em> File </em>menu pick <em>New from Template…</em> or, from an empty
            canvas, click the same option in the Command Palette
            (<Kbd>Ctrl</Kbd><Kbd>K</Kbd> → <em>New from Template</em>).
          </P>
          <H>What's in a template</H>
          <P>
            Each template seeds the canvas with a layout, a colour palette, sample
            text, and the right page size — Instagram post, A4 portrait, business
            card, social banner, and a few others.
          </P>
          <Note>
            Templates replace the current canvas without prompting. Save your work
            first (<Kbd>Ctrl</Kbd><Kbd>Shift</Kbd><Kbd>S</Kbd>) if you don't want to
            lose it.
          </Note>
        </>
      ),
    },

    // ------------- AI assistant -------------
    {
      id: 'ai-setup',
      category: t('AI assistant'),
      title: t('AI setup'),
      keywords: t('api key anthropic configure'),
      body: () => (
        <>
          <P>
            Click the orange <strong>AI</strong> button (top-right) to open the
            assistant panel. Before the first conversation you'll need to drop in an
            Anthropic API key — click the <em>Settings</em> tab inside the panel and
            paste your key. It's stored in the browser's local storage and never
            leaves your device except as request headers to Anthropic.
          </P>
          <H>Model</H>
          <P>
            The model field accepts any Claude model alias (the default Sonnet works
            well). You can also set a custom <em>Base URL</em> if you proxy requests
            via your own gateway.
          </P>
          <H>Privacy</H>
          <P>
            With the default configuration, only the messages you type and the
            (optional) canvas snapshot are sent to Anthropic. Toggle off
            <em> Enable vision </em>to keep the canvas private.
          </P>
        </>
      ),
    },
    {
      id: 'ai-vision',
      category: t('AI assistant'),
      title: t('AI vision'),
      keywords: t('screenshot canvas see image'),
      body: () => (
        <>
          <P>
            When <em>Vision</em> is on, the assistant receives a PNG snapshot of your
            canvas with each message. This lets it reason about layout, balance, colour,
            and overlap — the things it would otherwise be blind to.
          </P>
          <H>What it costs</H>
          <P>
            Snapshots are sent at a downscaled resolution (max ~1024 px on the longest
            edge) to stay within Anthropic's image-token budget. Even so, vision
            requests cost a little more than text-only. Turn it off for plain skill
            invocations ("undo my last 5 changes", "set my fill to red").
          </P>
          <H>What the assistant sees</H>
          <P>
            Exactly what you see on-screen: artboards, layers (visible ones), the active
            selection's bounding box, smart guides, and the grid (if visible). It does
            not see your file system, your other tabs, or any browser history.
          </P>
        </>
      ),
    },
    {
      id: 'ai-skills',
      category: t('AI assistant'),
      title: t('Tools & skills'),
      keywords: t('mcp skill registered'),
      body: () => (
        <>
          <P>
            <strong>Skills</strong> are concrete actions the assistant can take. Each
            skill is registered with a JSON schema; the model decides when to call them
            based on your message. The complete list is in the
            <em> MCP / Skills </em>tab of the AI panel.
          </P>
          <H>Built-in skills</H>
          <UL>
            <li><code>align_objects</code>, <code>distribute_objects</code> — layout</li>
            <li><code>set_fill</code>, <code>set_stroke</code>, <code>apply_gradient</code>, <code>apply_shadow</code> — styling</li>
            <li><code>boolean_op</code> — pathfinder operations</li>
            <li><code>group_selection</code>, <code>ungroup_selection</code>, <code>duplicate_selection</code>, <code>delete_selection</code> — structure</li>
            <li><code>resize_canvas</code>, <code>set_background</code> — document</li>
            <li><code>show_toast</code> — surface a notification</li>
          </UL>
          <P>
            All skills are deterministic, type-checked, and run synchronously. They
            cannot reach outside the canvas (no network, no file system).
          </P>
        </>
      ),
    },
    {
      id: 'mcp',
      category: t('AI assistant'),
      title: t('MCP servers'),
      keywords: t('model context protocol external'),
      body: () => (
        <>
          <P>
            <strong>MCP</strong> (Model Context Protocol) lets you plug in remote tool
            servers that the assistant can call. Add a server URL in the
            <em> MCP / Skills </em>tab — Anchorworks fetches the server's tool
            manifest and exposes the tools to Claude on its next call.
          </P>
          <H>Typical uses</H>
          <UL>
            <li>Fetch real-time data (weather, currency rates) for data-driven layouts</li>
            <li>Lookup design tokens from your team's Figma file or token store</li>
            <li>Call a private illustration model for raster generation</li>
          </UL>
          <H>Health checks</H>
          <P>
            Each server has a <em>Test</em> button that pings the server's manifest
            endpoint. A red dot means the server is unreachable; a green dot means
            its tools are loaded and ready.
          </P>
        </>
      ),
    },
    {
      id: 'ai-quick',
      category: t('AI assistant'),
      title: t('Quick actions'),
      keywords: t('preset critique palette icon'),
      body: () => (
        <>
          <P>
            The Command Palette includes four single-click AI presets:
          </P>
          <UL>
            <li><strong>✨ Critique design</strong> — three actionable improvements</li>
            <li><strong>🎨 Better palette</strong> — recolours your canvas harmoniously</li>
            <li><strong>📐 Tidy alignment</strong> — aligns and distributes everything</li>
            <li><strong>🧩 Convert to icon set</strong> — produces a flat icon grid</li>
          </UL>
          <P>
            Each preset copies a prompt to your clipboard and opens the AI panel.
            Paste, hit send, and the assistant runs the relevant skills. The presets
            are good starting points to write your own — the prompts are deliberately
            specific so the model picks the right skills.
          </P>
        </>
      ),
    },

    // ------------- Plotter & cutter -------------
    {
      id: 'gcode',
      category: t('Plotter & cutter'),
      title: t('G-code output'),
      keywords: t('cnc pen plotter export'),
      body: () => (
        <>
          <P>
            Anchorworks generates <strong>G-code</strong> for pen plotters, laser
            engravers and small CNC machines. Open the Plotter dialog (top-right
            <em> Plotter </em>button, or <em>File → Send to Plotter…</em>) and pick
            <em> G-code </em>as the format.
          </P>
          <H>Key parameters</H>
          <UL>
            <li><strong>Unit</strong> — mm or inches; coordinates are emitted accordingly</li>
            <li><strong>Feed rate</strong> — drawing speed (mm/min)</li>
            <li><strong>Travel rate</strong> — speed between strokes when pen is up</li>
            <li><strong>Pen down Z</strong> / <strong>Pen up Z</strong> — Z heights for engaged and lifted pen</li>
            <li><strong>Curve tolerance</strong> — how finely bezier curves are flattened into line segments</li>
            <li><strong>Origin</strong> — bottom-left (CNC convention) or top-left</li>
          </UL>
          <H>Preview &amp; save</H>
          <P>
            Click <em>Generate Preview</em> to see the toolpath visualisation. Then
            <em> Save File </em>to download the .gcode, or <em>Send via USB</em> to
            stream directly (see <em>Web Serial USB</em>).
          </P>
        </>
      ),
    },
    {
      id: 'hpgl',
      category: t('Plotter & cutter'),
      title: t('HP-GL output'),
      keywords: t('vinyl cutter plotter hpgl'),
      body: () => (
        <>
          <P>
            <strong>HP-GL</strong> (Hewlett-Packard Graphics Language) is the standard for
            vinyl cutters and older pen plotters. Select <em>HP-GL</em> in the Plotter
            dialog and the same canvas geometry is encoded as <code>PA</code> /
            <code> PD</code> / <code>PU</code> commands.
          </P>
          <H>Per-plotter quirks</H>
          <P>
            Different cutters expect slightly different command headers. The default
            preamble works for most Roland and Graphtec machines. If your cutter cuts
            crooked or mirrored, flip the <em>Origin at bottom-left</em> toggle and
            re-generate.
          </P>
        </>
      ),
    },
    {
      id: 'web-serial',
      category: t('Plotter & cutter'),
      title: t('Web Serial USB'),
      keywords: t('usb stream connect device'),
      body: () => (
        <>
          <P>
            <strong>Web Serial</strong> lets the browser talk directly to USB-connected
            plotters and cutters. Press <em>Start cut</em> on the Cutting tab (or{' '}
            <em>Send via USB</em> on the Job &amp; output tab) — the browser prompts
            you to pick a serial device the first time, and Anchorworks streams the
            commands. <em>Connect cutter</em> in the machine bar opens the port on
            its own; the permission is remembered, and the next session
            reconnects to the same port without asking.
          </P>
          <H>Browser support</H>
          <P>
            Web Serial is available in Chrome and Edge on HTTPS (or
            <code> localhost</code>). Firefox and Safari currently don't support it —
            in those browsers, use <em>Save File</em> and send the file via your
            plotter's own utility.
          </P>
          <Note>
            The first time you send, the browser shows a permission prompt. Pick your
            plotter, click <em>Connect</em>, and the permission is remembered for the
            session.
          </Note>
        </>
      ),
    },
    {
      id: 'plotter-options',
      category: t('Plotter & cutter'),
      title: t('Plotter options'),
      keywords: t('feed travel pen z paper'),
      body: () => (
        <>
          <P>
            The Plotter dialog's full option set (the Cutting tab carries the
            everyday few; the rest live on Cut settings and Machine &amp; debug):
          </P>
          <UL>
            <li><strong>Format</strong> — G-code or HP-GL</li>
            <li><strong>Unit</strong> — mm or inches</li>
            <li><strong>Feed rate</strong> — drawing speed</li>
            <li><strong>Travel rate</strong> — speed between strokes</li>
            <li><strong>Pen down Z</strong> / <strong>Pen up Z</strong> — engagement heights (G-code only)</li>
            <li><strong>Start point</strong> — job at the blade (the default: the job's corner nearest the origin is the machine origin) or at its page position</li>
            <li><strong>Material length / width</strong> — the length follows the document height until you type your own; a known width flags a job that runs off the material</li>
            <li><strong>Copies / Gap</strong> — the job repeated in a row along the material</li>
            <li><strong>Curve tolerance (px)</strong> — bezier-to-segment flatten tolerance</li>
            <li><strong>Origin at bottom-left</strong> — CNC convention; default true</li>
            <li><strong>Reset the machine before each job (IN;)</strong> — Machine &amp; debug; off keeps an origin set from the app</li>
          </UL>
          <P>
            Sensible defaults are filled in for most pen plotters. The settings are
            persisted in your browser so you don't re-enter them every session.
          </P>
        </>
      ),
    },

    // ------------- Printing -------------
    {
      id: 'print-pages',
      category: t('Printing'),
      title: t('Page sizes'),
      keywords: t('print paper a4 letter'),
      body: () => (
        <>
          <P>
            The Print dialog (<Kbd>Ctrl</Kbd><Kbd>P</Kbd>) prints on A4, A3, Letter or
            Legal — and on any page size a saved printer brings with it (roll widths
            and odd sheet sizes; see <em>Printer manager</em>). Pick{' '}
            <em>Orientation</em> (Portrait or Landscape) and <em>Margin</em>; the preview
            is the sheet the printer will draw, the artwork at its exact place and scale.
          </P>
          <H>Scaling modes</H>
          <UL>
            <li><strong>Actual size</strong> — 1:1, at the canvas scale (96 px to the inch); what leaves the margin is cut off</li>
            <li><strong>Fit to page</strong> — scaled uniformly until the whole canvas fits inside the margins</li>
            <li><strong>Fill page</strong> — scaled until the canvas covers the page inside the margins; what leaves it is cut off</li>
          </UL>
          <P>
            The dialog remembers the last settings, per printer. In the desktop app the
            printer picker lists the print queues with their status (printing, out of
            paper, offline); in a browser the system print dialog picks the queue.
          </P>
        </>
      ),
    },
    {
      id: 'printer-manager',
      category: t('Printing'),
      title: t('Printer manager'),
      keywords: t('printer profile margins unprintable roll width paper size queue history cutter default settings'),
      body: () => (
        <>
          <P>
            <em>Production → Printer manager…</em> (also the top bar <em>More…</em> menu and
            the command palette) keeps one card per physical printer, so the shop does not
            re-type what it knows about a machine:
          </P>
          <UL>
            <li><strong>System printer</strong> — the print queue it drives (a hint; the system print dialog still routes the job)</li>
            <li><strong>Unprintable margins</strong> — the band along each sheet edge no head reaches. Measure a printed sheet; the presets are the usual numbers for a class of printer. The Print dialog warns when artwork or a registration mark would fall inside it</li>
            <li><strong>Media and page sizes</strong> — sheet or roll; roll printers get one-click widths (24 … 1520 mm), and any size added here joins the Print dialog page list when that printer is picked</li>
            <li><strong>Print then cut</strong> — the registration-mark style the cutter in front of it reads, the cutter its printed sheets go to, and whether Print then cut is on by default</li>
            <li><strong>Default page</strong> — the page, orientation, scaling and prep the Print dialog starts from for this printer. <em>Use the current Print dialog settings…</em> captures them</li>
          </UL>
          <P>
            <em>Print…</em> saves the card and opens the Print dialog on it. Cards live in
            local storage together with the print settings.
          </P>
          <H>Print queue</H>
          <P>
            Every print from the Print dialog is logged with the printer, the page, the
            prep and — for print-then-cut — the marks and cut paths the sheet was printed
            with. A sheet that still owes a cut can be sent to the plotter from here;{' '}
            <em>Print again</em> reopens the Print dialog with that job settings,{' '}
            <em>Skip cut</em> takes it off the to-cut list, and <em>Clear log</em> empties it.
            Sending the job from the plotter dialog marks the sheet as cut.
          </P>
        </>
      ),
    },
    {
      id: 'print-then-cut',
      category: t('Printing'),
      title: t('Print then cut'),
      keywords: t('print cut registration marks arms graphtec roland silhouette sticker plotter handoff'),
      body: () => (
        <>
          <P>
            Print then cut prints a sheet with registration marks and cuts it afterwards on
            a plotter that lines up on those marks. Anchorworks keeps the printed sheet and
            the cut job on the same geometry, so the cut lands where the print did.
          </P>
          <H>The flow</H>
          <UL>
            <li>Put a cut contour on the canvas (a Cut Path, Make Sticker, or a cut layer)</li>
            <li>In the Print dialog switch <strong>Print then cut</strong> on. It turns the registration marks on — in the style the picked printer calls for, Graphtec ARMS by default — plus the scale-check block, and counts the cut paths queued with the sheet</li>
            <li>Read the ARMS notes under the switch: Graphtec reads no mark nearer than 50 mm from the sheet edge and needs a mark rectangle of at least 60 × 60 mm. <em>Set 50 mm mark margin</em> widens the margin for you</li>
            <li>Print. The job is logged with the marks and cut paths as printed, and the toast offers <em>Send to plotter</em> (the switch under it turns the offer off)</li>
            <li>The plotter dialog opens lined up on that sheet: its cut paths stand in for the canvas ones, the origin moves to the lower-left mark and the ARMS block carries the printed mark rectangle. Send as usual; the sheet is then marked as cut in the Printer manager queue</li>
          </UL>
          <P>
            The plotter dialect is never switched for you: ARMS needs the Graphtec dialect;
            with other marks, line the blade up on them by hand. The cut paths recorded are
            the ones on the canvas at print time — a sheet printed before an edit is cut as
            it was printed, not as the canvas is now.
          </P>
        </>
      ),
    },
    {
      id: 'print-cut-package',
      category: t('Printing'),
      title: t('Import a print-cut package'),
      keywords: t('print cut package zip label sheet cut lines manifest cutcontour artwork import stamp edge kiss 印切包'),
      body: () => (
        <>
          <P>
            A print-cut package (印切包) is what a design pipeline hands over for print then
            cut: a zip with the printed sheet and the cut lines that match it — a bitmap per
            page, an SVG whose cut layer is in millimetres, and optionally a manifest.
            Anchorworks opens it in one step and puts you in the Print dialog, ready to print.
          </P>
          <H>What it does</H>
          <UL>
            <li>The document becomes the package's sheet (A4, A3, …), with one artboard for it</li>
            <li>The artwork lands at its true size and is locked in place, so the cut lines stay where they belong</li>
            <li>The cut lines become cut paths, never canvas objects — nothing of them prints. <strong>CutContour</strong> cuts through, <strong>PerfCutContour</strong> is a kiss-cut; a README that says 半切 / 邮票边 makes every line a kiss-cut. Stamp edges keep their arcs (sampled to 0.02 mm)</li>
            <li>The Print dialog opens on that sheet: its page, <em>Actual size</em>, no margin, no prep — the sheet already carries its bleed, and prep would grow the page</li>
            <li>The toast sums it up: job id, sheet, how many cut lines of which kind, and how far the cut frame sits from each sheet edge — the numbers that decide whether registration marks fit</li>
          </UL>
          <H>Ways in</H>
          <UL>
            <li>Drop the zip anywhere on the window — or the files out of one, dropped together</li>
            <li>File ▸ Import ▸ Import Print-cut Package…</li>
            <li>The command palette</li>
          </UL>
          <H>Pages</H>
          <P>
            Pages that share one layout are not repeated: print that sheet N times. Pages that
            differ are shown one at a time — <em>Next page</em> in the toast replaces the sheet,
            exactly the way the print queue and the plotter see it.
          </P>
          <H>What the package should look like</H>
          <UL>
            <li>A <strong>manifest.json</strong> with the sheet, the pages and their files, the DPI and the cut kind — without it the package is read from its README and the SVG conventions</li>
            <li>An SVG whose root says the sheet in millimetres and whose viewBox is in millimetres too; cut paths as absolute M / L / A / Z, no transforms</li>
            <li>Registration marks are never part of the package — the cutter software adds them. Leave room for them: a cut frame 9.5 mm from the top edge cannot carry marks</li>
          </UL>
        </>
      ),
    },
    {
      id: 'printer-status',
      category: t('Printing'),
      title: t('Printer status'),
      keywords: t('printer status ink levels error code reset waste ink pad maintenance box print debug self test nozzle check'),
      body: () => (
        <>
          <P>
            <em>Production → Printer status…</em> (also the top bar <em>More…</em> menu and the
            command palette) is the printer's own dashboard: ink levels, the error it is
            showing with the recommended handling, the reset tools and a print-debug page.
            The status bar chip mirrors it while you work.
          </P>
          <H>Status</H>
          <P>
            Pick a queue; the tool reads the Epson status block (ST2) — ink per tank, the
            maintenance box, the page counters, model, serial and firmware — plus the
            Windows queue state, which works for any printer. Auto-refresh re-reads while the
            dialog is open. Protocol queries are RAW jobs and show up in the Windows queue
            for a moment; the chip never sends one.
          </P>
          <H>Any brand over the network</H>
          <P>
            The transport defaults to <strong>Auto</strong>. As soon as the queue has an
            address — read from the WSD device registry, a Standard TCP/IP port or the port
            name, shown under the health banner with its source, and editable next to the
            transport — the tool first asks the printer the vendor-neutral way: the
            Printer-MIB over SNMP, and IPP when SNMP stays silent. That gives any network
            printer, a Konica Minolta bizhub or an HP LaserJet included, its{' '}
            <strong>supplies</strong> (toner, drum, waste toner box with their levels), its{' '}
            <strong>paper trays</strong> (media, level, ready / out of paper / needs
            attention), its alerts and its panel text — with no job and no driver. The Epson
            paths (1284.4 handshake, simple transport) follow for an Epson; they are never
            sent to another brand. The chip asks the focused network printer the same way
            every minute or so, and on Refresh.
          </P>
          <H>Konica Minolta bizhub</H>
          <P>
            Konica Minolta publishes no private MIB and gates its OpenAPI behind a developer
            programme, so this tool reads a bizhub the way every monitor does: the standard
            Printer-MIB, where it lists up to seventeen supplies (four toners, a drum and a
            developer per colour, the fusing unit, the transfer belt, a filter), and IPP,
            which a bizhub serves from its embedded web server on port 80 rather than 631.
            The panel's own words — <em>Waste Toner Box is full</em>, <em>Drum Unit … near the
            end of its life</em>, <em>Toner is running out</em>, the banner wait — become the
            matching cards, with the bizhub's own steps on them ([Start Guidance] animates
            every exchange; the C250i / C300i / C360i take WX-107 and TN-328 toner; a colour
            that is out lets <em>Continue</em> print in black; each cartridge is tracked by
            its chip). The <em>Tools</em> tab carries the <strong>bizhub guide</strong> for a
            Konica Minolta: the service mode (Home → Utility → Counter → Display Keypad →
            Stop 0 0 Stop 0 1, the CE password when enhanced security is on), the parts life
            counters (Counter → Life), the meter counters, consumables, banner printing
            (210–297 × 457.3–1200 mm through the bypass tray) and the SNMP / IPP settings the
            tool depends on — each section with its source, and the note that none of it was
            verified on a real C360i by this app. The address line has <em>Open the
            printer's web page</em>, which is Web Connection on a bizhub.
          </P>
          <H>Paper trays</H>
          <P>
            The tray card lists what the printer reports and, on Windows, what the driver
            offers; <em>Default tray for new jobs</em> changes the queue's own printing
            preference. The Print dialog has a <em>Paper tray</em> picker for the picked
            printer's queue: the chosen tray is preselected in the print dialog for that one
            print only, and the queue's preference is put back once the dialog closes.
          </P>
          <H>Several printers</H>
          <P>
            With more than one queue installed, a strip under the picker carries a card per
            printer — health, name, Windows status, alerts and the ink read so far — and a
            click moves the whole tool to that printer. The chip watches every queue: its
            dot is the worst health among them, its badge the alerts added up, and its
            popover lists each printer to pick from. Other printers are read in the
            background (the Windows queue only; the virtual ones fully), so nothing extra
            is ever sent to a real printer. With nothing picked yet the tool opens on the
            Windows default printer — paper queues before Print to PDF and the like — and
            remembers the printer you last looked at.
          </P>
          <H>Errors & fixes</H>
          <UL>
            <li><strong>Live diagnosis</strong> — every issue on the printer with its cause, step-by-step fixes and a button that jumps to the matching tool</li>
            <li><strong>Look up an error code</strong> — type what the panel shows: 0x97, E-01, 000031, C-0202 (a Konica Minolta trouble code: C plus four characters), a Windows error number, or describe the lights. Codes vary by model; confirm with the manual. Each entry names its source (Epson manual, Konica Minolta support, repair community, Windows SDK)</li>
          </UL>
          <P>
            The lookup needs no printer on the line — a printer in a hard error state usually
            answers nothing at all, so typing the panel code is the path that always works.
          </P>
          <H>Reset tools</H>
          <P>
            Waste ink pad counters (read, temporary reset, factory reset), EEPROM backup and
            restore, statistics, head cleaning and nozzle check — the same functions as{' '}
            <em>Epson maintenance</em>, reachable from the error they fix. Resets rewrite
            persistent counters: run them only right after servicing the pads or replacing
            the maintenance box, and every reset asks twice.
          </P>
          <P>
            The model database holds more than 1,500 Epson models, generated from two open
            databases (epson_print_conf and EWR). <em>Guess</em> matches the queue name or
            the printer's identification reply against it; the L3250 and L18050 lines are in.
            Some models know their reset bytes but not the scale of their counters: the read
            then lists the raw bytes and shows no percentage. A factory reset finishes with
            the model's completion byte where it has one (the L3250 line does) — the log
            reports it next to the acknowledged writes.
          </P>
          <P>
            <em>Check for updates</em> fetches EWR's current database; only a copy that
            passes the checks is used (no newer schema than this build reads, at least 500
            models, read and write keys agreeing with the base table on nine shared models
            in ten) — otherwise the table in use stays and the line says why. Models EWR
            lists without a write key are read-only here: counters and statistics read, reset
            and restore disabled. The statistics also carry the first-use date, the last
            fatal errors, the head ID and the MAC address; a restore never writes the
            serial, head ID or MAC back. For a model that lists the payloads, the
            <em>Print head</em> section offers a factory cleaning at the manufacturer's
            levels and the ink charge (<em>Power cleaning</em> — far more ink, behind a
            danger confirmation); the tool then watches the printer until it is idle again.
          </P>
          <H>Print debug</H>
          <UL>
            <li><strong>Print environment</strong> — shell, print transport, window and DPI: the facts that decide where a print goes</li>
            <li><strong>Print self-test</strong> — runtime, queue list, queue flags, bidirectional support, the raw channel round-trip with its latency, the status query and the queue; silence is info, never a failure</li>
            <li><strong>Test pages</strong> — nozzle check, head alignment, colour bars, a true-size ruler and registration marks, sent through the same pipeline as the Print dialog (print at 100 % / Actual size)</li>
            <li><strong>Windows queue</strong> — the jobs waiting; cancel or clear them, resume a paused queue</li>
            <li><strong>Raw command console</strong> — hex in, the decoded reply out; <em>Export diagnostics report</em> saves everything for a bug report</li>
          </UL>
          <H>Virtual printer</H>
          <P>
            Without a printer — in a browser, in Electron, or on a machine with no Epson —
            the first queue is a virtual EcoTank. Switch its scenario to rehearse every
            diagnosis: ink low, waste ink pad overflow, paper jam, offline, a stuck job.
            Nothing reaches a real queue. The demo queues are only shown while no real
            printer is installed; with one or more real queues every list shows those alone.
          </P>
        </>
      ),
    },
    {
      id: 'print-bleed',
      category: t('Printing'),
      title: t('Bleed & margins'),
      keywords: t('crop print margin'),
      body: () => (
        <>
          <P>
            <strong>Margin</strong> (mm) sets a uniform inset on all four sides of the
            page. Useful for printers that can't print edge-to-edge, or when you want
            a guaranteed safe zone around your artwork.
          </P>
          <P>
            For commercial printing with a true bleed, design with your content
            extending slightly past the canvas edge, then export at the bleed
            dimensions plus crop marks. The PDF export preserves this exactly.
          </P>
        </>
      ),
    },
    {
      id: 'tile-print',
      category: t('Printing'),
      title: t('Tile print'),
      keywords: t('poster multi page large'),
      body: () => (
        <>
          <P>
            <strong>Tile Print</strong> splits a large canvas across multiple A4 pages
            — handy for posters or wall plots that don't fit on one sheet. From
            <em> File → Tile Print…</em>, enter the number of columns and rows; Vector
            Studio assembles a multi-page print preview where each page shows a slice.
          </P>
          <P>
            Each tile includes a small overlap so you can align and tape the pages
            together. Choose 3×3 for an A4 → A1 poster; 4×4 gives you something close
            to A0.
          </P>
        </>
      ),
    },

    // ------------- Save & restore -------------
    {
      id: 'autosave',
      category: t('Save & restore'),
      title: t('Autosave'),
      keywords: t('recovery local storage backup'),
      body: () => (
        <>
          <P>
            Anchorworks autosaves to your browser's local storage every few seconds
            after a change. The save indicator in the menu bar shows the current state:
          </P>
          <UL>
            <li>Green dot — saved, no unsaved changes</li>
            <li>Yellow dot — there are unsaved changes (autosave is debounced)</li>
            <li>Muted dot — nothing has been saved this session yet</li>
          </UL>
          <P>
            Click the indicator to save the work as a project file — the first time
            it asks where to put it, after that it writes to the same file. The label
            shows <em>Saved just now</em>, <em>Saved 12s ago</em>, etc., for the
            latest autosave. An empty canvas is never autosaved, so it cannot be
            "recovered" later.
          </P>
          <H>What's autosaved</H>
          <P>
            The canvas geometry, document settings, layers, artboards, symbols and
            asset library — everything except the (uploaded, non-persistent) custom
            fonts. AI history and API keys live in their own storage entries.
          </P>
        </>
      ),
    },
    {
      id: 'project-files',
      category: t('Save & restore'),
      title: t('Project files'),
      keywords: t('save load vector project json'),
      body: () => (
        <>
          <P>
            For long-term storage, use the project file format: a JSON document that
            captures everything in the workspace. From the File menu:
          </P>
          <UL>
            <li><strong>Save Project</strong> (<Kbd>Ctrl</Kbd><Kbd>Shift</Kbd><Kbd>S</Kbd>) — write to the current file handle (or prompt for one)</li>
            <li><strong>Save Project As…</strong> — always prompts for a location</li>
            <li><strong>Open Project…</strong> — load a .json project file</li>
          </UL>
          <H>File handles</H>
          <P>
            On browsers that support the File System Access API (Chrome, Edge), the
            project file is kept open by handle — subsequent saves write directly with
            no picker. On other browsers, every save prompts for a download location.
          </P>
        </>
      ),
    },
    {
      id: 'recovery',
      category: t('Save & restore'),
      title: t('Recovery'),
      keywords: t('crash restore last session'),
      body: () => (
        <>
          <P>
            Anchorworks keeps one autosaved copy of your canvas in local storage
            (see <em>Autosave</em>). What you see on the next launch depends on how
            the previous session ended:
          </P>
          <UL>
            <li><strong>Crash or forced quit with unsaved changes</strong> — a
              <strong>Recovery</strong> dialog offers to restore the autosaved copy,
              showing its timestamp and object count.</li>
            <li><strong>Normal close with unsaved changes</strong> — a quiet
              notification in the corner offers <em>Restore</em> or <em>Ignore</em>;
              nothing blocks the canvas. A session you ignored is not offered again.</li>
            <li><strong>Everything saved to a project file</strong>, or an empty
              canvas — no prompt at all.</li>
          </UL>
          <P>
            Either way the copy stays available until it is restored, discarded or
            replaced: choose <strong>File ▸ Restore Last Session…</strong> to bring it
            back at any time.
          </P>
          <Note>
            In the Recovery dialog <Kbd>Esc</Kbd> does not discard — it only moves the
            focus to <em>Restore</em>. Discarding asks you to confirm first, because
            it deletes the only copy of that unsaved work.
          </Note>
          <Note>
            Recovery operates on the most recent autosave only. If you want
            longer-term safety, save explicit project files (above) — they're not
            limited by local-storage quota.
          </Note>
        </>
      ),
    },

    // ------------- Shortcuts -------------
    {
      id: 'shortcuts',
      category: t('Keyboard shortcuts'),
      title: t('Full shortcut reference'),
      keywords: t('hotkey keys keyboard'),
      body: () => (
        <>
          <P>
            A complete list of keyboard shortcuts. This is also available as a focused
            dialog via <Kbd>?</Kbd> at any time.
          </P>
          <H>Tools</H>
          <UL>
            <li><Kbd>V</Kbd> Select &nbsp;·&nbsp; <Kbd>R</Kbd> Rectangle &nbsp;·&nbsp; <Kbd>E</Kbd> Ellipse</li>
            <li><Kbd>L</Kbd> Line &nbsp;·&nbsp; <Kbd>G</Kbd> Polygon &nbsp;·&nbsp; <Kbd>P</Kbd> Pen</li>
            <li><Kbd>B</Kbd> Pencil &nbsp;·&nbsp; <Kbd>X</Kbd> Eraser &nbsp;·&nbsp; <Kbd>T</Kbd> Text</li>
            <li><Kbd>H</Kbd> Hand &nbsp;·&nbsp; <Kbd>Z</Kbd> Zoom &nbsp;·&nbsp; <Kbd>Space</Kbd> temporary Hand</li>
          </UL>
          <H>Edit</H>
          <UL>
            <li><Kbd>Ctrl</Kbd><Kbd>Z</Kbd> Undo &nbsp;·&nbsp; <Kbd>Ctrl</Kbd><Kbd>Y</Kbd> Redo</li>
            <li><Kbd>Ctrl</Kbd><Kbd>A</Kbd> Select all &nbsp;·&nbsp; <Kbd>Esc</Kbd> Deselect</li>
            <li><Kbd>Ctrl</Kbd><Kbd>D</Kbd> Duplicate &nbsp;·&nbsp; <Kbd>Delete</Kbd> Delete</li>
            <li><Kbd>Ctrl</Kbd><Kbd>C</Kbd> / <Kbd>Ctrl</Kbd><Kbd>X</Kbd> / <Kbd>Ctrl</Kbd><Kbd>V</Kbd> Copy / Cut / Paste</li>
            <li><Kbd>Ctrl</Kbd><Kbd>G</Kbd> Group &nbsp;·&nbsp; <Kbd>Ctrl</Kbd><Kbd>Shift</Kbd><Kbd>G</Kbd> Ungroup</li>
            <li><Kbd>Ctrl</Kbd><Kbd>]</Kbd> Bring Forward &nbsp;·&nbsp; <Kbd>Ctrl</Kbd><Kbd>[</Kbd> Send Backward</li>
            <li><Kbd>Ctrl</Kbd><Kbd>Shift</Kbd><Kbd>]</Kbd> Bring to Front &nbsp;·&nbsp; <Kbd>Ctrl</Kbd><Kbd>Shift</Kbd><Kbd>[</Kbd> Send to Back</li>
            <li>Arrow keys nudge 1 px &nbsp;·&nbsp; <Kbd>Shift</Kbd>+arrows nudge 10 px</li>
          </UL>
          <H>File / View</H>
          <UL>
            <li><Kbd>Ctrl</Kbd><Kbd>S</Kbd> Export SVG &nbsp;·&nbsp; <Kbd>Ctrl</Kbd><Kbd>Shift</Kbd><Kbd>S</Kbd> Save Project</li>
            <li><Kbd>Ctrl</Kbd><Kbd>O</Kbd> Open &nbsp;·&nbsp; <Kbd>Ctrl</Kbd><Kbd>P</Kbd> Print</li>
            <li><Kbd>Ctrl</Kbd><Kbd>=</Kbd> Zoom in &nbsp;·&nbsp; <Kbd>Ctrl</Kbd><Kbd>-</Kbd> Zoom out &nbsp;·&nbsp; <Kbd>Ctrl</Kbd><Kbd>0</Kbd> Fit</li>
            <li><Kbd>Ctrl</Kbd><Kbd>K</Kbd> Command Palette &nbsp;·&nbsp; <Kbd>F1</Kbd> Help Center &nbsp;·&nbsp; <Kbd>?</Kbd> Shortcuts dialog</li>
          </UL>
          <H>Added since Wave 10</H>
          <UL>
            <li><Kbd>Ctrl</Kbd><Kbd>,</Kbd> Preferences (open the settings dialog)</li>
            <li><Kbd>Ctrl</Kbd><Kbd>Shift</Kbd><Kbd>L</Kbd> Toggle light / dark theme</li>
            <li><Kbd>Ctrl</Kbd><Kbd>1</Kbd> Zoom to 100% (actual size)</li>
            <li><Kbd>Ctrl</Kbd><Kbd>Alt</Kbd><Kbd>Y</Kbd> Toggle outline view (wireframe preview)</li>
            <li><Kbd>Ctrl</Kbd><Kbd>Shift</Kbd><Kbd>S</Kbd> Save Project (introduced in Wave 12 alongside file-handle saves)</li>
          </UL>
          <Note>
            Almost every shortcut on this page is now <strong>rebindable</strong> —
            open <em>Help → Customize Shortcuts…</em> to pick your own combos. See the
            <em> Customize Shortcuts </em>topic for details.
          </Note>
        </>
      ),
    },

    // ------------- Accessibility -------------
    {
      id: 'a11y',
      category: t('Accessibility'),
      title: t('Accessibility features'),
      keywords: t('a11y aria skip focus contrast motion'),
      body: () => (
        <>
          <P>
            Anchorworks is built keyboard-first. Every tool, menu and dialog is
            reachable via <Kbd>Tab</Kbd>; visible focus rings make the current target
            obvious; an aria-live region announces actions (undo, copy, tool changes)
            so screen-reader users hear what happened.
          </P>
          <H>Skip link</H>
          <P>
            A keyboard-only <em>Skip to canvas</em> link appears at the very top of
            the page when you press <Kbd>Tab</Kbd> from the address bar. Press
            <Kbd>Enter</Kbd> to jump focus straight to the canvas, bypassing the menu
            bar and toolbar.
          </P>
          <H>Reduced motion</H>
          <P>
            If your OS sets <code>prefers-reduced-motion</code>, all dialog enter
            animations, tool icon transitions and zoom interpolations are reduced or
            disabled. No setting is needed — Anchorworks respects the system flag.
          </P>
          <H>High contrast</H>
          <P>
            Toggle <em>High Contrast</em> from the Help menu to switch to a higher-contrast
            theme — sharper borders, bolder text, and clearer panel separation. The
            preference persists per browser.
          </P>
          <H>Touch support</H>
          <P>
            Multi-touch is supported: one-finger drag pans, two-finger pinch zooms,
            and the eraser HUD scales with stylus pressure. The mobile sheet behaviour
            (right sidebar slides over on screens under 900 px) keeps the canvas the
            primary surface on phones and tablets.
          </P>
        </>
      ),
    },

    // ------------- Styling (added after Wave 10) -------------
    {
      id: 'stroke-alignment',
      category: t('Styling'),
      title: t('Stroke alignment'),
      keywords: t('stroke center inside outside align position'),
      body: () => (
        <>
          <P>
            Shipped in Wave 13, <strong>Stroke alignment</strong> controls where the
            stroke sits relative to a path's geometric edge. Three options live in the
            Properties panel under <em>Advanced Stroke</em>:
            <strong> Center</strong>, <strong>Inside</strong>, and <strong>Outside</strong>.
            The default is Center — exactly half the stroke width falls on either side
            of the path.
          </P>
          <H>Picture it</H>
          <P>
            Imagine a 100 × 100 square with a 10 px stroke. With <strong>Center</strong>,
            the visible outline runs from x = -5 to x = 105 horizontally — five pixels
            spill outside the path and five spill in. With <strong>Inside</strong>, the
            outline sits flush against x = 0 and x = 100; the entire 10 px lives within
            the original bounding box. With <strong>Outside</strong>, the geometry stays
            untouched but the stroke balloons out to x = -10 / x = 110, doubling the
            visual footprint.
          </P>
          <H>When to pick which</H>
          <UL>
            <li><strong>Center</strong> — neutral default; matches what raw SVG renderers do.</li>
            <li><strong>Inside</strong> — keeps your bounding box honest; great for icon sets where the artwork must fit a 24 × 24 grid.</li>
            <li><strong>Outside</strong> — makes a path "thicker" without shrinking its silhouette; handy for halo / highlight effects around a logo.</li>
          </UL>
          <H>Quirks</H>
          <P>
            SVG itself doesn't have a native "inside" or "outside" attribute, so Vector
            Studio implements those modes by emitting a hidden clip-path or an
            offset-path on export. Round-trips through other editors may flatten the
            effect back to a centered stroke — re-apply the alignment after re-import.
            Open paths only honour Center reliably; on inside / outside the renderer
            falls back to center for any sub-path that isn't closed.
          </P>
        </>
      ),
    },

    // ------------- Drawing & paths (added after Wave 10) -------------
    {
      id: 'repeat-transforms',
      category: t('Drawing & paths'),
      title: t('Repeat transforms'),
      keywords: t('pattern grid radial mirror array clone'),
      body: () => (
        <>
          <P>
            <strong>Repeat…</strong> (Document menu → <em>Repeat…</em>) duplicates the
            current selection in a regular pattern. The dialog supports three modes —
            <strong> Grid</strong>, <strong>Radial</strong>, and <strong>Mirror</strong> —
            and previews the result live before you commit.
          </P>
          <H>Grid</H>
          <P>
            Lays out copies on a regular grid. Set <em>Columns</em>, <em>Rows</em>, and
            <em> Spacing</em> (px) in both axes. Useful for pattern fills, polka-dot
            backgrounds, contact-sheet thumbnails, or building a quick icon strip.
            With 1 row / N columns you get a horizontal stripe; with N rows / 1
            column, a vertical column.
          </P>
          <H>Radial</H>
          <P>
            Lays out copies around a center point. Set <em>Count</em> and an optional
            <em> Sweep angle </em>(360° by default for a full ring; 180° for a
            half-ring). Each copy is rotated to face outwards, so a single triangle
            becomes a star, a single petal becomes a flower, and a single tick mark
            becomes a clock face. Ideal for radial logos and dial markings.
          </P>
          <H>Mirror</H>
          <P>
            Drops a single reflected copy across an axis — horizontal, vertical, or
            both. Both-axis mirroring produces a four-way kaleidoscope from any
            single shape; combine with the resulting compound path for symmetrical
            ornamental work.
          </P>
          <Note>
            Repeat is non-destructive while the dialog is open — adjust counts and
            spacing in real time. Commit with <em>Apply</em>; the new objects become
            normal canvas items, fully editable individually.
          </Note>
        </>
      ),
    },

    // ------------- Layers & layout (added after Wave 10) -------------
    {
      id: 'anchor-snap',
      category: t('Layers & layout'),
      title: t('Anchor snap'),
      keywords: t('snap anchor corner midpoint center node guide'),
      body: () => (
        <>
          <P>
            <strong>Anchor snap</strong> (new in Wave 14) snaps a drag to <em>features</em>
            of other objects on the canvas, not just to the grid. Toggle it via the
            <em> Anchor </em>pip in the menu bar's segmented control — it sits alongside
            Grid, Snap, and Guides. When on, dragging an object — or a single
            anchor in path-edit mode — magnetically locks onto nearby reference points.
          </P>
          <H>What it snaps to</H>
          <UL>
            <li><strong>Corners</strong> — the four corners of every object's bounding box</li>
            <li><strong>Edge midpoints</strong> — top, bottom, left, right midpoints of each bounding box</li>
            <li><strong>Object centers</strong> — the geometric center of each object</li>
            <li><strong>Path anchors</strong> — every node on every path, including converted shapes and pen-tool output</li>
          </UL>
          <H>Tolerance &amp; feedback</H>
          <P>
            The snap radius is <strong>6 pixels</strong> in screen space — large enough
            to feel sticky, small enough that you can still drag freely between
            features. When a snap fires, a cyan cross-hair marker appears over the
            target point. Release the drag and the marker disappears.
          </P>
          <H>Composing with other snaps</H>
          <P>
            Anchor snap stacks with smart guides and grid snap. If a corner-snap is
            within range, it wins over a grid-snap (anchor targets are more specific
            and usually what you intended). To temporarily disable, hold
            <Kbd>Ctrl</Kbd> while dragging — that bypasses all snaps including
            anchor and grid.
          </P>
        </>
      ),
    },
    {
      id: 'inspector-panel',
      category: t('Layers & layout'),
      title: t('Inspector panel'),
      keywords: t('inspect stats document area palette size bounding'),
      body: () => (
        <>
          <P>
            The <strong>Inspect</strong> panel (Wave 9) sits in the right sidebar and
            reports live, read-only statistics about the current document. It is
            collapsible like every other inspector — click the header to fold it
            shut when you don't need it.
          </P>
          <H>What it tracks</H>
          <UL>
            <li><strong>Object count</strong> — broken down by type (paths, shapes, text, images, groups, symbols)</li>
            <li><strong>Total path length</strong> — the sum of every stroke's length in current document units</li>
            <li><strong>Total area</strong> — the union area of every filled object</li>
            <li><strong>Estimated SVG size</strong> — a quick byte-count for the export, useful when you're targeting an inline-SVG budget</li>
            <li><strong>Bounding box</strong> — the union x / y / width / height of everything on the canvas</li>
            <li><strong>Palette</strong> — the unique fill colours currently in use, ordered by frequency</li>
          </UL>
          <H>Palette swatches</H>
          <P>
            Each palette entry is a clickable swatch. Click once and the hex value is
            copied to your clipboard — a small <em>Copied</em> toast confirms. Useful
            when you're matching a colour from elsewhere on the canvas without
            opening the eyedropper.
          </P>
          <H>What it isn't</H>
          <P>
            Inspect is read-only — no editing happens here. For changing fills,
            re-selecting by colour, or filtering layers by type, use the Properties,
            Layers, and Align &amp; Distribute panels respectively. Inspect is the
            "dashboard" view.
          </P>
        </>
      ),
    },

    // ------------- Save & restore (added after Wave 10) -------------
    {
      id: 'recent-files',
      category: t('Save & restore'),
      title: t('Recent files'),
      keywords: t('lru history reopen recent fs access'),
      body: () => (
        <>
          <P>
            <strong>File → Recent</strong> opens a submenu listing the eight most
            recently saved or opened project files (an LRU). New in Wave 12, it lives
            next to Open / Save and is the fastest way back to a project you were
            just working on.
          </P>
          <H>How it remembers</H>
          <P>
            On browsers with File System Access API support (Chrome, Edge), Vector
            Studio stores the file handle in IndexedDB along with the file's name and
            a timestamp. Click an entry to reopen the file directly — no picker, no
            re-navigation. On other browsers the entry still appears, but selecting
            it falls back to the standard <em>Open Project…</em> picker because no
            persistent handle exists.
          </P>
          <H>Security re-confirm</H>
          <P>
            Browsers require the user to re-confirm permission on a file handle if a
            new tab / session is opening it. The first time you click a Recent entry
            after a fresh launch, you'll see a tiny <em>Allow</em> prompt — that's the
            browser's security model, not Anchorworks holding back. Subsequent
            opens within the same session are silent.
          </P>
          <H>Clearing</H>
          <P>
            The submenu has a <em>Clear Recent</em> item at the bottom that wipes the
            list and removes all stored file handles. Use it before screen-sharing or
            handing off your laptop. The list also self-prunes if you delete files
            from disk — entries that fail to open are removed automatically.
          </P>
        </>
      ),
    },

    // ------------- Accessibility (added after Wave 10) -------------
    {
      id: 'wcag-contrast',
      category: t('Accessibility'),
      title: t('WCAG contrast checker'),
      keywords: t('wcag aa aaa contrast ratio luminance a11y'),
      body: () => (
        <>
          <P>
            When a text object is selected, the Properties panel grows a
            <strong> WCAG contrast checker </strong>section (Wave 9). It compares your
            text colour against the effective background and reports whether the
            combination passes each of the four standard WCAG 2.1 tiers.
          </P>
          <H>How it picks the background</H>
          <P>
            The checker walks the canvas stack from the text downwards, looking for
            the first opaque fill that lies beneath the text's bounding box — a
            background rectangle, an artboard fill, or finally the document's page
            colour. It does not naively use white; it actually finds what's underneath.
            Move the text over a different shape and the ratio updates live.
          </P>
          <H>The four badges</H>
          <UL>
            <li><strong>AA</strong> — body text ≥ 4.5:1 contrast ratio (the everyday standard)</li>
            <li><strong>AAA</strong> — body text ≥ 7:1 (stricter; preferred for long-form reading)</li>
            <li><strong>AA Large</strong> — ≥ 3:1 for text 18 pt+ regular or 14 pt+ bold</li>
            <li><strong>AAA Large</strong> — ≥ 4.5:1 for the same large-text definition</li>
          </UL>
          <H>Reading the numbers</H>
          <P>
            The ratio itself ranges from 1:1 (identical colours, invisible) to 21:1
            (pure black on pure white). Above each badge, the panel shows the raw
            ratio with two-decimal precision; below, a coloured verdict band gives a
            quick read — <em>Excellent</em>, <em>Good</em>, <em>Fair</em>, or
            <em> Fail</em>. Aim for AA at minimum on any text users will read; aim for
            AAA when accessibility is a stated priority.
          </P>
        </>
      ),
    },

    // ------------- View (new category, Wave 12-13) -------------
    {
      id: 'outline-view',
      category: t('View'),
      title: t('Outline View'),
      keywords: t('wireframe outline preview hidden hollow xray'),
      body: () => (
        <>
          <P>
            <strong>Outline View</strong> (<Kbd>Ctrl</Kbd><Kbd>Alt</Kbd><Kbd>Y</Kbd>,
            also under View → <em>Outline View</em>) renders the entire canvas as
            unfilled wireframes — every path drawn as a 1-pixel stroke with no fill,
            no shadow, no gradient. It's the design equivalent of an X-ray view, and
            new since Wave 12.
          </P>
          <H>Why it helps</H>
          <UL>
            <li><strong>Overlapping geometry</strong> — when two filled shapes occupy the same region, the lower one is invisible in normal view. Outline reveals both outlines so you can see what's actually there.</li>
            <li><strong>Mask debugging</strong> — a clip-path that hides too much can be hard to spot when its target is solid-filled. In outline, the clipping geometry and the underlying path both render, making the mismatch obvious.</li>
            <li><strong>Hidden paths</strong> — zero-stroke / zero-fill paths are invisible normally but visible in outline. Useful when AI skills or imported SVGs leave debris on the canvas.</li>
            <li><strong>Anchor counts</strong> — at 1-px stroke the node density is much easier to read; great for finding paths with too many anchors before exporting to a plotter.</li>
          </UL>
          <H>Toggling off</H>
          <P>
            Press <Kbd>Ctrl</Kbd><Kbd>Alt</Kbd><Kbd>Y</Kbd> again, or pick
            <em> View → Outline View </em>a second time — the menu entry shows a check
            mark while active. Outline state is per-session; it never persists across
            reloads, so a refresh always brings you back to the normal preview.
          </P>
        </>
      ),
    },
    {
      id: 'light-theme',
      category: t('View'),
      title: t('Light theme & auto theme'),
      keywords: t('light dark theme auto system prefers color scheme high contrast'),
      body: () => (
        <>
          <P>
            Anchorworks shipped a full light theme in Wave 13. Toggle between dark
            and light with <Kbd>Ctrl</Kbd><Kbd>Shift</Kbd><Kbd>L</Kbd>, or from the
            Help menu via <em>Light Theme</em> / <em>Dark Theme</em>. The toggle is
            instant — colours animate smoothly so nothing flashes.
          </P>
          <H>Auto theme on first run</H>
          <P>
            On the very first launch, Anchorworks reads your operating system's
            <code> prefers-color-scheme </code>media query and picks the matching
            theme. Dark macOS or dark Windows → dark theme; the light counterparts →
            light theme. Once you switch manually, your explicit choice is remembered
            in localStorage and the OS hint is ignored on subsequent loads.
          </P>
          <H>Splash &amp; modals follow</H>
          <P>
            The splash screen (the brief loading panel during initial boot) is
            theme-aware, so a dark-mode user never sees a white flash. Dialogs,
            tooltips, the AI panel, and every inspector inherit the same palette —
            there are no themed island surfaces left.
          </P>
          <H>High contrast is separate</H>
          <P>
            <em>High Contrast</em> (also under the Help menu) is an independent
            toggle. It composes on top of light or dark — high-contrast light gives
            you crisp blacks on bright white; high-contrast dark gives near-pure
            white on near-pure black. Use it for low-vision needs or for video / demo
            screen recordings where panel separation has to read at a distance.
          </P>
        </>
      ),
    },

    // ------------- Preferences (new category, Wave 15) -------------
    {
      id: 'preferences',
      category: t('Preferences'),
      title: t('Preferences'),
      keywords: t('preferences settings options config'),
      body: () => (
        <>
          <P>
            Preferences (<Kbd>Ctrl</Kbd><Kbd>,</Kbd>, also <em>Help → Preferences…</em>)
            is the central settings dialog introduced in Wave 15. It bundles
            everything that used to be scattered across panels and ad-hoc menu items
            into four tabs.
          </P>
          <H>General</H>
          <P>
            The starting tab. Pick your interface <em>Language</em> (English / 中文),
            the <em>Default theme</em> (System / Light / Dark), the
            <em> Default canvas size </em>(width × height in pixels for new documents),
            and the <em>Autosave interval</em> (seconds between background autosaves;
            zero disables the timer entirely).
          </P>
          <H>AI</H>
          <P>
            Everything the assistant needs to talk to a model: your Anthropic
            <em> API key </em>(masked input; never sent anywhere except request
            headers), the <em>Model</em> alias (Sonnet by default), an optional custom
            <em> Base URL </em>for proxying through your own gateway, plus toggles for
            <em> Vision </em>(send canvas snapshots) and <em>Streaming</em> (incremental
            reply rendering vs. wait-for-whole-message).
          </P>
          <H>Editor</H>
          <P>
            Canvas-input defaults. The three snap toggles — Grid snap, Smart
            guide snap, and Anchor snap — mirror the segmented control in the
            menu bar; setting them here makes the default sticky across new
            documents instead of just the current session. Below them, the
            <em> Mouse wheel</em> switch picks whether the plain wheel pans
            (Figma-style) or zooms at the cursor (Illustrator-style), and the
            <em> Object caching</em> switch trades a little zoomed-in
            sharpness for smoother drags on heavy documents — see the
            dedicated <strong>Object caching</strong> topic for how the
            4×-zoom mode behaves.
          </P>
          <H>Workspace</H>
          <P>
            Visual chrome: <em>Theme</em> override (separate from the default — lets
            you force a theme even on auto) and a <em>High contrast</em> toggle that
            sharpens borders and bolds text throughout the UI.
          </P>
          <H>Where it lives &amp; how to reset</H>
          <P>
            All preferences serialise to <code>localStorage</code> under the key
            <code> vector.prefs</code>. To reset everything to defaults, scroll to the
            bottom of any tab and click <em>Reset to defaults</em>. To wipe just one
            tab's worth, click <em>Reset this tab</em>. To nuke from outside the app
            (e.g. when debugging), open DevTools and run
            <code> localStorage.removeItem('vector.prefs') </code>then refresh.
          </P>
        </>
      ),
    },
    {
      id: 'customize-shortcuts',
      category: t('Preferences'),
      title: t('Customize Shortcuts'),
      keywords: t('rebind keymap hotkey customize keyboard'),
      body: () => (
        <>
          <P>
            Every key binding in Anchorworks is rebindable. Open the editor from
            <em> Help → Customize Shortcuts… </em>(Wave 15). The dialog lists every
            registered action grouped by category — Tools, Edit, View, File, AI — with
            its current binding on the right.
          </P>
          <H>Rebinding a row</H>
          <P>
            Click any row's binding cell. The cell flips into capture mode and the
            label changes to <em>Press a key combination…</em>. Press the combo you
            want — <Kbd>Ctrl</Kbd><Kbd>Shift</Kbd><Kbd>D</Kbd> for example — and the
            dialog records it instantly. If the combo is already used elsewhere,
            Anchorworks warns you and offers to reassign or cancel. Press
            <Kbd>Esc</Kbd> at any point during capture to bail without changing
            anything.
          </P>
          <H>Resetting</H>
          <P>
            Each row has a <em>Reset</em> button that restores that one action to its
            factory default. At the top of the dialog, <em>Reset All</em> wipes every
            custom binding in one go — useful if you've made a mess and want a
            clean slate.
          </P>
          <H>Where it's stored</H>
          <P>
            Customisations persist to <code>localStorage</code> under the key
            <code> vector.keymap</code>. The store holds only the diffs from the
            defaults, so a fresh install with an empty keymap is indistinguishable
            from one where every shortcut has been "reset". Manually clear the key in
            DevTools to start from scratch outside the dialog.
          </P>
          <H>What can't be rebound</H>
          <P>
            A small handful of shortcuts are excluded by design — they're owned by
            the browser or by the OS, and intercepting them creates more pain than
            value:
          </P>
          <UL>
            <li><Kbd>F1</Kbd> Help Center — always opens the Help Center; matches the OS / browser convention for "help".</li>
            <li><Kbd>Esc</Kbd> Close modal / deselect — too foundational; almost every dialog assumes it works.</li>
            <li><Kbd>Tab</Kbd> Focus traversal — owned by the browser for accessibility.</li>
            <li><Kbd>Ctrl</Kbd><Kbd>R</Kbd> / <Kbd>F5</Kbd> Reload — the browser eats these before Anchorworks sees them.</li>
            <li><Kbd>Ctrl</Kbd><Kbd>W</Kbd> / <Kbd>Ctrl</Kbd><Kbd>T</Kbd> — browser tab management.</li>
          </UL>
          <P>
            These appear in the dialog with a small lock icon and a tooltip
            explaining why they can't be rebound.
          </P>
        </>
      ),
    },

    // ------------- Platform (new category, Wave 12) -------------
    {
      id: 'pwa-offline',
      category: t('Platform'),
      title: t('PWA & offline mode'),
      keywords: t('pwa progressive web app install offline service worker'),
      body: () => (
        <>
          <P>
            Anchorworks is a <strong>Progressive Web App</strong> (Wave 12). After
            you visit it once, the browser caches the entire app shell — JavaScript,
            CSS, fonts, icons — via a service worker. Subsequent visits load
            instantly; airplane visits work at all.
          </P>
          <H>Installing</H>
          <P>
            In Chrome / Edge on desktop, look for an "Install" icon in the address
            bar (a tiny computer-with-arrow glyph). On mobile, the browser's share
            sheet has an <em>Add to Home Screen</em> option. Either path gives you a
            standalone window with no tab strip — Anchorworks feels like a native
            app, while still running in the same sandboxed browser context.
          </P>
          <H>Offline behaviour</H>
          <P>
            With network down, every local feature keeps working: drawing, editing,
            autosaves to local storage, project file open / save, SVG / PDF / G-code
            export. The only features that need the network are the AI assistant
            (it has to reach Anthropic) and any MCP servers you've configured.
          </P>
          <H>The offline banner</H>
          <P>
            When the browser reports <code>navigator.onLine === false</code>, a small
            chip — the <code>OfflineBanner</code> — pins to the bottom-left corner
            of the window stating <em>You're offline</em>. AI-related menu items show
            a muted state and a tooltip explaining why. The banner disappears
            automatically when connectivity returns; nothing else changes.
          </P>
          <H>Service worker updates</H>
          <P>
            When we ship a new version, the service worker downloads it in the
            background on your next visit. On a subsequent reload, Anchorworks
            swaps to the new version cleanly — the canvas state is preserved across
            the update because autosave persists to local storage first. There's no
            update banner to dismiss; the change is silent.
          </P>
        </>
      ),
    },

    // ------------- Tools (latest wave) -------------
    {
      id: 'tool-knife',
      category: t('Tools'),
      title: t('Knife tool'),
      keywords: t('slice cut split freehand kerf divide carve'),
      body: () => (
        <>
          <P>
            The <strong>Knife</strong> (<Kbd>K</Kbd>) slices objects along a
            freehand line. Press and drag a dashed polyline across the artwork;
            on release every crossed object is split along that corridor. The
            sliver inside the corridor is discarded as kerf, so the surviving
            pieces carry a visible hairline gap — what a real blade leaves.
          </P>
          <H>What gets cut</H>
          <P>
            The active selection when one exists, otherwise every top-level
            object — the same targeting rule as the eraser. A graze that doesn't
            fully divide an object leaves it untouched. Press <Kbd>Esc</Kbd>
            mid-drag to cancel; each cut is a single undo entry.
          </P>
          <H>Straight cuts</H>
          <P>
            For axis-aligned splits use <em>Document → Path → Knife Split
            Horizontal / Vertical</em>: every selected closed shape is halved
            through its centre.
          </P>
        </>
      ),
    },
    {
      id: 'tool-shape-builder',
      category: t('Tools'),
      title: t('Shape Builder'),
      keywords: t('merge weld erase regions paint pathfinder combine'),
      body: () => (
        <>
          <P>
            The <strong>Shape Builder</strong> (<Kbd>Shift</Kbd><Kbd>M</Kbd>)
            merges or erases overlapping regions by painting over them. Give it
            two to eight objects — the selection when it holds two or more,
            otherwise all top-level shapes — and their overlaps are divided into
            regions live: two overlapping squares yield three (A-only, B-only,
            and the overlap).
          </P>
          <H>Drag to merge, Alt-drag to erase</H>
          <P>
            Drag across regions to sweep them; they highlight as you go. Release
            and every source that contributed a swept region unites into one
            path — dragging only the overlap of two shapes fuses both, exactly
            like Illustrator. Hold <Kbd>Alt</Kbd> when starting the drag to
            erase instead: swept regions are deleted, and partial remainders
            rebuild as separate styled paths.
          </P>
          <Note>
            <Kbd>Esc</Kbd> mid-drag cancels; untouched sources keep their object
            identity; one gesture = one undo entry.
          </Note>
        </>
      ),
    },
    {
      id: 'tool-width',
      category: t('Tools'),
      title: t('Width tool'),
      keywords: t('taper variable stroke thickness broaden narrow calligraphy'),
      body: () => (
        <>
          <P>
            The <strong>Width tool</strong> (<Kbd>Shift</Kbd><Kbd>W</Kbd>) tapers
            a stroked path by hand. Hover one and its width stations appear — a
            diamond on the centreline with a bar spanning the local width. Drag
            a station across the stroke to widen or narrow it there; press on a
            bare stretch of path to insert a station at the nearest point, then
            drag it. <Kbd>Alt</Kbd>-click a station to delete it (the two
            endpoints stay).
          </P>
          <P>
            Between stations the width follows a monotone Hermite curve — smooth
            tapering with no overshoot. On release the stroke expands into a
            filled outline; hover that outline later to re-edit the same
            stations in place. The Width profile presets in Properties (taper,
            bulge, hourglass) produce outlines the tool can re-edit too.
          </P>
          <Note>
            Station metadata is session-only — it does not survive a save and
            reload.
          </Note>
        </>
      ),
    },

    // ------------- Drawing & paths (latest wave) -------------
    {
      id: 'envelope-distort',
      category: t('Drawing & paths'),
      title: t('Envelope Distort'),
      keywords: t('warp fit top object arch badge banner reshape distort'),
      body: () => (
        <>
          <P>
            <strong>Envelope Distort — Make with Top Object</strong>
            (<em>Document → Distort &amp; Transform</em>) reshapes selected
            artwork to fill a vector shape stacked on top of it — the sign-shop
            staple for arching text into banners and badges.
          </P>
          <H>How it works</H>
          <P>
            Select the artwork plus one vector shape on top (two or more
            objects), then run the command. Every selected object except the
            top-most is remapped row by row into the top shape's outline; the
            top object itself is consumed, as in Illustrator. Text targets are
            traced into outline paths first, so any font works; raster images
            are skipped and counted in the toast.
          </P>
          <P>
            A rectangle envelope behaves as a plain resize; circles, arcs and
            custom banner shapes curve the artwork correctly.
          </P>
        </>
      ),
    },

    // ------------- Assets (latest wave) -------------
    {
      id: 'pdf-import',
      category: t('Assets'),
      title: t('PDF vector import'),
      keywords: t('pdf import vector drop file page text outlines'),
      body: () => (
        <>
          <P>
            Import vector artwork straight from a PDF with
            <em> File → Import PDF…</em>, or drop a <code>.pdf</code> anywhere
            on the canvas. Each page's drawing operations are walked and
            rebuilt as native, fully editable paths — the same pipeline as an
            SVG import — honouring transform stacks, RGB / CMYK / gray fills,
            stroke widths and fill rules. Every page of a multi-page file is
            imported.
          </P>
          <H>What's skipped</H>
          <P>
            Text is not traced: every text run is skipped and counted, and a
            warning toast tells you to convert text to outlines in the source
            app. Embedded images and PDF gradients are skipped as well; a file
            with no drawable vector content reports a clear error.
          </P>
        </>
      ),
    },
    {
      id: 'trace-presets',
      category: t('Assets'),
      title: t('Trace presets'),
      keywords: t('image trace kmeans colour logo photo cut line art raster'),
      body: () => (
        <>
          <P>
            The <strong>Trace</strong> tab of the Cut Contour dialog turns a
            raster image into cut paths. Quick presets set the whole parameter
            tuple at once — <em>Logo</em>, <em>Dark art</em>, <em>Photo high
            contrast</em>, <em>Transparent PNG</em>, <em>Noisy scan</em> — plus
            three named recipes: <em>Black &amp; White logo</em>, <em>Line art /
            sketch</em> and <em>Photo cut (multi-pass)</em>.
          </P>
          <H>Multi-colour trace</H>
          <P>
            Switch to <em>Multi</em> (the photo-cut recipe does this for you)
            and pick <strong>2–8 colours</strong>. A seeded k-means pass
            quantizes the image, then each colour region is traced separately
            with live progress — every band becomes its own cut path, ready for
            layered vinyl. Large images are downscaled first to keep the walk
            snappy.
          </P>
        </>
      ),
    },

    // ------------- Plotter & cutter (latest wave) -------------
    {
      id: 'cut-simulation',
      category: t('Plotter & cutter'),
      title: t('Cut simulation'),
      keywords: t('simulate replay animate feed rate preview plotter toggle'),
      body: () => (
        <>
          <P>
            The Plotter dialog's preview toolbar has a <strong>Simulate</strong>
            toggle (beside <em>Show print</em> and <em>Cut order</em>). With it
            on, the preview animates the job: a cutter-head marker travels each
            path paced by your configured feed and travel rates, so the replay
            runs at true cutting speed; pen-up hops render as faint dashes.
            Multi-pass paths play every pass, and the replay follows the same
            travel optimisation the output uses.
          </P>
          <P>
            Play / pause / restart, run at 0.5×, 1×, 2× or 4× speed, and watch
            the progress and elapsed-versus-total job-time readouts — handy for
            spotting a blade-down travel or a wrong start point before any
            vinyl is cut. The Code view adds a statement-level machine-code
            replay with its own scrub bar.
          </P>
        </>
      ),
    },
    {
      id: 'nesting',
      category: t('Plotter & cutter'),
      title: t('Rotation-aware nesting'),
      keywords: t('nest pack skyline material vinyl arrange rotate 90 sheet'),
      body: () => (
        <>
          <P>
            <em>Document → Nest (rotation-aware)</em>, next to Auto-arrange,
            packs two or more selected objects onto a sheet the width of your
            first artboard (or the document) and minimises the consumed height —
            every millimetre saved is uncut material kept.
          </P>
          <H>Skyline packing with 90° turns</H>
          <P>
            Later items drop into the gaps left above shorter earlier items
            instead of wasting the rest of a row, and each item is tried both
            ways up — it's rotated 90° when that slots it lower (upright wins
            ties, so shapes stay as-drawn unless turning pays). A 5 mm kerf gap
            separates pieces.
          </P>
          <P>
            The toast reports how many objects were arranged, how many turned,
            and the material utilisation percentage. Items wider than the sheet
            in both orientations overhang rather than vanish.
          </P>
        </>
      ),
    },
    {
      id: 'plotter-setup',
      category: t('Plotter & cutter'),
      title: t('Connect, position & calibrate'),
      keywords: t('connect scan identify port virtual plotter rehearsal jog position set origin calibrate blade offset overcut force test distance dry run'),
      body: () => (
        <>
          <P>
            Open <strong>Send to Plotter</strong>. It lands on the{' '}
            <strong>Cutting</strong> tab — the main line: the machine bar on
            top, the placement picture, the few settings an ordinary job
            needs, and <strong>Start cut</strong>.
          </P>
          <H>Connect — and know that it worked</H>
          <P>
            The machine bar sits on every tab and tells the truth in three
            states. Grey <strong>Not connected</strong>: press{' '}
            <strong>Connect cutter</strong>. The app opens the port by itself —
            the one that worked last time, else the one behind a cutter USB
            adapter (CH340), else the only USB port — at 9600 baud for an
            HP-GL cutter (115200 for grbl). Nothing that could change the
            machine is sent on connect.
          </P>
          <P>
            Amber <strong>Port open — machine not confirmed yet</strong> is the
            honest state of most Chinese cutters: the port is ours, but they
            never answer a query. Press <strong>Nudge the head</strong>: the
            carriage goes to the origin (where you set it), moves 3 mm right
            and back, blade up.{' '}
            <strong>Yes, it moved</strong> turns the bar green — connected.{' '}
            <strong>No, it did not move</strong> opens the troubleshoot steps:
            port, open, baud rate (try another — the head should nudge each
            time), power and ONLINE light. Green means the machine answered,
            or you saw it move — never merely “the port opened”. A port that
            is slow to open gets ten seconds; then the bar says so and offers{' '}
            <strong>Retry</strong>.
          </P>
          <P>
            <strong>Auto-connect</strong> (on by default) reconnects to the
            last machine whenever the dialog opens; <strong>Start cut</strong>{' '}
            connects by itself too when nothing is linked.
          </P>
          <H>Where it will cut</H>
          <P>
            The placement picture shows the material from the machine's side:
            the start point ⊕, the job as the blade travels it, copies in a
            row. By default the job is <strong>at the blade</strong>: its
            corner nearest the origin starts exactly at the machine origin,
            wherever the art sat on the page. Park the blade where you want
            that corner, press <strong>Origin / Set</strong> on the machine's
            panel, then <strong>Start cut</strong>. Choose{' '}
            <strong>Job at its page position</strong> for print-and-cut and
            page-true work. <strong>Mirror (HTV)</strong> flips the job for
            heat-transfer vinyl; <strong>Copies</strong> and <strong>Gap</strong>{' '}
            repeat it along the material; a known <strong>Material width</strong>{' '}
            flags a job that would run off the roll — copies included — in the
            picture and on the canvas, and <strong>Start cut</strong> asks
            before sending one.
          </P>
          <P>
            <strong>Show on canvas</strong> draws the cut lines, the start
            point and the material on the main canvas, and stays on after the
            dialog closes — close it to see the overlay behind the design; the
            badge on the canvas takes it off again.
          </P>
          <H>Speed, force, material</H>
          <P>
            Pick a material to load its settings, or set <strong>Speed</strong>{' '}
            and <strong>Blade force</strong> directly (0 leaves it to the
            machine panel). <strong>Test cut</strong> cuts a 20 mm square with
            a triangle inside, right at the blade — on scrap, to check the
            pressure before the real job. It never resets the machine and
            never feeds the sheet, so the origin you just set survives it.{' '}
            <strong>Move head / set origin</strong> opens the positioning card.
          </P>
          <H>While it cuts</H>
          <UL>
            <li>The job card shows the transfer, then the machine phase. <strong>Pause</strong> holds the stream between chunks; <strong>Stop</strong> aborts it and raises the blade. Whatever the machine already took into its buffer it may still cut — the panel's Pause / Stop is the instant halt.</li>
            <li>A machine that reports nothing counts down the estimated cut time; when the head stops, press <strong>It finished</strong>.</li>
            <li><strong>Cut again</strong> re-sends the last job — same design, same settings — for a spoiled sheet or one more copy.</li>
            <li>A machine that reports nothing still counts the paths as they go out: <strong>path k of n sent</strong>. After a <strong>Stop</strong> the card names the path it stopped at and offers <strong>Resume from path</strong> — the rest of the job, without cutting what is done again. Go by what is on the material: the machine's buffer may have carried it a path or two further.</li>
            <li><strong>Cut records</strong> (next to <em>More</em> on the Cutting tab) keeps the last twenty sends with their bytes: cut one again without opening its document, resume one that stopped, delete or clear. <strong>Fill the material</strong> sets the copies and rows that fit the material width and length you told.</li>
          </UL>
          <H>No machine at hand — rehearse</H>
          <P>
            <strong>Virtual plotter (rehearsal mode)</strong> is the first entry
            of the port list on the <strong>Machine &amp; debug</strong> tab. It
            answers like a cutter — position read-out, page size, travel
            limits — and nothing sent to it leaves the app. Use it to learn the
            cards and to try every test pattern with the blade up.
          </P>
          <H>Position &amp; test</H>
          <UL>
            <li><strong>Jog</strong> — the pad (hold a button to repeat), the arrow keys (10 mm, <Kbd>Shift</Kbd>+arrow 1 mm), or type X / Y and press Go.</li>
            <li><strong>Set origin</strong> — the current position becomes 0, 0 for the job (kept only while <em>Reset the machine before each job</em> is off).</li>
            <li><strong>Pen up / Blade tap / Feed / Eject</strong> — one-click machine actions. <strong>Test cut</strong>, <strong>Force test</strong> (five squares at rising blade pressure — weed them and the first clean lift is the force to use) and <strong>Corner tour</strong> (pen-up visits of a 100 × 100 mm rectangle) send their pattern.</li>
          </UL>
          <H>Calibrate &amp; test</H>
          <P>
            Every pattern is cut with the feed, speed and force currently set in
            the dialog, so what you see is what a job gets. Rehearse first, then
            cut on scrap:
          </P>
          <UL>
            <li><strong>Blade offset test</strong> — cells cut with a rising blade offset: take the first whose corners close cleanly, or measure the seam and let the <strong>Blade offset calculator</strong> suggest a value.</li>
            <li><strong>Overcut test</strong> — the same cells with a rising overcut.</li>
            <li><strong>Distance calibration</strong> — cut a 50, 100 or 200 mm square and measure it: you get the scale error and suggested grbl steps, and the two diagonals show whether the axes are square.</li>
            <li><strong>Dry run (pen up)</strong> — the whole job with the tool up, to check placement before cutting.</li>
            <li><strong>Positioning marks</strong> — <strong>Mark origin</strong> draws a bracket at the current origin and <strong>Ruler</strong> a scale along the axes. <strong>Drift test</strong> cuts two rows of crosses near the top and the bottom of the page: how far the lower row sits from where it should is the drift to enter in the Cut settings.</li>
          </UL>
          <P>
            Patterns are anchored to the page (the distance square sits 10 mm in
            from its top-left corner) and to the current origin, so set the{' '}
            <strong>Material length</strong> before relying on their placement.{' '}
            <strong>Show on canvas</strong> (Cutting tab) draws the job over the
            artwork with its start point and material.
          </P>
        </>
      ),
    },
    {
      id: 'plotter-brands',
      category: t('Plotter & cutter'),
      title: t('Chinese cutters: brands, USB adapters, drivers'),
      keywords: t('china chinese clone jinka pixmax goldcut liyu vicsign creation pcut kingcut redsail teneth rabbit skycut seiki refine ch340 hl-340 pl2303 driver com port printer mode brand profile baud'),
      body: () => (
        <>
          <P>
            Nearly every Chinese vinyl cutter is a Roland-compatible HP-GL
            machine at heart, behind a USB-to-serial cable. Two things differ
            from brand to brand — the <strong>baud rate</strong> and the{' '}
            <strong>cable’s chip</strong> — and both are covered by the machine
            profile and the port list.
          </P>
          <H>Pick your brand</H>
          <UL>
            <li><strong>Roland-compatible (China)</strong> — Rabbit / King Rabbit, Teneth, Redsail, Refine, Seiki, SkyCut, Saga…: HP-GL at 9600; the default for an unnamed clone.</li>
            <li><strong>Jinka 金卡</strong> (also PixMax and GoldCut) — JK boards at 9600; their CH340 link crashes on a long single line (the app writes one statement per line). The XL Pro / PRO is a USB printer-class device with no COM port unless its USB mode is set to Virtual COM.</li>
            <li><strong>Liyu 力宇 TC / TMC</strong> — fixed at <strong>19200</strong>, not 9600; the USB is the plotter’s own CDC, not a CH340. The SC series is 9600: use the clone profile.</li>
            <li><strong>Vicsign</strong> — 38400; the origin is the lower-right corner and X grows leftward, so a job “at the blade” comes out mirrored unless Mirror is on.</li>
            <li><strong>Creation PCut / KingCut</strong> — 9600 or 38400 (a panel setting); a CT630 lifts the blade on <code>PU x,y</code> but does not travel — the app sends <code>PU;</code> then <code>PAx,y;</code> for every move.</li>
            <li><strong>DM/PL boards</strong> — the Refine RH360 and the Vevor KH-870 take DM/PL only, and some Creation / Liyu / Jinka boards cut more reliably in it. Pick the <strong>DM/PL boards (China)</strong> profile or the <strong>DM-PL</strong> command type: the job is then written in DM/PL (<code>;:H A L0 ECN</code>, <code>U x,y</code> / <code>D x,y</code>, <code>@</code>). <em>Built from driver sources and board captures — not run on a real board yet</em>: make a test cut on scrap first. Force and speed are set on the panel.</li>
          </UL>
          <P>
            All of them keep flow control on <strong>none (paced)</strong>:
            the vendor software (ArtCut, SignTools) sets RTS/CTS, which is
            fine on a cable that wires CTS and blocks all output on a USB
            adapter that does not. Paced output works either way. Moves are
            absolute and never negative, and the <strong>Nudge</strong> goes
            to the origin, 3 mm out and back — some boards ignore relative
            moves or reject negative numbers.
          </P>
          <H>The port is the cable’s chip</H>
          <UL>
            <li><strong>CH340 / CH341 / CH9102 / CH343</strong> (WCH) and the <strong>HL-340</strong> clone cable — the cutter adapters. Windows 10/11 installs the driver by itself. A CH340 port that stopped working after a Windows update (November 2024: KB5046613 / KB5046542) needs WCH’s CH341SER driver again — and Windows kept from replacing it.</li>
            <li><strong>PL2303</strong> (Prolific) — “PL2303HXA PHASED OUT SINCE 2012” in Device Manager means a counterfeit chip: roll back to an older Prolific driver, or use a CH340 cable.</li>
            <li><strong>FTDI</strong> (Vicsign, Creation), <strong>CP2102</strong> (grbl boards), <strong>native CDC</strong> (Liyu TC; Jinka XL Pro in Virtual COM mode).</li>
            <li><strong>No COM port at all?</strong> Newer Jinka XL Pro / PRO, SkyCut, Secabo and Vevor boards are USB <em>printer</em>-class devices. Switch the machine’s USB mode to Virtual COM (serial) on its panel — a printer cannot be talked to over a serial port.</li>
          </UL>
          <H>When the port will not open</H>
          <P>
            The troubleshoot panel reads the Windows error code, so it says
            which of three things it is: <strong>in use</strong> by another
            program (close the cutter’s own software or a serial monitor),{' '}
            <strong>gone</strong> (replug the cutter), or <strong>refused by
            its driver</strong> (a counterfeit or outdated USB-serial driver:
            reinstall the chip maker’s driver, or try another cable).
          </P>
          <Note>
            Every setting above is sourced in{' '}
            <code>docs/research-cutters-china-aidcut-2026-12.md</code>.
          </Note>
        </>
      ),
    },
    {
      id: 'plotter-console',
      category: t('Plotter & cutter'),
      title: t('Plotter debug console'),
      keywords: t('console serial baud jog machine profile saved history tx rx'),
      body: () => (
        <>
          <P>
            The Plotter dialog's <strong>connection &amp; debug console</strong>
            is a serial terminal for your cutter. The link persists while the
            dialog is in use and survives a close / reopen, so the connection,
            its traffic log and the jog state carry over.
          </P>
          <H>The essentials</H>
          <UL>
            <li><strong>Baud</strong> — most HP-GL vinyl cutters use 9600; grbl pen plotters usually 115200. Flow control: none / hardware RTS-CTS / software XON-XOFF.</li>
            <li><strong>Jog pad</strong> — step the carriage by 1 / 5 / 10 / 25 / 50 units; arrow keys jog while the console is open, <Kbd>Shift</Kbd>+arrow nudges by 1.</li>
            <li><strong>Machine profiles</strong> — brand-specific connect init and force / speed commands; <strong>saved machines</strong> snapshot the whole cutter setup for one-click recall.</li>
            <li><strong>Job history</strong> plus a TX / RX traffic log you can copy or download.</li>
          </UL>
        </>
      ),
    },

    // ------------- Text (latest wave) -------------
    {
      id: 'csv-merge',
      category: t('Text'),
      title: t('CSV data merge'),
      keywords: t('variable data csv mail merge token records grid badge'),
      body: () => (
        <>
          <P>
            The <strong>Variable Data</strong> dialog's <em>CSV</em> tab is a
            mail merge for the canvas. Paste CSV text or load a
            <code> .csv</code> / <code>.txt</code> file, and say whether the
            first row is a header. Each column binds to a <em>named</em> text
            object — name objects first with <em>Rename Selection…</em> (Edit
            menu or right-click).
          </P>
          <H>Tokens</H>
          <P>
            Template text uses <code>{'{{Column}}'}</code> tokens, matched
            case-insensitively; unknown columns keep their token visible so
            typos stand out. A run of <code>#</code> still substitutes serial
            numbers. Generate lays every record out on a grid you control
            (columns, gaps, row- or column-major fill), with a live preview of
            the first record.
          </P>
        </>
      ),
    },

    // ------------- Getting started (latest wave) -------------
    {
      id: 'canvas-operability',
      category: t('Getting started'),
      title: t('Canvas operability'),
      keywords: t('hud axis lock wheel pan zoom preference alt duplicate middle drag'),
      body: () => (
        <>
          <P>A quick reference for how the canvas feels while you work.</P>
          <UL>
            <li><strong>Transform HUD</strong> — while scaling or rotating, a pill near the bottom shows live W × H or the angle in your document unit; the final value lingers ~650 ms after you let go.</li>
            <li><strong>Axis lock</strong> — hold <Kbd>Shift</Kbd> while dragging to lock the move to its dominant axis; the lock wins over smart guides.</li>
            <li><strong>Wheel &amp; pan</strong> — <Kbd>Shift</Kbd>+wheel always pans sideways; middle-mouse drag pans from any tool. Whether the plain wheel pans (Figma-style, default) or zooms at the cursor (Illustrator-style) is set in <em>Preferences → Editor</em> and applies immediately.</li>
            <li><strong>Alt modifiers</strong> — Alt-drag a selected object to duplicate it; hold <Kbd>Alt</Kbd> while drawing a shape to draw from the centre outwards.</li>
          </UL>
        </>
      ),
    },

    // ------------- Printing & Preferences (0.14 wave) -------------
    {
      id: 'epson-snmp-transport',
      category: t('Printing'),
      title: t('Epson maintenance: SNMP network transport'),
      keywords: t('epson maintenance snmp network transport udp 161 oid ip host bare simple 1284.4 d4 spooler remote'),
      body: () => (
        <>
          <P>
            <em>File → Epson maintenance…</em> opens the inkjet maintenance
            workbench (it needs the Windows desktop app — the banner at the
            top of the dialog says so). Next to the serial field in the
            waste-ink section sits a <strong>Transport</strong> dropdown with
            three ways to reach the printer:
          </P>
          <UL>
            <li><strong>Simple transport</strong> — escputil-style bare EPSON-CTRL packets, sent as one RAW spooler job through the local Windows print channel. The default.</li>
            <li><strong>1284.4 handshake</strong> — the full IEEE 1284.4 session (enter, open the EPSON-CTRL channel, packet per frame, exit). Newer firmware that stays silent to bare packets often answers this one.</li>
            <li><strong>SNMP network</strong> — no print job at all: the query rides a plain SNMP v1 GET (community <code>public</code>) over UDP to port 161, with the EPSON-CTRL frame bytes carried as OID arcs under Epson's enterprise OID. This is the network path the open-source epson_print_conf project uses.</li>
          </UL>
          <H>The printer IP</H>
          <P>
            Choosing SNMP reveals an IP field. It fills itself in whenever the
            selected printer's spooler port name contains an address (ports
            like <code>IP_192.168.1.50</code>), and the detected address is
            echoed next to the field — you can also type any IP or hostname by
            hand. Running an SNMP action with an empty address is refused with
            a warning. Your transport and host choice persists between
            sessions alongside the other Epson preferences.
          </P>
          <H>What can and cannot ride SNMP</H>
          <P>
            Only queries that reduce to a single bare EPSON-CTRL frame have an
            SNMP representation: the <strong>ST2 status</strong> query,
            <strong> cartridge chip (ii)</strong>, <strong>firmware (vi)</strong>,
            <strong> device ID (di)</strong>, the <em>Scan all cartridge slots</em>
            button (each slot's frame becomes one OID GET), and the whole
            waste-ink section — counter read, temporary reset, factory reset,
            EEPROM backup / restore and statistics all work over the network.
          </P>
          <P>
            Everything else — head cleaning (normal and D4), nozzle check,
            test print, initialize, the @EJL identify probe and the classic ST
            ink query — sends D4-wrapped spooler frames, REMOTE1 packets or
            actual print data that cannot fit a single OID GET. In SNMP mode
            those buttons are disabled with a tooltip explaining they need the
            local print channel, and the hex workbench's Send button is
            disabled for the same reason.
          </P>
          <Note>
            No answer? The console surfaces the driver's advice: check the IP
            and that SNMP (UDP 161) is enabled — many Epson printers ship
            with SNMP turned off in their network settings.
          </Note>
        </>
      ),
    },
    {
      id: 'epson-chip-queries',
      category: t('Printing'),
      title: t('Epson maintenance: cartridge chips, firmware, device ID'),
      keywords: t('epson cartridge chip ii vi di firmware version device id iqt production date slot scan bdc ps'),
      body: () => (
        <>
          <P>
            Three query actions in the Epson maintenance grid ask the printer
            about itself: <strong>Cartridge chip (ii)</strong>,
            <strong> Firmware version (vi)</strong> and <strong>Device ID (di)</strong>.
            Each sends one plain EPSON-CTRL frame (they work on every
            transport, including SNMP), and the decoded answer lands in the
            <em> Printer readout</em> card while the raw bytes stay in the hex
            console below.
          </P>
          <H>Cartridge chip (ii)</H>
          <P>
            The chip on a cartridge answers with an <code>@BDC PS</code> block.
            The card decodes it into the slot number, the chip's colour name
            (recognised families include T18xx/18XL, T7xx and 603XL chips),
            the production date as <code>YYYY-MM</code>, and
            <strong> IQT</strong> — the ink quantity in the printer's own chip
            units, not a percentage, so treat it as a relative reading. An
            empty slot answers <code>II:00</code>; a chip the decoder doesn't
            know shows up as an unknown chip type instead of a guess.
          </P>
          <H>Scan all cartridge slots</H>
          <P>
            Below the action grid, this button queries slots 1–8 in sequence
            and <strong>stops at the first empty or unknown slot</strong>. That
            stop is deliberate: on desktop inkjets a gap almost always means
            "no more slots", and stopping there saves up to seven timeout
            round-trips. Each answered slot gets its own line in the readout
            card.
          </P>
          <H>Firmware (vi) and Device ID (di)</H>
          <P>
            <em>vi</em> returns the firmware code plus its build date (the
            date is computed from the code the same way epson_print_conf does
            it; an implausible date falls back to the bare code).
            <em> di</em> returns the IEEE-1284 identification string
            (<code>MFG:</code> / <code>MDL:</code> / <code>CLS:</code>…),
            richer than the raw @EJL probe — and it feeds the model guess in
            the waste-ink section, so running it once can pick the right
            model for you.
          </P>
        </>
      ),
    },
    {
      id: 'object-caching',
      category: t('Preferences'),
      title: t('Object caching'),
      keywords: t('object caching performance zoom 4x bitmap cache slow drag lag crisp vector render fabric escape valve'),
      body: () => (
        <>
          <P>
            <em>Preferences → Editor</em> has a two-way <strong>Object
            caching</strong> switch: <em>Off (crisp at any zoom)</em> — the
            shipped default — and <em>On at 4× zoom and above</em>.
          </P>
          <H>Why it is off by default</H>
          <P>
            Fabric.js normally pre-paints every object onto an internal
            bitmap. Those bitmaps are sized from the object's own scale, not
            the viewport zoom, so zooming in blit-scales them like raster
            images — shapes go soft exactly when you lean in to check
            anchor-level detail or a cut path. AnchorWorks ships caching off:
            every path is re-painted as vectors each frame, crisp at every
            zoom level, which is what a vector editor should promise.
          </P>
          <H>The trade-off, and what "zoom" does about it</H>
          <P>
            Without caches, every frame is proportional to the document's
            total path complexity. On low-end machines, documents with
            hundreds or thousands of complex paths can drop frames while you
            drag and pan. The <em>zoom</em> mode is the escape valve: per-object
            bitmap caches are enabled only while the viewport is at 4× zoom
            or higher — deep-inspection territory, where each repaint
            re-rasterises the whole document for a tiny visible region and
            stutter hurts most — and disabled again below the threshold.
          </P>
          <P>
            One caveat: a cached bitmap magnified at 4× or more is resampled,
            so thin strokes and small text can look slightly softer while you
            are zoomed in. Zoom back below 4× (or flip the preference to
            <em> Off</em>) and crisp vectors return immediately — handy for
            side-by-side comparison.
          </P>
          <Note>
            The setting applies immediately when you press Apply and persists
            under its own localStorage key (<code>vector.objectCaching</code>),
            separate from the main preferences blob. Caching is a runtime
            render flag only — it is never serialised, so undo / redo history
            and project files are unaffected no matter which way it's set.
          </Note>
        </>
      ),
    },

    // ------------- Stickers & cutting (new category, print-cut waves) -------------
    {
      id: 'make-sticker',
      category: t('Stickers & cutting'),
      title: t('Make Sticker'),
      keywords: t('sticker die cut kiss perf border underlay weld offset white preset cricut stickermule'),
      body: () => (
        <>
          <P>
            <strong>Make Sticker…</strong> (Document menu, or
            <Kbd>Ctrl</Kbd><Kbd>Alt</Kbd><Kbd>K</Kbd> — plain
            <Kbd>Ctrl</Kbd><Kbd>K</Kbd> stays the Command Palette) turns the selection
            into a print-then-cut sticker in one pass: the art is welded, the silhouette
            is offset outward with round joins by the border width, the offset ring
            prints as an underlay beneath the art, and the same ring becomes the cut
            contour. It needs a selection — an empty-canvas press toasts
            <em> Select something first.</em> and re-closes.
          </P>
          <H>Options</H>
          <UL>
            <li><strong>Border</strong> — 0–20 mm, default 2.54 mm (the Sticker Mule white-border standard)</li>
            <li><strong>Underlay</strong> — White / None / Custom colour, printed behind the art</li>
            <li><strong>Passes</strong> — 1–5 replays of the contour for stubborn material</li>
            <li><strong>Bleed</strong> — 0–5 mm of ink smear (see <strong>Auto bleed</strong>)</li>
          </UL>
          <H>Cut types</H>
          <P>
            <strong>Die-cut</strong> cuts through the full stack along the offset
            contour; <strong>Kiss-cut</strong> cuts the sticker layer only — the
            carrier sheet stays intact; <strong>Perf border</strong> adds a through-cut
            border released last so the sheet stays anchored. Presets cover Sticker
            Mule white 2.54 mm, Minimum white 1.59 mm, Wide white 4 mm, Full bleed
            (no border) and Black 2.54 mm. The contour lands in the store's cut
            paths — <strong>Cut kinds &amp; ordering</strong> explains what happens
            next.
          </P>
        </>
      ),
    },
    {
      id: 'auto-bleed',
      category: t('Stickers & cutting'),
      title: t('Auto bleed'),
      keywords: t('bleed smear ring-3 nearest colour edge pixels print then cut cricut'),
      body: () => (
        <>
          <P>
            Print-then-cut rarely registers perfectly — if the ink ends exactly at the
            cut line, a hair of misalignment leaves a white sliver. <strong>Auto
            bleed</strong> grows the ink past the contour so the blade always lands on
            colour: the artwork is rasterized and its edge pixels smeared outward,
            Cricut-style. Make Sticker exposes it as <em>Bleed (mm)</em> (0–5);
            <strong> Production Preview</strong> bakes the same smear into every copy
            (default 1.6 mm).
          </P>
          <H>Ring vs nearest</H>
          <UL>
            <li><strong>Ring smear</strong> (default) redraws the edge outward in sampled rings — works everywhere, including headless rendering.</li>
            <li><strong>Nearest</strong> (HQ) gives every transparent pixel within the bleed the colour of its nearest opaque source pixel — sharper colour continuity, but it needs real canvas pixels and falls back when they aren't there.</li>
          </UL>
          <P>
            In Production Preview the proposed cut paths ride along so the smear is
            masked back down to the cut lines — bleed from neighbouring copies never
            bridges the gap between them. On canvas the stacking is bleed raster,
            then underlay ring, then the original art on top.
          </P>
        </>
      ),
    },
    {
      id: 'surface-wrap',
      category: t('Stickers & cutting'),
      title: t('Surface Wrap'),
      keywords: t('wrap cylinder cone frustum gore sphere unwrap tumbler bottle label decal development'),
      body: () => (
        <>
          <P>
            <strong>Surface Wrap…</strong> (Document menu) unrolls a surface into the
            flat development you actually cut — added as a dashed guide outline on the
            canvas, a manual cut path, or both (both on by default).
          </P>
          <UL>
            <li><strong>Cylinder</strong> — a strip π·D wide × the height, plus 0–30 mm overlap. Defaults Ø 70 × 160 mm ("Straight bottle label").</li>
            <li><strong>Cone (frustum)</strong> — an annular sector with R = L·D/(D−d), r = L·d/(D−d) and θ = 360°·(D−d)/(2L), plus optional 0–30° overlap. Defaults 95 → 82 mm over a 110 mm slant (30 oz tumbler); the bottom diameter must exceed the top.</li>
            <li><strong>Sphere gore</strong> — one lune of a 4–24-segment sphere; defaults Ø 80 mm with 12 gores. The live readout reports gore height and max width.</li>
          </UL>
          <P>
            Presets cover the straight-bottle label, the 30 oz tumbler 95→82 taper, a
            wedding-cup 82→55 taper and the 80 mm sphere ornament.
          </P>
          <Note>
            Vinyl stretches and seams drift — the dialog's own advice for cones holds
            for every kind: cut test-fit vinyl before the final wrap.
          </Note>
        </>
      ),
    },
    {
      id: 'production-preview',
      category: t('Stickers & cutting'),
      title: t('Production Preview'),
      keywords: t('production preview imposition sheet copies nest bleed registration marks roll material'),
      body: () => (
        <>
          <P>
            <strong>Production Preview…</strong> (Document menu) imposes the selection
            onto a printable sheet: copies nested true-shape (90° turns allowed), ink
            bleed baked in, a magenta cut-line overlay and four corner L registration
            marks. The preview rebuilds live about 250 ms after any change and reports
            copies, sheet size and material used.
          </P>
          <H>Sheets &amp; copies</H>
          <P>
            Sheet presets: A4 (210×297), A3 (297×420), Letter (216×279), Roll 300 mm
            and Roll 600 mm; height 0 means roll — it grows to whatever the nesting
            consumes. Gap 0–10 mm (default 2), copies 1–200 (default 50), bleed 0–5 mm
            in Ring or Nearest mode (see <strong>Auto bleed</strong>).
          </P>
          <P>
            <strong>Apply</strong> inserts the composed sheet as one image at the
            document origin and <strong>replaces</strong> the cut paths with the
            imposed per-copy contours plus marks — what you previewed is exactly what
            prints and cuts, as a single undo step. A design with no cut paths yields a
            sheet that carries only registration marks. Print it at 100% and continue
            with <strong>Print-then-cut marks</strong>.
          </P>
        </>
      ),
    },
    {
      id: 'print-cut-marks',
      category: t('Stickers & cutting'),
      title: t('Print-then-cut marks'),
      keywords: t('registration marks graphtec arms silhouette roland arm stroke scale check print prep'),
      body: () => (
        <>
          <P>
            The Print dialog's <strong>Print Prep</strong> section styles the
            registration marks a cutter will look for. The <em>Sticker prep</em> preset
            sets 2 mm bleed, crop marks, Silhouette-style registration marks and the
            scale check in one click; <em>Press prep</em> (3 mm bleed) and
            <em> Proof prep</em> cover plain printing.
          </P>
          <H>Mark styles</H>
          <UL>
            <li><strong>Graphtec ARMS</strong> — 20 mm arms, 0.7 mm stroke, marks point inward</li>
            <li><strong>Silhouette</strong> — 10 mm arms, 0.25 mm stroke, offset 3 mm</li>
            <li><strong>Roland</strong> — 25 mm arms, 0.5 mm stroke, offset 3 mm</li>
            <li><strong>Generic press</strong> — plain corner marks offset 4 mm</li>
          </UL>
          <P>
            Arm and stroke follow the style's defaults until you edit them;
            <em> Style default</em> resets. <strong>Scale check</strong> prints a
            50 × 9 mm block — measure it before cutting. The marks only register if the
            print ran at 100% / Actual size, so never let the print driver scale the
            page.
          </P>
        </>
      ),
    },
    {
      id: 'data-link',
      category: t('Stickers & cutting'),
      title: t('Data-Link handoff'),
      keywords: t('data link barcode code39 network cutter tcp 9100 tauri graphtec handshake job'),
      body: () => (
        <>
          <P>
            <strong>Data-Link</strong> hands a job to a networked Graphtec cutter by
            barcode. In Print Prep, the <em>Data-Link barcode</em> toggle prints a
            roll-media CODE39 band plus a 50 × 9 mm Start Mark; the band carries a link
            info of up to 9 characters that must not start with <code>G</code>
            (reserved) — <code>ANCHOR01</code> seeds it.
          </P>
          <P>
            In the Plotter dialog, the <strong>Data-Link (network cutter)</strong>
            section is desktop-build only (Tauri) — the web runtime has no raw sockets.
            Enter the cutter's host or IP, the port (Graphtec listens on raw TCP 9100)
            and a job name of 1–25 printable characters (first not <code>G</code>) that
            matches the printed band's link info.
          </P>
          <H>The handshake</H>
          <P>
            <em>Connect &amp; send</em> runs the ESC.d sequence: d1 polls status, d2
            reads the barcode the operator scanned, d3 offers the job list (at most 8
            names), d4 reads the picked job, d5 transfers the registration vector in
            0.1 mm units, d6 declares the command type, then the bare HP-GL payload
            streams. Every step lands in the on-screen log. If the cutter reports no
            job selected, scan the printed band — or pick the job on the machine panel
            — and send again.
          </P>
          <Note>
            The exchange mirrors the FC9000-validated open-graphtec-server reference,
            but this implementation's behaviour against real cutters is still
            validation-pending — persistent connections especially.
          </Note>
        </>
      ),
    },
    {
      id: 'cut-layer-exports',
      category: t('Stickers & cutting'),
      title: t('Cut-layer exports'),
      keywords: t('export svg pdf cut layer cutcontour perfcutcontour magenta spot colour rip versaworks rasterlink iso 19593'),
      body: () => (
        <>
          <P>
            <em>File → Export SVG (with cut layer)</em> and
            <em> File → Export PDF (with cut layer)</em> append the store's cut paths
            to the artwork for RIPs that drive print-and-cut machines.
          </P>
          <UL>
            <li><strong>SVG</strong> — a <code>&lt;g id="cut-layer"&gt;</code> with one path per contour, class <code>CutContour</code> (or <code>PerfCutContour</code> for kiss / perf cuts), stroked 100% magenta <code>#FF00FF</code> hairline, 0.25 mm by default — the spot-colour convention Roland VersaWorks and Mimaki RasterLink7 recognize.</li>
            <li><strong>PDF</strong> — vector PDF with the magenta overlay wrapped in ISO 19593-1:2018 processing-steps optional content groups (Cutting vs PartialCutting), so compliant prepress tools can show or hide the cut layer.</li>
            <li><strong>DXF</strong> — per-layer DXF from the Plotter dialog's Layers section, for lasers and CAD (see <strong>Layered vinyl</strong>).</li>
          </UL>
          <P>
            The SVG paths carry <code>data-cut-kind</code> so downstream tooling can
            recover the cut kind. VersaWorks / RasterLink7 users assign the magenta as
            the cut line in the RIP; the ISO OCG path suits newer preflight workflows.
          </P>
        </>
      ),
    },
    {
      id: 'layered-vinyl',
      category: t('Stickers & cutting'),
      title: t('Layered vinyl'),
      keywords: t('layered vinyl multi colour layer mirror trap dxf marks stacking alignment'),
      body: () => (
        <>
          <P>
            When the cut job holds two or more vinyl colours, the Plotter dialog grows
            a <strong>Layers (multi-colour vinyl)</strong> section: one job per colour,
            stacked bottom-first with the largest layer at the bottom.
          </P>
          <UL>
            <li><strong>Shared marks</strong> — colourless geometry (registration marks, weed borders) is cut identically into every layer, so the stack aligns by matching the same marks.</li>
            <li><strong>Per-layer mirror</strong> — each row can override the global mirror (the HTV carrier side differs per layer).</li>
            <li><strong>Per-layer send</strong> — send-all pauses between layers for the vinyl swap and stops cleanly if you decline.</li>
            <li><strong>Per-layer save</strong> — a plotter file or a DXF per colour (<code>layer-2-ff9a1f</code>-style names), or all of them staggered about 300 ms apart.</li>
          </UL>
          <P>
            Layer alignment tolerance is ~0.5 mm — design a 0.5–1 mm trap so
            misregistration shows as overlap, not a gap. <em>Trap layers</em> grows
            every layer except the bottom outward to exactly that (0.5 mm default,
            with a dry-run count of how many paths would move).
          </P>
        </>
      ),
    },

    // ------------- Plotter & cutter (print-cut waves) -------------
    {
      id: 'weed-check',
      category: t('Plotter & cutter'),
      title: t('Weed check'),
      keywords: t('weed weeding preflight thin feature narrow gap small island vinyl htv glitter profile'),
      body: () => (
        <>
          <P>
            The Plotter dialog's Code tab carries a <strong>Weed check (weeding
            preflight)</strong> panel that lints the job against a material profile
            before any vinyl is wasted:
          </P>
          <UL>
            <li><strong>Vinyl</strong> — strokes ≥ 1.5 mm, gaps ≥ 1 mm, islands ≥ 4 mm², cap height ≥ 5 mm</li>
            <li><strong>HTV</strong> — same floors, islands ≥ 6 mm²</li>
            <li><strong>Glitter HTV</strong> — 3 mm / 2.5 mm / 12 mm² / 10 mm; glitter flakes demand roughly twice everything</li>
            <li><strong>Sticker paper</strong> — 1.59 mm (1/16") floors throughout</li>
          </UL>
          <P>
            Three issue kinds are reported with the offending measurement: <strong>thin
            feature</strong> (a stroke's narrowest waist, pinch necks included),
            <strong> narrow gap</strong> (two cuts too close — weed pull bridges them)
            and <strong>small island</strong> (enclosed detail that won't lift out
            cleanly). Jobs with more than 400 paths skip the run rather than stall.
          </P>
          <Note>
            Measurements within about half a millimetre of the floor are flagged on
            purpose: the raster probe carries ±0.25 mm of pixel quantization, so
            borderline widths are surfaced instead of silently cleared.
          </Note>
        </>
      ),
    },
    {
      id: 'cut-kinds',
      category: t('Plotter & cutter'),
      title: t('Cut kinds & ordering'),
      keywords: t('cut kind outline trace manual kiss perf through ordering rank persistence'),
      body: () => (
        <>
          <P>
            Every cut path carries a kind: <strong>outline</strong> (offset contour from
            vector art), <strong>trace</strong> (raster-traced edge), <strong>manual</strong>
            (drawn geometry — Surface Wrap uses it), <strong>regmark</strong>,
            <strong> kiss</strong> and <strong>perf</strong>. Outline and trace contours
            remember the source object's colour; that colour drives Cut by colour and
            the Layers section, while colourless geometry (regmarks, weed borders)
            always cuts.
          </P>
          <H>Ordering</H>
          <P>
            Emission order is a hard constraint: all through-cuts first, then
            kiss-cuts, then the perf border — released last so the sheet stays anchored
            to the carrier while everything else is cut. Travel optimisation can only
            reorder paths within a kind group, so optimising for speed never breaks the
            sequence.
          </P>
          <H>Persistence &amp; cleanup</H>
          <P>
            Cut paths serialise with project files (schema v2; older v1 files simply
            load with none) and ride autosave. The Document menu's Clear items remove
            them by kind — contour, trace, regmarks — or all at once.
          </P>
        </>
      ),
    },
    {
      id: 'cut-path-nesting',
      category: t('Plotter & cutter'),
      title: t('Cut-path nesting'),
      keywords: t('nest packer hull true shape raster part in hole vinyl sheet gap material'),
      body: () => (
        <>
          <P>
            Three packers, two of which move only the cut geometry — the printed art
            stays exactly where it is.
          </P>
          <UL>
            <li><strong>Objects</strong> — <em>Nest (rotation-aware)</em> packs canvas objects on a sheet; see <strong>Rotation-aware nesting</strong>.</li>
            <li><strong>Vinyl hull</strong> — <em>File → Nest cut paths (vinyl)</em>: a convex-hull skyline packer, the right cheap fit for blob-like decals.</li>
            <li><strong>Raster true-shape</strong> — <em>File → Nest cut paths (raster true-shape)</em>: an occupancy-grid packer (2 px/mm) that interlocks Ls, C-channels and lettering counters into each other's concavities — including part-in-hole, where smaller parts drop inside larger parts' cut-outs with the same gap kept to the hole walls. At most 60 parts place per run.</li>
          </UL>
          <P>
            Sheet width defaults to the document width in mm (at least 150 mm);
            regmarks are excluded from the packing and appended unchanged. The gap
            defaults to 2 mm — figure 2–3 mm for kiss-cut sheets and 1–2 mm on rolls.
            Each run reports pieces nested and material used, and lands as one undo
            step.
          </P>
        </>
      ),
    },
    {
      id: 'arms-blade-offset',
      category: t('Plotter & cutter'),
      title: t('ARMS & blade offset'),
      keywords: t('arms blade offset corner loop overcut graphtec tb registration fc dialect drag knife'),
      body: () => (
        <>
          <P>
            Two cutter-side corrections live in the Plotter dialog.
          </P>
          <H>ARMS registration (print &amp; cut)</H>
          <P>
            Emittable only on HP-GL with the <em>Graphtec FC (FS / VS)</em> dialect.
            The toggle prepends the GP-GL TB registration block — TB99 enters setup,
            TB51 arm length, TB52 mark type, TB54 sensor origin, TB55 search
            direction, TB24 search area — and TB0 after the footer leaves ARMS mode.
            Defaults: 20 mm arms (4–20), type-2 square marks (four inward corner
            L-brackets; type 1 is circle) and a 200 × 150 mm search rectangle, with
            <em> Auto</em> filling it from the job bounding box. Pair it with the
            Graphtec ARMS style under <strong>Print-then-cut marks</strong>.
          </P>
          <H>Blade offset &amp; overcut</H>
          <P>
            A drag knife swivels behind its shank, so the tip trails a small loop at
            every corner. <strong>Blade offset</strong> compensates — 0.25 mm is
            typical for a 45° blade (presets 0 / 0.25 / 0.5 mm) and the generator
            inserts the corner loops for you. <strong>Overcut</strong> extends each
            closed cut slightly past its start point so corners fully release
            (presets from 0 to 1 mm).
          </P>
        </>
      ),
    },
  ];
}

// Typed as LucideIcon (not the bare `{ size?: number }` shape it was before)
// so consumers can pass standard Lucide props like `aria-hidden`, `className`,
// `strokeWidth` etc. without TypeScript narrowing them away.
const CATEGORY_ICONS: Record<string, LucideIcon> = {
  'Getting started': Compass,
  'Tools': MousePointer2,
  'Drawing & paths': PenTool,
  'View': Eye,
  'Styling': Palette,
  'Text': Type,
  'Layers & layout': LayersIcon,
  'Assets': ImageIcon,
  'Templates': FileText,
  'AI assistant': Sparkles,
  'Plotter & cutter': Send,
  'Printing': Printer,
  'Save & restore': Save,
  'Preferences': Settings,
  'Platform': Cloud,
  'Keyboard shortcuts': Keyboard,
  'Accessibility': Accessibility,
  'Stickers & cutting': Sticker,
};

export function HelpCenter() {
  const t = useT();
  const open = useEditor((s) => s.showHelpCenter);
  const setModal = useEditor((s) => s.setModal);
  const [query, setQuery] = useState('');
  const [reviewedSearchAction, setReviewedSearchAction] = useState('');
  const [selectedId, setSelectedId] = useState<string>('welcome');
  const searchRef = useRef<HTMLInputElement>(null);
  const firstTopicRef = useRef<HTMLButtonElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  const topics = useMemo(() => buildTopics(t), [t]);

  // Maintain a stable mapping from translated category back to the raw
  // English key so the icon lookup keeps working regardless of language.
  const categoryEnglish = useMemo(() => {
    const map = new Map<string, string>();
    map.set(t('Getting started'), 'Getting started');
    map.set(t('Tools'), 'Tools');
    map.set(t('Drawing & paths'), 'Drawing & paths');
    map.set(t('View'), 'View');
    map.set(t('Styling'), 'Styling');
    map.set(t('Text'), 'Text');
    map.set(t('Layers & layout'), 'Layers & layout');
    map.set(t('Assets'), 'Assets');
    map.set(t('Templates'), 'Templates');
    map.set(t('AI assistant'), 'AI assistant');
    map.set(t('Plotter & cutter'), 'Plotter & cutter');
    map.set(t('Printing'), 'Printing');
    map.set(t('Save & restore'), 'Save & restore');
    map.set(t('Preferences'), 'Preferences');
    map.set(t('Platform'), 'Platform');
    map.set(t('Keyboard shortcuts'), 'Keyboard shortcuts');
    map.set(t('Accessibility'), 'Accessibility');
    map.set(t('Stickers & cutting'), 'Stickers & cutting');
    return map;
  }, [t]);

  // Fuzzy filter — substring match against title, category and keywords.
  // Cheap and predictable; we have ~90 topics, not 50,000.
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return topics;
    return topics.filter((tp) => {
      const hay = `${tp.title} ${tp.category} ${tp.keywords ?? ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [topics, query]);

  // Group filtered topics by category, preserving the order they appear
  // in the topic list (which is the order I authored them in).
  const grouped = useMemo(() => {
    const groups: { category: string; topics: Topic[] }[] = [];
    const seen = new Map<string, Topic[]>();
    for (const tp of filtered) {
      if (!seen.has(tp.category)) {
        const arr: Topic[] = [];
        seen.set(tp.category, arr);
        groups.push({ category: tp.category, topics: arr });
      }
      seen.get(tp.category)!.push(tp);
    }
    return groups;
  }, [filtered]);

  // If the active topic falls outside the filtered list, jump to the first
  // visible result so the body panel always reflects something the user sees
  // in the rail. Derive this in render to avoid the setState-in-effect cascade.
  const safeSelectedId =
    filtered.length && !filtered.find((tp) => tp.id === selectedId)
      ? filtered[0].id
      : selectedId;

  const selectedTopic = useMemo(
    () => topics.find((tp) => tp.id === safeSelectedId) ?? topics[0],
    [topics, safeSelectedId],
  );
  const selectedTopicIndex = filtered.findIndex((tp) => tp.id === safeSelectedId);

  const focusTopicButton = (index: number) => {
    const topic = filtered[index];
    if (!topic) return;
    setSelectedId(topic.id);
    requestAnimationFrame(() => {
      document.querySelector<HTMLButtonElement>(`[data-help-topic-index="${index}"]`)?.focus();
    });
  };

  const handleTopicListKeys = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const activeIndex = Number((document.activeElement as HTMLElement | null)?.dataset.helpTopicIndex ?? filtered.findIndex((tp) => tp.id === safeSelectedId));
    const safeActiveIndex = activeIndex >= 0 ? activeIndex : 0;
    const lastIndex = filtered.length - 1;
    const nextIndex = event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? lastIndex
        : Math.max(0, Math.min(lastIndex, safeActiveIndex + (event.key === 'ArrowDown' ? 1 : -1)));
    focusTopicButton(nextIndex);
  };

  const handleSearchActionKeys = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-help-search-action]'));
    if (buttons.length === 0) return;
    const currentIndex = Math.max(0, buttons.indexOf(document.activeElement as HTMLButtonElement));
    const nextIndex = event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? buttons.length - 1
        : event.key === 'ArrowRight'
          ? (currentIndex + 1) % buttons.length
          : (currentIndex - 1 + buttons.length) % buttons.length;
    event.preventDefault();
    const nextButton = buttons[nextIndex];
    setReviewedSearchAction(nextButton?.dataset.helpSearchActionReview ?? nextButton?.textContent?.trim() ?? '');
    nextButton?.focus();
  };

  // When the dialog opens, focus the search input and reset to the welcome topic
  // on the first open (subsequent opens preserve where the user was).
  useEffect(() => {
    if (open) {
      requestAnimationFrame(() => searchRef.current?.focus());
    }
  }, [open]);

  // Scroll the body back to the top whenever the active topic changes.
  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [safeSelectedId]);

  // Escape closes the dialog from anywhere — including when the search input
  // has focus (it would otherwise swallow Escape). Document-level listener so
  // we don't rely on bubble order from the input's own keydown.
  const close = useCallback(() => setModal('showHelpCenter', false), [setModal]);
  useEscapeClose(open, close);
  useFocusRestore(open);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs"
      onClick={close}
      role="dialog"
      aria-modal="true"
      aria-labelledby="help-center-title"
    >
      <div
        className="w-[880px] max-w-[95vw] h-[70vh] bg-panel border border-border rounded-lg shadow-2xl overflow-hidden flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-4 py-2.5 border-b border-border bg-panel2 shrink-0">
          <div className="flex items-center gap-2">
            <BookOpen size={14} className="text-accent2" aria-hidden="true" />
            <h2 id="help-center-title" className="dialog-title">{t('Help Center')}</h2>
          </div>
          <button onClick={close} className="btn-dialog-close" aria-label={t('Close')}>
            <X size={14} aria-hidden="true" />
          </button>
        </div>

        <div className="flex-1 flex overflow-hidden">
          {/* Left rail */}
          <div className="w-[220px] shrink-0 border-r border-border bg-panel2/40 flex flex-col">
            <div className="px-3 py-2 border-b border-border">
              <div className="flex items-center gap-2 bg-panel border border-border rounded px-2 py-1 focus-within:border-accent2">
                <Search size={12} className="text-muted shrink-0" aria-hidden="true" />
                <input
                  ref={searchRef}
                  type="text"
                  spellCheck={false}
                  autoComplete="off"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing && filtered[0]) {
                      e.preventDefault();
                      setSelectedId(filtered[0].id);
                      requestAnimationFrame(() => bodyRef.current?.focus());
                      return;
                    }
                    if (e.key === 'ArrowDown' && filtered[0]) {
                      e.preventDefault();
                      setSelectedId(filtered[0].id);
                      requestAnimationFrame(() => firstTopicRef.current?.focus());
                      return;
                    }
                    if (e.key === 'Escape' && query) {
                      e.preventDefault();
                      e.stopPropagation();
                      setQuery('');
                    }
                  }}
                  placeholder={t('Search topics…')}
                  aria-label={t('Search topics…')}
                  title={`${t('Press Enter to open first search result')} · ${t('Press Arrow Down to focus first topic')}`}
                  className="min-w-0 flex-1 bg-transparent outline-hidden text-xs text-ink placeholder:text-muted/70"
                />
              </div>
              <div className="mt-1 flex items-center justify-between gap-2 text-[10px] text-muted tabular-nums" aria-live="polite">
                <span>{query.trim() ? `${filtered.length} / ${topics.length} ${t('matches')}` : `${topics.length} ${t('topics')}`}</span>
                <div
                  className="flex items-center gap-2"
                  role="toolbar"
                  aria-label={t('Help search actions')}
                  aria-describedby="help-search-action-review-status"
                  title={t('Use arrow keys to review help search actions')}
                  onKeyDown={handleSearchActionKeys}
                >
                  <span id="help-search-action-review-status" className="sr-only" aria-live="polite">
                    {`${t('Reviewing')} ${reviewedSearchAction || t('Help search actions')}`}
                  </span>
                  {query && filtered.length > 0 && (
                    <button
                      type="button"
                      className="hover:text-ink underline-offset-2 hover:underline transition-colors"
                      data-help-search-action
                      data-help-search-action-review={t('Open first search result')}
                      onFocus={() => setReviewedSearchAction(t('Open first search result'))}
                      onClick={() => {
                        const first = filtered[0];
                        if (!first) return;
                        setSelectedId(first.id);
                        requestAnimationFrame(() => bodyRef.current?.focus());
                      }}
                      title={t('Open first search result')}
                    >
                      {t('Open First')}
                    </button>
                  )}
                  {query && (
                    <button
                      type="button"
                      className="hover:text-ink underline-offset-2 hover:underline transition-colors"
                      data-help-search-action
                      data-help-search-action-review={t('Clear search')}
                      onFocus={() => setReviewedSearchAction(t('Clear search'))}
                      onClick={() => setQuery('')}
                      title={t('Clear search')}
                    >
                      {t('Clear search')}
                    </button>
                  )}
                </div>
              </div>
            </div>
            {/* sr-only review announcer for the topics list below. Kept as a
                sibling, NOT inside the listbox — an aria-live region carries
                an implicit role "status" which is not a valid listbox child
                (axe aria-required-children). aria-describedby on the listbox
                still resolves it by id. */}
            <div id="help-topic-review-status" className="sr-only" aria-live="polite">
              {selectedTopicIndex >= 0
                ? `${t('Reviewing')} ${selectedTopic.title} ${selectedTopicIndex + 1} / ${filtered.length}. ${selectedTopic.category}`
                : t('No topics match')}
            </div>
            <div
              className="flex-1 overflow-y-auto py-2"
              role="listbox"
              aria-label={t('Help topics')}
              aria-describedby="help-topic-review-status"
              title={t('Use arrow keys to review help topics')}
              onKeyDown={handleTopicListKeys}
            >
              {grouped.length === 0 ? (
                <div className="flex flex-col items-center text-center px-3 py-6">
                  {/* Open-book + question-mark — matches the other empty-state
                      illustrations (Layers / Assets / Symbols / Artboards). */}
                  <svg width="48" height="40" viewBox="0 0 48 40" fill="none" className="mb-2 opacity-70" aria-hidden="true" style={{ color: 'var(--muted)' }}>
                    <path d="M6 8 L 23 8 L 24 32 L 6 32 Z" stroke="currentColor" strokeOpacity="0.7" strokeWidth="1" strokeLinejoin="round" />
                    <path d="M42 8 L 25 8 L 24 32 L 42 32 Z" stroke="currentColor" strokeOpacity="0.7" strokeWidth="1" strokeLinejoin="round" />
                    <path d="M30 16 a 3 3 0 1 1 4 2.5 L 33 22" stroke="var(--accent2)" strokeWidth="1.4" strokeLinecap="round" fill="none" />
                    <circle cx="33" cy="26" r="0.9" fill="var(--accent)" />
                  </svg>
                  <div className="text-xs text-ink/90 mb-1">{t('No topics match')}</div>
                  <div className="type-caption leading-relaxed max-w-[180px]">
                    {t('Try a shorter or different keyword.')}
                  </div>
                  {query && (
                    <button
                      type="button"
                      className="btn py-1! px-2! text-[10px] mt-2"
                      onClick={() => setQuery('')}
                    >
                      {t('Clear search')}
                    </button>
                  )}
                </div>
              ) : (
                grouped.map((g) => {
                  const Icon = CATEGORY_ICONS[categoryEnglish.get(g.category) ?? ''] ?? Wand2;
                  return (
                    // role="group" per category — a listbox may only own
                    // option/group children (axe aria-required-children), and
                    // even inside a group a heading role counts as an
                    // unallowed child. The group's aria-label carries the
                    // category name to screen readers; the visual header is
                    // marked presentational so only the options remain in the
                    // a11y tree (the standard grouped-listbox pattern).
                    <div key={g.category} className="mb-3" role="group" aria-label={g.category}>
                      <h3 role="presentation" className="field-label flex items-center gap-1.5 px-3 font-semibold">
                        <Icon size={11} aria-hidden="true" />
                        <span>{g.category}</span>
                      </h3>
                      <div>
                        {g.topics.map((tp) => {
                          const active = tp.id === safeSelectedId;
                          const isFirst = filtered[0]?.id === tp.id;
                          const topicIndex = filtered.findIndex((item) => item.id === tp.id);
                          return (
                            <button
                              key={tp.id}
                              ref={isFirst ? firstTopicRef : undefined}
                              type="button"
                              role="option"
                              data-help-topic-index={topicIndex}
                              onClick={() => setSelectedId(tp.id)}
                              aria-current={active ? 'page' : undefined}
                              aria-selected={active}
                              className={`w-full text-left px-3 py-1.5 text-xs truncate transition-colors ${
                                active
                                  ? 'bg-panel3 text-ink border-l-2 border-accent2 pl-[10px]'
                                  : 'text-ink/80 hover:bg-panel3/60 hover:text-ink'
                              }`}
                            >
                              {tp.title}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Right body. tabIndex makes the scroll region keyboard-reachable
              (axe `scrollable-region-focusable`). */}
          <div
            ref={bodyRef}
            className="flex-1 overflow-y-auto"
            tabIndex={0}
            role="region"
            aria-label={t('Topic')}
          >
            <div className="px-7 py-6 max-w-[600px]">
              <div className="field-label">
                {selectedTopic.category}
              </div>
              <h2 className="type-display mb-4 leading-tight">
                {selectedTopic.title}
              </h2>
              <div className="space-y-3">{selectedTopic.body()}</div>
            </div>
          </div>
        </div>

        <div className="px-4 py-2 border-t border-border bg-panel2 text-[10px] text-muted flex items-center justify-between shrink-0">
          <span>
            {t('Press')} <Kbd>F1</Kbd> {t('anytime to open this dialog.')}
          </span>
          <span className="tabular-nums">{filtered.length} / {topics.length}</span>
        </div>
      </div>
    </div>
  );
}
