export type ApprovalConfig =
  | { mode: 'interactive'; trustedTools?: string[] }
  | { mode: 'strict'; trustedTools?: string[] }
  | { mode: 'background' }
  | { mode: 'delegated'; trust: string[] };

export interface ApprovalInput {
  toolName: string;
  command?: string;
}

/** Read-only shell commands that can run without a prompt in interactive mode. */
export const SAFE_PREFIXES = [
  'ls',
  'pwd',
  'cat',
  'head',
  'tail',
  'wc',
  'echo',
  'git status',
  'git diff',
  'git log',
  'git branch',
] as const;

const SHELL_META = /[;&|><`$]/;

export function isSafeShellCommand(command: string): boolean {
  const trimmed = command.trim();
  if (!trimmed || SHELL_META.test(trimmed)) return false;
  return SAFE_PREFIXES.some(
    (prefix) => trimmed === prefix || trimmed.startsWith(`${prefix} `),
  );
}

export function createApproval(
  config: ApprovalConfig,
): (input: ApprovalInput) => boolean {
  return (input) => {
    if (config.mode === 'background') return false;

    if (config.mode === 'delegated') {
      if (config.trust.includes(input.toolName)) return false;
      const command = input.command?.trim();
      if (command && config.trust.some((prefix) => command === prefix || command.startsWith(`${prefix} `))) {
        return false;
      }
      return true;
    }

    if (config.trustedTools?.includes(input.toolName)) return false;
    if (config.mode === 'strict') return true;

    if (input.toolName === 'shell' && input.command && isSafeShellCommand(input.command)) {
      return false;
    }
    return true;
  };
}

/** Parse CHIEF_APPROVAL into an approval config. */
export function parseApprovalEnv(value: string | undefined): ApprovalConfig {
  const raw = value?.trim().toLowerCase();
  if (!raw || raw === 'interactive') return { mode: 'interactive' };
  if (raw === 'background') return { mode: 'background' };
  if (raw?.startsWith('delegated:')) {
    const trust = value!
      .slice('delegated:'.length)
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean);
    return { mode: 'delegated', trust };
  }
  return { mode: 'interactive' };
}
