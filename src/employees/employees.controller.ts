import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { type AuthUser, CurrentUser, Public } from '@tunako/nest';
import type { Response } from 'express';
import { Access } from '../access';
import { DirectoryService } from '../directory/directory.service';
import { checklistJson, LifecycleService, type Phase } from '../lifecycle/lifecycle.service';
import { asBody, bad, oneOf, str } from '../util';
import { EmployeesService, type ListFilters, requireHr } from './employees.service';
import { EmployeeViews } from './views';

const FILTERS = [
  'q',
  'status',
  'teamUrn',
  'siteId',
  'type',
  'managerId',
  'startedFrom',
  'startedTo',
] as const;
const pick = (q: Record<string, string>): ListFilters =>
  Object.fromEntries(FILTERS.filter((k) => q[k]).map((k) => [k, q[k]]));
const phaseOf = (v: string | undefined): Phase =>
  (oneOf({ v }, 'v', ['arrival', 'departure'] as const) ?? 'arrival') as Phase;

@Controller()
export class EmployeesController {
  constructor(
    private readonly employees: EmployeesService,
    private readonly lifecycle: LifecycleService,
    private readonly directory: DirectoryService,
    private readonly views: EmployeeViews,
    private readonly access: Access,
  ) {}

  // ---- the directory ----

  @Get('employees')
  async list(@CurrentUser() user: AuthUser, @Query() q: Record<string, string>) {
    return this.employees.list(user, await this.access.lens(user.id), pick(q));
  }

  @Post('employees')
  async create(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    return this.employees.create(user, await this.access.lens(user.id), body);
  }

  @Get('employees/export')
  async export(@CurrentUser() user: AuthUser, @Query() q: Record<string, string>, @Res() res: Response) {
    const csv = await this.employees.exportCsv(user, await this.access.lens(user.id), pick(q));
    res.type('text/csv').send(csv);
  }

  @Get('employees/:id')
  async get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.employees.get(user, await this.access.lens(user.id), id);
  }

  @Patch('employees/:id')
  async update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.employees.update(user, await this.access.lens(user.id), id, body);
  }

  @Delete('employees/:id')
  @HttpCode(204)
  async remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    await this.employees.remove(user, await this.access.lens(user.id), id);
  }

  @Put('employees/:id/photo')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 1_000_000 } }))
  async setPhoto(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @UploadedFile() file: Express.Multer.File | undefined,
  ) {
    return this.employees.setPhoto(user, await this.access.lens(user.id), id, file);
  }

  /** The picture of the card. Public on purpose: an `<img>` cannot send the bearer token, and the id is unguessable. */
  @Public()
  @Get('employees/:id/photo')
  async photo(@Param('id') id: string, @Res() res: Response) {
    const p = await this.employees.photo(id);
    if (!p) throw new NotFoundException();
    res.set('Cache-Control', 'private, max-age=3600').type(p.photo_type).send(p.photo);
  }

  @Post('employees/:id/validate')
  @HttpCode(200)
  async validate(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.employees.validate(user, await this.access.lens(user.id), id);
  }

  @Get('employees/:id/reports')
  async reports(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.employees.reports(await this.access.lens(user.id), id);
  }

  @Get('me/employee')
  async me(@CurrentUser() user: AuthUser) {
    return this.employees.me(user, await this.access.lens(user.id));
  }

  @Patch('me/employee')
  async patchMe(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    return this.employees.patchMe(user, await this.access.lens(user.id), body);
  }

  @Get('arrivals')
  async arrivals(@CurrentUser() user: AuthUser, @Query('from') from?: string, @Query('to') to?: string) {
    return this.employees.window(await this.access.lens(user.id), 'arrivals', from, to);
  }

  @Get('departures')
  async departures(@CurrentUser() user: AuthUser, @Query('from') from?: string, @Query('to') to?: string) {
    return this.employees.window(await this.access.lens(user.id), 'departures', from, to);
  }

  @Get('orgchart')
  async orgchart(
    @CurrentUser() user: AuthUser,
    @Query('by') by = 'manager',
    @Query('root') root?: string,
    @Query('depth') depth?: string,
  ) {
    if (by !== 'manager' && by !== 'team') bad('by must be manager or team');
    const d = depth === undefined ? undefined : Number(depth);
    if (d !== undefined && (!Number.isInteger(d) || d < 1)) bad('depth must be a positive integer');
    return this.directory.orgChart(await this.access.lens(user.id), by, root, d);
  }

  // ---- departures ----

  @Post('employees/:id/leave')
  @HttpCode(200)
  async leave(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    const lens = await this.access.lens(user.id);
    requireHr(await lens.hrOrAdmin());
    const b = asBody(body);
    const endsAt = new Date(str(b, 'endsAt', true) as string);
    if (Number.isNaN(endsAt.getTime())) bad('endsAt must be a date and time');
    const successors = parseSuccessors(b.successors);
    const row = await this.lifecycle.leaveRecord(user.id, id, {
      endsAt,
      reason: str(b, 'reason') ?? null,
      successors,
      immediate: false,
    });
    return (await this.views.shape(row, lens)).employee;
  }

  @Post('employees/:id/leave-now')
  @HttpCode(200)
  async leaveNow(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    const lens = await this.access.lens(user.id);
    requireHr(await lens.hrOrAdmin());
    const b = asBody(body);
    const e = await this.employees.load(id);
    if (str(b, 'confirmation', true) !== e.name)
      throw new BadRequestException('the confirmation does not match the name');
    const row = await this.lifecycle.leaveNow(user.id, id, {
      reason: str(b, 'reason') ?? null,
      successors: parseSuccessors(b.successors),
    });
    return (await this.views.shape(row, lens)).employee;
  }

  @Post('employees/:id/close-departure')
  @HttpCode(200)
  async close(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.employees.closeDeparture(user, await this.access.lens(user.id), id, body);
  }

  @Put('employees/:id/equipment')
  async equipment(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.employees.setEquipment(await this.access.lens(user.id), id, body);
  }

  @Put('employees/:id/contract-document')
  async contract(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.employees.setContractDocument(user, await this.access.lens(user.id), id, body);
  }

  @Get('employees/:id/secrets-to-renew')
  async secrets(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    requireHr(await (await this.access.lens(user.id)).hrOrAdmin());
    return this.lifecycle.secrets((await this.employees.load(id)).id);
  }

  @Patch('employees/:id/secrets-to-renew/:secretId')
  async secret(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Param('secretId') secretId: string,
    @Body() body: unknown,
  ) {
    requireHr(await (await this.access.lens(user.id)).hrOrAdmin());
    const status = oneOf(asBody(body), 'status', ['to_renew', 'renewed'] as const, true) as
      | 'to_renew'
      | 'renewed';
    return this.lifecycle.setSecretStatus(id, secretId, status);
  }

  // ---- the tracking board and the checklists ----

  @Get('employees/:id/lifecycle')
  async board(@CurrentUser() user: AuthUser, @Param('id') id: string, @Query('phase') phase?: string) {
    requireHr(await (await this.access.lens(user.id)).hrOrAdmin());
    return this.lifecycle.board(await this.employees.load(id), phaseOf(phase));
  }

  @Post('employees/:id/lifecycle/:app/retry')
  @HttpCode(202)
  async retry(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Param('app') app: string,
    @Body() body: unknown,
  ) {
    requireHr(await (await this.access.lens(user.id)).hrOrAdmin());
    const phase = oneOf(asBody(body), 'phase', ['arrival', 'departure'] as const, true) as Phase;
    await this.lifecycle.retry(user.id, id, app, phase);
  }

  @Get('employees/:id/checklist')
  async checklist(@CurrentUser() user: AuthUser, @Param('id') id: string, @Query('phase') phase?: string) {
    const lens = await this.access.lens(user.id);
    const e = await this.employees.load(id);
    if (!(await this.lifecycle.canSeeChecklist(lens, e))) throw new ForbiddenException();
    return (await this.lifecycle.items(e.id, phaseOf(phase))).map(checklistJson);
  }

  @Post('employees/:id/checklist')
  async addItem(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return checklistJson(
      await this.lifecycle.addItem(
        await this.access.lens(user.id),
        await this.employees.load(id),
        asBody(body),
      ),
    );
  }

  @Patch('employees/:id/checklist/:itemId')
  async updateItem(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Param('itemId') itemId: string,
    @Body() body: unknown,
  ) {
    return checklistJson(
      await this.lifecycle.updateItem(
        await this.access.lens(user.id),
        await this.employees.load(id),
        itemId,
        asBody(body),
      ),
    );
  }

  // ---- probation ----

  @Post('employees/:id/probation')
  @HttpCode(200)
  async probation(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.employees.decideProbation(user, await this.access.lens(user.id), id, body);
  }

  @Get('probations')
  async probations(@CurrentUser() user: AuthUser, @Query('withinDays') withinDays?: string) {
    const n = withinDays === undefined ? 30 : Number(withinDays);
    if (!Number.isInteger(n) || n < 1) bad('withinDays must be a positive integer');
    return this.employees.probations(user, await this.access.lens(user.id), n);
  }
}

function parseSuccessors(v: unknown): Record<string, string> {
  if (v === undefined || v === null) return {};
  const o = asBody(v);
  for (const [k, x] of Object.entries(o)) if (typeof x !== 'string') bad(`successors.${k} must be a user id`);
  return o as Record<string, string>;
}
