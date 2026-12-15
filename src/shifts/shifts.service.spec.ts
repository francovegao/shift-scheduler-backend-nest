import { ShiftsService } from './shifts.service';

describe('ShiftsService.findPharmacistShifts', () => {
  const now = new Date('2026-11-13T12:00:00.000Z');
  const currentUser = { id: 'user-1', role: 'relief_pharmacist' };
  const pharmacist = {
    companyPermissions: [{ companyId: 'company-1', canViewPayRate: false }],
  };
  const shift = { id: 'shift-1', companyId: 'company-1', payRate: '80' };
  let prisma: any;
  let service: ShiftsService;

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(now);
    prisma = {
      pharmacistProfile: {
        findUnique: jest.fn().mockResolvedValue(pharmacist),
      },
      shift: {
        findMany: jest.fn().mockResolvedValue([shift]),
        count: jest.fn().mockResolvedValue(1),
      },
    };
    service = new ShiftsService(prisma, {} as any, {} as any);
  });

  afterEach(() => jest.useRealTimers());

  it.each([
    ['upcoming', { startTime: { gte: now } }],
    ['past', { endTime: { lt: now } }],
  ] as const)(
    'applies %s boundary to list and count with existing filters',
    async (filter, boundary) => {
      const result = await service.findPharmacistShifts(
        currentUser,
        { page: 2, limit: 5 },
        'clinic',
        'shift-1',
        'taken',
        new Date('2026-11-01T00:00:00.000Z'),
        new Date('2026-11-30T00:00:00.000Z'),
        filter,
      );

      const listArgs = prisma.shift.findMany.mock.calls[0][0];
      const countArgs = prisma.shift.count.mock.calls[0][0];
      expect(countArgs.where).toBe(listArgs.where);
      expect(listArgs).toMatchObject({ skip: 5, take: 5 });
      expect(listArgs.where.AND).toEqual(
        expect.arrayContaining([
          { pharmacist: { userId: 'user-1' } },
          { id: 'shift-1' },
          { status: { equals: 'taken' } },
          {
            startTime: {
              gte: new Date('2026-11-01T00:00:00.000Z'),
              lte: new Date('2026-11-30T00:00:00.000Z'),
            },
          },
          boundary,
        ]),
      );
      expect(
        listArgs.where.AND.some((condition: any) =>
          condition.OR?.some(
            (clause: any) => clause.title?.contains === 'clinic',
          ),
        ),
      ).toBe(true);
      expect(result.data[0].payRate).toBe('No Data');
      expect(result.meta).toMatchObject({
        totalItems: 1,
        currentPage: 2,
        totalPages: 1,
      });
    },
  );

  it('leaves the full list unfiltered when timeFilter is omitted', async () => {
    const result = await service.findPharmacistShifts(currentUser, {
      page: 1,
      limit: 10,
    });
    const where = prisma.shift.findMany.mock.calls[0][0].where;
    expect(where.AND).not.toContainEqual({ startTime: { gte: now } });
    expect(where.AND).not.toContainEqual({ endTime: { lt: now } });
    expect(where.AND).toContainEqual({ pharmacist: { userId: 'user-1' } });
    expect(result.data[0].payRate).toBe('No Data');
  });
});

describe('ShiftsService.findShiftsByDate', () => {
  it('filters the admin date list to published open shifts when requested and counts the same result set', async () => {
    const prisma: any = {
      company: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            { id: 'company-1', timezone: 'America/Edmonton' },
          ]),
      },
      shift: {
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(12),
      },
    };
    const service = new ShiftsService(prisma, {} as any, {} as any);

    const result = await service.findShiftsByDate(
      { id: 'admin-1', role: 'admin' },
      { page: 1, limit: 10 },
      '2025-12-15',
      true,
    );

    const listArgs = prisma.shift.findMany.mock.calls[0][0];
    expect(listArgs.where.AND).toContainEqual({
      status: 'open',
      published: true,
    });
    expect(listArgs).toMatchObject({ take: 10, orderBy: { startTime: 'asc' } });
    expect(prisma.shift.count.mock.calls[0][0].where).toBe(listArgs.where);
    expect(result.meta.totalItems).toBe(12);
    expect(listArgs.where.AND).toContainEqual({
      OR: [
        {
          companyId: 'company-1',
          startTime: {
            gte: new Date('2025-12-15T07:00:00.000Z'),
            lt: new Date('2025-12-16T07:00:00.000Z'),
          },
        },
      ],
    });
  });

  it('preserves the unfiltered admin date list by default', async () => {
    const prisma: any = {
      company: { findMany: jest.fn().mockResolvedValue([]) },
      shift: {
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
      },
    };
    const service = new ShiftsService(prisma, {} as any, {} as any);
    await service.findShiftsByDate(
      { id: 'admin-1', role: 'admin' },
      { page: 1 },
      '2026-12-15',
    );
    expect(prisma.shift.findMany.mock.calls[0][0].where.AND).not.toContainEqual(
      { status: 'open', published: true },
    );
  });

  it('uses each company’s local day across a daylight-saving transition', async () => {
    const prisma: any = {
      company: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'edmonton', timezone: 'America/Edmonton' },
          { id: 'toronto', timezone: 'America/Toronto' },
        ]),
      },
      shift: {
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
      },
    };
    const service = new ShiftsService(prisma, {} as any, {} as any);

    await service.findShiftsByDate(
      { id: 'admin-1', role: 'admin' },
      { page: 1 },
      '2026-03-08',
      true,
    );

    expect(prisma.shift.findMany.mock.calls[0][0].where.AND).toContainEqual({
      OR: [
        {
          companyId: 'edmonton',
          startTime: {
            gte: new Date('2026-03-08T07:00:00.000Z'),
            lt: new Date('2026-03-09T06:00:00.000Z'),
          },
        },
        {
          companyId: 'toronto',
          startTime: {
            gte: new Date('2026-03-08T05:00:00.000Z'),
            lt: new Date('2026-03-09T04:00:00.000Z'),
          },
        },
      ],
    });
  });
});

describe('ShiftsService.findOpenShiftAvailability', () => {
  it('counts open shifts by company-local date', async () => {
    const prisma: any = {
      company: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'edmonton', timezone: 'America/Edmonton' },
          { id: 'toronto', timezone: 'America/Toronto' },
        ]),
      },
      shift: {
        findMany: jest.fn().mockResolvedValue([
          {
            startTime: new Date('2025-12-15T06:30:00.000Z'),
            company: { timezone: 'America/Edmonton' },
          },
          {
            startTime: new Date('2025-12-15T06:30:00.000Z'),
            company: { timezone: 'America/Toronto' },
          },
        ]),
      },
    };
    const service = new ShiftsService(prisma, {} as any, {} as any);

    const result = await service.findOpenShiftAvailability(
      { id: 'admin-1', role: 'admin' },
      '2025-12',
    );

    expect(result.data).toEqual([
      { date: '2025-12-14', count: 1 },
      { date: '2025-12-15', count: 1 },
    ]);
    expect(prisma.shift.findMany.mock.calls[0][0].where.AND).toContainEqual({
      status: 'open',
      published: true,
    });
  });

  it('limits pharmacist availability to permitted companies', async () => {
    const prisma: any = {
      pharmacistProfile: {
        findUnique: jest.fn().mockResolvedValue({
          canViewAllCompanies: false,
          companyPermissions: [{ companyId: 'company-1' }],
        }),
      },
      company: { findMany: jest.fn().mockResolvedValue([]) },
      shift: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const service = new ShiftsService(prisma, {} as any, {} as any);

    await service.findOpenShiftAvailability(
      { id: 'pharmacist-1', role: 'relief_pharmacist' },
      '2026-12',
    );

    expect(prisma.company.findMany).toHaveBeenCalledWith({
      where: { id: { in: ['company-1'] } },
      select: { id: true, timezone: true },
    });
  });
});

describe('ShiftsService.findAll with a local calendar date', () => {
  it('applies the same company-local day to paginated rows and count', async () => {
    const prisma: any = {
      company: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            { id: 'company-1', timezone: 'America/Edmonton' },
          ]),
      },
      shift: {
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
      },
    };
    const service = new ShiftsService(prisma, {} as any, {} as any);

    await service.findAll(
      { id: 'admin-1', role: 'admin' },
      { page: 1 },
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      'open',
      'true',
      undefined,
      undefined,
      undefined,
      '2025-12-15',
    );

    const listWhere = prisma.shift.findMany.mock.calls[0][0].where;
    expect(prisma.shift.count.mock.calls[0][0].where).toBe(listWhere);
    expect(listWhere.AND).toContainEqual({
      OR: [
        {
          companyId: 'company-1',
          startTime: {
            gte: new Date('2025-12-15T07:00:00.000Z'),
            lt: new Date('2025-12-16T07:00:00.000Z'),
          },
        },
      ],
    });
  });
});
