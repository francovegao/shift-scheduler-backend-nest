import {
  Controller,
  UseInterceptors,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  NotFoundException,
  Query,
  UseGuards,
} from '@nestjs/common';
import { UsersService } from './users.service';
import { CreateUserDto } from './dto/create-user.dto';
import { CreateUserInvitationDto } from './dto/create-user-invitation.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import {
  ApiCreatedResponse,
  ApiOkResponse,
  ApiQuery,
  ApiTags,
  ApiBearerAuth,
} from '@nestjs/swagger';
import { UserEntity } from './entities/user.entity';
import { PaginationDto } from 'src/common/pagination/dto/pagination-query.dto';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { Throttle } from '@nestjs/throttler';

import { ShiftWallClockInterceptor } from '../shifts/shift-wall-clock.interceptor';

@Controller('users')
@ApiTags('Users')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Post()
  @UseGuards(FirebaseAuthGuard)
  @ApiBearerAuth()
  @ApiCreatedResponse({ type: UserEntity })
  create(@Body() createUserDto: CreateUserDto) {
    return this.usersService.create(createUserDto);
  }

  @Post('invite')
  @UseGuards(FirebaseAuthGuard)
  @ApiBearerAuth()
  @ApiCreatedResponse({ type: UserEntity })
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  createUserWithInvitation(
    @Body() createUserInvitationDto: CreateUserInvitationDto,
  ) {
    return this.usersService.createUserWithInvitation(createUserInvitationDto);
  }

  @Get()
  @UseGuards(FirebaseAuthGuard)
  @ApiBearerAuth()
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiQuery({ name: 'locationId', required: false, type: String })
  @ApiQuery({ name: 'companyId', required: false, type: String })
  @ApiQuery({ name: 'sortBy', required: false, type: String })
  @ApiQuery({ name: 'sortOrder', required: false, type: String })
  @ApiOkResponse({ type: UserEntity, isArray: true })
  findAll(
    @Query() paginationDto: PaginationDto,
    @Query('search') search?: string,
    @Query('locationId') locationId?: string,
    @Query('companyId') companyId?: string,
    @Query('sortBy') sortBy?: string,
    @Query('sortOrder') sortOrder?: 'asc' | 'desc',
    @Query('userRole') userRole?: string,
  ) {
    return this.usersService.findAll(
      paginationDto,
      search,
      locationId,
      companyId,
      sortBy,
      sortOrder,
      userRole,
    );
  }

  @Get('/pharmacists')
  @UseGuards(FirebaseAuthGuard)
  @ApiBearerAuth()
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiQuery({ name: 'sortBy', required: false, type: String })
  @ApiQuery({ name: 'sortOrder', required: false, type: String })
  @ApiQuery({
    name: 'status',
    required: false,
    enum: ['approved', 'pending', 'no-profile'],
  })
  @ApiQuery({
    name: 'canViewAllCompanies',
    required: false,
    enum: ['true', 'false'],
  })
  @ApiQuery({
    name: 'canViewPayRates',
    required: false,
    enum: ['true', 'false'],
  })
  @ApiOkResponse({ type: UserEntity, isArray: true })
  findPharmacists(
    @Query() paginationDto: PaginationDto,
    @Query('search') search?: string,
    @Query('sortBy') sortBy?: string,
    @Query('sortOrder') sortOrder?: 'asc' | 'desc',
    @Query('status') status?: string,
    @Query('canViewAllCompanies') canViewAllCompanies?: string,
    @Query('canViewPayRates') canViewPayRates?: string,
  ) {
    return this.usersService.findPharmacists(
      paginationDto,
      search,
      sortBy,
      sortOrder,
      status,
      canViewAllCompanies,
      canViewPayRates,
    );
  }

  @Get(':id')
  @UseGuards(FirebaseAuthGuard)
  @ApiBearerAuth()
  @ApiOkResponse({ type: UserEntity })
  async findOne(@Param('id') id: string) {
    const user = await this.usersService.findOne(id);
    if (!user) {
      throw new NotFoundException(`User ${id} does not exist.`);
    }
    return user;
  }

  @Get('/pharmacist/:id')
  @UseGuards(FirebaseAuthGuard)
  @ApiBearerAuth()
  @ApiOkResponse({ type: UserEntity })
  async findOnePharmacist(@Param('id') id: string) {
    const user = await this.usersService.findOnePharmacist(id);
    if (!user) {
      throw new NotFoundException(`User ${id} does not exist.`);
    }
    return user;
  }

  @Get('/fb/:uid')
  @UseGuards(FirebaseAuthGuard)
  @ApiBearerAuth()
  @ApiOkResponse({ type: UserEntity })
  async findOneUid(@Param('uid') uid: string) {
    const user = await this.usersService.findOneUid(uid);
    if (!user) {
      throw new NotFoundException(`User ${uid} does not exist.`);
    }
    return user;
  }

  @Get('/me/:uid')
  @UseGuards(FirebaseAuthGuard)
  @ApiBearerAuth()
  @ApiOkResponse({ type: UserEntity })
  async findMyRole(@Param('uid') uid: string) {
    const user = await this.usersService.findMyRole(uid);
    if (!user) {
      throw new NotFoundException(`User ${uid} does not exist.`);
    }
    return user;
  }

  @UseInterceptors(ShiftWallClockInterceptor)
  @Get('/shifts/:id')
  @UseGuards(FirebaseAuthGuard)
  @ApiBearerAuth()
  @ApiOkResponse({ type: UserEntity })
  findShifts(
    @Param('id') id: string,
    @Query('status') status?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query() paginationDto?: PaginationDto,
  ) {
    return this.usersService.findShifts(id, status, from, to, paginationDto);
  }

  @Get('/notifications/:id')
  @UseGuards(FirebaseAuthGuard)
  @ApiBearerAuth()
  @ApiOkResponse({ type: UserEntity })
  findNotifications(@Param('id') id: string) {
    return this.usersService.findNotifications(id);
  }

  @Get(':id/files')
  @UseGuards(FirebaseAuthGuard)
  @ApiBearerAuth()
  @ApiOkResponse({ type: UserEntity })
  findFiles(@Param('id') id: string) {
    return this.usersService.findFiles(id);
  }

  @Patch(':id')
  @UseGuards(FirebaseAuthGuard)
  @ApiBearerAuth()
  @ApiOkResponse({ type: UserEntity })
  update(@Param('id') id: string, @Body() updateUserDto: UpdateUserDto) {
    return this.usersService.update(id, updateUserDto);
  }

  @Delete(':id')
  @UseGuards(FirebaseAuthGuard)
  @ApiBearerAuth()
  @ApiOkResponse({ type: UserEntity })
  remove(@Param('id') id: string) {
    return this.usersService.remove(id);
  }
}
