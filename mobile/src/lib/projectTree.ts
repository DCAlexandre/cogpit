/**
 * Folder-tree builder for the mobile project list.
 *
 * Mirror of the desktop sidebar algorithm
 * (src/renderer/src/components/Sidebar.tsx `buildTree`) so mobile and desktop
 * arrange projects identically: a tree following the user's own directory
 * layout, the shared root prefix stripped, children sorted by name.
 *
 * Kept as a pure, framework-free module (no React, no imports) so it can be
 * unit-tested headless and stays self-contained for the mobile build — same
 * "keep in sync" convention as protocol/types.ts.
 */

/** A visible project as the tree needs it (a flattened `Group`). */
export interface TreeProject {
  key: string
  name: string
  path: string | null // the project cwd
  count: number // visible conversation count
  lastActivity: string | null
}

export interface ProjectTreeNode {
  name: string
  id: string
  project?: TreeProject
  children: ProjectTreeNode[]
  count: number
}

function segmentsOf(p: string): string[] {
  return p.split(/[\\/]/).filter(Boolean)
}

/** Build the project tree, stripping the shared root prefix and sorting by name. */
export function buildProjectTree(projects: TreeProject[], othersLabel: string): ProjectTreeNode[] {
  const withPath = projects.filter((p) => p.path)
  const others = projects.filter((p) => !p.path)

  const paths = withPath.map((p) => segmentsOf(p.path as string))
  let prefixLen = 0
  if (paths.length > 0) {
    const minLen = Math.min(...paths.map((s) => s.length))
    let common = paths[0].length
    for (const segs of paths) {
      let i = 0
      while (i < common && i < segs.length && paths[0][i] === segs[i]) i++
      common = i
    }
    // keep at least the last segment of the shallowest project as a node
    prefixLen = Math.max(0, Math.min(common, minLen - 1))
  }

  const root: ProjectTreeNode = { name: '', id: '', children: [], count: 0 }
  // Match by name only so a node can be BOTH a project and a parent of sub-projects.
  const child = (parent: ProjectTreeNode, name: string): ProjectTreeNode => {
    let c = parent.children.find((n) => n.name === name)
    if (!c) {
      c = { name, id: `${parent.id}/${name}`, children: [], count: 0 }
      parent.children.push(c)
    }
    return c
  }

  for (const p of withPath) {
    const segs = segmentsOf(p.path as string).slice(prefixLen)
    let node = root
    for (const seg of segs) node = child(node, seg)
    node.project = p
  }

  if (others.length > 0) {
    const bucket: ProjectTreeNode = { name: othersLabel, id: '/__others', children: [], count: 0 }
    for (const p of others) bucket.children.push({ name: p.name, id: p.key, project: p, children: [], count: 0 })
    root.children.push(bucket)
  }

  const annotate = (n: ProjectTreeNode): number => {
    const own = n.project ? n.project.count : 0
    n.count = own + n.children.reduce((s, c) => s + annotate(c), 0)
    n.children.sort((a, b) => a.name.localeCompare(b.name))
    return n.count
  }
  root.children.forEach(annotate)
  root.children.sort((a, b) => a.name.localeCompare(b.name))
  return root.children
}
