export interface FileTreeFile {
  type: 'file';
  name: string;
  path: string;
}

export interface FileTreeFolder {
  type: 'directory';
  name: string;
  path: string;
  children: FileTreeNode[];
}

export type FileTreeNode = FileTreeFile | FileTreeFolder;

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function sortNodes(nodes: FileTreeNode[]): FileTreeNode[] {
  return [...nodes]
    .sort((a, b) => {
      if (a.type !== b.type) return a.type === 'directory' ? -1 : 1;
      return collator.compare(a.name, b.name);
    })
    .map((node) =>
      node.type === 'directory' ? { ...node, children: sortNodes(node.children) } : node,
    );
}

/** Build a sorted directory tree from relative workspace file paths. */
export function buildFileTree(files: string[]): FileTreeNode[] {
  const roots: FileTreeNode[] = [];
  const folders = new Map<string, FileTreeFolder>();
  const seen = new Set<string>();

  for (const raw of files) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.endsWith('/') || trimmed.endsWith('\\')) continue;
    const normalized = trimmed.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);

    const segments = normalized.split('/').filter(Boolean);
    if (segments.length === 0) continue;

    let siblings = roots;
    let currentPath = '';
    for (let index = 0; index < segments.length - 1; index += 1) {
      const segment = segments[index]!;
      currentPath = currentPath ? `${currentPath}/${segment}` : segment;
      let folder = folders.get(currentPath);
      if (!folder) {
        folder = { type: 'directory', name: segment, path: currentPath, children: [] };
        folders.set(currentPath, folder);
        siblings.push(folder);
      }
      siblings = folder.children;
    }

    const name = segments[segments.length - 1]!;
    siblings.push({ type: 'file', name, path: normalized });
  }

  return sortNodes(roots);
}

/**
 * Keep only files whose path matches the query (case-insensitive) and the
 * folders that lead to them. A folder whose own name matches keeps all of
 * its children.
 */
export function filterFileTree(nodes: FileTreeNode[], query: string): FileTreeNode[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return nodes;

  const result: FileTreeNode[] = [];
  for (const node of nodes) {
    if (node.type === 'file') {
      if (node.path.toLowerCase().includes(needle)) result.push(node);
      continue;
    }

    if (node.name.toLowerCase().includes(needle)) {
      result.push(node);
      continue;
    }

    const children = filterFileTree(node.children, needle);
    if (children.length > 0) {
      result.push({ ...node, children });
    }
  }
  return result;
}
