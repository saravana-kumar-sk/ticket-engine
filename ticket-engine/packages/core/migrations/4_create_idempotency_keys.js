export const up = (pgm) => {
  pgm.createTable('idempotency_keys', {
    key: { type: 'varchar(128)', primaryKey: true },
    user_id: { type: 'uuid', notNull: true, references: '"users"', onDelete: 'CASCADE' },
    request_hash: { type: 'varchar(64)', notNull: true },
    response_status: { type: 'integer', notNull: true },
    response_body: { type: 'jsonb', notNull: true },
    created_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
  });
  pgm.createIndex('idempotency_keys', 'user_id');
  pgm.createIndex('idempotency_keys', 'created_at');
};

export const down = (pgm) => {
  pgm.dropTable('idempotency_keys');
};
