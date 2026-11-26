import assert from 'node:assert/strict'
import {
  CANVAS_PAD,
  NODE_HEIGHT,
  NODE_HEIGHT_IMAGE,
  NODE_WIDTH,
  clampZoom,
  computeMindMapEdges,
  computeMindMapLayout,
  estimateCardNodeHeight,
} from '../src/renderer/src/library/mindmapLayout.ts'

const sampleCards = [
  { id: 'root', text: 'Root Concept' },
  { id: 'a', parentId: 'root', text: 'Branch A', note: 'Some note' },
  { id: 'a1', parentId: 'a', text: 'Leaf A1' },
  { id: 'a2', parentId: 'a', text: 'Leaf A2', image: true, imageAsset: 'img-1.png' },
  { id: 'b', parentId: 'root', text: 'Branch B' },
]

// 1. Height estimation & zoom clamp
assert.equal(estimateCardNodeHeight(sampleCards[3]), NODE_HEIGHT_IMAGE)
assert.ok(estimateCardNodeHeight(sampleCards[0]) >= 88)
assert.equal(clampZoom(0.01), 0.35)
assert.equal(clampZoom(9.0), 2.0)

// 2. All 4 layout structures place all non-collapsed nodes cleanly
for (const layoutStructure of ['mindmap', 'org', 'logic', 'tree']) {
  const result = computeMindMapLayout({
    cards: sampleCards,
    draggedPositions: {},
    layoutStructure,
    measuredHeights: {},
  })
  assert.equal(result.positions.size, sampleCards.length, `${layoutStructure} should place all 5 cards`)
  assert.equal(result.childCounts.get('root'), 2)
  assert.equal(result.childCounts.get('a'), 2)
  assert.equal(result.hiddenByCollapse.size, 0)
  assert.ok(result.width >= NODE_WIDTH + CANVAS_PAD * 2)
  assert.ok(result.height >= NODE_HEIGHT + CANVAS_PAD * 2)

  if (layoutStructure === 'org') {
    const rootPos = result.positions.get('root')
    const aPos = result.positions.get('a')
    const a1Pos = result.positions.get('a1')
    assert.ok(rootPos.y < aPos.y && aPos.y < a1Pos.y, 'org layout flows top-down by depth')
  } else if (layoutStructure === 'tree') {
    const rootPos = result.positions.get('root')
    const aPos = result.positions.get('a')
    const a1Pos = result.positions.get('a1')
    assert.equal(rootPos.x, 0)
    assert.equal(aPos.x, 56)
    assert.equal(a1Pos.x, 112)
    assert.ok(rootPos.y < aPos.y && aPos.y < a1Pos.y)
  } else {
    const rootPos = result.positions.get('root')
    const aPos = result.positions.get('a')
    const a1Pos = result.positions.get('a1')
    assert.ok(rootPos.x < aPos.x && aPos.x < a1Pos.x, `${layoutStructure} flows left-to-right`)
  }
}

// 3. Collapsed branch hides descendants and counts them accurately
const collapsedCards = sampleCards.map((c) => (c.id === 'a' ? { ...c, collapsed: true } : c))
const collapsedLayout = computeMindMapLayout({
  cards: collapsedCards,
  draggedPositions: {},
  layoutStructure: 'mindmap',
  measuredHeights: {},
})
assert.equal(collapsedLayout.hiddenByCollapse.has('a1'), true)
assert.equal(collapsedLayout.hiddenByCollapse.has('a2'), true)
assert.equal(collapsedLayout.hiddenByCollapse.has('a'), false)
assert.equal(collapsedLayout.hiddenCounts.get('a'), 2)
assert.equal(collapsedLayout.positions.has('a1'), false)

// 4. Dragged overrides beat stored & auto positions; stored positions apply only in mindmap
const withStored = sampleCards.map((c) => (c.id === 'b' ? { ...c, position: { x: 400, y: 500 } } : c))
const mindmapWithOverrides = computeMindMapLayout({
  cards: withStored,
  draggedPositions: { root: { x: -40, y: 12 } },
  layoutStructure: 'mindmap',
  measuredHeights: {},
})
assert.deepEqual(mindmapWithOverrides.positions.get('root'), { x: -40, y: 12 })
assert.deepEqual(mindmapWithOverrides.positions.get('b'), { x: 400, y: 500 })
assert.equal(mindmapWithOverrides.minX, -40)

const orgIgnoresStored = computeMindMapLayout({
  cards: withStored,
  draggedPositions: {},
  layoutStructure: 'org',
  measuredHeights: {},
})
assert.notDeepEqual(orgIgnoresStored.positions.get('b'), { x: 400, y: 500 })

// 5. Cycle resilience (mutual parent pointers must not infinite-loop)
const cyclicCards = [
  { id: 'x', parentId: 'y', text: 'X' },
  { id: 'y', parentId: 'x', text: 'Y' },
]
const cyclicLayout = computeMindMapLayout({
  cards: cyclicCards,
  draggedPositions: {},
  layoutStructure: 'mindmap',
  measuredHeights: {},
})
assert.equal(cyclicLayout.positions.size, 2)

// 6. Edge geometry generation across all modes + dashed same-column & cross-column + missing nodes
const baseLayout = computeMindMapLayout({
  cards: sampleCards,
  draggedPositions: {},
  layoutStructure: 'mindmap',
  measuredHeights: {},
})
const edgeList = [
  { id: 'e1', from: 'root', to: 'a', dashed: false },
  { id: 'e2', from: 'a', to: 'b', dashed: true }, // same column cross-link
  { id: 'e3', from: 'root', to: 'a1', dashed: true }, // cross-column cross-link
  { id: 'e4', from: 'root', to: 'missing', dashed: false },
]
const mindmapEdges = computeMindMapEdges(edgeList, baseLayout.positions, baseLayout.heights, 'mindmap')
assert.ok(mindmapEdges[0].d.startsWith('M ') && mindmapEdges[0].d.includes(' C '))
assert.ok(mindmapEdges[1].d.includes(' C '), 'same-column dashed edge bows with cubic bezier')
assert.ok(mindmapEdges[2].d.includes(' Q '), 'cross-column dashed edge uses quadratic arc')
assert.equal(mindmapEdges[3].d, '', 'missing endpoint returns empty path')

const orgEdges = computeMindMapEdges([edgeList[0]], baseLayout.positions, baseLayout.heights, 'org')
assert.ok(orgEdges[0].d.includes(' C '))

const treeEdges = computeMindMapEdges([edgeList[0]], baseLayout.positions, baseLayout.heights, 'tree')
assert.ok(treeEdges[0].d.includes(' L '))

console.log('PASS mindmap-layout unit tests (4 layouts, collapse hiding, overrides, cycle guard, edge geometry)')
