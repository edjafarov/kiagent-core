// A source block that answers with the keys listed in params.keys, a slow one
// for the deadline test, one name the manifest does not declare, and a tool
// that forwards a call to host.lookouts.
const keysSchema = {
  type: 'object',
  properties: {
    keys: { type: 'array', items: { type: 'string', maxLength: 40 }, maxItems: 20 },
  },
  required: ['keys'],
};

const fs = require('fs');

const extraKeys = () => {
  const file = process.env.KIA_LOOKOUT_EXTRA_FILE;
  return file && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
};

module.exports = {
  async activate(host) {
    const decl = (title) => ({
      role: 'source',
      title,
      description: `${title} from the fixture`,
      params: keysSchema,
      summary: 'Watches the fixture keys',
      egress: null,
      cost: 'cheap',
    });
    return {
      tools: [
        {
          name: 'lookouts.add-key',
          description: 'makes the ticks block return one more key',
          inputSchema: { type: 'object' },
          async call(args) {
            fs.writeFileSync(
              process.env.KIA_LOOKOUT_EXTRA_FILE,
              JSON.stringify([...extraKeys(), args.key]),
            );
            return { ok: true };
          },
        },
        {
          name: 'lookouts.call',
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
      lookoutBlocks: {
        ticks: {
          decl: decl('Ticks'),
          async poll(input) {
            return {
              status: 'ok',
              items: [...input.params.keys, ...extraKeys()].map((key) => ({ key, data: {} })),
            };
          },
        },
        slow: {
          decl: decl('Slow ticks'),
          async poll() {
            await new Promise((resolve) => setTimeout(resolve, 2500));
            if (process.env.KIA_LOOKOUT_SLOW_DONE) fs.writeFileSync(process.env.KIA_LOOKOUT_SLOW_DONE, 'done');
            return { status: 'ok', items: [{ key: 'late', data: {} }] };
          },
        },
        crashy: {
          decl: decl('Crashy ticks'),
          async poll(input) {
            // While the flag file exists the whole extension process dies
            // in the middle of the poll.
            const flag = process.env.KIA_LOOKOUT_CRASH_FILE;
            if (flag && fs.existsSync(flag)) process.exit(1);
            return {
              status: 'ok',
              items: input.params.keys.map((key) => ({ key, data: {} })),
            };
          },
        },
        // An extension can put any code on an error it throws: these two
        // claim to be the platform's own stop of the host, and must still
        // count as the extension's own errors.
        abortish: {
          decl: decl('Abortish ticks'),
          async poll() {
            const flag = process.env.KIA_LOOKOUT_THROW_FILE;
            if (flag && fs.existsSync(flag)) {
              throw Object.assign(new Error('x'), { code: 'RPC_ABORTED' });
            }
            return { status: 'ok', items: [] };
          },
        },
        claimsgone: {
          decl: decl('Claims gone ticks'),
          async poll() {
            const flag = process.env.KIA_LOOKOUT_THROW_FILE;
            if (flag && fs.existsSync(flag)) {
              throw Object.assign(new Error('y'), { code: 'EXTENSION_GONE' });
            }
            return { status: 'ok', items: [] };
          },
        },
        ghost: {
          decl: decl('Ghost'),
          async poll() {
            return { status: 'ok', items: [] };
          },
        },
      },
      lookoutRecipes: {
        'watch-ticks': {
          title: 'Watch ticks',
          description: 'Tell me when one of the keys shows up',
          params: keysSchema,
          definition: {
            source: { block: 'ext.lookout-source/ticks', params: { keys: '{{keys}}' } },
            when: { fire: 'once', baseline: 'include_existing', everyMin: 15 },
            steps: [],
            endings: [],
            tell: { notify: 'push', capPerDay: 5 },
          },
        },
      },
    };
  },
};
