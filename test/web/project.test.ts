import { afterEach, describe, expect, it } from 'vitest';
import {
  loadRecentProjects,
  projectNameFromPath,
  rememberRecentProject,
} from '../../src/web/lib/project';

function createMemoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => Array.from(values.keys())[index] ?? null,
    removeItem: (key) => {
      values.delete(key);
    },
    setItem: (key, value) => {
      values.set(key, value);
    },
  };
}

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');

afterEach(() => {
  if (originalWindow) {
    Object.defineProperty(globalThis, 'window', originalWindow);
  } else {
    delete (globalThis as { window?: unknown }).window;
  }
});

describe('project helpers', () => {
  it('extracts a display name from absolute and trailing-slash paths', () => {
    expect(projectNameFromPath('/Users/me/code/my-app')).toBe('my-app');
    expect(projectNameFromPath('/Users/me/code/my-app/')).toBe('my-app');
    expect(projectNameFromPath('')).toBe('');
    expect(projectNameFromPath('/')).toBe('');
  });

  it('remembers recent projects newest first without duplicates', () => {
    Object.defineProperty(globalThis, 'window', {
      value: { localStorage: createMemoryStorage() },
      configurable: true,
    });
    expect(loadRecentProjects()).toEqual([]);
    expect(rememberRecentProject('/a')).toEqual(['/a']);
    expect(rememberRecentProject('/b')).toEqual(['/b', '/a']);
    expect(rememberRecentProject('/a')).toEqual(['/a', '/b']);
    expect(loadRecentProjects()).toEqual(['/a', '/b']);
  });
});
