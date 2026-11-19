import { pool } from '../db.js';
import { hashPassword, verifyPassword, signToken } from '../auth.utils.js';
import { DomainError } from '../errors.js';

export async function register({ name, email, password, role = 'CUSTOMER' }) {
  const existing = await pool.query(
    'SELECT id FROM users WHERE email = $1',
    [email.toLowerCase()]
  );
  if (existing.rowCount > 0) {
    throw new DomainError('Email already registered', 409);
  }

  const passwordHash = await hashPassword(password);

  const { rows } = await pool.query(
    `INSERT INTO users (name, email, password_hash, role)
     VALUES ($1, $2, $3, $4)
     RETURNING id, name, email, role, created_at`,
    [name, email.toLowerCase(), passwordHash, role.toUpperCase()]
  );

  const user = rows[0];
  const token = signToken({ id: user.id, email: user.email, role: user.role });
  return { user, token };
}

export async function login({ email, password }) {
  const { rows } = await pool.query(
    'SELECT id, name, email, password_hash, role FROM users WHERE email = $1',
    [email.toLowerCase()]
  );

  if (rows.length === 0) {
    throw new DomainError('Invalid credentials', 401);
  }

  const user = rows[0];
  await verifyPassword(password, user.password_hash);

  const token = signToken({ id: user.id, email: user.email, role: user.role });
  const { password_hash: _, ...safeUser } = user;
  return { user: safeUser, token };
}
