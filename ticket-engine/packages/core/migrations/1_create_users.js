export const up = (pgm) => {
  pgm.createExtension('pgcrypto', { ifNotExists: true });
  pgm.createType('user_role', ['CUSTOMER', 'ORGANIZER', 'ADMIN']);
  pgm.createTable('users', {
    id: { type: 'uuid', primaryKey: true, default: pgm.func('gen_random_uuid()') },
    name: { type: 'varchar(255)', notNull: true },
    email: { type: 'varchar(320)', notNull: true, unique: true },
    password_hash: { type: 'varchar(60)', notNull: true },
    role: { type: 'user_role', notNull: true, default: 'CUSTOMER' },
    created_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
  });
  pgm.createIndex('users', 'email');
};

export const down = (pgm) => {
  pgm.dropTable('users');
  pgm.dropType('user_role');
};
