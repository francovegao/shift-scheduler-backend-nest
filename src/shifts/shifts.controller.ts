import {
  Controller,
  UseInterceptors,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  Query,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { ShiftsService } from './shifts.service';
import { CreateShiftDto } from './dto/create-shift.dto';
import { UpdateShiftDto } from './dto/update-shift.dto';
import {
  ApiCreatedResponse,
  ApiOkResponse,
  ApiTags,
  ApiQuery,
  ApiBearerAuth,
} from '@nestjs/swagger';
import { ShiftEntity } from './entities/shift.entity';
import { PaginationDto } from 'src/common/pagination/dto/pagination-query.dto';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { CurrentUser } from 'src/auth/current-user.decorator';
import { NotifyUsersDto } from 'src/email/dto/notify-users.dto';
import { RequestShiftCancelDto } from 'src/email/dto/request-cancellation.dto';
import { CreateBulkShiftsDto } from './dto/create-bulk-shifts.dto';
import { Throttle } from '@nestjs/throttler';

import { ShiftWallClockInterceptor } from './shift-wall-clock.interceptor';

@UseInterceptors(ShiftWallClockInterceptor)
@Throttle({ default: { limit: 500, ttl: 60000 } })
@Controller('shifts')
@ApiTags('Shifts')
export class ShiftsController {
  constructor(private readonly shiftsService: ShiftsService) {}

  @Post()
  @UseGuards(FirebaseAuthGuard)
  @ApiBearerAuth()
  @ApiCreatedResponse({ type: ShiftEntity })
  create(@Body() createShiftDto: CreateShiftDto) {
    return this.shiftsService.create(createShiftDto);
  }

  @Post('bulk')
  @UseGuards(FirebaseAuthGuard)
  @ApiBearerAuth()
  createBulk(@Body() createBulkShiftDto: CreateBulkShiftsDto) {
    return this.shiftsService.createBulk(createBulkShiftDto);
  }

  @Get()
  @UseGuards(FirebaseAuthGuard)
  @ApiBearerAuth()
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiQuery({ name: 'locationId', required: false, type: String })
  @ApiQuery({ name: 'companyId', required: false, type: String })
  @ApiQuery({ name: 'pharmacistId', required: false, type: String })
  @ApiQuery({ name: 'shiftId', required: false, type: String })
  @ApiQuery({ name: 'from', required: false, type: String })
  @ApiQuery({ name: 'to', required: false, type: String })
  @ApiQuery({ name: 'minRate', required: false, type: String })
  @ApiQuery({ name: 'maxRate', required: false, type: String })
  @ApiQuery({ name: 'status', required: false, type: String })
  @ApiQuery({ name: 'published', required: false, type: String })
  @ApiQuery({ name: 'sortBy', required: false, type: String })
  @ApiQuery({ name: 'sortOrder', required: false, type: String })
  @ApiQuery({ name: 'timeFilter', required: false, enum: ['upcoming', 'past'] })
  @ApiQuery({
    name: 'localDate',
    required: false,
    type: String,
    description: 'Shift company-local date (YYYY-MM-DD)',
  })
  @ApiOkResponse({ type: ShiftEntity, isArray: true })
  findAll(
    @CurrentUser() currentUser,
    @Query() paginationDto: PaginationDto,
    @Query('search') search?: string,
    @Query('locationId') locationId?: string,
    @Query('companyId') companyId?: string,
    @Query('pharmacistId') pharmacistId?: string,
    @Query('shiftId') shiftId?: string,
    @Query('from') fromDate?: Date,
    @Query('to') toDate?: Date,
    @Query('minRate') minRate?: string,
    @Query('maxRate') maxRate?: string,
    @Query('status') selectedStatus?: string,
    @Query('published') published?: string,
    @Query('sortBy') sortBy?: string,
    @Query('sortOrder') sortOrder?: 'asc' | 'desc',
    @Query('timeFilter') timeFilter?: 'upcoming' | 'past',
    @Query('localDate') localDate?: string,
  ) {
    return this.shiftsService.findAll(
      currentUser,
      paginationDto,
      search,
      locationId,
      companyId,
      pharmacistId,
      shiftId,
      fromDate,
      toDate,
      minRate,
      maxRate,
      selectedStatus,
      published,
      sortBy,
      sortOrder,
      timeFilter,
      localDate,
    );
  }

  @Get('/myshifts')
  @UseGuards(FirebaseAuthGuard)
  @ApiBearerAuth()
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiQuery({ name: 'shiftId', required: false, type: String })
  @ApiQuery({ name: 'status', required: false, type: String })
  @ApiQuery({ name: 'from', required: false, type: String })
  @ApiQuery({ name: 'to', required: false, type: String })
  @ApiQuery({ name: 'timeFilter', required: false, enum: ['upcoming', 'past'] })
  @ApiOkResponse({ type: ShiftEntity })
  findPharmacistShifts(
    @CurrentUser() currentUser,
    @Query() paginationDto: PaginationDto,
    @Query('search') search?: string,
    @Query('shiftId') shiftId?: string,
    @Query('status') selectedStatus?: string,
    @Query('from') fromDate?: Date,
    @Query('to') toDate?: Date,
    @Query('timeFilter') timeFilter?: 'upcoming' | 'past',
  ) {
    return this.shiftsService.findPharmacistShifts(
      currentUser,
      paginationDto,
      search,
      shiftId,
      selectedStatus,
      fromDate,
      toDate,
      timeFilter,
    );
  }

  @Get('/allmyshifts')
  @UseGuards(FirebaseAuthGuard)
  @ApiBearerAuth()
  @ApiQuery({ name: 'companyId', required: false, type: String })
  @ApiQuery({ name: 'timeFilter', required: false, type: String })
  @ApiOkResponse({ type: ShiftEntity })
  findAllUserShifts(
    @CurrentUser() currentUser,
    @Query() paginationDto: PaginationDto,
    @Query('companyId') companyId?: string,
    @Query('timeFilter') timeFilter?: 'upcoming' | 'past',
  ) {
    return this.shiftsService.findAllUserShifts(
      currentUser,
      paginationDto,
      companyId,
      timeFilter,
    );
  }

  @Get('/availability')
  @UseGuards(FirebaseAuthGuard)
  @ApiBearerAuth()
  @ApiQuery({ name: 'month', required: true, type: String })
  @ApiOkResponse({
    description: 'Published open shift counts by company-local date',
  })
  findOpenShiftAvailability(
    @CurrentUser() currentUser,
    @Query('month') month: string,
  ) {
    return this.shiftsService.findOpenShiftAvailability(currentUser, month);
  }

  @Get('/date')
  @UseGuards(FirebaseAuthGuard)
  @ApiBearerAuth()
  @ApiQuery({
    name: 'date',
    required: false,
    type: String,
    description: 'Shift company-local date (YYYY-MM-DD)',
  })
  @ApiQuery({ name: 'openOnly', required: false, type: Boolean })
  @ApiOkResponse({ type: ShiftEntity, isArray: true })
  findShiftsByDate(
    @CurrentUser() currentUser,
    @Query() paginationDto: PaginationDto,
    @Query('date') date?: string,
    @Query('openOnly') openOnly?: string,
  ) {
    return this.shiftsService.findShiftsByDate(
      currentUser,
      paginationDto,
      date,
      openOnly === 'true',
    );
  }

  @Get('/latest')
  @UseGuards(FirebaseAuthGuard)
  @ApiBearerAuth()
  @ApiQuery({ name: 'companyId', required: false, type: String })
  @ApiOkResponse({ type: ShiftEntity, isArray: true })
  findLatestShifts(
    @CurrentUser() currentUser,
    @Query() paginationDto: PaginationDto,
    @Query('companyId') companyId?: string,
  ) {
    return this.shiftsService.findLatestShifts(
      currentUser,
      paginationDto,
      companyId,
    );
  }

  @Get('/month')
  @UseGuards(FirebaseAuthGuard)
  @ApiBearerAuth()
  @ApiQuery({ name: 'month', required: false, type: String })
  @ApiOkResponse({ type: ShiftEntity, isArray: true })
  findMonthShifts(
    @CurrentUser() currentUser,
    @Query() paginationDto: PaginationDto,
    @Query('month') month?: string,
  ) {
    return this.shiftsService.findMonthShifts(
      currentUser,
      paginationDto,
      month,
    );
  }

  @Get('/week')
  @UseGuards(FirebaseAuthGuard)
  @ApiBearerAuth()
  @ApiQuery({ name: 'week', required: false, type: String })
  @ApiOkResponse({ type: ShiftEntity, isArray: true })
  findWeekShifts(
    @CurrentUser() currentUser,
    @Query() paginationDto: PaginationDto,
    @Query('week')
    week: 'current' | 'last' | 'beforeLast' | 'next' | 'afterNext',
  ) {
    return this.shiftsService.findWeekShifts(currentUser, paginationDto, week);
  }

  @Get(':id')
  @UseGuards(FirebaseAuthGuard)
  @ApiBearerAuth()
  @ApiOkResponse({ type: ShiftEntity })
  findOne(@Param('id') id: string) {
    return this.shiftsService.findOne(id);
  }

  @Patch(':id')
  @UseGuards(FirebaseAuthGuard)
  @ApiBearerAuth()
  @ApiCreatedResponse({ type: ShiftEntity })
  update(@Param('id') id: string, @Body() updateShiftDto: UpdateShiftDto) {
    return this.shiftsService.update(id, updateShiftDto);
  }

  @Patch(':id/take')
  @UseGuards(FirebaseAuthGuard)
  @ApiBearerAuth()
  @ApiCreatedResponse({ type: ShiftEntity })
  takeShift(@Param('id') id: string, @Body() updateShiftDto: UpdateShiftDto) {
    return this.shiftsService.takeShift(id, updateShiftDto);
  }

  @Delete(':id')
  @UseGuards(FirebaseAuthGuard)
  @ApiBearerAuth()
  @ApiOkResponse({ type: ShiftEntity })
  remove(@Param('id') id: string) {
    return this.shiftsService.remove(id);
  }

  @Post(':id/notify-pharmacists')
  @UseGuards(FirebaseAuthGuard)
  @ApiBearerAuth()
  @ApiOkResponse({ type: String })
  notifyPharmacists(
    @Param('id') id: string,
    @Body() notifyUsersDto: NotifyUsersDto,
  ) {
    return this.shiftsService.notifyPharmacists(id, notifyUsersDto);
  }

  @Post(':id/request-cancellation')
  @UseGuards(FirebaseAuthGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({
    schema: {
      type: 'object',
      properties: { success: { type: 'boolean' } },
    },
  })
  requestCancellation(
    @Param('id') id: string,
    @Body() requestShiftCancelDto: RequestShiftCancelDto,
  ) {
    return this.shiftsService.requestCancellation(id, requestShiftCancelDto);
  }

  @Post(':id/clock-in')
  @UseGuards(FirebaseAuthGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({
    schema: {
      type: 'object',
      properties: { success: { type: 'boolean' } },
    },
  })
  clockIn(
    @Param('id') id: string,
    @CurrentUser() currentUser,
    @Query('pharmacistId') pharmacistId?: string,
  ) {
    return this.shiftsService.clockIn(id, currentUser, pharmacistId);
  }

  @Post(':id/clock-out')
  @UseGuards(FirebaseAuthGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({
    schema: {
      type: 'object',
      properties: { success: { type: 'boolean' } },
    },
  })
  clockOut(
    @Param('id') id: string,
    @CurrentUser() currentUser,
    @Query('pharmacistId') pharmacistId?: string,
  ) {
    return this.shiftsService.clockOut(id, currentUser, pharmacistId);
  }
}
