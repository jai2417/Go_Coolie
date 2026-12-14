import React from 'react';
import type { BookingStatus } from '../types';

const STATUS_STYLE: Record<BookingStatus, { label: string; cls: string }> = {
  REQUESTED: {
    label: 'Requested',
    cls: 'bg-gold-light text-walnut border border-gold-medium',
  },
  ACCEPTED: {
    label: 'Accepted',
    cls: 'bg-sage-light text-[#2E5439] border border-sage',
  },
  ACTIVE: {
    label: 'Work Active',
    cls: 'bg-sage text-white border border-sage',
  },
  COMPLETED: {
    label: 'Completed',
    cls: 'bg-[#F0EDE8] text-mid border border-border',
  },
  CANCELLED_BY_CUSTOMER: {
    label: 'Cancelled by Customer',
    cls: 'bg-terra-light text-terra border border-terra',
  },
  CANCELLED_BY_WORKER: {
    label: 'Cancelled by Worker',
    cls: 'bg-terra-light text-terra border border-terra',
  },
};

export const BookingStatusBadge: React.FC<{ status: BookingStatus }> = ({ status }) => {
  const cfg = STATUS_STYLE[status] || STATUS_STYLE.REQUESTED;
  return (
    <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-bold ${cfg.cls}`}>
      {cfg.label}
    </span>
  );
};
