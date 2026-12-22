/**
 * Self-test for the mobile project-tree builder. Run with:
 *   node scripts/mobile-projecttree-selftest.ts
 * Proves the mobile list arranges projects the same way the desktop sidebar does:
 * shared root prefix stripped, folder nesting, children sorted by name, counts
 * aggregated up the tree, and a "others" bucket for projects with no cwd.
 */
import { buildProjectTree, type TreeProject, type ProjectTreeNode } from '../mobile/src/lib/projectTree.ts'

let failures = 0
function check(name: string, cond: boolean): void {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`)
  if (!cond) failures++
}

const names = (nodes: ProjectTreeNode[]): string[] => nodes.map((n) => n.name)
function find(nodes: ProjectTreeNode[], name: string): ProjectTreeNode | undefined {
  for (const n of nodes) {
    if (n.name === name) return n
    const hit = find(n.children, name)
    if (hit) return hit
  }
  return undefined
}

const p = (key: string, path: string | null, count: number): TreeProject => ({
  key,
  name: path ? (path.split(/[\\/]/).filter(Boolean).pop() ?? key) : key,
  path,
  count,
  lastActivity: null
})

// 1. Shared prefix stripping + nesting under a common root.
{
  const tree = buildProjectTree(
    [
      p('a', 'C:/Users/me/Github/alpha', 2),
      p('b', 'C:/Users/me/Github/beta', 1),
      p('c', 'C:/Users/me/work/gamma', 3)
    ],
    'Others'
  )
  // Common prefix C:/Users/me is stripped, but the shallowest keeps its last
  // segment — so the roots are the folders under C:/Users/me: Github, work.
  check('1. roots are the two parent folders', JSON.stringify(names(tree)) === JSON.stringify(['Github', 'work']))
  const github = find(tree, 'Github')
  check('1. Github has alpha+beta sorted by name', !!github && JSON.stringify(names(github.children)) === JSON.stringify(['alpha', 'beta']))
  check('1. Github count aggregates children (2+1)', github?.count === 3)
  check('1. work count is gamma (3)', find(tree, 'work')?.count === 3)
}

// 2. Sorting by name is case-insensitive-ish via localeCompare and stable.
{
  const tree = buildProjectTree(
    [p('z', 'C:/root/Zeta', 1), p('a', 'C:/root/alpha', 1), p('m', 'C:/root/Mu', 1)],
    'Others'
  )
  // Single shared root "root" is kept as the one top node; its children sorted.
  const root = tree.length === 1 ? tree[0] : { children: tree } as ProjectTreeNode
  const got = names(root.children)
  const want = [...got].sort((a, b) => a.localeCompare(b))
  check('2. children sorted by name', JSON.stringify(got) === JSON.stringify(want))
}

// 3. A node that is BOTH a project and a parent of a sub-project.
{
  const tree = buildProjectTree(
    [p('mono', 'D:/repos/mono', 2), p('pkg', 'D:/repos/mono/packages/pkg', 5)],
    'Others'
  )
  const mono = find(tree, 'mono')
  check('3. mono is a project node', !!mono && !!mono.project && mono.project.key === 'mono')
  check('3. mono also parents the sub-project', !!mono && mono.children.length > 0)
  check('3. mono count = own 2 + descendant 5', mono?.count === 7)
}

// 4. Projects without a cwd land in the "Others" bucket.
{
  const tree = buildProjectTree(
    [p('x', 'C:/one/proj', 1), p('orphan', null, 4)],
    'Others'
  )
  const others = find(tree, 'Others')
  check('4. Others bucket exists', !!others)
  check('4. Others holds the pathless project', !!others && others.children.some((c) => c.project?.key === 'orphan'))
  check('4. Others count aggregates (4)', others?.count === 4)
}

// 5. Empty input yields an empty tree.
check('5. empty input -> empty tree', buildProjectTree([], 'Others').length === 0)

console.log(failures === 0 ? '\nALL GREEN' : `\n${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
