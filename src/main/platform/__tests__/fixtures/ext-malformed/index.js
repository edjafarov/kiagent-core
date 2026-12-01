function doc(externalId) {
  return {
    externalId,
    type: 'note',
    title: externalId,
    markdown: `body ${externalId}`,
    metadata: {},
    createdAt: null,
  };
}

module.exports = {
  async activate() {
    return {
      sources: [
        {
          descriptor: {
            id: 'malformedsrc',
            name: 'Malformed Item Fixture',
            documentTypes: ['note'],
            auth: 'none',
          },
          async connect() {
            return { identifier: 'malformed-account' };
          },
          async *pull(_session, cursor) {
            if (cursor === null) {
              yield {
                phase: 'backfill',
                items: ['before', 'bad', 'filtered', 'family', 'after'],
                cursor: 1,
                estimateTotal: 5,
              };
            }
          },
          toDocument(item) {
            if (item === 'bad') throw new TypeError('private source data');
            if (item === 'filtered') return null;
            if (item === 'family') {
              return [
                doc('parent'),
                {
                  ...doc('attachment'),
                  parent: { externalId: 'parent', type: 'note' },
                },
              ];
            }
            return doc(item);
          },
        },
      ],
    };
  },
};
