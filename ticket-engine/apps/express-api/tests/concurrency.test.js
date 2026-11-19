import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import 'dotenv/config';
import { createApp } from '../src/app.js';
import { pool } from '@ticket-engine/core';

const app = createApp();

let organizerToken;
let customerTokens = [];
let testEventId;

before(async () => {
  // Create organizer
  const orgRes = await request(app)
    .post('/api/v1/auth/register')
    .send({
      name: 'Test Organizer',
      email: `organizer_${Date.now()}@test.com`,
      password: 'password123',
      role: 'ORGANIZER',
    });
  assert.equal(orgRes.status, 201, `Organizer registration failed: ${JSON.stringify(orgRes.body)}`);
  organizerToken = orgRes.body.token;

  // Create 25 customer accounts
  customerTokens = await Promise.all(
    Array.from({ length: 25 }, async (_, i) => {
      const res = await request(app)
        .post('/api/v1/auth/register')
        .send({
          name: `Customer ${i}`,
          email: `customer_${Date.now()}_${i}@test.com`,
          password: 'password123',
          role: 'CUSTOMER',
        });
      assert.equal(res.status, 201, `Customer ${i} registration failed: ${JSON.stringify(res.body)}`);
      return res.body.token;
    })
  );

  // Create event with 5 seats
  const evtRes = await request(app)
    .post('/api/v1/events')
    .set('Authorization', `Bearer ${organizerToken}`)
    .send({
      title: 'Concurrency Test Concert',
      venue: 'Test Arena',
      eventDate: new Date(Date.now() + 86400000).toISOString(),
      totalSeats: 5,
      pricePaise: 50000,
    });
  assert.equal(evtRes.status, 201, `Event creation failed: ${JSON.stringify(evtRes.body)}`);
  testEventId = evtRes.body.id;
});

after(async () => {
  await pool.end();
});

describe('Concurrency Race-Condition Test', () => {
  it('should allow exactly 5 bookings and reject 20 with 409 when 25 fire simultaneously', async () => {
    const results = await Promise.all(
      customerTokens.map((token, i) =>
        request(app)
          .post('/api/v1/bookings')
          .set('Authorization', `Bearer ${token}`)
          .set('Idempotency-Key', `concurrency-test-${Date.now()}-${i}`)
          .send({ eventId: testEventId, seatsBooked: 1 })
      )
    );

    const statuses = results.map((r) => r.status);
    const successes = statuses.filter((s) => s === 201).length;
    const conflicts = statuses.filter((s) => s === 409).length;

    assert.equal(successes, 5, `Expected 5 successes, got ${successes}. Statuses: ${JSON.stringify(statuses)}`);
    assert.equal(conflicts, 20, `Expected 20 conflicts, got ${conflicts}. Statuses: ${JSON.stringify(statuses)}`);
    assert.equal(successes + conflicts, 25, 'All requests should be either 201 or 409');

    // Verify available_seats is now 0
    const evtRes = await request(app).get(`/api/v1/events/${testEventId}`);
    assert.equal(evtRes.status, 200);
    assert.equal(
      evtRes.body.available_seats,
      0,
      `Expected available_seats=0, got ${evtRes.body.available_seats}`
    );
  });
});
