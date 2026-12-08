// Deterministic refund rules — the single source of truth in code for docs/policies/refund_policy.md.
// Money is never computed by the LLM: the agent and the regular cancel endpoint both call this.
//
//   STANDARD: >= 72 h before the event -> 50 % refund; within 72 h -> non-refundable
//   VIP:      >= 24 h before -> 100 %;  6–24 h -> 80 %;  within 6 h -> non-refundable
//   Event already started -> cannot be cancelled
//
// (Organizer-cancelled events are refunded 100 % automatically; that flow is not a user cancellation.)

export const REFUND_RULES = Object.freeze({
  STANDARD: [{ minHours: 72, percent: 50 }],
  VIP: [
    { minHours: 24, percent: 100 },
    { minHours: 6, percent: 80 },
  ],
});

/**
 * @param {{ ticketTier: 'STANDARD' | 'VIP', totalAmountPaise: number, eventDate: Date | string, now?: Date }} input
 * @returns {{ cancellable: boolean, refundable: boolean, refundPercent: number, refundAmountPaise: number,
 *             hoursBeforeEvent: number, rule: string }}
 */
export function computeRefund({ ticketTier, totalAmountPaise, eventDate, now = new Date() }) {
  const tier = ticketTier === 'VIP' ? 'VIP' : 'STANDARD';
  const hoursBeforeEvent = (new Date(eventDate).getTime() - now.getTime()) / 3_600_000;
  const hours = Math.round(hoursBeforeEvent * 10) / 10;

  if (hoursBeforeEvent <= 0) {
    return { cancellable: false, refundable: false, refundPercent: 0, refundAmountPaise: 0, hoursBeforeEvent: hours,
      rule: 'The event has already started; bookings can no longer be cancelled.' };
  }
  const match = REFUND_RULES[tier].find((r) => hoursBeforeEvent >= r.minHours);
  const percent = match ? match.percent : 0;
  const rule = match
    ? `${tier} tickets cancelled at least ${match.minHours} hours before the event get a ${percent}% refund.`
    : tier === 'VIP'
      ? 'VIP tickets cancelled within 6 hours of the event are non-refundable.'
      : 'Standard tickets cancelled within 72 hours of the event are non-refundable.';
  return {
    cancellable: true,
    refundable: percent > 0,
    refundPercent: percent,
    refundAmountPaise: Math.floor((totalAmountPaise * percent) / 100),
    hoursBeforeEvent: hours,
    rule,
  };
}
