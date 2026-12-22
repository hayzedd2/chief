import { access, readFile } from 'node:fs/promises';
import * as path from 'node:path';

async function exists(target: string): Promise<boolean> {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

/**
 * Discover the verification commands that actually exist for a project.
 * Returns commands in fail-fast order: typecheck, lint, test, build.
 */
export async function discoverVerificationCommands(projectRoot: string): Promise<string[]> {
  const root = path.resolve(projectRoot);
  const commands: string[] = [];
  const add = (command: string): void => {
    if (!commands.includes(command)) commands.push(command);
  };

  if (await exists(path.join(root, 'go.mod'))) {
    add('go test ./...');
    add('go build ./...');
  }

  interface PackageJson {
    scripts?: Record<string, unknown>;
    dependencies?: Record<string, unknown>;
    devDependencies?: Record<string, unknown>;
  }
  let packageJson: PackageJson | null = null;
  try {
    const raw = await readFile(path.join(root, 'package.json'), 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      packageJson = parsed as PackageJson;
    }
  } catch {
    packageJson = null;
  }

  if (packageJson) {
    const scripts = packageJson.scripts ?? {};
    const hasScript = (name: string): boolean =>
      typeof scripts[name] === 'string' && scripts[name].trim() !== '';

    if (hasScript('typecheck')) add('npm run typecheck');
    else if (hasScript('type-check')) add('npm run type-check');
    else if (
      (packageJson.devDependencies?.typescript || packageJson.dependencies?.typescript) &&
      (await exists(path.join(root, 'tsconfig.json')))
    ) {
      add('npx tsc --noEmit');
    }

    if (hasScript('lint')) add('npm run lint');
    if (hasScript('test')) add('npm test');
    if (hasScript('build')) add('npm run build');
  }

  return commands;
}
