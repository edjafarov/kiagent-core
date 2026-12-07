// 150 blocks that are all malformed: the platform warns for the first 20 only.
module.exports = {
  async activate() {
    const lookoutBlocks = { ['L'.repeat(100)]: { decl: null, poll() {} } };
    for (let i = 1; i < 150; i += 1) {
      lookoutBlocks[`n${String(i).padStart(3, '0')}`] = { decl: null, poll() {} };
    }
    return { lookoutBlocks };
  },
};
