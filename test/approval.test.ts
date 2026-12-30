import { describe, expect, it } from 'vitest';
import {
  createApproval,
  isSafeShellCommand,
  parseApprovalEnv,
} from '../src/approval.js';

describe('approval config', () => {
  it('interactive mode auto-approves safe read-only shell commands only', () => {
    const requires = createApproval({ mode: 'interactive' });
    expect(requires({ toolName: 'shell', command: 'git status' })).toBe(false);
    expect(requires({ toolName: 'shell', command: 'ls -la src' })).toBe(false);
    expect(requires({ toolName: 'shell', command: 'npm test' })).toBe(true);
    expect(requires({ toolName: 'shell', command: 'ls && rm -rf tmp' })).toBe(true);
    expect(requires({ toolName: 'shell', command: 'git status; cat .env' })).toBe(true);
    expect(requires({ toolName: 'write_file' })).toBe(true);
  });

  it('strict mode asks for everything except persistently allowed tools', () => {
    const requires = createApproval({
      mode: 'strict',
      trustedTools: ['edit_file'],
    });
    expect(requires({ toolName: 'edit_file' })).toBe(false);
    expect(requires({ toolName: 'write_file' })).toBe(true);
    expect(requires({ toolName: 'shell', command: 'git status' })).toBe(true);
  });

  it('interactive mode also honors persistently allowed tools', () => {
    const requires = createApproval({
      mode: 'interactive',
      trustedTools: ['write_file'],
    });
    expect(requires({ toolName: 'write_file' })).toBe(false);
    expect(requires({ toolName: 'shell', command: 'git status' })).toBe(false);
    expect(requires({ toolName: 'shell', command: 'npm test' })).toBe(true);
  });

  it('background mode approves everything', () => {
    const requires = createApproval({ mode: 'background' });
    expect(requires({ toolName: 'shell', command: 'npm install' })).toBe(false);
    expect(requires({ toolName: 'write_file' })).toBe(false);
  });

  it('delegated mode approves only trusted commands and tools', () => {
    const requires = createApproval({
      mode: 'delegated',
      trust: ['npm test', 'npm run build', 'edit_file'],
    });
    expect(requires({ toolName: 'shell', command: 'npm test -- --run' })).toBe(false);
    expect(requires({ toolName: 'shell', command: 'npm run build' })).toBe(false);
    expect(requires({ toolName: 'shell', command: 'npm install' })).toBe(true);
    expect(requires({ toolName: 'edit_file' })).toBe(false);
    expect(requires({ toolName: 'write_file' })).toBe(true);
  });

  it('parses environment configuration and rejects suspicious safe-prefix compounds', () => {
    expect(parseApprovalEnv(undefined)).toEqual({ mode: 'interactive' });
    expect(parseApprovalEnv('background')).toEqual({ mode: 'background' });
    expect(parseApprovalEnv('delegated:npm test, npx tsc')).toEqual({
      mode: 'delegated',
      trust: ['npm test', 'npx tsc'],
    });
    expect(isSafeShellCommand('cat file.txt')).toBe(true);
    expect(isSafeShellCommand('cat file.txt | rm x')).toBe(false);
  });
});
