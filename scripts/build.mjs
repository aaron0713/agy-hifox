import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

const result = await build({
  entryPoints: [path.join(rootDir, "src", "app.js")],
  bundle: true,
  write: false,
  format: "esm",
  minify: true,
  target: "es2022",
});

const jsCode = result.outputFiles[0]?.text;
if (!jsCode) {
  throw new Error("esbuild produced no output");
}

const templatePath = path.join(rootDir, "src", "template.html");
const template = await fs.readFile(templatePath, "utf8");
const placeholder = "/*__APP_BUNDLE__*/";
if (!template.includes(placeholder)) {
  throw new Error(`Missing ${placeholder} placeholder in template.html`);
}

// Use a function replacer so '$' sequences in minified JS are treated literally.
const html = template.replace(placeholder, () => jsCode);
const distDir = path.join(rootDir, "dist");
await fs.mkdir(distDir, { recursive: true });
await fs.writeFile(path.join(distDir, "app.html"), html, "utf8");
