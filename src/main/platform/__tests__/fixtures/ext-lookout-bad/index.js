// Malformed contributions: each must be skipped with a reason, and the one
// good block must still register.
const schema = { type: 'object', properties: {} };
const decl = {
  role: 'source',
  title: 'Fine',
  description: 'Fine',
  params: schema,
  summary: 'Fine',
  egress: null,
  cost: 'cheap',
};
const poll = async () => ({ status: 'ok', items: [] });

module.exports = {
  async activate() {
    return {
      lookoutBlocks: {
        nulldecl: { decl: null, poll },
        nopoll: { decl, poll: 'not a function' },
        'a/b': { decl, poll },
        '..': { decl, poll },
        fine: { decl, poll },
      },
      lookoutRecipes: { notobject: 'nope' },
    };
  },
};
