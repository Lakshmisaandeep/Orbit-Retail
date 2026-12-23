export type TicketPriority = 'Urgent' | 'High' | 'Medium' | 'Low';

export const PRIORITY_ORDER: Record<TicketPriority, number> = {
  Urgent: 0,
  High: 1,
  Medium: 2,
  Low: 3,
};
