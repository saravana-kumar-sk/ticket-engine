import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import 'dotenv/config';
import { createApp } from '../src/app.js';
import { pool } from '@ticket-engine/core';

const app = createApp();

let organizerToken;
let customerToken;
let testEventId;

before(async () => {
  // Create organizer
  const orgRes = await request(app)
    .post('/api/v1/auth/register')
    .send({
      name: 'Idempotency Organizer',
      email: `idem_org_${Date.now()}@test.com`,
      password: 'password123',
      role: 'ORGANIZER',
    });
  assert.equal(orgRes.status, 201);
  organizerToken = orgRes.body.token;

  // Create customer
  const custRes = await request(app)
    .post('/api/v1/auth/register')
    .send({
      name: 'Idempotency Customer',
      email: `idem_cust_${Date.now()}@test.com`,
      password: 'password123',
      role: 'CUSTOMER',
    });
  assert.equal(custRes.status, 201);
  customerToken = custRes.body.token;

  // Create event with 10 seats
  const evtRes = await request(app)
    .post('/api/v1/events')
    .set('Authorization', `Bearer ${organizerToken}`)
    .send({
      title: 'Idempotency Test Event',
      venue: 'Replay Hall',
      eventDate: new Date(Date.now() + 86400000).toISOString(),
      totalSeats: 10,
      pricePaise: 25000,
    });
  assert.equal(evtRes.status, 201);
  testEventId = evtRes.body.id;
});

after(async () => {
  await pool.end();
});

describe('Idempotency Replay Test', () => {
  it('should replay idempotent response without double-booking', async () => {
    const idempotencyKey = `idem-test-${Date.now()}`;
    const payload = { eventId: testEventId, seatsBooked: 2 };

    // First request
    const first = await request(app)
      .post('/api/v1/bookings')
      .set('Authorization', `Bearer ${customerToken}`)
      .set('Idempotency-Key', idempotencyKey)
      .send(payload);

    assert.equal(first.status, 201, `First booking failed: ${JSON.stringify(first.body)}`);
    assert.equal(first.headers['x-idempotent-replay'], undefined, 'First response should not have replay header');
    assert.ok(first.body.booking?.id, 'First response should have booking id');

    // Second request with same key and payload
    const second = await request(app)
      .post('/api/v1/bookings')
      .set('Authorization', `Bearer ${customerToken}`)
      .set('Idempotency-Key', idempotencyKey)
      .send(payload);

    assert.equal(second.status, 200, `Second booking should return 200 (replay)`);
    assert.equal(second.headers['x-idempotent-replay'], 'true', 'Second response should have X-Idempotent-Replay: true');
    assert.equal(second.body.booking?.id, first.body.booking?.id, 'Replayed response should have same booking id');

    // Verify seats only decremented once
    const evtRes = await request(app).get(`/api/v1/events/${testEventId}`);
    assert.equal(evtRes.status, 200);
    assert.equal(
      evtRes.body.available_seats,
      8,
      `Expected available_seats=8, got ${evtRes.body.available_seats}`
    );
  });

  it('should reject idempotency key reuse with different payload', async () => {
    const idempotencyKey = `idem-conflict-${Date.now()}`;

    // First request
    const first = await request(app)
      .post('/api/v1/bookings')
      .set('Authorization', `Bearer ${customerToken}`)
      .set('Idempotency-Key', idempotencyKey)
      .send({ eventId: testEventId, seatsBooked: 1 });

    assert.equal(first.status, 201);

    // Second request with DIFFERENT payload but same key
    const second = await request(app)
      .post('/api/v1/bookings')
      .set('Authorization', `Bearer ${customerToken}`)
      .set('Idempotency-Key', idempotencyKey)
      .send({ eventId: testEventId, seatsBooked: 3 });

    assert.equal(second.status, 422, `Expected 422, got ${second.status}: ${JSON.stringify(second.body)}`);
  });
});
