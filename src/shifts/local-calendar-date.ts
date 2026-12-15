import { BadRequestException } from '@nestjs/common';
import { fromZonedTime } from 'date-fns-tz';

export function parseCalendarDate(value: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new BadRequestException('Date must use YYYY-MM-DD format');
  }

  const date = new Date(`${value}T00:00:00.000Z`);
  if (
    Number.isNaN(date.getTime()) ||
    date.toISOString().slice(0, 10) !== value
  ) {
    throw new BadRequestException('Date is invalid');
  }

  return value;
}

export function nextCalendarDate(value: string): string {
  const date = new Date(`${parseCalendarDate(value)}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

export function localCalendarPeriodFilter(
  companies: { id: string; timezone: string }[],
  startDate: string,
  endDate: string,
) {
  if (companies.length === 0) return { id: { in: [] as string[] } };

  return {
    OR: companies.map((company) => ({
      companyId: company.id,
      startTime: {
        gte: fromZonedTime(`${startDate}T00:00:00`, company.timezone),
        lt: fromZonedTime(`${endDate}T00:00:00`, company.timezone),
      },
    })),
  };
}
