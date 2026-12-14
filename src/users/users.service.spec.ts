import { UsersService } from './users.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { FirebaseService } from 'src/firebase/firebase.service';
import { EmailService } from 'src/email/email.service';

describe('UsersService.findPharmacists', () => {
  const findMany = jest.fn().mockResolvedValue([]);
  const count = jest.fn().mockResolvedValue(0);
  const prisma = { user: { findMany, count } } as unknown as PrismaService;
  const service = new UsersService(
    prisma,
    {} as FirebaseService,
    {} as EmailService,
  );

  beforeEach(() => {
    findMany.mockClear();
    count.mockClear();
  });

  it.each([
    ['approved', { is: { approved: true } }],
    ['pending', { is: { approved: false } }],
    ['no-profile', { is: null }],
  ])('filters %s profiles before pagination', async (status, profileFilter) => {
    await service.findPharmacists(
      { page: 2, limit: 10 },
      undefined,
      undefined,
      undefined,
      status,
    );
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ pharmacistProfile: profileFilter }),
        skip: 10,
      }),
    );
    expect(count).toHaveBeenCalledWith({
      where: expect.objectContaining({ pharmacistProfile: profileFilter }),
    });
  });

  it.each(['true', 'false'])(
    'combines search, status and permissions set to %s',
    async (value) => {
      await service.findPharmacists(
        { page: 1, limit: 10 },
        'ada',
        undefined,
        undefined,
        'approved',
        value,
        value,
      );
      const expectedWhere = expect.objectContaining({
        role: 'relief_pharmacist',
        OR: expect.any(Array),
        pharmacistProfile: {
          is: {
            approved: true,
            canViewAllCompanies: value === 'true',
            canViewPayRates: value === 'true',
          },
        },
      });
      expect(findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: expectedWhere }),
      );
      expect(count).toHaveBeenCalledWith({ where: expectedWhere });
    },
  );

  it('returns no matches for missing profiles combined with permissions', async () => {
    await service.findPharmacists(
      { page: 1, limit: 10 },
      undefined,
      undefined,
      undefined,
      'no-profile',
      'false',
    );
    expect(count).toHaveBeenCalledWith({
      where: expect.objectContaining({
        id: { in: [] },
        pharmacistProfile: { is: null },
      }),
    });
  });

  it.each(['asc', 'desc'] as const)(
    'sorts by creation date %s',
    async (direction) => {
      await service.findPharmacists(
        { page: 1, limit: 10 },
        undefined,
        'createdAt',
        direction,
      );
      expect(findMany).toHaveBeenCalledWith(
        expect.objectContaining({ orderBy: [{ createdAt: direction }] }),
      );
    },
  );
});
