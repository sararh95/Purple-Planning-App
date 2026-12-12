import { execFileSync, type ExecFileSyncOptionsWithStringEncoding } from 'node:child_process';
import { lstatSync, readFileSync, readlinkSync } from 'node:fs';
import { basename, join } from 'node:path';
import { expect, it } from 'vitest';

function readTrackedFile(repo: string, path: string): Buffer {
    const workingPath = join(repo, path);
    let stats: ReturnType<typeof lstatSync>;
    try {
        stats = lstatSync(workingPath);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;

        // An unstaged deletion is still tracked. Scan the index copy.
        return execFileSync('git', ['show', ':' + path], {
            cwd: repo,
            maxBuffer: 64 * 1024 * 1024,
            stdio: ['ignore', 'pipe', 'pipe'],
        });
    }
    // A tracked symlink stores its target path, so don't follow the link.
    return stats.isSymbolicLink()
        ? readlinkSync(workingPath, 'buffer')
        : readFileSync(workingPath);
}

it('keeps personal Gmail addresses out of tracked files', () => {
    const failures: string[] = [];
    const report = (label: string, passed: boolean) => {
        console.info(`${passed ? 'PASS' : 'FAIL'} ${label}`);
        if (!passed) failures.push(label);
    };
    const gitOptions: ExecFileSyncOptionsWithStringEncoding = {
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
    };
    let repo = '';
    let trackedPaths: string[] = [];

    try {
        repo = execFileSync('git', ['rev-parse', '--show-toplevel'], gitOptions).trim();
        trackedPaths = execFileSync('git', ['ls-files', '-z'], {
            ...gitOptions,
            cwd: repo,
        }).split('\0').filter(Boolean);
        report('Git listed tracked files', true);
    } catch {
        report('Git listed tracked files', false);
    }

    report('Tracked list includes package.json and src/pages/Legal.tsx',
        trackedPaths.includes('package.json') && trackedPaths.includes('src/pages/Legal.tsx'));

    const needle = '@gmail' + '.com';
    const unreadable: string[] = [];
    const matches: string[] = [];
    const scanPaths = trackedPaths.filter(path => !basename(path).startsWith('.env'));
    for (const path of scanPaths) {
        try {
            if (readTrackedFile(repo, path).toString('utf8').toLowerCase().includes(needle)) {
                matches.push(path);
            }
        } catch {
            unreadable.push(path);
        }
    }

    report(`Read all ${scanPaths.length} eligible tracked files`, unreadable.length === 0 && scanPaths.length > 0);
    for (const path of unreadable) console.info(`Unreadable: ${path}`);
    report(`Tracked files with a personal Gmail address: ${matches.length}`, matches.length === 0);
    for (const path of matches) console.info(`Match: ${path}`);
    expect(failures).toEqual([]);
});
