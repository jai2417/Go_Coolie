-- Migration 004: Worker-side amount adjustment fields & notification support

USE gocoolie;

ALTER TABLE bookings
  ADD COLUMN IF NOT EXISTS discount_amount DECIMAL(10, 2) NOT NULL DEFAULT 0.00 AFTER parts_amount,
  ADD COLUMN IF NOT EXISTS bill_notes VARCHAR(255) NULL AFTER discount_amount;
