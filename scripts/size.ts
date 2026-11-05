import { build } from 'esbuild';
import { gzipSync } from 'node:zlib';

interface InputInfo {
  bytesInOutput: number;
}

interface BuildOutcome {
  text: string;
  raw: number;
  gzip: number;
  inputs: Record<string, InputInfo>;
}

interface Entry {
  label: string;
  source: string;
  budget: number;
}

async function bundle(contents: string): Promise<BuildOutcome> {
  const result = await build({
    stdin: { contents, resolveDir: process.cwd() },
    bundle: true,
    minify: true,
    format: 'esm',
    write: false,
    metafile: true,
  });

  const output = result.outputFiles?.[0];
  if (output === undefined) throw new Error('esbuild produced no output');
  const bytes = Buffer.from(output.text, 'utf8');
  const metafile = result.metafile;
  if (metafile === undefined) throw new Error('esbuild produced no metafile');
  const outputMeta = Object.values(metafile.outputs)[0];

  return {
    text: output.text,
    raw: bytes.length,
    gzip: gzipSync(bytes, { level: 9 }).length,
    inputs: outputMeta?.inputs ?? {},
  };
}

const entries: Entry[] = [
  {
    label: '(a) decode',
    source: "import { decode } from 'utfpack'; export { decode };",
    budget: 600,
  },
  {
    label: '(b) decodeJSON',
    source: "import { decodeJSON } from 'utfpack'; export { decodeJSON };",
    budget: 600,
  },
  {
    label: '(c) decode (base64)',
    source: "import { decode } from 'utfpack/base64'; export { decode };",
    budget: 300,
  },
  {
    label: '(d) decode (dense)',
    source: "import { decode } from 'utfpack/dense'; export { decode };",
    budget: 3072,
  },
  {
    label: '(e) decodeSync',
    source: "import { decodeSync } from 'utfpack/sync'; export { decodeSync };",
    budget: 4608,
  },
  {
    label: '(f) decode, decodeText, decodeJSON',
    source:
      "import { decode, decodeText, decodeJSON } from 'utfpack'; export { decode, decodeText, decodeJSON };",
    budget: 700,
  },
  {
    label: '(g) decode, decodeText, decodeJSON (dense)',
    source:
      "import { decode, decodeText, decodeJSON } from 'utfpack/dense'; export { decode, decodeText, decodeJSON };",
    budget: 3200,
  },
];

interface Check {
  label: string;
  inputs: Record<string, InputInfo>;
  forbidden: readonly string[];
}

function matching(inputs: Record<string, InputInfo>, patterns: readonly string[]): string[] {
  return Object.keys(inputs).filter((path) =>
    patterns.some((pattern) => path.includes(pattern)),
  );
}

async function main(): Promise<void> {
  const outcomes: BuildOutcome[] = [];
  for (const entry of entries) {
    outcomes.push(await bundle(entry.source));
  }

  console.log('## Bundle size');
  console.log();
  console.log('| Entry | Raw bytes | gzip -9 | Budget | Result |');
  console.log('|---|---:|---:|---:|---|');

  let failed = false;
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const outcome = outcomes[i];
    const pass = outcome.raw <= entry.budget;
    if (!pass) failed = true;
    console.log(
      `| ${entry.label} | ${outcome.raw} | ${outcome.gzip} | ${entry.budget} | ${
        pass ? 'PASS' : 'FAIL'
      } |`,
    );
  }
  console.log();

  const checks: Check[] = [
    {
      label: '(a) no fflate, engine, or frame',
      inputs: outcomes[0].inputs,
      forbidden: ['fflate', '/engine', '/frame'],
    },
    {
      label: '(c) no fflate, engine, frame, or base91',
      inputs: outcomes[2].inputs,
      forbidden: ['fflate', '/engine', '/frame', '/base91'],
    },
    {
      label: '(d) no fflate or base91',
      inputs: outcomes[3].inputs,
      forbidden: ['fflate', '/base91'],
    },
  ];

  console.log('## Checks');
  console.log();
  console.log('| Check | Measured | Result |');
  console.log('|---|---|---|');
  for (const check of checks) {
    const bad = matching(check.inputs, check.forbidden);
    const clean = bad.length === 0;
    if (!clean) failed = true;
    console.log(
      `| ${check.label} | ${clean ? 'none' : bad.join(', ')} | ${
        clean ? 'PASS' : 'FAIL'
      } |`,
    );
  }
  console.log();

  if (failed) process.exitCode = 1;
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes('Could not resolve')) {
    console.error('run npm run build');
  } else {
    console.error(message);
  }
  process.exitCode = 1;
});
