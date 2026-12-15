/* eslint-disable @typescript-eslint/no-floating-promises */
/* eslint-disable @typescript-eslint/restrict-template-expressions */
/* eslint-disable @typescript-eslint/no-unsafe-return */
/* eslint-disable @typescript-eslint/no-unsafe-assignment */
/* eslint-disable @typescript-eslint/no-unsafe-call */
/* eslint-disable @typescript-eslint/no-unsafe-member-access */
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { CreateShiftDto } from './dto/create-shift.dto';
import { UpdateShiftDto } from './dto/update-shift.dto';
import { PrismaService } from 'src/prisma/prisma.service';
import { PaginationDto } from 'src/common/pagination/dto/pagination-query.dto';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { AppEvents } from 'src/events/app-events';
import { fromZonedTime } from 'date-fns-tz';
import { EmailService } from 'src/email/email.service';
import { NotifyUsersDto } from 'src/email/dto/notify-users.dto';
import { RequestShiftCancelDto } from 'src/email/dto/request-cancellation.dto';
import { CreateBulkShiftsDto } from './dto/create-bulk-shifts.dto';
import { Prisma } from 'generated/prisma/client';
import {
  localCalendarPeriodFilter,
  nextCalendarDate,
  parseCalendarDate,
} from './local-calendar-date';
import { toCompanyWallClockISO } from './shift-wall-clock.interceptor';

@Injectable()
export class ShiftsService {
  constructor(
    private prisma: PrismaService,
    private eventEmitter: EventEmitter2,
    private emailService: EmailService,
  ) {}

  private async localPeriodFilter(
    startDate: string,
    endDate: string,
    allowedCompanyIds?: string[],
  ) {
    const companies = await this.prisma.company.findMany({
      where: allowedCompanyIds ? { id: { in: allowedCompanyIds } } : undefined,
      select: { id: true, timezone: true },
    });
    return localCalendarPeriodFilter(companies, startDate, endDate);
  }

  //CRUD operations
  async create(createShiftDto: CreateShiftDto) {
    //find company timezone
    const company = await this.prisma.company.findUnique({
      where: { id: createShiftDto.companyId },
      select: { timezone: true },
    });

    const timezone = company?.timezone ?? 'America/Edmonton';

    const startUtc = fromZonedTime(createShiftDto.startTime, timezone);
    const endUtc = fromZonedTime(createShiftDto.endTime, timezone);

    createShiftDto = {
      ...createShiftDto,
      startTime: startUtc.toISOString(),
      endTime: endUtc.toISOString(),
    };

    if (createShiftDto.status === 'taken' && createShiftDto?.pharmacistId) {
      const overlappingShift = await this.prisma.shift.findFirst({
        where: {
          pharmacistId: createShiftDto.pharmacistId,
          startTime: {
            lt: endUtc.toISOString(),
          },
          endTime: {
            gt: startUtc.toISOString(),
          },
        },
      });

      if (overlappingShift) {
        throw new ForbiddenException(
          'A shift for the assigned pharmacist already exists in that time slot.',
        );
      }
    }

    const createdShift = await this.prisma.shift.create({
      data: createShiftDto,
      include: {
        company: {
          select: {
            name: true,
            timezone: true,
            address: true,
            city: true,
            province: true,
          },
        },
        pharmacist: {
          select: {
            user: {
              select: {
                email: true,
                firstName: true,
              },
            },
          },
        },
      },
    });

    if (
      createdShift.status === 'taken' &&
      createdShift.pharmacist?.user?.email
    ) {
      //emit event for notifications
      this.eventEmitter.emit(AppEvents.SHIFT_TAKEN, {
        shift: createdShift,
      });

      //Send email to assigned pharmacist
      this.emailService.emailPharmacistShiftAssigned(
        createdShift.pharmacist.user.email,
        createdShift,
      );
    }

    return createdShift;
  }

  async createBulk(createBulkShiftDto: CreateBulkShiftsDto) {
    if (!createBulkShiftDto.dates.length) {
      throw new BadRequestException('At least one date is required');
    }

    if (createBulkShiftDto.startMinutes === createBulkShiftDto.endMinutes) {
      throw new BadRequestException('Start and end time cannot be equal');
    }

    const company = await this.prisma.company.findUnique({
      where: { id: createBulkShiftDto.companyId },
      select: { timezone: true },
    });

    const timezone = company?.timezone ?? 'America/Edmonton';

    const shiftsData: Prisma.ShiftCreateManyInput[] = [];

    for (const dateStr of createBulkShiftDto.dates) {
      const [year, month, day] = dateStr.split('-').map(Number);

      const startHours = Math.floor(createBulkShiftDto.startMinutes / 60);
      const startMins = createBulkShiftDto.startMinutes % 60;

      const endHours = Math.floor(createBulkShiftDto.endMinutes / 60);
      const endMins = createBulkShiftDto.endMinutes % 60;

      const startLocal = new Date(
        year,
        month - 1,
        day,
        startHours,
        startMins,
        0,
        0,
      );
      const endLocal = new Date(year, month - 1, day, endHours, endMins, 0, 0);

      // overnight shift
      if (createBulkShiftDto.endMinutes < createBulkShiftDto.startMinutes) {
        endLocal.setDate(endLocal.getDate() + 1);
      }

      const startUtc = fromZonedTime(startLocal, timezone);
      const endUtc = fromZonedTime(endLocal, timezone);

      //If shifts are assigned, find if there is no overlapping shift
      if (
        createBulkShiftDto.status === 'taken' &&
        createBulkShiftDto?.pharmacistId
      ) {
        const overlappingShift = await this.prisma.shift.findFirst({
          where: {
            pharmacistId: createBulkShiftDto.pharmacistId,
            startTime: {
              lt: endUtc,
            },
            endTime: {
              gt: startUtc,
            },
          },
        });

        if (overlappingShift) {
          throw new ForbiddenException(
            `A shift for the assigned pharmacist already exists on ${dateStr}.`,
          );
        }
      }

      shiftsData.push({
        companyId: createBulkShiftDto.companyId,
        locationId: createBulkShiftDto.locationId,
        title: createBulkShiftDto.title,
        description: createBulkShiftDto.description,
        payRate: createBulkShiftDto.payRate,
        status: createBulkShiftDto.status,
        startTime: startUtc,
        endTime: endUtc,
        pharmacistId: createBulkShiftDto.pharmacistId,
        published: createBulkShiftDto.published ?? false,
      });
    }

    const createdShifts = await this.prisma.shift.createManyAndReturn({
      data: shiftsData,
      include: {
        company: {
          select: {
            name: true,
            timezone: true,
            address: true,
            city: true,
            province: true,
          },
        },
        pharmacist: {
          select: {
            user: {
              select: {
                email: true,
                firstName: true,
              },
            },
          },
        },
      },
    });

    const sampleShift = createdShifts[0];

    //Notify if shift was assigned to a pharmacist
    if (sampleShift.status === 'taken' && sampleShift.pharmacistId) {
      //emit event for notifications
      this.eventEmitter.emit(AppEvents.MULTIPLE_SHIFTS_TAKEN, {
        shift: sampleShift,
        shiftsDates: createBulkShiftDto.dates,
      });

      const pharmacistProfile = await this.prisma.pharmacistProfile.findUnique({
        where: { id: sampleShift.pharmacistId },
        select: {
          user: {
            select: { email: true },
          },
        },
      });

      if (pharmacistProfile?.user?.email) {
        // Send a SINGLE email containing shifts info
        this.emailService.emailPharmacistMultipleShiftsAssigned(
          pharmacistProfile.user.email,
          createdShifts,
        );
      }
    }

    return { created: shiftsData.length };
  }

  async findAll(
    currentUser: any,
    paginationDto: PaginationDto,
    search?: string,
    locationId?: string,
    companyId?: string,
    pharmacistId?: string,
    shiftId?: string,
    fromDate?: Date,
    toDate?: Date,
    minRate?: string,
    maxRate?: string,
    selectedStatus?: string,
    published?: string,
    sortBy?: string,
    sortOrder?: 'asc' | 'desc',
    timeFilter?: 'upcoming' | 'past',
    localDate?: string,
  ) {
    const { page = 1, limit = 10 } = paginationDto;
    const skip = (page - 1) * limit;

    // Build dynamic filters
    const where: any = { AND: [] };

    let pharmacist: any = null;

    // Role-based scoping
    if (currentUser.role === 'pharmacy_manager') {
      // Get manager allowed companies
      const manager = await this.prisma.user.findUnique({
        where: { id: currentUser.id },
        include: { allowedCompanies: true },
      });

      if (
        companyId &&
        manager?.allowedCompanies.find((c) => c.id === companyId)
      ) {
        where.AND.push({ companyId });
      } else {
        where.AND.push({ companyId: currentUser.companyId });
      }
    }
    if (currentUser.role === 'location_manager') {
      where.AND.push({ locationId: currentUser.locationId });
    }

    if (currentUser.role === 'relief_pharmacist') {
      // Get pharmacist profile and allowed companies
      pharmacist = await this.prisma.pharmacistProfile.findUnique({
        where: { userId: currentUser.id },
        include: { companyPermissions: true },
      });

      if (!pharmacist) {
        throw new Error('Pharmacist profile not found');
      }

      if (pharmacist.canViewAllCompanies) {
        where.AND.push({ status: 'open', published: true });
      } else {
        const allowedCompanyIds = pharmacist.companyPermissions.map(
          (p) => p.companyId,
        );

        where.AND.push({
          status: 'open',
          published: true,
          companyId: { in: allowedCompanyIds },
        });
      }
    }

    // External filter
    if (companyId) {
      where.AND.push({ companyId });
    }
    if (locationId) {
      where.AND.push({ locationId });
    }
    if (pharmacistId) {
      where.AND.push({ pharmacistId });
    }
    if (shiftId) {
      where.AND.push({ id: shiftId });
    }

    const include: any = {
      company: true,
      location: true,
      pharmacist: {
        include: {
          user: true,
        },
      },
      workLogs: true,
    };

    //Sort filters
    let orderBy: any = [];

    if (sortBy) {
      const direction = sortOrder === 'desc' ? 'desc' : 'asc';

      switch (sortBy) {
        case 'name':
          orderBy = [
            { company: { name: direction } },
            { location: { name: direction } },
          ];
          break;
        case 'payRate':
          orderBy = [{ payRate: direction }];
          break;
        case 'startTime':
          orderBy = [{ startTime: direction }];
          break;
        default:
          orderBy = [{ createdAt: 'desc' }];
      }
    } else {
      orderBy = [{ createdAt: 'desc' }];
    }

    //Search filter
    if (search) {
      where.AND.push({
        OR: [
          { title: { contains: search, mode: 'insensitive' } },
          { description: { contains: search, mode: 'insensitive' } },
          { company: { name: { contains: search, mode: 'insensitive' } } },
          { company: { email: { contains: search, mode: 'insensitive' } } },
          { company: { phone: { contains: search, mode: 'insensitive' } } },
          { company: { address: { contains: search, mode: 'insensitive' } } },
          { company: { city: { contains: search, mode: 'insensitive' } } },
          { location: { name: { contains: search, mode: 'insensitive' } } },
          { location: { email: { contains: search, mode: 'insensitive' } } },
          { location: { phone: { contains: search, mode: 'insensitive' } } },
          { location: { address: { contains: search, mode: 'insensitive' } } },
          { location: { city: { contains: search, mode: 'insensitive' } } },
          {
            pharmacist: {
              user: { firstName: { contains: search, mode: 'insensitive' } },
            },
          },
          {
            pharmacist: {
              user: { lastName: { contains: search, mode: 'insensitive' } },
            },
          },
          {
            pharmacist: {
              user: { email: { contains: search, mode: 'insensitive' } },
            },
          },
          {
            pharmacist: {
              user: { phone: { contains: search, mode: 'insensitive' } },
            },
          },
        ],
      });
    }

    //Status Filter
    if (selectedStatus === 'openAndTaken') {
      where.AND.push({
        status: { in: ['open', 'taken'] },
      });
    } else if (selectedStatus) {
      where.AND.push({
        status: { equals: selectedStatus },
      });
    }

    //Published Filter
    const isPublished =
      published === 'true' ? true : published === 'false' ? false : undefined;

    // Published Filter
    if (isPublished !== undefined) {
      where.AND.push({
        published: { equals: isPublished },
      });
    }

    //Pay Rate Filter
    const min = minRate ? parseFloat(minRate) : undefined;
    const max = maxRate ? parseFloat(maxRate) : undefined;

    if (min !== undefined || max !== undefined) {
      where.AND.push({
        payRate: {
          ...(min !== undefined && { gte: min }),
          ...(max !== undefined && { lte: max }),
        },
      });
    }

    //Date Filter
    let parsedStart: Date | undefined;
    let parsedEnd: Date | undefined;

    if (fromDate) {
      parsedStart = new Date(fromDate);
      if (isNaN(parsedStart.getTime()))
        throw new Error(`Invalid fromDate: ${fromDate}`);
    }

    if (toDate) {
      parsedEnd = new Date(toDate);
      if (isNaN(parsedEnd.getTime()))
        throw new Error(`Invalid toDate: ${toDate}`);
    }

    if (parsedStart || parsedEnd) {
      where.AND.push({
        startTime: {
          ...(parsedStart && { gte: parsedStart }),
          ...(parsedEnd && { lte: parsedEnd }),
        },
      });
    }

    if (localDate) {
      const date = parseCalendarDate(localDate);
      where.AND.push(
        await this.localPeriodFilter(date, nextCalendarDate(date)),
      );
    }

    //Upcoming and Past filters
    const now = new Date();

    if (timeFilter === 'upcoming') {
      where.AND.push({
        startTime: { gte: now },
      });
    }

    if (timeFilter === 'past') {
      where.AND.push({
        endTime: { lt: now },
      });
    }

    const [shifts, total] = await Promise.all([
      this.prisma.shift.findMany({
        where,
        include,
        skip,
        take: limit,
        orderBy,
      }),
      this.prisma.shift.count({ where }),
    ]);

    let finalShifts: any[] = shifts;

    if (currentUser.role === 'relief_pharmacist' && pharmacist) {
      finalShifts = shifts.map((shift) => {
        let showPay = true;

        const specificPermission = pharmacist.companyPermissions.find(
          (p) => p.companyId === shift.companyId,
        );

        if (specificPermission) {
          showPay = specificPermission.canViewPayRate;
        }

        return {
          ...shift,
          payRate: showPay ? shift.payRate : 'No Data',
        };
      });
    }

    const response = {
      data: finalShifts,
      meta: {
        totalItems: total,
        currentPage: page,
        itemsPerPage: limit,
        totalPages: Math.ceil(total / limit),
      },
    };

    return response;
  }

  async findPharmacistShifts(
    currentUser: any,
    paginationDto: PaginationDto,
    search?: string,
    shiftId?: string,
    selectedStatus?: string,
    fromDate?: Date,
    toDate?: Date,
    timeFilter?: 'upcoming' | 'past',
  ) {
    const { page = 1, limit = 10 } = paginationDto;
    const skip = (page - 1) * limit;

    let pharmacist: any = null;

    pharmacist = await this.prisma.pharmacistProfile.findUnique({
      where: { userId: currentUser.id },
      include: { companyPermissions: true },
    });

    if (!pharmacist) {
      throw new Error('Pharmacist profile not found');
    }

    // Build dynamic filters
    const where: any = { AND: [] };

    if (currentUser.role === 'relief_pharmacist') {
      where.AND.push({
        pharmacist: {
          userId: currentUser.id,
        },
      });
    }

    //external filters
    if (shiftId) {
      where.AND.push({ id: shiftId });
    }

    const include: any = {
      company: true,
      location: true,
      pharmacist: {
        include: {
          user: true,
        },
      },
      workLogs: true,
    };

    //Search filter
    if (search) {
      where.AND.push({
        OR: [
          { title: { contains: search, mode: 'insensitive' } },
          { description: { contains: search, mode: 'insensitive' } },
          { company: { name: { contains: search, mode: 'insensitive' } } },
          { company: { email: { contains: search, mode: 'insensitive' } } },
          { company: { phone: { contains: search, mode: 'insensitive' } } },
          { company: { address: { contains: search, mode: 'insensitive' } } },
          { company: { city: { contains: search, mode: 'insensitive' } } },
          { location: { name: { contains: search, mode: 'insensitive' } } },
          { location: { email: { contains: search, mode: 'insensitive' } } },
          { location: { phone: { contains: search, mode: 'insensitive' } } },
          { location: { address: { contains: search, mode: 'insensitive' } } },
          { location: { city: { contains: search, mode: 'insensitive' } } },
        ],
      });
    }

    //Status Filter
    where.AND.push({
      status: selectedStatus ? { equals: selectedStatus } : undefined,
    });

    //Date Filter
    let parsedStart: Date | undefined;
    let parsedEnd: Date | undefined;

    if (fromDate) {
      parsedStart = new Date(fromDate);
      if (isNaN(parsedStart.getTime()))
        throw new Error(`Invalid fromDate: ${fromDate}`);
    }

    if (toDate) {
      parsedEnd = new Date(toDate);
      if (isNaN(parsedEnd.getTime()))
        throw new Error(`Invalid toDate: ${toDate}`);
    }

    if (parsedStart || parsedEnd) {
      where.AND.push({
        startTime: {
          ...(parsedStart && { gte: parsedStart }),
          ...(parsedEnd && { lte: parsedEnd }),
        },
      });
    }

    const now = new Date();
    if (timeFilter === 'upcoming') {
      where.AND.push({ startTime: { gte: now } });
    } else if (timeFilter === 'past') {
      where.AND.push({ endTime: { lt: now } });
    }

    const [shifts, total] = await Promise.all([
      this.prisma.shift.findMany({
        where,
        include,
        skip,
        take: limit,
      }),
      this.prisma.shift.count({ where }),
    ]);

    const shiftsWithPermissions = shifts.map((shift) => {
      let showPay = true;

      if (currentUser.role === 'relief_pharmacist' && pharmacist) {
        const specificPermission = pharmacist.companyPermissions.find(
          (p) => p.companyId === shift.companyId,
        );

        if (specificPermission) {
          showPay = specificPermission.canViewPayRate;
        }
      }

      return {
        ...shift,
        payRate: showPay ? shift.payRate : 'No Data',
      };
    });

    const response = {
      data: shiftsWithPermissions,
      meta: {
        totalItems: total,
        currentPage: page,
        itemsPerPage: limit,
        totalPages: Math.ceil(total / limit),
      },
    };

    return response;
  }

  async findAllUserShifts(
    currentUser: any,
    paginationDto: PaginationDto,
    companyId?: string,
    timeFilter?: 'upcoming' | 'past',
  ) {
    const { page = 1, limit = 1000 } = paginationDto;
    const skip = (page - 1) * limit;

    // Build dynamic filters
    const where: any = { AND: [] };

    //Role based filters
    let openWhere: any = {};

    if (currentUser.role === 'admin') {
      openWhere = { status: 'open' };
    }

    if (currentUser.role === 'pharmacy_manager') {
      // Get manager allowed companies
      const manager = await this.prisma.user.findUnique({
        where: { id: currentUser.id },
        include: { allowedCompanies: true },
      });

      if (
        companyId &&
        manager?.allowedCompanies.find((c) => c.id === companyId)
      ) {
        where.AND.push({ companyId });
      } else {
        where.AND.push({ companyId: currentUser.companyId });
      }

      openWhere = { ...where, status: 'open' };
    }

    if (currentUser.role === 'location_manager') {
      where.AND.push({ locationId: currentUser.locationId });

      openWhere = { ...where, status: 'open' };
    }

    let pharmacist: any = null;

    if (currentUser.role === 'relief_pharmacist') {
      pharmacist = await this.prisma.pharmacistProfile.findUnique({
        where: { userId: currentUser.id },
        include: { companyPermissions: true },
      });

      if (!pharmacist) {
        throw new Error('Pharmacist profile not found');
      }

      where.AND.push({
        pharmacist: {
          userId: currentUser.id,
        },
      });

      openWhere = {
        status: 'open',
        published: true,
      };
    }

    //Upcoming and Past filters
    const now = new Date();

    if (timeFilter === 'upcoming') {
      where.AND.push({
        startTime: { gte: now },
      });
    }

    if (timeFilter === 'past') {
      where.AND.push({
        endTime: { lt: now },
      });
    }

    const include: any = {
      company: true,
      location: true,
      pharmacist: {
        include: {
          user: true,
        },
      },
      workLogs: true,
    };

    const [shifts, total, open, taken, completed, cancelled] =
      await this.prisma.$transaction([
        this.prisma.shift.findMany({
          where,
          include,
          skip,
          take: limit,
        }),
        this.prisma.shift.count({ where }),
        this.prisma.shift.count({ where: openWhere }),
        this.prisma.shift.count({ where: { ...where, status: 'taken' } }),
        this.prisma.shift.count({ where: { ...where, status: 'completed' } }),
        this.prisma.shift.count({ where: { ...where, status: 'cancelled' } }),
      ]);

    const shiftsWithPermissions = shifts.map((shift) => {
      let showPay = true;

      if (currentUser.role === 'relief_pharmacist' && pharmacist) {
        const specificPermission = pharmacist.companyPermissions.find(
          (p) => p.companyId === shift.companyId,
        );

        if (specificPermission) {
          showPay = specificPermission.canViewPayRate;
        }
      }

      return {
        ...shift,
        payRate: showPay ? shift.payRate : 'No Data',
      };
    });

    const response = {
      data: shiftsWithPermissions,
      meta: {
        totalItems: total,
        totalOpen: open,
        totalTaken: taken,
        totalCompleted: completed,
        totalCancelled: cancelled,
        currentPage: page,
        itemsPerPage: limit,
        totalPages: Math.ceil(total / limit),
      },
    };

    return response;
  }

  async findShiftsByDate(
    currentUser: any,
    paginationDto: PaginationDto,
    date?: string,
    openOnly = false,
  ) {
    const { page = 1, limit = 10 } = paginationDto;
    const skip = (page - 1) * limit;

    // Build dynamic filters
    const where: any = { AND: [] };
    if (openOnly) where.AND.push({ status: 'open', published: true });

    let pharmacist: any = null;

    // Role-based scoping
    if (currentUser.role === 'relief_pharmacist') {
      pharmacist = await this.prisma.pharmacistProfile.findUnique({
        where: { userId: currentUser.id },
        include: { companyPermissions: true },
      });

      if (!pharmacist) {
        throw new Error('Pharmacist profile not found');
      }

      if (pharmacist.canViewAllCompanies) {
        where.AND.push({ status: 'open', published: true });
      } else {
        const allowedCompanyIds = pharmacist.companyPermissions.map(
          (p) => p.companyId,
        );

        where.AND.push({
          status: 'open',
          published: true,
          companyId: { in: allowedCompanyIds },
        });
      }
    }

    const include: any = {
      company: true,
      location: true,
      pharmacist: {
        include: {
          user: true,
        },
      },
      workLogs: true,
    };

    // A calendar day is the day at each shift's company, not the server's day.
    if (date) {
      const localDate = parseCalendarDate(date);
      const allowedCompanyIds =
        pharmacist && !pharmacist.canViewAllCompanies
          ? pharmacist.companyPermissions.map(
              (permission) => permission.companyId,
            )
          : undefined;
      where.AND.push(
        await this.localPeriodFilter(
          localDate,
          nextCalendarDate(localDate),
          allowedCompanyIds,
        ),
      );
    }

    const [shifts, total] = await Promise.all([
      this.prisma.shift.findMany({
        where,
        include,
        skip,
        take: limit,
        orderBy: { startTime: 'asc' },
      }),
      this.prisma.shift.count({ where }),
    ]);

    const shiftsWithPermissions = shifts.map((shift) => {
      let showPay = true;

      if (currentUser.role === 'relief_pharmacist' && pharmacist) {
        const specificPermission = pharmacist.companyPermissions.find(
          (p) => p.companyId === shift.companyId,
        );

        if (specificPermission) {
          showPay = specificPermission.canViewPayRate;
        }
      }

      return {
        ...shift,
        payRate: showPay ? shift.payRate : 'No Data',
      };
    });

    const response = {
      data: shiftsWithPermissions,
      meta: {
        totalItems: total,
        currentPage: page,
        itemsPerPage: limit,
        totalPages: Math.ceil(total / limit),
      },
    };

    return response;
  }

  async findOpenShiftAvailability(currentUser: any, month: string) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
      throw new BadRequestException('Month must use YYYY-MM format');
    }

    const startDate = parseCalendarDate(`${month}-01`);
    const nextMonth = new Date(`${startDate}T00:00:00.000Z`);
    nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
    const endDate = nextMonth.toISOString().slice(0, 10);
    const where: any = { AND: [{ status: 'open', published: true }] };
    let allowedCompanyIds: string[] | undefined;

    if (currentUser.role === 'relief_pharmacist') {
      const pharmacist = await this.prisma.pharmacistProfile.findUnique({
        where: { userId: currentUser.id },
        include: { companyPermissions: true },
      });
      if (!pharmacist)
        throw new NotFoundException('Pharmacist profile not found');
      if (!pharmacist.canViewAllCompanies) {
        allowedCompanyIds = pharmacist.companyPermissions.map(
          (permission) => permission.companyId,
        );
      }
    } else if (currentUser.role === 'pharmacy_manager') {
      allowedCompanyIds = [currentUser.companyId];
    } else if (currentUser.role === 'location_manager') {
      where.AND.push({ locationId: currentUser.locationId });
    } else if (currentUser.role !== 'admin') {
      throw new ForbiddenException('Open shift availability is not available');
    }

    where.AND.push(
      await this.localPeriodFilter(startDate, endDate, allowedCompanyIds),
    );
    const shifts = await this.prisma.shift.findMany({
      where,
      select: { startTime: true, company: { select: { timezone: true } } },
    });
    const counts = new Map<string, number>();
    for (const shift of shifts) {
      const date = toCompanyWallClockISO(
        shift.startTime,
        shift.company.timezone,
      ).slice(0, 10);
      counts.set(date, (counts.get(date) ?? 0) + 1);
    }

    return {
      data: [...counts.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([date, count]) => ({ date, count })),
    };
  }

  async findLatestShifts(
    currentUser: any,
    paginationDto: PaginationDto,
    companyId?: string,
  ) {
    const { page = 1, limit = 10 } = paginationDto;
    const skip = (page - 1) * limit;

    // Build dynamic filters
    const where: any = { AND: [] };

    //Role based filtering
    if (currentUser.role === 'pharmacy_manager') {
      // Get manager allowed companies
      const manager = await this.prisma.user.findUnique({
        where: { id: currentUser.id },
        include: { allowedCompanies: true },
      });

      if (
        companyId &&
        manager?.allowedCompanies.find((c) => c.id === companyId)
      ) {
        where.AND.push({ companyId });
      } else {
        where.AND.push({ companyId: currentUser.companyId });
      }
    }

    if (currentUser.role === 'location_manager') {
      where.AND.push({ locationId: currentUser.locationId });
    }

    if (currentUser.role === 'relief_pharmacist') {
      where.AND.push({
        pharmacist: {
          userId: currentUser.id,
        },
      });
    }

    const include: any = {
      company: true,
      location: true,
      pharmacist: {
        include: {
          user: true,
        },
      },
      workLogs: true,
    };

    const [shifts, total] = await Promise.all([
      this.prisma.shift.findMany({
        where,
        include,
        skip,
        take: limit,
        orderBy: {
          createdAt: 'desc',
        },
      }),
      this.prisma.shift.count({ where }),
    ]);

    const response = {
      data: shifts,
      meta: {
        totalItems: total,
        currentPage: page,
        itemsPerPage: limit,
        totalPages: Math.ceil(total / limit),
      },
    };

    return response;
  }

  async findMonthShifts(
    currentUser: any,
    paginationDto: PaginationDto,
    month?: string,
  ) {
    const { page = 1, limit = 10 } = paginationDto;
    const skip = (page - 1) * limit;

    // Build dynamic filters
    const where: any = { AND: [] };

    //Month filter
    if (month) {
      const [year, monthNum] = month.split('-').map(Number);
      const startDate = new Date(year, monthNum - 1, 1, 0, 0, 0, 0);
      const endDate = new Date(year, monthNum, 0, 23, 59, 59, 999);

      where.AND.push({
        startTime: {
          gte: startDate,
          lte: endDate,
        },
      });
    }

    const [shifts, total, statusCounts] = await Promise.all([
      this.prisma.shift.findMany({
        where,
        skip,
        take: limit,
        orderBy: { startTime: 'asc' },
        include: { company: { select: { timezone: true } } },
      }),
      this.prisma.shift.count({ where }),
      this.prisma.shift.groupBy({
        by: ['status'],
        where,
        _count: { _all: true },
      }),
    ]);

    const counts = {
      total: 0,
      open: 0,
      taken: 0,
      cancelled: 0,
      completed: 0,
    };

    statusCounts.forEach((item) => {
      counts[item.status] = item._count._all;
      counts.total += item._count._all;
    });

    const response = {
      data: shifts,
      meta: {
        totalItems: total,
        currentPage: page,
        itemsPerPage: limit,
        totalPages: Math.ceil(total / limit),
        counts: counts,
      },
    };

    return response;
  }

  async findWeekShifts(
    currentUser: any,
    paginationDto: PaginationDto,
    week: 'current' | 'last' | 'beforeLast' | 'next' | 'afterNext' = 'current',
  ) {
    const { page = 1, limit = 10 } = paginationDto;
    const skip = (page - 1) * limit;

    const { start, end } = getWeekRange(week);

    // Build dynamic filters
    const where: any = { AND: [] };

    where.AND.push({
      startTime: {
        gte: start,
        lte: end,
      },
    });

    // Group by day + status
    const raw = await this.prisma.shift.groupBy({
      by: ['status', 'startTime'],
      where,
      _count: { _all: true },
    });

    // Initialize all days
    const days: string[] = [];

    for (let i = 0; i < 7; i++) {
      const d = new Date(start);
      d.setUTCDate(start.getUTCDate() + i);

      days.push(d.toISOString().slice(0, 10));
    }

    // Normalize per-day results
    const result: Record<string, any> = {};

    days.forEach((key) => {
      result[key] = {
        date: key,
        open: 0,
        taken: 0,
        cancelled: 0,
        completed: 0,
      };
    });

    // Fill counts
    raw.forEach((item) => {
      const dateKey = item.startTime.toISOString().slice(0, 10);

      if (!result[dateKey]) return;

      result[dateKey][item.status] += item._count._all;
    });

    const response = {
      data: Object.values(result),
      meta: {
        range: {
          start,
          end,
          week,
        },
      },
    };

    return response;
  }

  findOne(id: string) {
    return this.prisma.shift.findUnique({
      where: { id },
      include: { company: { select: { timezone: true } } },
    });
  }

  async update(id: string, updateShiftDto: UpdateShiftDto, skipEmail = false) {
    //find shift before update
    const existingShift = await this.prisma.shift.findUnique({
      where: { id },
      include: {
        company: {
          select: {
            name: true,
            timezone: true,
          },
        },
        pharmacist: {
          include: {
            user: {
              select: {
                email: true,
              },
            },
          },
        },
      },
    });

    if (!existingShift) {
      throw new NotFoundException('Shift not found');
    }

    const isTakingShift = updateShiftDto.status === 'taken';

    if (isTakingShift && !updateShiftDto.published) {
      throw new ForbiddenException(
        'This shift is not published yet and cannot be taken',
      );
    }

    const company = await this.prisma.company.findUnique({
      where: { id: updateShiftDto.companyId },
      select: { timezone: true },
    });

    const timezone = company?.timezone ?? 'America/Edmonton';

    const isIsoUtcString = (val: any) =>
      typeof val === 'string' && (val.endsWith('Z') || val.includes('+00:00'));

    const startUtc = isIsoUtcString(updateShiftDto.startTime)
      ? new Date(updateShiftDto.startTime!)
      : fromZonedTime(
          updateShiftDto.startTime ?? existingShift.startTime,
          timezone,
        );

    const endUtc = isIsoUtcString(updateShiftDto.endTime)
      ? new Date(updateShiftDto.endTime!)
      : fromZonedTime(
          updateShiftDto.endTime ?? existingShift.endTime,
          timezone,
        );

    //If shift is assigned, check no shift exists in same timeslot
    const shiftTaken = isTakingShift || existingShift.status === 'taken';
    const assignedPharmacist =
      updateShiftDto?.pharmacistId || existingShift?.pharmacistId;
    if (shiftTaken && assignedPharmacist) {
      const overlappingShift = await this.prisma.shift.findFirst({
        where: {
          pharmacistId: assignedPharmacist,
          NOT: {
            id: id,
          },
          startTime: {
            lt: endUtc,
          },
          endTime: {
            gt: startUtc,
          },
        },
      });

      if (overlappingShift) {
        throw new ForbiddenException(
          'A shift for the assigned pharmacist already exists in that time slot.',
        );
      }
    }

    //update shift
    const updatedShift = await this.prisma.shift.update({
      where: { id },
      data: {
        ...updateShiftDto,
        startTime: startUtc,
        endTime: endUtc,
      },
      include: {
        company: {
          select: {
            name: true,
            timezone: true,
            address: true,
            city: true,
            province: true,
          },
        },
        pharmacist: {
          include: {
            user: {
              select: {
                email: true,
                firstName: true,
              },
            },
          },
        },
      },
    });

    //compare old vs new shift
    const oldStatus = existingShift.status;
    const newStatus = updatedShift.status;

    //if status was updated -> emit event
    if (oldStatus !== newStatus) {
      switch (newStatus) {
        case 'cancelled':
          this.eventEmitter.emit(AppEvents.SHIFT_CANCELLED, {
            shift: updatedShift,
          });
          break;
        case 'completed':
          this.eventEmitter.emit(AppEvents.SHIFT_COMPLETED, {
            shift: updatedShift,
          });
          break;
        case 'taken':
          this.eventEmitter.emit(AppEvents.SHIFT_TAKEN, {
            shift: updatedShift,
          });
          break;
      }
    }

    //If status stayed as taken
    if (oldStatus === newStatus && newStatus === 'taken') {
      //Notify pharmacist if pharmacistId was changed
      const oldPharmacistId = existingShift.pharmacistId;
      const newPharmacistId = updatedShift.pharmacistId;

      if (oldPharmacistId !== newPharmacistId) {
        this.eventEmitter.emit(AppEvents.SHIFT_CANCELLED, {
          shift: existingShift,
        });

        this.eventEmitter.emit(AppEvents.SHIFT_TAKEN, {
          shift: updatedShift,
        });
      }

      if (oldPharmacistId === newPharmacistId) {
        this.eventEmitter.emit(AppEvents.SHIFT_UPDATED, {
          shift: updatedShift,
        });
      }
    }

    if (!skipEmail) {
      //Notify pharmacist if shift times were updated
      const oldStartTime = existingShift.startTime;
      const newStartTime = updatedShift.startTime;
      const oldEndTime = existingShift.endTime;
      const newEndTime = updatedShift.endTime;

      if (
        oldStartTime.getTime() !== newStartTime.getTime() ||
        oldEndTime.getTime() !== newEndTime.getTime()
      ) {
        if (updatedShift?.pharmacist?.user.email)
          this.emailService.emailPharmacistShiftUpdated(
            updatedShift?.pharmacist?.user.email,
            updatedShift,
          );
      }

      //Notify pharmacist if pharmacistId was changed
      const oldPharmacistId = existingShift.pharmacistId;
      const newPharmacistId = updatedShift.pharmacistId;

      if (oldPharmacistId !== newPharmacistId) {
        //Pharmacist removed from shift. Send email shift was cancelled
        if (oldPharmacistId && existingShift?.pharmacist?.user?.email) {
          this.emailService.emailPharmacistShiftCancelled(
            existingShift.pharmacist.user.email,
            existingShift,
          );
        }

        if (newPharmacistId && updatedShift?.pharmacist?.user?.email) {
          //New pharmacist assigned to shift. Notify pharmacist
          this.emailService.emailPharmacistShiftAssigned(
            updatedShift.pharmacist.user.email,
            updatedShift,
          );
        }
      }
    }

    return updatedShift;
  }

  async remove(id: string) {
    const removedShift = await this.prisma.shift.delete({
      where: { id },
      include: {
        company: {
          select: {
            name: true,
            timezone: true,
          },
        },
        pharmacist: {
          include: {
            user: {
              select: {
                email: true,
              },
            },
          },
        },
      },
    });

    if (removedShift.status === 'taken' && removedShift.pharmacistId) {
      if (removedShift?.pharmacist?.user.email)
        this.emailService.emailPharmacistShiftCancelled(
          removedShift?.pharmacist?.user.email,
          removedShift,
        );
    }

    return removedShift;
  }

  async takeShift(id: string, updateShiftDto: UpdateShiftDto) {
    const shift = await this.prisma.shift.findUnique({
      where: { id },
    });

    if (!shift) {
      throw new NotFoundException('Shift not found');
    }

    if (!shift.published) {
      throw new ForbiddenException('Shift is not published');
    }

    if (shift.status !== 'open') {
      throw new ForbiddenException('Shift is no longer available');
    }

    const updatedShift = await this.prisma.shift.update({
      where: { id },
      data: {
        status: 'taken',
        pharmacistId: updateShiftDto.pharmacistId,
      },
      include: {
        company: {
          select: {
            name: true,
            timezone: true,
            address: true,
            city: true,
            province: true,
          },
        },
        pharmacist: {
          include: {
            user: {
              select: {
                email: true,
                firstName: true,
              },
            },
          },
        },
      },
    });

    //emit event for notifications
    this.eventEmitter.emit(AppEvents.SHIFT_TAKEN, {
      shift: updatedShift,
    });

    //Send emails
    const pharmacist = await this.prisma.pharmacistProfile.findUnique({
      where: { id: updateShiftDto.pharmacistId },
      include: {
        user: true,
      },
    });

    const pharmacistName = `${pharmacist?.user.firstName} ${pharmacist?.user.lastName}`;

    if (updatedShift?.pharmacist?.user.email) {
      this.emailService.emailPharmacistShiftTaken(
        updatedShift?.pharmacist?.user.email,
        updatedShift,
      );
    }

    const users = await this.prisma.user.findMany({
      where: {
        OR: [
          { companyId: updatedShift.companyId },
          { role: 'admin' },
          {
            allowedCompanies: {
              some: { id: updatedShift.companyId },
            },
          },
        ],
      },
      select: { email: true },
    });

    const managersEmails = [...new Set(users.map((u) => u.email))];

    if (managersEmails.length > 0) {
      this.emailService.emailManagersShiftTaken(
        managersEmails,
        updatedShift,
        pharmacistName,
      );
    }

    return updatedShift;
  }

  async notifyPharmacists(id: string, notifyUsersDto: NotifyUsersDto) {
    const shift = await this.prisma.shift.findUnique({
      where: { id },
      include: {
        company: {
          select: {
            name: true,
            timezone: true,
          },
        },
      },
    });

    if (!shift) {
      throw new NotFoundException('Shift not found');
    }

    if (!shift.published) {
      throw new ForbiddenException('Shift is not published');
    }

    if (shift.status !== 'open') {
      throw new ForbiddenException('Shift is no longer available');
    }

    //Send emails
    const pharmacists = await this.prisma.pharmacistProfile.findMany({
      where: {
        id: {
          in: notifyUsersDto.userIds,
        },
      },
      include: {
        user: true,
      },
    });

    await Promise.all(
      pharmacists.map((pharmacist) =>
        this.emailService.emailPharmacistSpecificShiftOpen(
          pharmacist.user.email,
          shift,
        ),
      ),
    );

    return { success: true };
  }

  async requestCancellation(
    id: string,
    requestShiftCancelDto: RequestShiftCancelDto,
  ) {
    const shift = await this.prisma.shift.findUnique({
      where: {
        id,
        pharmacistId: requestShiftCancelDto.pharmacistProfileId,
      },
      include: {
        company: {
          select: {
            name: true,
            timezone: true,
            contactName: true,
            contactEmail: true,
          },
        },
        pharmacist: {
          select: {
            user: {
              select: {
                email: true,
                firstName: true,
                lastName: true,
              },
            },
          },
        },
      },
    });

    if (!shift) {
      throw new NotFoundException('Shift not found');
    }

    if (!shift.published) {
      throw new ForbiddenException('Shift is not published');
    }

    if (shift.status !== 'taken') {
      throw new ForbiddenException('Shift is no longer available');
    }

    const existingRequest =
      await this.prisma.shiftCancellationRequest.findFirst({
        where: {
          shiftId: id,
          pharmacistId: requestShiftCancelDto.pharmacistProfileId,
        },
      });

    if (existingRequest) {
      throw new ForbiddenException(
        'Cancellation already requested for this shift',
      );
    }

    //Create ShiftCancellationRequest record
    const cancellationReason = requestShiftCancelDto.cancelReason;

    const cancellationRequest =
      await this.prisma.shiftCancellationRequest.create({
        data: {
          shiftId: id,
          pharmacistId: requestShiftCancelDto.pharmacistProfileId,
          reason: cancellationReason,
        },
      });

    //emit event for notifications
    this.eventEmitter.emit(AppEvents.SHIFT_CANCELLATION_REQUESTED, {
      cancellationRequest: cancellationRequest,
    });

    //Send emails
    const contactPersonEmail = shift.company.contactEmail;

    const admins = await this.prisma.user.findMany({
      where: { role: 'admin' },
      select: { email: true },
    });

    const recipientList = admins.map((a) => a.email);
    if (contactPersonEmail) {
      recipientList.push(contactPersonEmail);
    }

    //eliminate duplicate emails
    const adminAndContactPersonEmails = [...new Set(recipientList)];

    if (contactPersonEmail && shift.pharmacist) {
      this.emailService.emailRequestShiftCancellation(
        adminAndContactPersonEmails,
        shift,
        cancellationReason,
      );
    }

    return { success: true };
  }

  async clockIn(id: string, currentUser: any, pharmacistId?: string) {
    const targetPharmacistId = await this.resolvePharmacistId(
      currentUser,
      pharmacistId,
    );

    const shift = await this.prisma.shift.findUnique({
      where: {
        id,
        pharmacistId: targetPharmacistId,
        status: 'taken',
      },
      select: { id: true },
    });

    if (!shift) {
      throw new NotFoundException('Shift not found or not assigned');
    }

    const existingOpenLog = await this.prisma.shiftWorkLog.findFirst({
      where: {
        shiftId: id,
        pharmacistId: targetPharmacistId,
        clockOut: null,
      },
    });

    if (existingOpenLog) {
      throw new ForbiddenException('Already clocked in');
    }

    await this.prisma.shiftWorkLog.create({
      data: {
        shiftId: id,
        pharmacistId: targetPharmacistId,
        clockIn: new Date(),
      },
    });

    return { success: true };
  }

  async clockOut(id: string, currentUser: any, pharmacistId?: string) {
    const targetPharmacistId = await this.resolvePharmacistId(
      currentUser,
      pharmacistId,
    );

    const shift = await this.prisma.shift.findUnique({
      where: {
        id,
        pharmacistId: targetPharmacistId,
      },
      select: { id: true },
    });

    if (!shift) {
      throw new NotFoundException(
        'Shift not found or not assigned to this pharmacist',
      );
    }

    const existingOpenLog = await this.prisma.shiftWorkLog.findFirst({
      where: {
        shiftId: id,
        pharmacistId: targetPharmacistId,
        clockOut: null,
      },
      orderBy: { clockIn: 'desc' },
    });

    if (!existingOpenLog || !existingOpenLog.clockIn) {
      throw new BadRequestException(
        'You do not have an active clock-in session for this shift',
      );
    }

    const clockOutTime = new Date();
    const diffInMilliseconds =
      clockOutTime.getTime() - existingOpenLog.clockIn.getTime();
    const durationHours =
      Math.round((diffInMilliseconds / (1000 * 60 * 60)) * 100) / 100;

    await this.prisma.$transaction(async (tx) => {
      await tx.shiftWorkLog.update({
        where: {
          id: existingOpenLog.id,
          clockOut: null,
        },
        data: {
          clockOut: clockOutTime,
          durationHours,
          isModified: false,
        },
      });

      await tx.shift.update({
        where: { id },
        data: { status: 'completed' },
      });
    });

    return { success: true };
  }

  private async resolvePharmacistId(
    currentUser: any,
    queryPharmacistId: string | undefined,
  ) {
    if (!currentUser || !currentUser.role) {
      throw new ForbiddenException('Invalid user context');
    }

    if (currentUser.role === 'relief_pharmacist') {
      // Get pharmacist profile
      const pharmacist = await this.prisma.pharmacistProfile.findUnique({
        where: { userId: currentUser.id },
      });

      if (!pharmacist) {
        throw new NotFoundException('Pharmacist profile not found');
      }

      return pharmacist.id;
    }

    if (currentUser.role === 'admin') {
      if (!queryPharmacistId) {
        throw new BadRequestException(
          'pharmacistId query parameter is required',
        );
      }

      return queryPharmacistId;
    }

    throw new ForbiddenException('Unauthorized to clock in');
  }

  //Auto complete shifts function for nightly job
  async autoCompleteShifts() {
    const cutoff = new Date();
    cutoff.setHours(8, 0, 0, 0); //+8 hours of new day to make up for time zone

    const cancelled = await this.prisma.shift.updateMany({
      where: {
        status: 'open',
        endTime: { lte: cutoff },
      },
      data: {
        status: 'cancelled',
      },
    });

    const completed = await this.prisma.shift.updateMany({
      where: {
        status: 'taken',
        endTime: { lte: cutoff },
      },
      data: {
        status: 'completed',
      },
    });

    return {
      message: `Auto-closed ${cancelled.count + completed.count} shifts`,
      cutoffTime: cutoff,
      cancelled: cancelled.count,
      completed: completed.count,
    };
  }
}

function getWeekRange(
  week: 'current' | 'last' | 'beforeLast' | 'next' | 'afterNext',
  timeZone = 'America/Vancouver',
) {
  const now = new Date();

  // Convert "now" to local date parts
  const local = new Date(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
    }).format(now),
  );

  // Get Monday of current week
  const day = now.getDay(); // 0 (Sun) - 6 (Sat)
  const diffToMonday = day === 0 ? -6 : 1 - day;

  const monday = new Date(local);
  monday.setDate(local.getDate() + diffToMonday);
  monday.setHours(0, 0, 0, 0);

  const start = new Date(monday);
  const end = new Date(monday);

  switch (week) {
    case 'last':
      start.setDate(start.getDate() - 7);
      end.setDate(end.getDate() - 1);
      break;

    case 'beforeLast':
      start.setDate(start.getDate() - 14);
      end.setDate(end.getDate() - 8);
      break;

    case 'next':
      start.setDate(start.getDate() + 7);
      end.setDate(end.getDate() + 13);
      break;

    case 'afterNext':
      start.setDate(start.getDate() + 14);
      end.setDate(end.getDate() + 20);
      break;

    case 'current':
    default:
      end.setDate(end.getDate() + 6);
      break;
  }

  end.setHours(23, 59, 59, 999);

  return { start, end };
}
