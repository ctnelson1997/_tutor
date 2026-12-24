import { mkdtempSync, realpathSync, rmdirSync, symlinkSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import config from '../../../vite.config';

const project = realpathSync.native(process.cwd());

function rootFrom(cwd: string, mode: string): string | undefined {
  vi.spyOn(process, 'cwd').mockReturnValue(cwd);
  return config({ mode, command: 'build' }).root;
}

/**
 * Vite names each module by its path, and on Windows it changes how it reads
 * real paths partway through a build. Started from a folder spelled other than
 * the disk has it (`c:\` in VS Code's terminal), a build could hold two copies
 * of React, and its pages only said "Something went wrong".
 */
describe('the project folder Vite works in', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('is the real one, for a site and for a viewer', () => {
    for (const mode of ['js', 'viewer-java']) expect(rootFrom(process.cwd(), mode)).toBe(project);
  });

  it.runIf(process.platform === 'win32')('is the real one however the path was typed', () => {
    expect(rootFrom(project[0].toLowerCase() + project.slice(1), 'js')).toBe(project);
    expect(rootFrom(project.toLowerCase(), 'viewer-py')).toBe(project);
  });

  it('stays the mapped drive where the real path is a network share, as Vite names it', () => {
    vi.spyOn(realpathSync, 'native').mockReturnValue('\\\\server\\share\\tutor');
    expect(rootFrom('Z:\\tutor', 'js')).toBe('Z:\\tutor');
  });

  it('is the real one through a link to the folder', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tutor-root-'));
    const link = join(dir, 'link');
    symlinkSync(project, link, 'junction');
    try {
      expect(rootFrom(link, 'js')).toBe(project);
    } finally {
      unlinkSync(link); // the link alone: nothing here may delete through it
      rmdirSync(dir);
    }
  });
});
