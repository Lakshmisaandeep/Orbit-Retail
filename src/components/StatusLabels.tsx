import type {PriorityCode, TicketCategory, TicketPriority, TicketStatus} from '../types.ts';
import type {SlaInfo} from '../utils/time.ts';

const LEVEL_TO_CODE: Record<TicketPriority, PriorityCode> = {
  Urgent: 'P0',
  High: 'P1',
  Medium: 'P2',
  Low: 'P3',
};

export function statusColorClass(status: TicketStatus): string {
  if (status === 'Resolved') return 'text-[var(--status-resolved)]';
  if (status === 'Replied') return 'text-[var(--status-replied)]';
  return 'text-[var(--status-open)]';
}

export function priorityColorClass(priority: TicketPriority): string {
  if (priority === 'Urgent') return 'text-[var(--priority-urgent)]';
  if (priority === 'High') return 'text-[var(--priority-high)]';
  if (priority === 'Medium') return 'text-[var(--priority-medium)]';
  return 'text-[var(--priority-low)]';
}

export function slaToneClass(tone: SlaInfo['tone']): string {
  if (tone === 'danger') return 'text-[var(--danger)]';
  if (tone === 'warn') return 'text-[var(--status-open)]';
  if (tone === 'ok') return 'text-[var(--status-resolved)]';
  return 'text-[var(--text-muted)]';
}

export function StatusText({status}: {status: TicketStatus}) {
  return (
    <span className={`whitespace-nowrap text-[13px] font-semibold ${statusColorClass(status)}`}>
      {status}
    </span>
  );
}

export function PriorityText({
  priority,
  code,
}: {
  priority: TicketPriority;
  code?: PriorityCode;
}) {
  const displayCode = code || LEVEL_TO_CODE[priority];
  return (
    <span
      className={`font-mono-num whitespace-nowrap text-[13px] font-semibold ${priorityColorClass(priority)}`}
    >
      {displayCode} · {priority}
    </span>
  );
}

export function CategoryText({category}: {category: TicketCategory}) {
  return (
    <span className="whitespace-nowrap text-[12.5px] font-medium text-[var(--text-secondary)]">
      {category}
    </span>
  );
}
