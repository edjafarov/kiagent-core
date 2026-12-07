// A non-bundled extension that calls host.lookouts.
module.exports = {
  async activate(host) {
    return {
      lookoutBlocks: {
        ticks: {
          decl: {
            role: 'source',
            title: 'Twin ticks',
            description: 'Twin ticks from the fixture',
            params: {
              type: 'object',
              properties: {
                keys: { type: 'array', items: { type: 'string', maxLength: 40 }, maxItems: 20 },
              },
              required: ['keys'],
            },
            summary: 'Watches the fixture keys',
            egress: null,
            cost: 'cheap',
          },
          async poll(input) {
            return { status: 'ok', items: input.params.keys.map((key) => ({ key, data: {} })) };
          },
        },
      },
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
