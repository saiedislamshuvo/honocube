/* global process, console */
/**
 * Compiles the Tailwind-style utility classes used inside
 * @honocube/ui and @honocube/app into plain CSS, written into
 * packages/ui/styles.css between the GENERATED markers.
 *
 * Why: generated screens must be styled with one CSS import and no
 * host Tailwind wiring. Tailwind is not a dependency of any
 * @honocube package (no version forced on hosts), so the shipped
 * stylesheet carries the utilities itself. Hosts that do run
 * Tailwind keep working: the same classes resolve to the same
 * declarations, and tokens stay overridable CSS variables.
 *
 * Run after changing component classes:
 *   node packages/ui/scripts/generate-styles.mjs
 * Unknown utility-shaped classes fail loudly instead of silently
 * shipping an unstyled screen.
 */
import { readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const uiRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(uiRoot, "../..");

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) out.push(...walk(path));
    else if (/\.tsx$/.test(entry)) out.push(path);
  }
  return out;
}

/** Every string literal token in ui+app sources. */
function extractTokens() {
  const tokens = new Set();
  for (const pkg of ["ui", "app"]) {
    for (const file of walk(join(repoRoot, "packages", pkg, "src"))) {
      const source = readFileSync(file, "utf8");
      for (const match of source.matchAll(/"([^"\n]*)"|'([^'\n]*)'|`([^`]*)`/g)) {
        const text = match[1] ?? match[2] ?? match[3] ?? "";
        for (const token of text.split(/\s+/)) {
          if (token && /^[a-zA-Z0-9_:\-\/\.\[\]\(\)%#,!&=]+$/.test(token)) tokens.add(token);
        }
      }
    }
  }
  return tokens;
}

const SEMANTIC = [
  "background", "foreground", "card", "card-foreground", "popover",
  "popover-foreground", "primary", "primary-foreground", "secondary",
  "secondary-foreground", "muted", "muted-foreground", "accent",
  "accent-foreground", "destructive", "destructive-foreground",
  "border", "input", "ring", "sidebar", "sidebar-foreground",
  "sidebar-primary", "sidebar-primary-foreground", "sidebar-accent",
  "sidebar-accent-foreground", "sidebar-border", "sidebar-ring",
];
const PALETTE = {
  black: "#000", white: "#fff", transparent: "transparent", current: "currentColor",
  zinc: { 50:"#fafafa",100:"#f4f4f5",200:"#e4e4e7",300:"#d4d4d8",400:"#a1a1aa",500:"#71717a",600:"#52525b",700:"#3f3f46",800:"#27272a",900:"#18181b",950:"#09090b" },
  neutral: { 50:"#fafafa",100:"#f5f5f5",200:"#e5e5e5",300:"#d4d4d4",400:"#a3a3a3",500:"#737373",600:"#525252",700:"#404040",800:"#262626",900:"#171717",950:"#0a0a0a" },
  amber: { 50:"#fffbeb",100:"#fef3c7",200:"#fde68a",300:"#fcd34d",400:"#fbbf24",500:"#f59e0b",600:"#d97706",700:"#b45309",800:"#92400e",900:"#78350f",950:"#451a03" },
  emerald: { 50:"#ecfdf5",100:"#d1fae5",200:"#a7f3d0",300:"#6ee7b7",400:"#34d399",500:"#10b981",600:"#059669",700:"#047857",800:"#065f46",900:"#064e3b",950:"#022c22" },
  rose: { 50:"#fff1f2",100:"#ffe4e6",200:"#fecdd3",300:"#fda4af",400:"#fb7185",500:"#f43f5e",600:"#e11d48",700:"#be123c",800:"#9f1239",900:"#881337",950:"#4c0519" },
  sky: { 50:"#f0f9ff",100:"#e0f2fe",200:"#bae6fd",300:"#7dd3fc",400:"#38bdf8",500:"#0ea5e9",600:"#0284c7",700:"#0369a1",800:"#075985",900:"#0c4a6e",950:"#082f49" },
  blue: { 50:"#eff6ff",100:"#dbeafe",200:"#bfdbfe",300:"#93c5fd",400:"#60a5fa",500:"#3b82f6",600:"#2563eb",700:"#1d4ed8",800:"#1e40af",900:"#1e3a8a",950:"#172554" },
  violet: { 50:"#f5f3ff",100:"#ede9fe",200:"#ddd6fe",300:"#c4b5fd",400:"#a78bfa",500:"#8b5cf6",600:"#7c3aed",700:"#6d28d9",800:"#5b21b6",900:"#4c1d95",950:"#2e1065" },
  orange: { 50:"#fff7ed",100:"#ffedd5",200:"#fed7aa",300:"#fdba74",400:"#fb923c",500:"#f97316",600:"#ea580c",700:"#c2410c",800:"#9a3412",900:"#7c2d12",950:"#431407" },
  red: { 50:"#fef2f2",100:"#fee2e2",200:"#fecaca",300:"#fca5a5",400:"#f87171",500:"#ef4444",600:"#dc2626",700:"#b91c1c",800:"#991b1b",900:"#7f1d1d",950:"#450a0a" },
};

function colorValue(name) {
  const [base, alpha] = name.split("/");
  let value;
  if (SEMANTIC.includes(base)) value = `hsl(var(--${base})${alpha ? ` / ${Number(alpha) / 100}` : ""})`;
  else if (PALETTE[base] && typeof PALETTE[base] === "string") value = PALETTE[base];
  else {
    const match = /^([a-z]+)-(\d+)$/.exec(base);
    if (match && PALETTE[match[1]]?.[match[2]]) value = PALETTE[match[1]][match[2]];
  }
  if (!value) return undefined;
  if (alpha && !SEMANTIC.includes(base) && value.startsWith("#")) {
    const hex = value.length === 4 ? value.replace(/#(.)(.)(.)/, "#$1$1$2$2$3$3") : value;
    const n = parseInt(hex.slice(1), 16);
    value = `rgb(${(n >> 16) & 255} ${(n >> 8) & 255} ${n & 255} / ${Number(alpha) / 100})`;
  }
  return value;
}

function spacing(value) {
  if (value === "px") return "1px";
  if (value === "0") return "0px";
  if (value === "full") return "100%";
  if (value === "screen") return "100vw";
  if (value === "svh") return "100svh";
  if (value === "auto") return "auto";
  if (value === "fit") return "fit-content";
  if (value === "min") return "min-content";
  if (value === "max") return "max-content";
  if (/^\d+(\.\d+)?$/.test(value)) return `${Number(value) * 0.25}rem`;
  const fraction = /^(\d+)\/(\d+)$/.exec(value);
  if (fraction) return `${(Number(fraction[1]) / Number(fraction[2])) * 100}%`;
  return undefined;
}

function arbitrary(value) {
  // [600px], [--sidebar-width], [var(--x)], [calc(..._+_theme(spacing.4))]
  let inner = value.slice(1, -1).replace(/_/g, " ");
  inner = inner.replace(/theme\(spacing\.([\d.]+)\)/g, (_, n) => `${Number(n) * 0.25}rem`);
  if (/^--[\w-]+$/.test(inner)) return `var(${inner})`;
  return inner;
}

function sizeValue(value) {
  if (value.startsWith("[")) return arbitrary(value);
  return spacing(value);
}

const TEXT_SIZES = {
  xs: ["0.75rem", "1rem"], sm: ["0.875rem", "1.25rem"],
  base: ["1rem", "1.5rem"], lg: ["1.125rem", "1.75rem"],
  xl: ["1.25rem", "1.75rem"], "2xl": ["1.5rem", "2rem"],
  "3xl": ["1.875rem", "2.25rem"], "4xl": ["2.25rem", "2.5rem"],
};
const RADII = {
  none: "0", xs: "0.125rem", sm: "calc(var(--radius) - 4px)",
  "": "0.25rem", md: "calc(var(--radius) - 2px)", lg: "var(--radius)",
  xl: "calc(var(--radius) + 4px)", full: "9999px",
};
const SHADOWS = {
  xs: "0 1px 2px 0 rgb(0 0 0 / 0.05)",
  sm: "0 1px 3px 0 rgb(0 0 0 / 0.1), 0 1px 2px -1px rgb(0 0 0 / 0.1)",
  "": "0 1px 3px 0 rgb(0 0 0 / 0.1), 0 1px 2px -1px rgb(0 0 0 / 0.1)",
  md: "0 4px 6px -1px rgb(0 0 0 / 0.1), 0 2px 4px -2px rgb(0 0 0 / 0.1)",
  lg: "0 10px 15px -3px rgb(0 0 0 / 0.1), 0 4px 6px -4px rgb(0 0 0 / 0.1)",
  xl: "0 20px 25px -5px rgb(0 0 0 / 0.1), 0 8px 10px -6px rgb(0 0 0 / 0.1)",
  "2xl": "0 25px 50px -12px rgb(0 0 0 / 0.25)",
  inner: "inset 0 2px 4px 0 rgb(0 0 0 / 0.05)",
  none: "0 0 #0000",
};

const EXACT = {
  block: "display:block", "inline-block": "display:inline-block",
  inline: "display:inline", flex: "display:flex", "inline-flex": "display:inline-flex",
  grid: "display:grid", hidden: "display:none", contents: "display:contents",
  static: "position:static", fixed: "position:fixed", absolute: "position:absolute",
  relative: "position:relative", sticky: "position:sticky",
  "flex-row": "flex-direction:row", "flex-col": "flex-direction:column",
  "flex-col-reverse": "flex-direction:column-reverse", "flex-row-reverse": "flex-direction:row-reverse",
  "flex-wrap": "flex-wrap:wrap", "flex-nowrap": "flex-wrap:nowrap",
  "flex-1": "flex:1 1 0%", "flex-auto": "flex:1 1 auto", "flex-none": "flex:none",
  "shrink-0": "flex-shrink:0", "flex-shrink-0": "flex-shrink:0", shrink: "flex-shrink:1",
  "grow-0": "flex-grow:0", grow: "flex-grow:1",
  "items-start": "align-items:flex-start", "items-end": "align-items:flex-end",
  "items-center": "align-items:center", "items-baseline": "align-items:baseline",
  "items-stretch": "align-items:stretch",
  "justify-start": "justify-content:flex-start", "justify-end": "justify-content:flex-end",
  "justify-center": "justify-content:center", "justify-between": "justify-content:space-between",
  "justify-around": "justify-content:space-around", "justify-evenly": "justify-content:space-evenly",
  "self-start": "align-self:flex-start", "self-end": "align-self:flex-end",
  "self-center": "align-self:center", "self-stretch": "align-self:stretch",
  "text-left": "text-align:left", "text-center": "text-align:center",
  "text-right": "text-align:right", "text-justify": "text-align:justify",
  "font-thin": "font-weight:100", "font-light": "font-weight:300",
  "font-normal": "font-weight:400", "font-medium": "font-weight:500",
  "font-semibold": "font-weight:600", "font-bold": "font-weight:700",
  "font-extrabold": "font-weight:800",
  "font-sans": "font-family:ui-sans-serif,system-ui,sans-serif",
  "font-serif": "font-family:ui-serif,Georgia,serif",
  "font-mono": "font-family:ui-monospace,SFMono-Regular,Menlo,monospace",
  italic: "font-style:italic", "not-italic": "font-style:normal",
  uppercase: "text-transform:uppercase", lowercase: "text-transform:lowercase",
  capitalize: "text-transform:capitalize", "normal-case": "text-transform:none",
  underline: "text-decoration-line:underline", "line-through": "text-decoration-line:line-through",
  "no-underline": "text-decoration-line:none",
  truncate: "overflow:hidden;text-overflow:ellipsis;white-space:nowrap",
  "text-ellipsis": "text-overflow:ellipsis", "text-clip": "text-overflow:clip",
  "whitespace-nowrap": "white-space:nowrap", "whitespace-pre-wrap": "white-space:pre-wrap",
  "whitespace-pre": "white-space:pre", "whitespace-normal": "white-space:normal",
  "break-words": "overflow-wrap:break-word", "break-all": "word-break:break-all",
  "leading-none": "line-height:1", "leading-tight": "line-height:1.25",
  "leading-snug": "line-height:1.375", "leading-normal": "line-height:1.5",
  "leading-relaxed": "line-height:1.625", "leading-loose": "line-height:2",
  "tracking-tighter": "letter-spacing:-0.05em", "tracking-tight": "letter-spacing:-0.025em",
  "tracking-normal": "letter-spacing:0", "tracking-wide": "letter-spacing:0.025em",
  "tracking-wider": "letter-spacing:0.05em", "tracking-widest": "letter-spacing:0.1em",
  "tabular-nums": "font-variant-numeric:tabular-nums",
  "align-top": "vertical-align:top", "align-middle": "vertical-align:middle",
  "align-bottom": "vertical-align:bottom", "align-baseline": "vertical-align:baseline",
  "overflow-auto": "overflow:auto", "overflow-hidden": "overflow:hidden",
  "overflow-visible": "overflow:visible", "overflow-scroll": "overflow:scroll",
  "overflow-x-auto": "overflow-x:auto", "overflow-x-hidden": "overflow-x:hidden",
  "overflow-x-visible": "overflow-x:visible",
  "overflow-y-auto": "overflow-y:auto", "overflow-y-hidden": "overflow-y:hidden",
  "overflow-y-visible": "overflow-y:visible",
  "pointer-events-none": "pointer-events:none", "pointer-events-auto": "pointer-events:auto",
  "select-none": "user-select:none", "select-text": "user-select:text",
  "select-all": "user-select:all", "select-auto": "user-select:auto",
  "cursor-pointer": "cursor:pointer", "cursor-default": "cursor:default",
  "cursor-grab": "cursor:grab", "cursor-grabbing": "cursor:grabbing",
  "cursor-not-allowed": "cursor:not-allowed", "cursor-text": "cursor:text",
  "cursor-cell": "cursor:cell", "cursor-crosshair": "cursor:crosshair",
  "cursor-move": "cursor:move", "cursor-wait": "cursor:wait",
  "touch-none": "touch-action:none", "touch-auto": "touch-action:auto",
  "resize-none": "resize:none", resize: "resize:both",
  "object-contain": "object-fit:contain", "object-cover": "object-fit:cover",
  "object-fill": "object-fit:fill",
  "aspect-square": "aspect-ratio:1/1", "aspect-video": "aspect-ratio:16/9",
  "aspect-auto": "aspect-ratio:auto",
  "border-collapse": "border-collapse:collapse", "border-separate": "border-collapse:separate",
  "table-fixed": "table-layout:fixed", "table-auto": "table-layout:auto",
  "caption-bottom": "caption-side:bottom", "caption-top": "caption-side:top",
  "list-none": "list-style-type:none", "list-disc": "list-style-type:disc",
  "list-decimal": "list-style-type:decimal",
  "sr-only": "position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border-width:0",
  "not-sr-only": "position:static;width:auto;height:auto;padding:0;margin:0;overflow:visible;clip:auto;white-space:normal",
  "outline-none": "outline:2px solid transparent;outline-offset:2px",
  "outline-hidden": "outline-style:none",
  "fill-current": "fill:currentColor", "fill-none": "fill:none",
  "stroke-current": "stroke:currentColor", "stroke-none": "stroke:none",
  "backdrop-blur": "backdrop-filter:blur(8px)", "backdrop-blur-sm": "backdrop-filter:blur(4px)",
  "backdrop-blur-md": "backdrop-filter:blur(12px)", "backdrop-blur-lg": "backdrop-filter:blur(16px)",
  "drop-shadow": "filter:drop-shadow(0 1px 2px rgb(0 0 0 / 0.1))",
  "origin-center": "transform-origin:center", "origin-top": "transform-origin:top",
  "origin-bottom": "transform-origin:bottom", "origin-left": "transform-origin:left",
  "origin-right": "transform-origin:right",
  "ease-linear": "transition-timing-function:linear",
  "ease-in": "transition-timing-function:cubic-bezier(0.4,0,1,1)",
  "ease-out": "transition-timing-function:cubic-bezier(0,0,0.2,1)",
  "ease-in-out": "transition-timing-function:cubic-bezier(0.4,0,0.2,1)",
  "transition-none": "transition-property:none",
  transition: "transition-property:color,background-color,border-color,opacity,box-shadow,transform;transition-duration:150ms;transition-timing-function:cubic-bezier(0.4,0,0.2,1)",
  "transition-all": "transition-property:all;transition-duration:150ms;transition-timing-function:cubic-bezier(0.4,0,0.2,1)",
  "transition-colors": "transition-property:color,background-color,border-color;transition-duration:150ms;transition-timing-function:cubic-bezier(0.4,0,0.2,1)",
  "transition-opacity": "transition-property:opacity;transition-duration:150ms;transition-timing-function:cubic-bezier(0.4,0,0.2,1)",
  "transition-shadow": "transition-property:box-shadow;transition-duration:150ms;transition-timing-function:cubic-bezier(0.4,0,0.2,1)",
  "transition-transform": "transition-property:transform;transition-duration:150ms;transition-timing-function:cubic-bezier(0.4,0,0.2,1)",
  "animate-none": "animation:none",
  visible: "visibility:visible", invisible: "visibility:hidden",
  collapse: "visibility:collapse",
  prose: "line-height:1.75;color:hsl(var(--foreground))",
  "prose-sm": "font-size:0.875rem;line-height:1.714",
  "prose-invert": "color:hsl(var(--foreground))",
  "animate-spin": "animation:hc-spin 1s linear infinite",
  "animate-pulse": "animation:hc-pulse 2s cubic-bezier(0.4,0,0.6,1) infinite",
  "animate-ping": "animation:hc-ping 1s cubic-bezier(0,0,0.2,1) infinite",
  "animate-bounce": "animation:hc-bounce 1s infinite",
  "animate-in": "animation:hc-enter 150ms ease-out",
  "animate-out": "animation:hc-exit 150ms ease-in",
  "fade-in": "--hc-enter-opacity:0", "fade-out": "--hc-exit-opacity:0",
  "zoom-in": "--hc-enter-scale:0.95", "zoom-out": "--hc-exit-scale:0.95",
  "slide-in-from-top": "--hc-enter-translate-y:-100%",
  "slide-in-from-bottom": "--hc-enter-translate-y:100%",
  "slide-in-from-left": "--hc-enter-translate-x:-100%",
  "slide-in-from-right": "--hc-enter-translate-x:100%",
  "slide-out-to-top": "--hc-exit-translate-y:-100%",
  "slide-out-to-bottom": "--hc-exit-translate-y:100%",
  "slide-out-to-left": "--hc-exit-translate-x:-100%",
  "slide-out-to-right": "--hc-exit-translate-x:100%",
};

const SPACING_PROPS = {
  p: ["padding"], px: ["padding-left", "padding-right"],
  py: ["padding-top", "padding-bottom"], pt: ["padding-top"],
  pr: ["padding-right"], pb: ["padding-bottom"], pl: ["padding-left"],
  m: ["margin"], mx: ["margin-left", "margin-right"],
  my: ["margin-top", "margin-bottom"], mt: ["margin-top"],
  mr: ["margin-right"], mb: ["margin-bottom"], ml: ["margin-left"],
  gap: ["gap"], "gap-x": ["column-gap"], "gap-y": ["row-gap"],
  w: ["width"], h: ["height"], "min-w": ["min-width"], "min-h": ["min-height"],
  "max-w": ["max-width"], "max-h": ["max-height"],
  top: ["top"], right: ["right"], bottom: ["bottom"], left: ["left"],
  inset: ["top", "right", "bottom", "left"],
  "inset-x": ["left", "right"], "inset-y": ["top", "bottom"],
  indent: ["text-indent"], basis: ["flex-basis"],
};
const MAX_W = { none: "none", xs: "20rem", sm: "24rem", md: "28rem", lg: "32rem", xl: "36rem", "2xl": "42rem", "3xl": "48rem", "4xl": "56rem", "5xl": "64rem", "6xl": "72rem", "7xl": "80rem", full: "100%", prose: "65ch" };

function transformDecl(vars) {
  return `${vars};transform:translate(var(--hc-tx,0),var(--hc-ty,0)) rotate(var(--hc-rotate,0deg)) scale(var(--hc-scale,1))`;
}

/** Declarations for one utility (no variants), or undefined. */
function declarations(rawUtility) {
  let utility = rawUtility;
  let important = false;
  if (utility.startsWith("!")) { important = true; utility = utility.slice(1); }
  let negative = false;
  if (utility.startsWith("-") && !utility.startsWith("--")) {
    negative = true; utility = utility.slice(1);
  }
  const done = (decl) => {
    if (!decl) return undefined;
    return important
      ? decl.split(";").map((d) => `${d} !important`).join(";")
      : decl;
  };
  const neg = (value) => (negative && value !== "0px" ? `-${value}` : value);

  if (EXACT[utility]) return done(EXACT[utility]);

  let match;
  // Arbitrary properties: [mask-type:luminance]
  if (utility.startsWith("[") && utility.includes(":")) {
    return done(arbitrary(utility));
  }
  // Spacing / sizing
  match = /^(inset-x|inset-y|gap-x|gap-y|min-w|min-h|max-w|max-h|px|py|pt|pr|pb|pl|mx|my|mt|mr|mb|ml|gap|inset|indent|basis|top|right|bottom|left|p|m|w|h)-(.+)$/.exec(utility);
  if (match) {
    const [, prop, raw] = match;
    let value = raw === "full" && (prop === "left" || prop === "right" || prop === "top" || prop === "bottom")
      ? "100%" : sizeValue(raw);
    if (prop === "max-w" && MAX_W[raw]) value = MAX_W[raw];
    if (prop === "h" && raw === "screen") value = "100vh";
    if (value === undefined) return undefined;
    return done(SPACING_PROPS[prop].map((p) => `${p}:${neg(value)}`).join(";"));
  }
  match = /^size-(.+)$/.exec(utility);
  if (match) {
    const value = sizeValue(match[1]);
    return value && done(`width:${value};height:${value}`);
  }
  // space-x / space-y / divide
  match = /^space-(x|y)-(.+)$/.exec(utility);
  if (match) {
    const value = sizeValue(match[2]);
    if (!value) return undefined;
    const prop = match[1] === "x" ? "margin-left" : "margin-top";
    return done(`--hc-space:${neg(value)}`, ) && { child: `> :not([hidden]) ~ :not([hidden])`, decl: `${prop}:${neg(value)}` };
  }
  match = /^divide-(x|y)(?:-(\d+))?$/.exec(utility);
  if (match) {
    const width = `${match[2] ?? "1"}px`;
    const side = match[1] === "x" ? "left" : "top";
    return { child: `> :not([hidden]) ~ :not([hidden])`, decl: `border-${side}-width:${width};border-${side}-style:solid` };
  }
  if (utility.startsWith("divide-")) {
    const value = colorValue(utility.slice(7));
    return value && { child: `> :not([hidden]) ~ :not([hidden])`, decl: `border-color:${value}` };
  }
  // Borders
  if (utility === "border") return done("border-width:1px;border-style:solid");
  match = /^border(?:-(x|y|t|r|b|l))?(?:-(\d+))?$/.exec(utility);
  if (match && (match[1] || match[2])) {
    const width = `${match[2] ?? "1"}px`;
    const sides = { x: ["left", "right"], y: ["top", "bottom"], t: ["top"], r: ["right"], b: ["bottom"], l: ["left"] }[match[1]] ?? ["top", "right", "bottom", "left"];
    return done(sides.map((s) => `border-${s}-width:${width};border-${s}-style:solid`).join(";"));
  }
  // Colors
  match = /^(bg|text|border|ring|fill|stroke|outline|decoration|accent|caret)-(.+)$/.exec(utility);
  if (match && !/^\d/.test(match[2]) && !TEXT_SIZES[match[2]] && !(match[1] === "text" && match[2].startsWith("["))) {
    const [, kind, name] = match;
    if (kind === "border" && /^(solid|dashed|dotted|double|none|hidden)$/.test(name)) {
      return done(`border-style:${name}`);
    }
    if (kind === "ring" && name === "inset") return done("--hc-ring-inset:inset");
    if (kind === "ring" && name.startsWith("offset-")) {
      const rest = name.slice(7);
      if (/^\d+$/.test(rest)) return done(`--hc-ring-offset-width:${rest}px`);
      const value = colorValue(rest);
      return value && done(`--hc-ring-offset-color:${value}`);
    }
    const value = colorValue(name);
    if (value) {
      const prop = { bg: "background-color", text: "color", border: "border-color", fill: "fill", stroke: "stroke", outline: "outline-color", decoration: "text-decoration-color", accent: "accent-color", caret: "caret-color" }[kind];
      if (kind === "ring") {
        return done(`--hc-ring-color:${value};box-shadow:var(--hc-ring-offset-shadow,0 0 #0000),var(--hc-ring-shadow,0 0 #0000),var(--hc-shadow,0 0 #0000)`);
      }
      return done(`${prop}:${value}`);
    }
    if (kind !== "text") return undefined;
  }
  // Text size
  match = /^text-(.+)$/.exec(utility);
  if (match) {
    if (TEXT_SIZES[match[1]]) {
      const [size, leading] = TEXT_SIZES[match[1]];
      return done(`font-size:${size};line-height:${leading}`);
    }
    if (match[1].startsWith("[")) return done(`font-size:${arbitrary(match[1])}`);
  }
  // Radius
  match = /^rounded(?:-(t|r|b|l|tl|tr|br|bl|s|e))?(?:-(.+))?$/.exec(utility);
  if (match) {
    const radius = RADII[match[2] ?? ""];
    if (radius === undefined) return undefined;
    const corners = {
      t: ["top-left", "top-right"], r: ["top-right", "bottom-right"],
      b: ["bottom-left", "bottom-right"], l: ["top-left", "bottom-left"],
      tl: ["top-left"], tr: ["top-right"], br: ["bottom-right"], bl: ["bottom-left"],
      s: ["top-left", "bottom-left"], e: ["top-right", "bottom-right"],
    }[match[1]];
    if (!corners) return done(`border-radius:${radius}`);
    return done(corners.map((c) => `border-${c}-radius:${radius}`).join(";"));
  }
  // Shadow / ring width
  match = /^shadow(?:-(.+))?$/.exec(utility);
  if (match) {
    const key = match[1] ?? "";
    const value = key.startsWith("[") ? arbitrary(key) : SHADOWS[key];
    if (!value) return undefined;
    return done(`--hc-shadow:${value};box-shadow:var(--hc-ring-offset-shadow,0 0 #0000),var(--hc-ring-shadow,0 0 #0000),var(--hc-shadow)`);
  }
  match = /^ring(?:-(\d+))?$/.exec(utility);
  if (match) {
    const width = `${match[1] ?? "1"}px`;
    return done(
      `--hc-ring-offset-shadow:0 0 0 var(--hc-ring-offset-width,0px) var(--hc-ring-offset-color,#fff);` +
      `--hc-ring-shadow:var(--hc-ring-inset,) 0 0 0 calc(${width} + var(--hc-ring-offset-width,0px)) var(--hc-ring-color,hsl(var(--ring) / 0.5));` +
      `box-shadow:var(--hc-ring-offset-shadow),var(--hc-ring-shadow),var(--hc-shadow,0 0 #0000)`
    );
  }
  match = /^outline-(\d+)$/.exec(utility);
  if (match) return done(`outline-width:${match[1]}px;outline-style:solid`);
  match = /^outline-offset-(\d+)$/.exec(utility);
  if (match) return done(`outline-offset:${match[1]}px`);
  // Grid / flex layout numbers
  match = /^grid-cols-(\d+|none)$/.exec(utility);
  if (match) return done(match[1] === "none" ? "grid-template-columns:none" : `grid-template-columns:repeat(${match[1]},minmax(0,1fr))`);
  match = /^grid-rows-(\d+|none)$/.exec(utility);
  if (match) return done(match[1] === "none" ? "grid-template-rows:none" : `grid-template-rows:repeat(${match[1]},minmax(0,1fr))`);
  match = /^col-span-(\d+|full)$/.exec(utility);
  if (match) return done(match[1] === "full" ? "grid-column:1/-1" : `grid-column:span ${match[1]}/span ${match[1]}`);
  match = /^row-span-(\d+|full)$/.exec(utility);
  if (match) return done(match[1] === "full" ? "grid-row:1/-1" : `grid-row:span ${match[1]}/span ${match[1]}`);
  match = /^order-(\d+|first|last|none)$/.exec(utility);
  if (match) return done(`order:${{ first: -9999, last: 9999, none: 0 }[match[1]] ?? match[1]}`);
  match = /^z-(\d+|\[.+\])$/.exec(utility);
  if (match) return done(`z-index:${match[1].startsWith("[") ? arbitrary(match[1]) : match[1]}`);
  match = /^opacity-(\d+)$/.exec(utility);
  if (match) return done(`opacity:${Number(match[1]) / 100}`);
  match = /^duration-(\d+)$/.exec(utility);
  if (match) return done(`transition-duration:${match[1]}ms;animation-duration:${match[1]}ms`);
  match = /^delay-(\d+)$/.exec(utility);
  if (match) return done(`transition-delay:${match[1]}ms`);
  match = /^stroke-(\d+)$/.exec(utility);
  if (match) return done(`stroke-width:${match[1]}`);
  match = /^underline-offset-(\d+)$/.exec(utility);
  if (match) return done(`text-underline-offset:${match[1]}px`);
  match = /^line-clamp-(\d+|none)$/.exec(utility);
  if (match) {
    return done(match[1] === "none"
      ? "overflow:visible;display:block;-webkit-line-clamp:none"
      : `overflow:hidden;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:${match[1]}`);
  }
  match = /^leading-(\d+(\.\d+)?)$/.exec(utility);
  if (match) return done(`line-height:${spacing(match[1])}`);
  // Transforms
  match = /^translate-(x|y)-(.+)$/.exec(utility);
  if (match) {
    const value = sizeValue(match[2]);
    return value && done(transformDecl(`--hc-t${match[1]}:${neg(value)}`));
  }
  match = /^rotate-(\d+)$/.exec(utility);
  if (match) return done(transformDecl(`--hc-rotate:${negative ? "-" : ""}${match[1]}deg`));
  match = /^scale-(\d+|\[.+\])$/.exec(utility);
  if (match) {
    const value = match[1].startsWith("[") ? arbitrary(match[1]) : String(Number(match[1]) / 100);
    return done(transformDecl(`--hc-scale:${value}`));
  }
  match = /^scale-(x|y)-(\d+)$/.exec(utility);
  if (match) return done(transformDecl(`--hc-scale-${match[1]}:${Number(match[2]) / 100}`));
  // Enter/exit animation helpers
  match = /^(fade|zoom)-(in|out)-(\d+)$/.exec(utility);
  if (match) {
    const [, kind, dir, n] = match;
    const value = kind === "fade" ? Number(n) / 100 : Number(n) / 100;
    return done(`--hc-${dir === "in" ? "enter" : "exit"}-${kind === "fade" ? "opacity" : "scale"}:${value}`);
  }
  match = /^slide-(in-from|out-to)-(top|bottom|left|right)-(.+)$/.exec(utility);
  if (match) {
    const [, dir, side, raw] = match;
    const value = sizeValue(raw.startsWith("[") ? raw : raw);
    if (!value) return undefined;
    const axis = side === "left" || side === "right" ? "x" : "y";
    const sign = side === "top" || side === "left" ? "-" : "";
    return done(`--hc-${dir === "in-from" ? "enter" : "exit"}-translate-${axis}:${sign}${value}`);
  }
  match = /^transition-\[(.+)\]$/.exec(utility);
  if (match) return done(`transition-property:${arbitrary(`[${match[1]}]`)};transition-duration:150ms`);
  match = /^content-\[(.+)\]$/.exec(utility);
  if (match) return done(`content:${arbitrary(`[${match[1]}]`)}`);
  match = /^aspect-\[(.+)\]$/.exec(utility);
  if (match) return done(`aspect-ratio:${arbitrary(`[${match[1]}]`)}`);
  match = /^grid-cols-\[(.+)\]$/.exec(utility);
  if (match) return done(`grid-template-columns:${arbitrary(`[${match[1]}]`)}`);
  return undefined;
}

/** Splits variants from the utility, respecting [...] groups. */
function splitVariants(token) {
  const parts = [];
  let depth = 0;
  let current = "";
  for (const ch of token) {
    if (ch === "[") depth++;
    if (ch === "]") depth--;
    if (ch === ":" && depth === 0) { parts.push(current); current = ""; }
    else current += ch;
  }
  parts.push(current);
  return { variants: parts.slice(0, -1), utility: parts[parts.length - 1] };
}

const BREAKPOINTS = { sm: 640, md: 768, lg: 1024, xl: 1280, "2xl": 1536 };

function escapeClass(token) {
  return token.replace(/[^a-zA-Z0-9_-]/g, (ch) => `\\${ch}`);
}

/**
 * Builds the selector (+ optional at-rule wrapper) for a token.
 * Returns undefined for a variant this compiler does not know.
 */
function selectorFor(token, variants) {
  let selector = `.${escapeClass(token)}`;
  let wrapper;
  for (const variant of variants) {
    if (BREAKPOINTS[variant]) {
      wrapper = `@media (min-width:${BREAKPOINTS[variant]}px)`;
    } else if (variant === "dark") selector = `.dark ${selector}`;
    else if (variant === "hover") selector += ":hover";
    else if (variant === "focus") selector += ":focus";
    else if (variant === "focus-visible") selector += ":focus-visible";
    else if (variant === "focus-within") selector += ":focus-within";
    else if (variant === "active") selector += ":active";
    else if (variant === "disabled") selector += ":disabled";
    else if (variant === "checked") selector += ":checked";
    else if (variant === "empty") selector += ":empty";
    else if (variant === "first") selector += ":first-child";
    else if (variant === "last") selector += ":last-child";
    else if (variant === "odd") selector += ":nth-child(odd)";
    else if (variant === "even") selector += ":nth-child(even)";
    else if (variant === "placeholder") selector += "::placeholder";
    else if (variant === "file") selector += "::file-selector-button";
    else if (variant.startsWith("has-[")) selector += `:has(${variant.slice(5, -1).replace(/_/g, " ")})`;
    else if (variant === "selection") selector += "::selection";
    else if (variant === "before") selector += "::before";
    else if (variant === "after") selector += "::after";
    else if (variant === "aria-selected") selector += `[aria-selected="true"]`;
    else if (variant === "aria-expanded") selector += `[aria-expanded="true"]`;
    else if (variant === "aria-disabled") selector += `[aria-disabled="true"]`;
    else if (variant.startsWith("data-[")) {
      const inner = variant.slice(6, -1);
      const eq = inner.indexOf("=");
      if (eq === -1) selector += `[data-${inner}]`;
      else selector += `[data-${inner.slice(0, eq)}="${inner.slice(eq + 1)}"]`;
    } else if (variant.startsWith("group-hover")) {
      const name = variant.slice("group-hover".length);
      selector = `.group${name ? `\\${name}` : ""}:hover ${selector}`;
    } else if (variant.startsWith("group-focus-within")) {
      const name = variant.slice("group-focus-within".length);
      selector = `.group${name ? `\\${name}` : ""}:focus-within ${selector}`;
    } else if (variant.startsWith("group-focus")) {
      const name = variant.slice("group-focus".length);
      selector = `.group${name ? `\\${name}` : ""}:focus ${selector}`;
    } else if (variant.startsWith("group-[")) {
      const inner = variant.slice(7, -1); // .toast / .toaster
      selector = `${inner} ${selector}`;
    } else if (variant.startsWith("group-data-[")) {
      const inner = variant.slice(12, -1);
      const eq = inner.indexOf("=");
      const attr = eq === -1 ? `[data-${inner}]` : `[data-${inner.slice(0, eq)}="${inner.slice(eq + 1)}"]`;
      selector = `.group${attr} ${selector}`;
    } else if (variant.startsWith("peer-hover")) {
      const name = variant.slice("peer-hover".length);
      selector = `.peer${name ? `\\${name}` : ""}:hover ~ ${selector}`;
    } else if (variant.startsWith("peer-data-[")) {
      const inner = variant.slice(11, -1);
      const eq = inner.indexOf("=");
      const attr = eq === -1 ? `[data-${inner}]` : `[data-${inner.slice(0, eq)}="${inner.slice(eq + 1)}"]`;
      selector = `.peer${attr} ~ ${selector}`;
    } else if (variant.startsWith("supports-[")) {
      wrapper = `@supports (${variant.slice(10, -1).replace(/_/g, " ")})`;
    } else if (variant.startsWith("[&")) {
      selector += variant.slice(2, -1).replace(/_/g, " ");
    } else if (variant === "motion-safe") {
      wrapper = "@media (prefers-reduced-motion:no-preference)";
    } else if (variant === "motion-reduce") {
      wrapper = "@media (prefers-reduced-motion:reduce)";
    } else {
      return undefined;
    }
  }
  return { selector, wrapper };
}

/** Tokens that look like utilities (vs testids, copy, import paths). */
const UTILITY_LIKE =
  /^(?:[a-z-]+(?:-\[[^\]]+\])?(?:\/[a-z-]+)?:)*(?:!|-)?(?:bg|text|border|ring|fill|stroke|outline|divide|space|gap|inset|min-w|min-h|max-w|max-h|size|items|justify|self|font|leading|tracking|rounded|shadow|opacity|order|col-span|row-span|overflow|pointer-events|cursor|select|transition|duration|delay|ease|animate|fade|zoom|slide|translate|rotate|scale|origin|aspect|object|list|table|caption|align|whitespace|break|line-clamp|backdrop|touch|resize|decoration|accent|caret|basis|indent|grid-cols|grid-rows|flex|p|px|py|pt|pr|pb|pl|m|mx|my|mt|mr|mb|ml|w|h|z)-/;
const POSITION_LIKE =
  /^(?:[a-z-]+(?:-\[[^\]]+\])?:)*-?(?:top|right|bottom|left)-(?:\d|\[|full|auto|px)/;
const UTILITY_EXACT = new Set([
  ...Object.keys(EXACT),
  "border", "rounded", "shadow", "ring", "transition", "prose",
]);

function main() {
  const tokens = [...extractTokens()].sort();
  const plain = [];
  const wrapped = new Map();
  const unknown = [];

  for (const token of tokens) {
    const bareUtility = splitVariants(token).utility.replace(/^!/, "");
    if (!UTILITY_LIKE.test(token) && !POSITION_LIKE.test(token) && !UTILITY_EXACT.has(bareUtility)) continue;
    // group/menu-item style marker classes carry no declarations.
    if (/^(group|peer)(\/[\w-]+)?$/.test(token)) continue;
    const { variants, utility } = splitVariants(token);
    const result = declarations(utility);
    if (!result) { unknown.push(token); continue; }
    const built = selectorFor(token, variants);
    if (!built) { unknown.push(token); continue; }
    const decl = typeof result === "string" ? result : result.decl;
    const child = typeof result === "string" ? "" : ` ${result.child}`;
    const rule = `${built.selector}${child}{${decl}}`;
    if (built.wrapper) {
      if (!wrapped.has(built.wrapper)) wrapped.set(built.wrapper, []);
      wrapped.get(built.wrapper).push(rule);
    } else {
      plain.push(rule);
    }
  }

  if (unknown.length > 0) {
    console.error(
      `generate-styles: ${unknown.length} utility-shaped classes have no CSS mapping:\n` +
        unknown.map((t) => `  ${t}`).join("\n") +
        "\nAdd a mapping in packages/ui/scripts/generate-styles.mjs (or rename the class)."
    );
    process.exit(1);
  }

  const keyframes = [
    "@keyframes hc-spin{to{transform:rotate(360deg)}}",
    "@keyframes hc-pulse{50%{opacity:.5}}",
    "@keyframes hc-ping{75%,100%{transform:scale(2);opacity:0}}",
    "@keyframes hc-bounce{0%,100%{transform:translateY(-25%);animation-timing-function:cubic-bezier(.8,0,1,1)}50%{transform:none;animation-timing-function:cubic-bezier(0,0,.2,1)}}",
    "@keyframes hc-enter{from{opacity:var(--hc-enter-opacity,1);transform:translate(var(--hc-enter-translate-x,0),var(--hc-enter-translate-y,0)) scale(var(--hc-enter-scale,1))}}",
    "@keyframes hc-exit{to{opacity:var(--hc-exit-opacity,1);transform:translate(var(--hc-exit-translate-x,0),var(--hc-exit-translate-y,0)) scale(var(--hc-exit-scale,1))}}",
  ];

  // Cascade tiers: shorthand utilities first, axis next, side last,
  // so e.g. pl-8 wins over px-3 and border-t over border regardless
  // of alphabetical order (matching Tailwind's ordering intent).
  const tier = (rule) => {
    const cls = rule.slice(1).split("{")[0];
    if (/^(p|m)-/.test(cls)) return 1;
    if (/^(px|py|mx|my|inset|gap)-/.test(cls)) return 2;
    if (/^(pt|pr|pb|pl|mt|mr|mb|ml|inset-x|inset-y|gap-x|gap-y|top|right|bottom|left)-/.test(cls)) return 3;
    if (/^border(-\d|\{)/.test(cls) || cls === "border") return 1;
    if (/^border-(x|y)-/.test(cls)) return 2;
    if (/^border-(t|r|b|l)-/.test(cls)) return 3;
    if (/^rounded(-|$)/.test(cls) && !/^rounded-(t|r|b|l|tl|tr|br|bl|s|e)-/.test(cls)) return 1;
    if (/^rounded-(t|r|b|l|s|e)-/.test(cls)) return 2;
    if (/^rounded-(tl|tr|br|bl)-/.test(cls)) return 3;
    if (/^size-/.test(cls)) return 1;
    if (/^(w|h)-/.test(cls)) return 2;
    if (/^text-(xs|sm|base|lg|xl|2xl|3xl|4xl)/.test(cls)) return 1;
    if (/^leading-/.test(cls)) return 2;
    return 0;
  };
  plain.sort((a, b) => tier(a) - tier(b));

  const generated = [
    ...keyframes,
    ...plain,
    ...[...wrapped.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([wrapper, rules]) => `${wrapper}{${rules.join("")}}`),
  ].join("\n");

  const cssPath = join(uiRoot, "styles.css");
  const css = readFileSync(cssPath, "utf8");
  const start = "/* GENERATED UTILITIES START */";
  const end = "/* GENERATED UTILITIES END */";
  if (!css.includes(start) || !css.includes(end)) {
    console.error(`generate-styles: markers missing in ${cssPath}`);
    process.exit(1);
  }
  const next =
    css.slice(0, css.indexOf(start) + start.length) +
    "\n" + generated + "\n" +
    css.slice(css.indexOf(end));
  writeFileSync(cssPath, next);
  console.log(
    `generate-styles: ${plain.length + [...wrapped.values()].reduce((n, r) => n + r.length, 0)} utility rules written to packages/ui/styles.css`
  );
}

main();
