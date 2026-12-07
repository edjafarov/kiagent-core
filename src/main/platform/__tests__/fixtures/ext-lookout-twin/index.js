// A non-bundled extension that calls host.lookouts.
module.exports = {
  async activate(host) {
    return {
      tools: [
        {
          name: 'twin.call',
          description: 'calls a host.lookouts method',
          inputSchema: { type: 'object' },
          async call(args) {
            try {
              return await host.lookouts[args.method](...(args.args || []));
            } catch (error) {
              return { code: error && error.code, message: error && error.message };
            }
          },
        },
      ],
    };
  },
};
