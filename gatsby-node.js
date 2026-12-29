const path = require(`path`)

exports.onCreateNode = async ({ node, actions, loadNodeContent, createNodeId, createContentDigest }) => {
  if (node.internal.type !== `File` || node.absolutePath !== path.join(__dirname, `src/data/recipes.json`)) {
    return
  }

  const recipes = JSON.parse(await loadNodeContent(node))
  const occurrences = new Map()
  const pendingNodes = []

  for (const recipe of recipes) {
    const digest = createContentDigest(recipe)
    const occurrence = occurrences.get(digest) || 0
    occurrences.set(digest, occurrence + 1)
    const recipeNode = {
      ...recipe,
      id: createNodeId(`${node.id} ${digest} ${occurrence}`),
      parent: node.id,
      children: [],
      internal: { type: `RecipesJson`, contentDigest: digest },
    }
    pendingNodes.push(actions.createNode(recipeNode))
    actions.createParentChildLink({ parent: node, child: recipeNode })
  }
  await Promise.all(pendingNodes)
}