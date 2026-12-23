export type UserRole = 'customer' | 'agent';
export type TicketStatus = 'Open' | 'Replied' | 'Resolved';
export type TicketPriority = 'Urgent' | 'High' | 'Medium' | 'Low';
export type PriorityCode = 'P0' | 'P1' | 'P2' | 'P3';
export type PrioritySource = 'ai' | 'rule' | 'manual';

export const TICKET_CATEGORIES = [
  'Account Security',
  'Product Safety',
  'Payment',
  'Refund',
  'Delivery',
  'Product Support',
  'Warranty',
  'Positive Feedback',
  'General Enquiry',
] as const;

export type TicketCategory = (typeof TICKET_CATEGORIES)[number];

export interface UserProfile {
  id: string;
  fullName: string;
  email: string;
  role: UserRole;
  createdAt: string;
}

export interface TicketReply {
  id: string;
  author: 'customer' | 'agent';
  authorName: string;
  body: string;
  createdAt: string;
}

export interface TicketEvent {
  id: string;
  eventType: 'created' | 'priority_changed' | 'status_changed';
  actorName: string;
  summary: string;
  createdAt: string;
}

export interface TicketSummary {
  id: string;
  name: string;
  email: string;
  subject: string;
  orderNumber: string;
  message: string;
  status: TicketStatus;
  priority: TicketPriority;
  priorityCode: PriorityCode;
  category: TicketCategory;
  prioritySource: PrioritySource;
  priorityReason: string;
  createdAt: string;
  updatedAt: string;
  firstResponseAt: string | null;
  replyCount: number;
  lastAuthorRole: 'customer' | 'agent' | null;
  unansweredSince: string | null;
  otherViewingCount: number;
}

export interface TicketDetail extends TicketSummary {
  replies: TicketReply[];
  events: TicketEvent[];
}

export interface AdminCounts {
  All: number;
  Open: number;
  Replied: number;
  Resolved: number;
  Urgent: number;
  High: number;
  Medium: number;
  Low: number;
}

export interface AdminQueueResponse {
  tickets: TicketSummary[];
  counts: AdminCounts;
  avgFirstResponseMs: number | null;
  classificationError?: string | null;
}

export interface ConfigStatus {
  configured: boolean;
  missing: string[];
  schemaReady?: boolean;
}

export interface PresenceViewer {
  name: string;
  openedAt: string;
  sameUser: boolean;
}
