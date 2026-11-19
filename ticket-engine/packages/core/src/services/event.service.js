import { pool } from '../db.js';
import { DomainError } from '../errors.js';

export async function createEvent({ organizerId, title, venue, eventDate, totalSeats, pricePaise }) {
  const { rows } = await pool.query(
    `INSERT INTO events (organizer_id, title, venue, event_date, total_seats, available_seats, price_paise)
     VALUES ($1, $2, $3, $4, $5, $5, $6)
     RETURNING *`,
    [organizerId, title, venue, eventDate, totalSeats, pricePaise]
  );
  return rows[0];
}

export async function listEvents({ page = 1, limit = 20, organizerId } = {}) {
  const offset = (page - 1) * limit;
  const params = [limit, offset];
  let where = '';
  if (organizerId) {
    params.push(organizerId);
    where = `WHERE organizer_id = $${params.length}`;
  }

  const { rows } = await pool.query(
    `SELECT e.*, u.name AS organizer_name
     FROM events e
     JOIN users u ON u.id = e.organizer_id
     ${where}
     ORDER BY e.event_date ASC
     LIMIT $1 OFFSET $2`,
    params
  );

  const countResult = await pool.query(
    `SELECT COUNT(*) FROM events ${where}`,
    organizerId ? [organizerId] : []
  );

  return {
    events: rows,
    total: parseInt(countResult.rows[0].count, 10),
    page,
    limit,
  };
}

export async function getEvent(id) {
  const { rows } = await pool.query(
    `SELECT e.*, u.name AS organizer_name
     FROM events e
     JOIN users u ON u.id = e.organizer_id
     WHERE e.id = $1`,
    [id]
  );
  if (rows.length === 0) throw new DomainError('Event not found', 404);
  return rows[0];
}

export async function updateEvent(id, data, organizerId) {
  const event = await getEvent(id);
  if (event.organizer_id !== organizerId) {
    throw new DomainError('Forbidden', 403);
  }

  const fields = [];
  const params = [];
  let idx = 1;

  if (data.title !== undefined) { fields.push(`title = $${idx++}`); params.push(data.title); }
  if (data.venue !== undefined) { fields.push(`venue = $${idx++}`); params.push(data.venue); }
  if (data.eventDate !== undefined) { fields.push(`event_date = $${idx++}`); params.push(data.eventDate); }
  if (data.pricePaise !== undefined) { fields.push(`price_paise = $${idx++}`); params.push(data.pricePaise); }

  if (fields.length === 0) return event;

  params.push(id);
  const { rows } = await pool.query(
    `UPDATE events SET ${fields.join(', ')} WHERE id = $${idx} RETURNING *`,
    params
  );
  return rows[0];
}

export async function getEventAnalytics({ organizerId, limit = 10 }) {
  const { rows } = await pool.query(
    `SELECT
       e.id,
       e.title,
       e.total_seats,
       e.available_seats,
       (e.total_seats - e.available_seats) AS seats_sold,
       COALESCE(SUM(b.total_amount_paise), 0) AS revenue_paise,
       COUNT(b.id) AS booking_count
     FROM events e
     LEFT JOIN bookings b ON b.event_id = e.id AND b.status = 'CONFIRMED'
     WHERE e.organizer_id = $1
     GROUP BY e.id
     ORDER BY revenue_paise DESC
     LIMIT $2`,
    [organizerId, limit]
  );
  return rows;
}
