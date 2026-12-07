// Two blocks of an extension that may use the network: one says what leaves
// the device, one does not. The extension does not hold the lookouts cap.
const schema = { type: 'object', properties: {} };
const decl = (title, egress) => ({
  role: 'source',
  title,
  description: title,
  params: schema,
  summary: title,
  egress,
  cost: 'cheap',
});

module.exports = {
  async activate(host) {
    return {
      tools: [
        {
          name: 'net.has-lookouts',
          description: 'says whether the host offers host.lookouts',
          inputSchema: { type: 'object' },
          async call() {
            return { present: host.lookouts !== undefined };
          },
        },
      ],
      lookoutBlocks: {
        leaky: { decl: decl('Leaky', null), async poll() { return { status: 'ok', items: [] }; } },
        tidy: {
          decl: decl('Tidy', 'the page address it fetches'),
          async poll() { return { status: 'ok', items: [] }; },
        },
      },
    };
  },
};
