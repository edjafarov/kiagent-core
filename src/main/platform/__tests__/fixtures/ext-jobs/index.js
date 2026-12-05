/** Jobs fixture: jobs declared through `host.jobs`, and what ran, in order,
 *  for a tool to read back. It has no deactivate(): core stops the jobs. */
const fs = require('fs');
const path = require('path');

const ran = [];

module.exports = {
  async activate(host) {
    const jobs = host.jobs.create();
    jobs.add('fix', {
      kind: 'recover',
      run: async () => {
        await new Promise((r) => setTimeout(r, 30));
        ran.push('fix');
      },
    });
    jobs.add('work', {
      run: async () => {
        ran.push('work');
      },
    });
    jobs.add('follow', {
      atStart: false,
      onLead: false,
      onCorpusMs: 0,
      run: async () => {
        ran.push('follow');
      },
    });
    // Runs until it is told to stop, and leaves a file saying it was told.
    jobs.add('long', {
      atStart: false,
      onLead: false,
      leaderOnly: false,
      run: (signal) =>
        new Promise((resolve) => {
          ran.push('long');
          signal.addEventListener('abort', () => {
            fs.mkdirSync(host.self.dataDir, { recursive: true });
            fs.writeFileSync(path.join(host.self.dataDir, 'aborted'), '1');
            resolve();
          });
        }),
    });
    jobs.start();
    return {
      tools: [
        {
          name: 'jobs_probe',
          description: 'what ran so far; optionally starts a job by name',
          inputSchema: { type: 'object', properties: {} },
          async call(input) {
            if (input && input.start) void jobs.trigger(input.start);
            return { ran, dataDir: host.self.dataDir };
          },
        },
      ],
    };
  },
};
