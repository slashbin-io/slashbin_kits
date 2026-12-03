import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// Type-checks every ```ts block in README.md against the built package types,
// so the README and the exported API cannot drift apart.
const packageDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const packageName = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8")).name;
const readme = readFileSync(join(packageDir, "README.md"), "utf8");
const examples = [...readme.matchAll(/```ts\n([\s\S]*?)```/g)].map((match) => match[1]);

function diagnosticsFor(source, index) {
  const virtualFile = join(packageDir, "test", `readme-example-${index}.ts`);
  const options = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    baseUrl: packageDir,
    paths: { [packageName]: ["dist/index.d.ts"] },
  };
  const host = ts.createCompilerHost(options);
  const { getSourceFile, readFile, fileExists } = host;
  host.getSourceFile = (name, ...rest) =>
    name === virtualFile
      ? ts.createSourceFile(name, source, options.target)
      : getSourceFile.call(host, name, ...rest);
  host.readFile = (name) => (name === virtualFile ? source : readFile.call(host, name));
  host.fileExists = (name) => name === virtualFile || fileExists.call(host, name);
  const program = ts.createProgram([virtualFile], options, host);
  return ts.getPreEmitDiagnostics(program).map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"));
}

describe("README examples", () => {
  it("has at least one TypeScript example", () => {
    expect(examples.length).toBeGreaterThan(0);
  });

  examples.forEach((source, index) => {
    it(`example ${index + 1} compiles against the exported types`, () => {
      expect(diagnosticsFor(source, index)).toEqual([]);
    });
  });
});
