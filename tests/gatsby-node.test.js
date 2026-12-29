const assert = require(`node:assert/strict`)
const { createHash } = require(`node:crypto`)
const path = require(`node:path`)
const test = require(`node:test`)
const { onCreateNode } = require(`../gatsby-node`)

const digest = value => createHash(`sha256`).update(JSON.stringify(value)).digest(`hex`)

async function createRecipeNodes(recipes) {
  const nodes = []
  const node = {
    id: `recipes-file`,
    absolutePath: path.join(__dirname, `../src/data/recipes.json`),
    internal: { type: `File` },
  }
  await onCreateNode({
    node,
    actions: {
      createNode: recipe => nodes.push(recipe),
      createParentChildLink: () => {},
    },
    loadNodeContent: async () => JSON.stringify(recipes),
    createNodeId: value => value,
    createContentDigest: digest,
  })
  return nodes
}

test(`deleting a recipe preserves the IDs of remaining recipes`, async () => {
  const first = { slug: `first` }
  const second = { slug: `second` }
  const before = await createRecipeNodes([first, second, second])
  const after = await createRecipeNodes([second, second])

  assert.deepEqual(after.map(node => node.id), before.slice(1).map(node => node.id))
  assert.notEqual(after[0].id, after[1].id)
})