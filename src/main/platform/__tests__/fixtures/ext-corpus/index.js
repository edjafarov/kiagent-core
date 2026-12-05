/** Corpus fixture: every 'corpus.changed' event the platform sends is
 *  recorded for a tool to read back, with its payload and who sent it. */
const seen = [];

module.exports = {
  async activate(host) {
    host.events.on('corpus.changed', (payload, meta) => {
      seen.push({ payload, from: meta.from });
    });
    return {
      tools: [
        {
          name: 'corpus_probe',
          description: 'every corpus.changed event seen',
          inputSchema: { type: 'object', properties: {} },
          async call() {
            return seen;
          },
        },
      ],
    };
  },
};
