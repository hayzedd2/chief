import { describe, expect, it } from 'vitest';
import { buildFileTree, filterFileTree } from '../../src/web/lib/fileTree';

describe('buildFileTree', () => {
  it('groups paths into nested folders with directories sorted before files', () => {
    const tree = buildFileTree([
      'src/components/App.tsx',
      'src/lib/utils.ts',
      'README.md',
      'package.json',
      'workspace/mini-app/src/App.tsx',
      'workspace/mini-app/server.py',
    ]);

    expect(tree).toEqual([
      {
        type: 'directory',
        name: 'src',
        path: 'src',
        children: [
          {
            type: 'directory',
            name: 'components',
            path: 'src/components',
            children: [{ type: 'file', name: 'App.tsx', path: 'src/components/App.tsx' }],
          },
          {
            type: 'directory',
            name: 'lib',
            path: 'src/lib',
            children: [{ type: 'file', name: 'utils.ts', path: 'src/lib/utils.ts' }],
          },
        ],
      },
      {
        type: 'directory',
        name: 'workspace',
        path: 'workspace',
        children: [
          {
            type: 'directory',
            name: 'mini-app',
            path: 'workspace/mini-app',
            children: [
              {
                type: 'directory',
                name: 'src',
                path: 'workspace/mini-app/src',
                children: [{ type: 'file', name: 'App.tsx', path: 'workspace/mini-app/src/App.tsx' }],
              },
              { type: 'file', name: 'server.py', path: 'workspace/mini-app/server.py' },
            ],
          },
        ],
      },
      { type: 'file', name: 'package.json', path: 'package.json' },
      { type: 'file', name: 'README.md', path: 'README.md' },
    ]);
  });

  it('normalizes separators and ignores empty or duplicate paths', () => {
    const tree = buildFileTree([
      '',
      '/leading/slash.ts',
      'windows\\path\\file.py',
      'windows/path/file.py',
      'trailing/',
    ]);

    expect(tree).toEqual([
      {
        type: 'directory',
        name: 'leading',
        path: 'leading',
        children: [{ type: 'file', name: 'slash.ts', path: 'leading/slash.ts' }],
      },
      {
        type: 'directory',
        name: 'windows',
        path: 'windows',
        children: [
          {
            type: 'directory',
            name: 'path',
            path: 'windows/path',
            children: [{ type: 'file', name: 'file.py', path: 'windows/path/file.py' }],
          },
        ],
      },
    ]);
  });

  it('returns an empty tree for no files', () => {
    expect(buildFileTree([])).toEqual([]);
  });
});

describe('filterFileTree', () => {
  const tree = buildFileTree([
    'hello-world/ruby.rb',
    'hello-world/php.php',
    'hackerrank/README.md',
    'README.md',
    'notes.ts',
  ]);

  it('returns the original tree for a blank query', () => {
    expect(filterFileTree(tree, '   ')).toBe(tree);
  });

  it('keeps matching files and their ancestor folders', () => {
    const filtered = filterFileTree(tree, 'ruby');
    expect(filtered).toEqual([
      {
        type: 'directory',
        name: 'hello-world',
        path: 'hello-world',
        children: [{ type: 'file', name: 'ruby.rb', path: 'hello-world/ruby.rb' }],
      },
    ]);
  });

  it('matches paths as well as file names', () => {
    const filtered = filterFileTree(tree, 'hackerrank');
    expect(filtered).toHaveLength(1);
    expect(filtered[0]).toMatchObject({
      type: 'directory',
      name: 'hackerrank',
      children: [{ type: 'file', name: 'README.md', path: 'hackerrank/README.md' }],
    });
  });

  it('keeps all children when a folder name matches', () => {
    const filtered = filterFileTree(tree, 'hello');
    expect(filtered).toHaveLength(1);
    const folder = filtered[0]!;
    expect(folder.type).toBe('directory');
    if (folder.type === 'directory') {
      expect(folder.children.map((child) => child.name)).toEqual(['php.php', 'ruby.rb']);
    }
  });

  it('returns no nodes when nothing matches', () => {
    expect(filterFileTree(tree, 'zzz')).toEqual([]);
  });
});
