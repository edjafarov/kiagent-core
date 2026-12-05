import {
  formatPluginSql,
  pluginIdentifier,
  pluginTableName,
  pluginTablesOf,
  splitPluginTable,
} from '../plugin-sql';

describe('plugin SQL identifiers', () => {
  it('uses the complete UTF-8 plugin id to avoid collisions', () => {
    expect(pluginIdentifier('a.b-c', 'settings')).not.toBe(
      pluginIdentifier('a-b.c', 'settings'),
    );
  });

  it('formats explicit logical markers while preserving quoted text/comments', () => {
    expect(
      formatPluginSql(
        'kiagent.people',
        "SELECT '{{people}}', id FROM {{people}} -- {{unknown}}",
        ['people'],
      ),
    ).toBe(
      `SELECT '{{people}}', id FROM ${pluginIdentifier('kiagent.people', 'people')} -- {{unknown}}`,
    );
  });

  it('rejects unknown markers', () => {
    expect(() =>
      formatPluginSql('kiagent.people', 'SELECT * FROM {{other}}', ['people']),
    ).toThrow();
  });

  it('rejects malformed markers in SQL code', () => {
    expect(() =>
      formatPluginSql('a.b', 'SELECT * FROM {{people', ['people']),
    ).toThrow();
  });
});

describe('stored plugin table names', () => {
  it('a plugin table is stored as p_<hex of the plugin id>__<logical name>', () => {
    expect(pluginTableName('kiagent.meetings', 'meetings')).toBe(
      'p_6b696167656e742e6d656574696e6773__meetings',
    );
    expect(pluginIdentifier('kiagent.meetings', 'meetings')).toBe(
      '"p_6b696167656e742e6d656574696e6773__meetings"',
    );
  });

  it('a stored name gives back its plugin and logical table; a core table gives null', () => {
    expect(
      splitPluginTable('p_6b696167656e742e6d656574696e6773__speaker_names'),
    ).toEqual({ plugin: 'kiagent.meetings', table: 'speaker_names' });
    expect(splitPluginTable('documents')).toBeNull();
    expect(splitPluginTable('p_zz__x')).toBeNull();
    expect(splitPluginTable('p_6b6__x')).toBeNull();
  });

  it('groups the plugin tables of a list by plugin and leaves core tables out', () => {
    expect(
      pluginTablesOf([
        'documents',
        'p_6b696167656e742e6d656574696e6773__meetings',
        'p_6b696167656e742e70656f706c65__people',
        'p_6b696167656e742e6d656574696e6773__photos',
        'user_prefs',
      ]),
    ).toEqual({
      'kiagent.meetings': ['meetings', 'photos'],
      'kiagent.people': ['people'],
    });
  });
});
