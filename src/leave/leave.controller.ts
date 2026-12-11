import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { type AuthUser, CurrentUser } from '@tunako/nest';
import { Access } from '../access';
import { bad } from '../util';
import { LeaveService } from './leave.service';

@Controller()
export class LeaveController {
  constructor(
    private readonly leave: LeaveService,
    private readonly access: Access,
  ) {}

  // ---- holidays ----

  @Get('holidays')
  holidays(@Query('siteId') siteId?: string, @Query('year') year?: string) {
    const y = Number(year);
    if (!siteId || !Number.isInteger(y)) bad('siteId and year are required');
    return this.leave.holidays(siteId as string, y);
  }

  @Post('holidays')
  async createHoliday(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    return this.leave.createHoliday(await this.access.lens(user.id), body);
  }

  @Post('holidays/import')
  @HttpCode(200)
  async importHolidays(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    return this.leave.importHolidays(await this.access.lens(user.id), body);
  }

  @Delete('holidays/:id')
  @HttpCode(204)
  async deleteHoliday(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    await this.leave.deleteHoliday(await this.access.lens(user.id), id);
  }

  // ---- types ----

  @Get('leave-types')
  async types() {
    return (await this.leave.types()).map(this.leave.typeJson);
  }

  @Post('leave-types')
  async createType(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    return this.leave.createType(await this.access.lens(user.id), body);
  }

  @Post('leave-types/defaults')
  @HttpCode(200)
  async defaults(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    return this.leave.addDefaults(await this.access.lens(user.id), body);
  }

  @Patch('leave-types/:id')
  async updateType(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.leave.updateType(await this.access.lens(user.id), id, body);
  }

  @Delete('leave-types/:id')
  @HttpCode(204)
  async deleteType(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    await this.leave.deleteType(await this.access.lens(user.id), id);
  }

  // ---- requests ----

  @Get('leave-requests')
  async list(@CurrentUser() user: AuthUser, @Query() q: Record<string, string>) {
    return this.leave.list(user, await this.access.lens(user.id), q);
  }

  @Post('leave-requests')
  async create(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    return this.leave.create(user, await this.access.lens(user.id), body);
  }

  @Post('leave-requests/preview')
  @HttpCode(200)
  async preview(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    return this.leave.preview(user, await this.access.lens(user.id), body);
  }

  @Get('leave-requests/:id')
  async get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.leave.get(user, await this.access.lens(user.id), id);
  }

  @Post('leave-requests/:id/approve')
  @HttpCode(200)
  async approve(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.leave.approve(user, await this.access.lens(user.id), id);
  }

  @Post('leave-requests/:id/refuse')
  @HttpCode(200)
  async refuse(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.leave.refuse(user, await this.access.lens(user.id), id, body);
  }

  @Post('leave-requests/:id/cancel')
  @HttpCode(200)
  async cancel(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.leave.cancel(user, await this.access.lens(user.id), id);
  }

  @Post('leave-requests/:id/correction')
  @HttpCode(200)
  async correction(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.leave.correction(user, await this.access.lens(user.id), id, body);
  }

  // ---- balances and the team calendar ----

  @Get('employees/:id/balances')
  async balances(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.leave.employeeBalances(user, await this.access.lens(user.id), id);
  }

  @Get('employees/:id/balances/movements')
  async movements(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Query('leaveTypeId') leaveTypeId?: string,
  ) {
    return this.leave.movements(user, await this.access.lens(user.id), id, leaveTypeId);
  }

  @Post('employees/:id/balances/adjustments')
  async adjust(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.leave.adjust(user, await this.access.lens(user.id), id, body);
  }

  @Get('absences')
  async absences(@CurrentUser() user: AuthUser, @Query() q: Record<string, string>) {
    return this.leave.absences(await this.access.lens(user.id), q);
  }
}
