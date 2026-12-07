/** Bundled fixture: subscribes to the bundled-only 'attention.notify' event
 *  and records each delivery (payload + host-stamped meta) for a tool to
 *  read back. */
const seen = [];

module.exports = {
  async activate(host) {
    host.events.on('attention.notify', (payload, meta) => {
      seen.push({ payload, meta });
    });
    return {
      tools: [
        {
          name: 'bundledNotify.seen',
          description: 'returns every attention.notify this extension saw',
          inputSchema: { type: 'object', properties: {} },
          async call() {
            return { seen };
          },
        },
      ],
    };
  },
};
