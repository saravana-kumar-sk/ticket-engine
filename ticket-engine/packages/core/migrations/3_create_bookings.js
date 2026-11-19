export const up = (pgm) => {
  pgm.createType('booking_status', ['CONFIRMED', 'CANCELLED']);
  pgm.createTable('bookings', {
    id: { type: 'uuid', primaryKey: true, default: pgm.func('gen_random_uuid()') },
    event_id: { type: 'integer', notNull: true, references: '"events"', onDelete: 'RESTRICT' },
    user_id: { type: 'uuid', notNull: true, references: '"users"', onDelete: 'RESTRICT' },
    seats_booked: { type: 'integer', notNull: true },
    total_amount_paise: { type: 'integer', notNull: true },
    status: { type: 'booking_status', notNull: true, default: 'CONFIRMED' },
    created_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
  });
  pgm.createIndex('bookings', ['user_id', 'created_at'], { name: 'idx_bookings_user_created' });
};

export const down = (pgm) => {
  pgm.dropTable('bookings');
  pgm.dropType('booking_status');
};
