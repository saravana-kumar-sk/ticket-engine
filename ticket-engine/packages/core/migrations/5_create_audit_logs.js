export const up = (pgm) => {
  pgm.createTable('audit_logs', {
    id: { type: 'bigserial', primaryKey: true },
    actor_id: { type: 'uuid' },
    action: { type: 'varchar(100)', notNull: true },
    entity_type: { type: 'varchar(50)', notNull: true },
    entity_id: { type: 'varchar(100)', notNull: true },
    metadata: { type: 'jsonb' },
    created_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
  });
  pgm.createIndex('audit_logs', 'actor_id');
  pgm.createIndex('audit_logs', 'action');
  pgm.createIndex('audit_logs', 'entity_type');
  pgm.createIndex('audit_logs', 'created_at');
};

export const down = (pgm) => {
  pgm.dropTable('audit_logs');
};
