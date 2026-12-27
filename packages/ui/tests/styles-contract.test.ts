import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Stylesheet contract: every semantic color token the components
 * reference (bg-primary, text-muted-foreground,
 * border-sidebar-border, …) must be defined by the shipped
 * @honocube/ui/styles.css — light, dark, and the Tailwind v4
 * `@theme inline` mapping — the stylesheet must be exported,
 * published, and marked as a side effect so bundlers keep it, and
 * the utility classes themselves must ship compiled to plain CSS
 * so generated screens are styled with one import and no host
 * Tailwind wiring.
 */
const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(packageRoot, "../..");
const css = readFileSync(join(packageRoot, "styles.css"), "utf8");

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) out.push(...walk(path));
    else if (/\.(ts|tsx)$/.test(entry)) out.push(path);
  }
  return out;
}

function tokensUsed(): Set<string> {
  const tokens = new Set<string>();
  const pattern =
    /\b(?:bg|text|border|ring|fill|stroke|divide|outline|from|to|via)-((?:background|foreground|card|popover|primary|secondary|muted|accent|destructive|border|input|ring|sidebar)(?:-[a-z]+)?)(?:\/[0-9]+)?\b/g;
  for (const pkg of ["ui", "app"]) {
    for (const file of walk(join(repoRoot, "packages", pkg, "src"))) {
      const source = readFileSync(file, "utf8");
      for (const match of source.matchAll(pattern)) tokens.add(match[1]);
    }
  }
  return tokens;
}

describe("@honocube/ui styles.css contract", () => {
  it("defines every semantic token the components use (light, dark, v4 theme)", () => {
    const tokens = tokensUsed();
    expect(tokens.size).toBeGreaterThan(10);
    const rootBlock = css.split("\n.dark {")[0];
    const darkBlock = css.split("\n.dark {")[1]?.split("@theme")[0] ?? "";
    for (const token of tokens) {
      expect(rootBlock, `--${token} in :root`).toContain(`--${token}:`);
      expect(darkBlock, `--${token} in .dark`).toContain(`--${token}:`);
      expect(css, `--color-${token} in @theme inline`).toContain(
        `--color-${token}: hsl(var(--${token}))`
      );
    }
  });

  it("is exported, published, and kept by bundlers", () => {
    for (const pkg of ["ui", "app"]) {
      const dir = join(repoRoot, "packages", pkg);
      const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
      expect(manifest.exports["./styles.css"], `${pkg} export`).toBe("./styles.css");
      expect(manifest.files, `${pkg} files`).toContain("styles.css");
      expect(manifest.sideEffects, `${pkg} sideEffects`).toContain("**/*.css");
      expect(existsSync(join(dir, "styles.css")), `${pkg} styles.css exists`).toBe(true);
    }
    const appCss = readFileSync(join(repoRoot, "packages/app/styles.css"), "utf8");
    expect(appCss).toContain('@import "@honocube/ui/styles.css"');
  });

  it("ships compiled utilities so one import styles screens without host Tailwind", () => {
    expect(css).toContain("GENERATED UTILITIES START");
    expect(css).toContain("GENERATED UTILITIES END");
    // Layout, color, state, responsive, and overlay-animation rules
    // the generated screens rely on, as plain CSS declarations.
    for (const rule of [
      ".flex{display:flex}",
      ".bg-primary{background-color:hsl(var(--primary))}",
      ".text-muted-foreground{color:hsl(var(--muted-foreground))}",
      ".border{border-width:1px;border-style:solid}",
      ".rounded-lg{border-radius:var(--radius)}",
      ".hover\\:bg-muted:hover{background-color:hsl(var(--muted))}",
      '[data-state="open"]{animation:hc-enter',
      "@media (min-width:640px)",
      "@keyframes hc-spin",
      ".space-y-4 > :not([hidden]) ~ :not([hidden]){margin-top:1rem}",
    ]) {
      expect(css, rule).toContain(rule);
    }
    // Hundreds of rules, not a token-only stub.
    const generated = css.split("GENERATED UTILITIES START")[1] ?? "";
    expect(generated.split("{").length).toBeGreaterThan(500);
  });
});
