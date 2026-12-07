// 21 valid blocks: only the first 20 may register.
const decl = (n) => ({
  role: 'source',
  title: `Block ${n}`,
  description: `Block ${n}`,
  params: { type: 'object', properties: {} },
  summary: `Block ${n}`,
  egress: null,
  cost: 'cheap',
});

module.exports = {
  async activate() {
    const lookoutBlocks = {};
    for (let i = 1; i <= 21; i += 1) {
      const n = `b${String(i).padStart(2, '0')}`;
      lookoutBlocks[n] = { decl: decl(n), poll: async () => ({ status: 'ok', items: [] }) };
    }
    return { lookoutBlocks };
  },
};
