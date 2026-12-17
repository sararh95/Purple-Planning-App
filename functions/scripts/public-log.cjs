'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

function escapeRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function exactLine(text) {
  return new RegExp('^' + escapeRegex(text) + '$');
}

function templateLine(parts) {
  const source = parts
    .map((part) => (typeof part === 'string' ? escapeRegex(part) : part.raw))
    .join('');
  return new RegExp('^' + source + '$');
}

const N = { raw: '[0-9]+' };
const H = { raw: '[0-9a-f]{64}' };

const SHAPE_IDS = [
  'F1', 'F2', 'F3', 'F4',
  'S1', 'S1b', 'S1c', 'S2', 'S2b', 'S2c', 'S3', 'S4', 'S5', 'S5b', 'S6', 'S6b', 'S7',
  'D1', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7', 'D8', 'D9', 'D-blocked', 'D-closed',
  'R1a', 'R1a2', 'R1b', 'R1b2', 'R2', 'R2b', 'R3a', 'R3e', 'R3b',
  'R3c-debt', 'R3c-account', 'R3c-plan', 'R3d',
];
const SHAPE_ID = { raw: '(?:' + SHAPE_IDS.map(escapeRegex).join('|') + ')' };
const COUNT = { raw: '([0-9]+)' };
const SHAPES_LINE = templateLine(['Shapes: ', { raw: `(${SHAPE_ID.raw})` }, ': accounts ', COUNT, ', leftovers ', COUNT]);
const TOTALS_LINE = templateLine([
  'Totals: ', COUNT, ' user(s), ', COUNT, ' skipped, ', COUNT, ' transactions, ',
  COUNT, ' already had receipts, ', COUNT, ' to create, ', COUNT, ' created, ',
  COUNT, ' mismatches, ', COUNT, ' after cutover without receipts',
]);
const BASELINE_IDS = ['B-transactions', 'B-receipts', 'B-to-create', 'B-mismatches', 'B-after-cutover'];
const COMPARE_NOTE = 'Compare: note: live data may have changed since the backup time';
const COMPARE_REFUSALS = {
  tool: 'Compare stopped: a tool failed (details withheld)',
  database: 'Compare stopped: the database name is not allowed',
  project: 'Compare stopped: --project is required',
};

const NOISE_PATTERNS = [
  /^\(node:[0-9]+\) MetadataLookupWarning: .*$/,
  /^\(node:[0-9]+\) [A-Za-z]*Warning: .*$/,
  exactLine('(Use `node --trace-warnings ...` to show where the warning was created)'),
];

const STEPS = {
  baseline: {
    allowed: [
      TOTALS_LINE,
      exactLine('Baseline stopped: transactions were written inside the quiet window'),
      exactLine('Baseline stopped: data changed during apply'),
      exactLine('Baseline stopped: payment receipts are incomplete'),
      exactLine('Baseline stopped: transactions after the cutover have no receipt; stop and tell the owner'),
      exactLine('Baseline stopped: an unexpected error (details withheld)'),
      exactLine('Baseline stopped: the database name is not allowed'),
      exactLine('Baseline stopped: a copy is never written'),
    ],
  },
  export: {
    summaryOnly: true,
    doneLine: 'Export: done',
    allowed: [],
  },
  shapes: {
    allowed: [
      SHAPES_LINE,
      exactLine('Shapes count stopped: an unexpected error (details withheld)'),
      exactLine('Shapes count stopped: --project is required'),
      exactLine('Shapes count stopped: the credentials are for another project'),
      exactLine('Shapes count stopped: the emulator needs a demo- project'),
      exactLine('Shapes count stopped: the Firestore and Auth emulator settings disagree'),
      exactLine('Shapes count stopped: the database name is not allowed'),
    ],
  },
  orphans: {
    allowed: [
      templateLine([
        'Orphans: folders ', N, ', with a sign-in account ', N,
        ', leftovers ', N, ', sign-in accounts ', N,
      ]),
      templateLine([
        'Orphans: leftover documents ', N, ', leftover finance documents ', N,
        ', leftovers written in the last 30 days ', N,
      ]),
      templateLine(['Orphans: links leftover->live ', N, ', links live->leftover ', N]),
      templateLine([
        'Orphans: leftover upload folders ', N, ', upload files ', N,
        ', upload soft-delete days ', N,
      ]),
      templateLine(['Orphans: candidate hash ', H]),
      exactLine('Orphans stopped: an unexpected error (details withheld)'),
      exactLine('Orphans stopped: --project is required'),
      exactLine('Orphans stopped: the credentials are for another project'),
      exactLine('Orphans stopped: the emulator needs a demo- project'),
      exactLine('Orphans stopped: the Firestore, Auth and Storage emulator settings disagree'),
      exactLine('Orphans stopped: no folder has a sign-in account'),
      exactLine('Orphans stopped: an Auth lookup failed'),
      exactLine('Orphans stopped: the bucket name is wrong'),
    ],
  },
  rehearsal: {
    failureLine: 'rehearsal: failed',
    refusals: Object.values(COMPARE_REFUSALS),
    allowed: [
      templateLine(['Compare: ', { raw: `(?:${[...SHAPE_IDS, ...BASELINE_IDS].map(escapeRegex).join('|')})` }, ': ', { raw: '(?:same|differs)' }]),
      exactLine(COMPARE_NOTE),
      ...['PASS-data', 'PASS-data-without-creation-time-labels', 'PASS-money'].map(label => templateLine([label, ': ', { raw: '(?:yes|no)' }])),
      ...Object.values(COMPARE_REFUSALS).map(exactLine),
    ],
  },
};

const MAX_CAPTURE_BYTES = 50000000;

function writeLine(line) {
  process.stdout.write(line + '\n');
}

function readLines(filePath) {
  const text = fs.readFileSync(filePath, 'utf8');
  const lines = text.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}

function matchesAny(line, patterns) {
  for (let i = 0; i < patterns.length; i += 1) {
    if (patterns[i].test(line)) {
      return true;
    }
  }
  return false;
}

function judgeCaptureFile(filePath, allowedPatterns, allowedLines) {
  const stat = fs.statSync(filePath);
  if (stat.size > MAX_CAPTURE_BYTES) {
    return 1;
  }
  const lines = readLines(filePath);
  let withheldCount = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (matchesAny(line, allowedPatterns)) {
      allowedLines.push(line);
    } else if (!matchesAny(line, NOISE_PATTERNS)) {
      withheldCount += 1;
    }
  }
  return withheldCount;
}

function handleChildFinished(step, stepConfig, outPath, errPath, exitCode) {
  if (stepConfig.summaryOnly) {
    if (exitCode === 0) {
      writeLine(stepConfig.doneLine);
      process.exitCode = 0;
    } else {
      writeLine(`${step}: failed (exit ${exitCode})`);
      process.exitCode = exitCode;
    }
    return;
  }

  const allowedLines = [];
  let withheldCount = 0;
  withheldCount += judgeCaptureFile(outPath, stepConfig.allowed, allowedLines);
  withheldCount += judgeCaptureFile(errPath, stepConfig.allowed, allowedLines);
  if (stepConfig.failureLine) {
    const refusals = allowedLines.filter(line => stepConfig.refusals.includes(line));
    if (exitCode !== 0 || withheldCount > 0 || refusals.length > 0) {
      for (const refusal of new Set(refusals)) writeLine(refusal);
      writeLine(stepConfig.failureLine);
      process.exitCode = 1;
      return;
    }
  }

  for (let i = 0; i < allowedLines.length; i += 1) {
    writeLine(allowedLines[i]);
  }

  if (exitCode !== 0) {
    writeLine(`${step}: failed (exit ${exitCode})`);
    process.exitCode = exitCode;
  } else if (withheldCount > 0) {
    writeLine(`${step}: withheld ${withheldCount} line(s)`);
    writeLine(`${step}: failed (withheld output)`);
    process.exitCode = 1;
  } else {
    process.exitCode = 0;
  }
}

function main() {
  if (typeof process.env.NODE_DEBUG === 'string' && process.env.NODE_DEBUG.length > 0) {
    writeLine('public-log: NODE_DEBUG is set');
    process.exitCode = 2;
    return;
  }

  const argv = process.argv.slice(2);
  const sepIndex = argv.indexOf('--');
  if (sepIndex !== 2 || argv[0] !== '--step' || !argv[1]) {
    writeLine('public-log: usage: --step <name> -- <command...>');
    process.exitCode = 2;
    return;
  }

  const step = argv[1];
  const cmdParts = argv.slice(sepIndex + 1);
  if (cmdParts.length === 0 || !cmdParts[0]) {
    writeLine('public-log: usage: --step <name> -- <command...>');
    process.exitCode = 2;
    return;
  }

  const runnerTemp = process.env.RUNNER_TEMP;
  let hasTempDir = false;
  if (typeof runnerTemp === 'string' && runnerTemp.length > 0) {
    try {
      hasTempDir = fs.statSync(runnerTemp).isDirectory();
    } catch {
      hasTempDir = false;
    }
  }
  if (!hasTempDir) {
    writeLine('public-log: RUNNER_TEMP is not set');
    process.exitCode = 2;
    return;
  }

  if (!Object.prototype.hasOwnProperty.call(STEPS, step)) {
    writeLine('public-log: unknown step');
    process.exitCode = 2;
    return;
  }

  const stepConfig = STEPS[step];
  const failureLine = stepConfig.failureLine ?? `${step}: failed (exit 1)`;
  const command = cmdParts[0];
  const args = cmdParts.slice(1);

  let outFd = null;
  let errFd = null;
  let reported = false;

  function closeFds() {
    if (outFd !== null) {
      const fd = outFd;
      outFd = null;
      try { fs.closeSync(fd); } catch {}
    }
    if (errFd !== null) {
      const fd = errFd;
      errFd = null;
      try { fs.closeSync(fd); } catch {}
    }
  }

  function failInternal() {
    closeFds();
    if (!reported) {
      reported = true;
      try {
        writeLine(failureLine);
      } catch {}
    }
    process.exitCode = 1;
  }

  process.on('uncaughtException', () => {
    closeFds();
    if (!reported) {
      reported = true;
      try {
        fs.writeSync(1, `${failureLine}\n`);
      } catch {}
    }
    process.exit(1);
  });

  try {
    const outPath = path.join(runnerTemp, `public-log-${step}-${process.pid}.out`);
    const errPath = path.join(runnerTemp, `public-log-${step}-${process.pid}.err`);

    outFd = fs.openSync(outPath, 'wx');
    errFd = fs.openSync(errPath, 'wx');

    let finished = false;
    function finish(exitCode) {
      if (finished) return;
      finished = true;
      closeFds();
      try {
        handleChildFinished(step, stepConfig, outPath, errPath, exitCode);
        reported = true;
      } catch {
        failInternal();
      }
    }

    let child;
    try {
      child = spawn(command, args, {
        shell: false,
        env: process.env,
        stdio: ['inherit', outFd, errFd],
      });
    } catch {
      finish(1);
      return;
    }

    child.on('error', () => {
      finish(1);
    });

    child.on('close', (code) => {
      finish(typeof code === 'number' ? code : 1);
    });
  } catch {
    failInternal();
  }
}

module.exports = { SHAPE_IDS, SHAPES_LINE, TOTALS_LINE, BASELINE_IDS, COMPARE_NOTE, COMPARE_REFUSALS };

if (require.main === module) main();
