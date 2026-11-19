export const up = (pgm) => {
  pgm.createTable('events', {
    id: { type: 'serial', primaryKey: true },
    organizer_id: { type: 'uuid', notNull: true, references: '"users"', onDelete: 'RESTRICT' },
    title: { type: 'varchar(500)', notNull: true },
    venue: { type: 'varchar(500)', notNull: true },
    event_date: { type: 'timestamptz', notNull: true },
    total_seats: { type: 'integer', notNull: true },
    available_seats: { type: 'integer', notNull: true, check: 'available_seats >= 0' },
    price_paise: { type: 'integer', notNull: true },
    created_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
  });
  pgm.createIndex('events', 'organizer_id');
  pgm.createIndex('events', 'event_date');
};

export const down = (pgm) => {
  pgm.dropTable('events');
};
